import type { messagingApi } from '@line/bot-sdk';
import { randomBytes } from 'node:crypto';
import { lineClient } from '../../config/line.js';
import { logger } from '../../utils/logger.js';
import { getQuoteToken } from '../../utils/request-context.js';
import { summarizeMessageForLog } from './message-summary.js';

type Message = messagingApi.Message;

const METHOD = 'POST';
const PATH = '/v2/bot/message/reply';

// Attach the inbound message's quoteToken to outgoing text messages, so users can see
// which of their messages a reply is responding to. Skips messages that already set one.
function withQuoteToken(messages: Message[]): Message[] {
  const quoteToken = getQuoteToken();
  if (!quoteToken) return messages;
  return messages.map((m) => {
    if ((m.type === 'text' || m.type === 'textV2') && !m.quoteToken) {
      return { ...m, quoteToken };
    }
    return m;
  });
}

export async function replyMessage(replyToken: string, messages: Message[]): Promise<void> {
  await replyMessageWithIds(replyToken, messages);
}

// Returns the IDs LINE assigned to the sent messages; [] when the reply failed or the
// response carried none (the SDK returns null for an empty body). `quote: false` sends without
// quoting the inbound message, for a reply that answers nobody in particular.
export async function replyMessageWithIds(
  replyToken: string,
  messages: Message[],
  { quote = true }: { quote?: boolean } = {}
): Promise<string[]> {
  const messagesToSend = quote ? withQuoteToken(messages) : messages;
  const messageContents = messages.map(summarizeMessageForLog);
  const sendId = randomBytes(3).toString('hex');
  logger.info({ method: METHOD, path: PATH, sendId, messageCount: messages.length }, 'LINE reply');
  logger.debug(
    { method: METHOD, path: PATH, sendId, replyToken: replyToken.slice(0, 8) + '…', messages: messageContents },
    'LINE reply payload'
  );
  try {
    const res = await lineClient.replyMessage({ replyToken, messages: messagesToSend });
    const sentIds = res?.sentMessages?.map((m) => m.id) ?? [];
    logger.info({ method: METHOD, path: PATH, sendId, sentCount: sentIds.length }, 'LINE reply sent');
    return sentIds;
  } catch (err) {
    // No push fallback by design (LINE free-plan push quota; see CLAUDE.md) —
    // a failed reply (e.g. replyToken already used or expired) is just logged.
    logger.warn({ err, method: METHOD, path: PATH, sendId }, 'Reply failed');
    logger.debug({ method: METHOD, path: PATH, sendId, messages: messageContents }, 'Reply failed payload');
    return [];
  }
}
