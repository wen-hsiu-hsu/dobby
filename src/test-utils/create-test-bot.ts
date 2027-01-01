import { vi } from 'vitest';
import type { messagingApi, webhook } from '@line/bot-sdk';
import * as lineConfig from '../config/line.js';
import { handleMessage } from '../handlers/message-handler.js';

type Message = messagingApi.Message;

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
  /** Direct access to captured messages from the last run() call */
  captured: Message[];
}

/**
 * Creates a test bot instance with LINE mocked. Everything it reads and writes is in
 * Postgres: call `useTestDatabase()` and seed it (test-utils/database.ts). Every message
 * looks its sender up, so every test file needs it.
 *
 * **Requires this vi.mock call at the top of the test file:**
 * ```ts
 * vi.mock('../config/line.js');
 * ```
 *
 * @example
 * ```ts
 * const bot = createTestBot();
 * const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });
 * expect(messages[0].text).toContain('報名成功');
 * ```
 */
export function createTestBot(): TestBot {
  const captured: Message[] = [];

  // Configure LINE client mock to capture replied messages
  let sentCount = 0;
  vi.mocked(lineConfig.lineClient.replyMessage).mockImplementation(
    (async ({ messages: msgs }: { replyToken: string; messages: Message[] }) => {
      captured.push(...msgs);
      return { sentMessages: [{ id: `sent-${++sentCount}` }] };
    }) as typeof lineConfig.lineClient.replyMessage,
  );

  async function run(text: string, user: UserContext): Promise<Message[]> {
    captured.length = 0;
    const event = buildLineEvent(text, user);
    await handleMessage(event as any);
    return [...captured];
  }

  return { run, captured };
}
