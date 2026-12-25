import type { webhook } from '@line/bot-sdk';
import { CommandType, type ParsedCommand } from '../../types/commands.js';

export interface SummonCandidate {
  text: string;
  command: ParsedCommand | null;
  mention?: webhook.Mention;
  quotedMessageId?: string;
}

/** Whether a group message is calling Dobby. Known commands never get here. */
export function isSummon(message: SummonCandidate, recentAiReplyIds: ReadonlySet<string>): boolean {
  return (
    message.command?.type === CommandType.UNKNOWN ||
    (message.mention?.mentionees.some((m) => 'isSelf' in m && m.isSelf === true) ?? false) ||
    /dobby|多比/i.test(message.text) ||
    (message.quotedMessageId !== undefined && recentAiReplyIds.has(message.quotedMessageId))
  );
}
