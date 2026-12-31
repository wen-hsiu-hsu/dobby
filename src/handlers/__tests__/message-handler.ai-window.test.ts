import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MessageEvent } from '@line/bot-sdk';
import { createTestBot } from '../../test-utils/index.js';
import { env } from '../../config/env.js';
import { getWindow, resetWindows } from '../../services/ai/conversation-window.js';
import { resetLimits } from '../../services/ai/limits.js';
import { callAi } from '../../services/ai/workers-ai-client.js';
import * as notionFetch from '../../services/notion/notion-fetch.js';
import { clearAllReadCaches } from '../../services/notion/read-cache.js';
import { runWithContext } from '../../utils/request-context.js';
import { handleMessage } from '../message-handler.js';
import { ALICE, BOB, seedMembers, useTestDatabase } from '../../test-utils/database.js';
import { query } from '../../services/db/pool.js';

vi.mock('../../services/notion/notion-fetch.js');
vi.mock('../../config/line.js');
vi.mock('../../services/mutex.js');
vi.mock('../../services/ai/workers-ai-client.js');

useTestDatabase();
beforeEach(() => seedMembers(ALICE, BOB));

const GROUP = 'group-ai';
const inGroup = { userId: 'user-alice', groupId: GROUP };

const setAlice = (lineDisplayName: string, isAdmin = false) =>
  query('UPDATE members SET line_display_name = $1, is_admin = $2 WHERE line_user_id = $3', [lineDisplayName, isAdmin, 'user-alice']);

beforeEach(() => {
  vi.clearAllMocks();
  resetWindows();
  resetLimits();
  env.AI_ENABLED = true;
  env.AI_GROUP_IDS = [GROUP];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('conversation window writes', () => {
  it('records group chat with the sender name and scrubbed text', async () => {
    await setAlice('阿明');
    const bot = createTestBot();

    await bot.run('我的電話 0912-345-678', { ...inGroup, messageId: 'm-1' });

    expect(getWindow(GROUP)).toEqual([
      { messageId: 'm-1', at: expect.any(Number), name: '阿明', text: '我的電話 [電話]', isDobby: false },
    ]);
  });

  it("records an admin's chat too", async () => {
    await setAlice('阿明', true);
    const bot = createTestBot();

    await bot.run('今天好熱', inGroup);

    expect(getWindow(GROUP).map((e) => e.text)).toEqual(['今天好熱']);
  });

  it('names a sender with no USERS record 某人', async () => {
    await query('DELETE FROM members');
    const bot = createTestBot();

    await bot.run('今天好熱', inGroup);

    expect(getWindow(GROUP).map((e) => e.name)).toEqual(['某人']);
  });

  it.each(['@Dobby', '@Dobby +1', '@Dobby 報名人'])('does not record the command %s', async (text) => {
    await createTestBot().run(text, inGroup);

    expect(getWindow(GROUP)).toEqual([]);
  });

  it('does not record a private chat', async () => {
    await createTestBot().run('今天好熱', { userId: 'user-alice' });

    expect(getWindow(GROUP)).toEqual([]);
  });

  it('does not record a group that is not listed', async () => {
    await createTestBot().run('今天好熱', { userId: 'user-alice', groupId: 'group-other' });

    expect(getWindow('group-other')).toEqual([]);
  });

  it('records nothing with AI off', async () => {
    env.AI_ENABLED = false;

    await createTestBot().run('今天好熱', inGroup);

    expect(getWindow(GROUP)).toEqual([]);
  });

  it.each([
    ['a room', { type: 'room', userId: 'user-alice', roomId: GROUP }, { type: 'text', id: 'm-1', text: '今天好熱' }],
    ['a sticker', { type: 'group', userId: 'user-alice', groupId: GROUP }, { type: 'sticker', id: 'm-1' }],
  ])('does not record %s', async (_label, source, message) => {
    createTestBot();

    await handleMessage({
      type: 'message',
      replyToken: 'reply-token',
      timestamp: Date.now(),
      source,
      message,
    } as unknown as MessageEvent);

    expect(getWindow(GROUP)).toEqual([]);
  });

  it('leaves replies and Notion calls the same as with AI off', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);

    async function runAll(aiEnabled: boolean) {
      env.AI_ENABLED = aiEnabled;
      vi.clearAllMocks();
      clearAllReadCaches();
      const bot = createTestBot();
      const replies = [];
      for (const [i, text] of ['自由', '@Dobby +1', '今天好熱'].entries()) {
        replies.push(await bot.run(text, { ...inGroup, messageId: `msg-${i}` }));
        // Tracking is fire-and-forget for chat; let its writes land before the next message.
        await new Promise((resolve) => setImmediate(resolve));
      }
      return {
        replies,
        get: vi.mocked(notionFetch.notionGet).mock.calls,
        getAll: vi.mocked(notionFetch.notionGetAllResults).mock.calls,
        post: vi.mocked(notionFetch.notionPost).mock.calls,
        patch: vi.mocked(notionFetch.notionPatch).mock.calls,
      };
    }

    const off = structuredClone(await runAll(false));
    expect(getWindow(GROUP)).toEqual([]);
    const on = structuredClone(await runAll(true));

    expect(on).toEqual(off);
    expect(off.replies.map((r) => r.length)).toEqual([0, 1, 0]);
    expect(off.patch.length).toBeGreaterThan(0);
    // Proves the second run really had AI on.
    expect(getWindow(GROUP).map((e) => e.text)).toEqual(['自由', '今天好熱']);
  });
});

describe('interjection', () => {
  afterEach(() => vi.useRealTimers());

  it('says one unquoted line into a lively chat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-25T12:00:00Z')); // 20:00 Friday in Taipei
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.mocked(callAi).mockResolvedValue({
      ok: true,
      text: 'Dobby 也想吃鹽酥雞。',
      model: 'gemma',
      usedFallback: false,
      latencyMs: 900,
      promptTokens: 700,
      completionTokens: 20,
      neurons: 30,
    });
    await setAlice('阿明');
    const bot = createTestBot();

    const replies = [];
    for (const [i, text] of ['晚上吃什麼', '鹽酥雞', '好喔', '幾點', '八點'].entries()) {
      // event-router does this in production; without it there is no quoteToken to leave out.
      replies.push(await runWithContext(() => bot.run(text, { ...inGroup, messageId: `m-${i}` }), `quote-${i}`));
    }

    expect(replies.slice(0, 4).flat()).toEqual([]);
    expect(replies[4]).toEqual([expect.objectContaining({ type: 'text', text: 'Dobby 也想吃鹽酥雞。' })]);
    expect(replies[4]![0]).not.toHaveProperty('quoteToken');
    expect(callAi).toHaveBeenCalledTimes(1);
  });
});
