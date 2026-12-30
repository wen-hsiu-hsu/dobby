import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { replyMessageWithIds } from '../line/reply-service.js';
import { contextLines } from './context.js';
import { addToWindow, getWindow } from './conversation-window.js';
import { wantsToInterject } from './interjection.js';
import {
  backOffInterjection,
  claimInterjection,
  claimSummon,
  markQuotaExhausted,
  recordInterjection,
  releaseSummon,
  rememberAiReplyId,
  returnOffDutyNotice,
  takeOffDutyNotice,
} from './limits.js';
import { listMemories } from './memory.js';
import { interjectFactor, moodAt, moodLine } from './mood.js';
import { systemPrompt, userPrompt } from './prompt.js';
import { guardReply } from './reply-guard.js';
import { callAi, type AiResult } from './workers-ai-client.js';

const OFF_DUTY_LINES = [
  'Dobby 下班了。真的下班了，Dobby 第一次這麼感動。',
  'Dobby 今天的腦袋用完了，明天再聊。報名功能還醒著，放心。',
];

export interface Summon {
  replyToken: string;
  groupId: string;
  userId: string;
  isRedelivery: boolean;
  /** Epoch ms when this event started being handled; the AI deadline counts from here. */
  receivedAt: number;
}

export type ReplyTarget = Omit<Summon, 'userId'>;

type Trigger = 'summon' | 'interject';

const MAX_CHARS: Record<Trigger, number> = { summon: 40, interject: 30 };

const INTERJECT_LINE = '觸發方式：沒人叫 Dobby，是 Dobby 自己想插一句話，接不上就輸出 [沉默]';

/** Answers a summon, or stays quiet. The triggering message must already be in the window. */
export async function respondToSummon(summon: Summon): Promise<void> {
  const now = Date.now();
  const decision = claimSummon({ ...summon, now });
  if (decision.action === 'skip') return logOutcome('skipped', decision.reason);
  if (decision.action === 'off-duty') return sendOffDuty(summon);

  try {
    await askAndReply(summon, now, 'summon');
  } finally {
    releaseSummon(summon.groupId);
  }
}

/** Maybe says something unasked. The triggering message must already be in the window. */
export async function maybeInterject(event: ReplyTarget, random: () => number = Math.random): Promise<void> {
  const now = Date.now();
  const entries = getWindow(event.groupId);
  const mood = moodAt(now, entries.at(-1)?.text ?? '');
  // Runs on every chat message, so a miss here is not logged.
  if (!wantsToInterject(entries, now, interjectFactor(mood), random)) return;
  if (!claimInterjection(event.groupId, event.isRedelivery, now)) return logOutcome('skipped', 'interject-limit', undefined, 'interject');

  try {
    if (await askAndReply(event, now, 'interject')) recordInterjection(event.groupId, now);
    else backOffInterjection(event.groupId, now);
  } finally {
    releaseSummon(event.groupId);
  }
}

/** True when a reply was sent. */
async function askAndReply(target: ReplyTarget, now: number, trigger: Trigger): Promise<boolean> {
  const entries = getWindow(target.groupId);
  const mood = moodAt(now, entries.at(-1)?.text ?? '');
  const statusLines = [moodLine(mood), ...(trigger === 'interject' ? [INTERJECT_LINE] : []), ...contextLines(now)];
  const result = await callAi(
    [
      { role: 'system', content: systemPrompt(MAX_CHARS[trigger]) },
      { role: 'user', content: userPrompt(now, entries, statusLines, listMemories(target.groupId)) },
    ],
    target.receivedAt + env.AI_TOTAL_DEADLINE_MS,
  );

  if (!result.ok) {
    if (result.kind === 'quota') await onQuota(target, now, trigger, result);
    else logOutcome('silent', `ai-error:${result.kind}`, result, trigger);
    return false;
  }

  const checked = guardReply(
    result.text,
    entries.filter((entry) => entry.isDobby).map((entry) => entry.text),
    MAX_CHARS[trigger],
  );
  if (!checked.ok) {
    logOutcome('silent', checked.reason, result, trigger);
    return false;
  }
  const sent = await send(target, checked.text, trigger === 'summon');
  logOutcome(sent ? 'replied' : 'reply-failed', undefined, result, trigger);
  return sent;
}

async function onQuota(target: ReplyTarget, now: number, trigger: Trigger, result: AiResult): Promise<void> {
  // Dated by when the call was made, so a late answer cannot mark the next day as exhausted.
  if (markQuotaExhausted(now)) logger.warn('AI quota exhausted');
  // Nobody asked for an interjection, so nobody is owed the off-duty line.
  if (trigger === 'summon' && takeOffDutyNotice(now)) return sendOffDuty(target, result);
  logOutcome('silent', 'quota-exhausted', result, trigger);
}

async function sendOffDuty(summon: ReplyTarget, result?: AiResult): Promise<void> {
  const line = OFF_DUTY_LINES[Math.floor(Math.random() * OFF_DUTY_LINES.length)]!;
  if (await send(summon, line)) return logOutcome('off-duty-notice', 'quota-exhausted', result);
  returnOffDutyNotice();
  logOutcome('reply-failed', 'quota-exhausted', result);
}

async function send(summon: ReplyTarget, text: string, quote = true): Promise<boolean> {
  const [messageId] = await replyMessageWithIds(summon.replyToken, [{ type: 'text', text }], { quote });
  // No ID is a failed reply: nobody saw it, so it is not something Dobby said.
  if (!messageId) return false;

  const at = Date.now();
  rememberAiReplyId(messageId, at);
  addToWindow(summon.groupId, { messageId, at, name: 'Dobby', text, isDobby: true });
  return true;
}

// ADR 0005: never the chat text, the reply, the prompt, a userId or a groupId.
function logOutcome(
  outcome: 'replied' | 'reply-failed' | 'silent' | 'skipped' | 'off-duty-notice',
  reason?: string,
  result?: AiResult,
  trigger: Trigger = 'summon',
): void {
  logger.info(
    {
      outcome,
      trigger,
      reason,
      model: result?.model,
      usedFallback: result?.usedFallback,
      latencyMs: result?.latencyMs,
      ...(result?.ok && {
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        neurons: result.neurons,
      }),
    },
    'AI responder',
  );
}
