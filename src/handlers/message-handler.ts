import type { MessageEvent, webhook } from '@line/bot-sdk';
import { parseCommand } from '../commands/command-parser.js';
import { routeCommand } from '../commands/command-router.js';
import { env } from '../config/env.js';
import { addToWindow } from '../services/ai/conversation-window.js';
import { recentAiReplyIds } from '../services/ai/limits.js';
import { maybeInterject, respondToSummon } from '../services/ai/responder.js';
import { isSummon } from '../services/ai/trigger.js';
import { replyMessage } from '../services/line/reply-service.js';
import { findByLineUserId } from '../services/db/member-repository.js';
import { trackUser } from '../services/user-management.js';
import { withEntryTicket } from '../services/entry-gate.js';
import { CommandType, type ParsedCommand } from '../types/commands.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';
import { logger } from '../utils/logger.js';

// Commands that read-compute-write the next event under its date lock. They share one
// ticket line per date: `-N`/`假` free slots and `銷假` takes one, so each can change
// what the requests behind it get.
const ORDERED_COMMANDS = new Set<CommandType>([
  CommandType.REGISTRATION,
  CommandType.LEAVE,
  CommandType.CANCEL_LEAVE,
]);

export async function handleMessage(event: MessageEvent): Promise<void> {
  // Stickers/images/etc. are frequent in group chats and never acted on, so
  // this stays at debug; it only exists to tell this return apart from the
  // no-userId one below.
  if (event.message.type !== 'text') {
    logger.debug({ messageType: event.message.type }, 'Message ignored: not text');
    return;
  }

  const text = event.message.text;
  const userId = event.source.userId;
  if (!userId) {
    // The sender sees the bot ignore them, so this must be visible at info.
    // Deliberately info, not warn: /logs would otherwise flag every such event.
    logger.info({ sourceType: event.source.type }, 'Message ignored: no userId');
    return;
  }

  // Info-level summary written before any branch (including the member lookup
  // failure below), so /logs can tell commands from chat without the
  // debug-only 'Routing command' lines. Must never carry
  // the message text or userId (ADR 0005). routes/logs.ts matches this
  // message string literally.
  // null means "not a command" (chat); unrecognised @Dobby text is still a
  // command, parsed as UNKNOWN.
  const command = parseCommand(text);
  logger.info(
    command ? { isCommand: true, commandType: command.type } : { isCommand: false },
    'Message classified',
  );

  // Ticket taken here, before the member lookup below: arrival order, not lookup-finish
  // order, decides who joins the date lock's queue first (ADR 0018). Same key as
  // withFreshCalendarEvent's lock.
  if (command && ORDERED_COMMANDS.has(command.type)) {
    const date = formatDate(getNextSaturday());
    return withEntryTicket(date, event.timestamp, () => handleClassified(event, text, userId, command));
  }
  return handleClassified(event, text, userId, command);
}

async function handleClassified(
  event: MessageEvent,
  text: string,
  userId: string,
  command: ParsedCommand | null,
): Promise<void> {
  const receivedAt = Date.now();
  // Determine context for user tracking
  const groupId = event.source.type === 'group' ? event.source.groupId : undefined;
  const multiChatId = event.source.type === 'room' ? event.source.roomId : undefined;

  // Admin status; also the sender's name for the AI window below
  let member;
  try {
    member = await findByLineUserId(userId);
  } catch (err) {
    logger.error({ err }, 'Message handler error');
    await replyMessage(event.replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
    return;
  }
  const isAdmin = member?.isAdmin ?? false;
  logger.debug({ userId, text, isAdmin, sourceType: event.source.type }, 'handleMessage');

  const isAiGroup = env.AI_ENABLED && groupId !== undefined && env.AI_GROUP_IDS.includes(groupId);
  // In an AI group an unrecognised @Dobby text is a summon: no command runs for it.
  const runsCommand = command !== null && !(isAiGroup && command.type === CommandType.UNKNOWN);

  if (event.source.type === 'group' || event.source.type === 'room') {
    const tracking = trackUser(userId, { groupId, multiChatId });
    // Commands like +1 need the member row that tracking creates for a brand-new
    // user; left fire-and-forget, their first command always loses the race.
    if (!member && runsCommand) await tracking;
  }

  if (runsCommand) {
    logger.debug({ command, isAdmin }, 'Routing command');
    await routeCommand(command, event as any, isAdmin);
    return;
  }

  // Admins' chat is part of the conversation too.
  if (isAiGroup) {
    const { mention, quotedMessageId } = event.message as webhook.TextMessageContent;
    const summoned = isSummon({ text, command, mention, quotedMessageId }, recentAiReplyIds(receivedAt));
    addToWindow(groupId, {
      messageId: event.message.id,
      at: event.timestamp,
      name: member?.lineDisplayName ?? '',
      // Only an UNKNOWN command gets this far.
      text: command ? text.replace(/^@Dobby\s*/, '') : text,
      isDobby: false,
    });
    const target = {
      replyToken: event.replyToken,
      groupId,
      isRedelivery: event.deliveryContext.isRedelivery,
      receivedAt,
    };
    if (summoned) await respondToSummon({ ...target, userId });
    else await maybeInterject(target);
  }
}
