import { vi } from 'vitest';
import { createRequire } from 'module';
import type { messagingApi, webhook } from '@line/bot-sdk';
import * as notionFetch from '../services/notion/notion-fetch.js';
import * as mutexModule from '../services/mutex.js';
import * as lineConfig from '../config/line.js';
import { handleMessage } from '../handlers/message-handler.js';

const require = createRequire(import.meta.url);

type Message = messagingApi.Message;

// ── Fixture types ──────────────────────────────────────────────────────────────

interface NotionQueryResponse {
  results: unknown[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface FixtureOverrides {
  /** Override the calendar DB query response */
  calendar?: Partial<NotionQueryResponse>;
  /** Override the season DB query response */
  season?: Partial<NotionQueryResponse>;
  /** Override the people DB query response */
  people?: Partial<NotionQueryResponse>;
}

// ── Fixture loading ────────────────────────────────────────────────────────────

function loadFixture(name: string): NotionQueryResponse {
  return require(`./fixtures/${name}.json`) as NotionQueryResponse;
}

function mergeFixture(
  base: NotionQueryResponse,
  override?: Partial<NotionQueryResponse>,
): NotionQueryResponse {
  if (!override) return base;
  return { ...base, ...override };
}

// ── Fixture routing ────────────────────────────────────────────────────────────

const DB_ID_TO_FIXTURE: Record<string, string> = {
  'test-db-calendar': 'calendar',
  'test-db-season': 'season',
  'test-db-people': 'people',
};

type NotionPage = { id: string; properties: { Name?: { title: { plain_text: string }[] } } };

/** 依姓名查人員清單要照 filter 回傳：名冊名到 page ID 的對應靠它（target-resolver.ts）。 */
function filterByName(response: NotionQueryResponse, body: unknown): NotionQueryResponse {
  const filter = (body as { filter?: { property?: string; title?: { equals?: string } } } | undefined)?.filter;
  if (filter?.property !== 'Name') return response;
  const results = (response.results as NotionPage[]).filter((p) => p.properties.Name?.title[0]?.plain_text === filter.title?.equals);
  return { ...response, results };
}

function routePost(path: string, overrides: FixtureOverrides, body: unknown): unknown {
  for (const [dbId, fixtureName] of Object.entries(DB_ID_TO_FIXTURE)) {
    if (path.includes(dbId)) {
      const base = loadFixture(fixtureName);
      const override = overrides[fixtureName as keyof FixtureOverrides] as
        | Partial<NotionQueryResponse>
        | undefined;
      return filterByName(mergeFixture(base, override), body);
    }
  }
  // Fallback for /pages (create operations) — return empty page
  return { id: 'new-page-id', object: 'page', properties: {} };
}

function routeGet(path: string, overrides: FixtureOverrides): unknown {
  // /pages/<pageId> — look up in the people fixture
  const pageMatch = path.match(/\/pages\/([^/]+)/);
  if (pageMatch) {
    const pageId = pageMatch[1]!;
    const peopleBase = loadFixture('people');
    const people = mergeFixture(peopleBase, overrides.people as Partial<NotionQueryResponse>);
    const found = (people.results as Array<{ id: string }>).find((p) => p.id === pageId);
    return found ?? (people.results[0] ?? {});
  }

  return { results: [], has_more: false, next_cursor: null };
}

// ── Event builder ──────────────────────────────────────────────────────────────

interface UserContext {
  userId: string;
  displayName?: string;
  groupId?: string;
  messageId?: string;
  mention?: webhook.Mention;
  quotedMessageId?: string;
  isRedelivery?: boolean;
}

function buildLineEvent(text: string, user: UserContext) {
  return {
    type: 'message' as const,
    replyToken: 'test-reply-token',
    timestamp: Date.now(),
    source: user.groupId
      ? { type: 'group' as const, userId: user.userId, groupId: user.groupId }
      : { type: 'user' as const, userId: user.userId },
    message: {
      type: 'text' as const,
      id: user.messageId ?? 'msg-1',
      text,
      ...(user.mention && { mention: user.mention }),
      ...(user.quotedMessageId && { quotedMessageId: user.quotedMessageId }),
    },
    mode: 'active' as const,
    webhookEventId: 'evt-1',
    deliveryContext: { isRedelivery: user.isRedelivery ?? false },
  };
}

// ── createTestBot ──────────────────────────────────────────────────────────────

export interface TestBot {
  /**
   * Send a text command to the bot and get back the replied messages.
   * Captured messages are reset on each call.
   */
  run(text: string, user: UserContext): Promise<Message[]>;
  /** Spy on notionPatch calls — useful for asserting write operations */
  notionPatchSpy: ReturnType<typeof vi.fn>;
  /** Direct access to captured messages from the last run() call */
  captured: Message[];
}

/**
 * Creates a test bot instance with Notion API mocked via fixtures. Members, announcements and
 * payment methods come from Postgres: call `useTestDatabase()` and seed them
 * (test-utils/database.ts). Every message looks its sender up, so every test file needs it.
 *
 * **Requires these vi.mock calls at the top of the test file:**
 * ```ts
 * vi.mock('../services/notion/notion-fetch.js');
 * vi.mock('../config/line.js');
 * vi.mock('../services/mutex.js');
 * ```
 *
 * @example
 * ```ts
 * const bot = createTestBot();
 * const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });
 * expect(messages[0].text).toContain('報名成功');
 * ```
 */
export function createTestBot(overrides: FixtureOverrides = {}): TestBot {
  const captured: Message[] = [];

  // Configure LINE client mock to capture replied messages
  let sentCount = 0;
  vi.mocked(lineConfig.lineClient.replyMessage).mockImplementation(
    (async ({ messages: msgs }: { replyToken: string; messages: Message[] }) => {
      captured.push(...msgs);
      return { sentMessages: [{ id: `sent-${++sentCount}` }] };
    }) as typeof lineConfig.lineClient.replyMessage,
  );

  // Configure Notion POST mock — route to fixtures
  vi.mocked(notionFetch.notionPost).mockImplementation(async (path: string, body: unknown) => {
    return routePost(path, overrides, body);
  });

  // Configure Notion GET mock — route to fixtures
  vi.mocked(notionFetch.notionGet).mockImplementation(async (path: string) => {
    return routeGet(path, overrides);
  });

  // Relation pagination has no fixtures (they never set has_more). Throw rather than let the
  // automock's undefined turn into an empty list.
  vi.mocked(notionFetch.notionGetAllResults).mockImplementation(async (path: string) => {
    throw new Error(`createTestBot: notionGetAllResults has no fixture routing for ${path}`);
  });

  // Configure Notion PATCH mock — no-op with spy
  const notionPatchSpy = vi.mocked(notionFetch.notionPatch).mockResolvedValue({});

  // Configure mutex mock — skip locking, execute callback directly
  vi.mocked(mutexModule.withMutex).mockImplementation(
    async <T>(_key: string, fn: () => Promise<T>) => fn(),
  );
  // Nothing is ever queued since withMutex runs fn directly; tests override this to
  // simulate pending tasks (see next-event.test.ts).
  vi.mocked(mutexModule.pendingTaskCount).mockReturnValue(0);

  async function run(text: string, user: UserContext): Promise<Message[]> {
    captured.length = 0;
    const event = buildLineEvent(text, user);
    await handleMessage(event as any);
    return [...captured];
  }

  return { run, notionPatchSpy, captured };
}
