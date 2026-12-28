import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { replyMessageWithIds } from '../line/reply-service.js';
import { contextLines } from './context.js';
import { addToWindow, getWindow } from './conversation-window.js';
import {
  claimSummon,
  markQuotaExhausted,
  releaseSummon,
  rememberAiReplyId,
  returnOffDutyNotice,
  takeOffDutyNotice,
} from './limits.js';
import { listMemories } from './memory.js';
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

/** Answers a summon, or stays quiet. The triggering message must already be in the window. */
export async function respondToSummon(summon: Summon): Promise<void> {
  const now = Date.now();
  const decision = claimSummon({ ...summon, now });
  if (decision.action === 'skip') return logOutcome('skipped', decision.reason);
  if (decision.action === 'off-duty') return sendOffDuty(summon);

  try {
    await askAndReply(summon, now);
  } finally {
    releaseSummon(summon.groupId);
  }
}

async function askAndReply(summon: Summon, now: number): Promise<void> {
  const entries = getWindow(summon.groupId);
  const result = await callAi(
    [
      { role: 'system', content: systemPrompt() },
      { role: 'user', content: userPrompt(now, entries, contextLines(now), listMemories(summon.groupId)) },
    ],
    summon.receivedAt + env.AI_TOTAL_DEADLINE_MS,
  );

  if (!result.ok) {
    if (result.kind !== 'quota') return logOutcome('silent', `ai-error:${result.kind}`, result);
    // Dated by when the call was made, so a late answer cannot mark the next day as exhausted.
    if (markQuotaExhausted(now)) logger.warn('AI quota exhausted');
    if (!takeOffDutyNotice(now)) return logOutcome('silent', 'quota-exhausted', result);
    return sendOffDuty(summon, result);
  }

  const checked = guardReply(
    result.text,
    entries.filter((entry) => entry.isDobby).map((entry) => entry.text),
  );
  if (!checked.ok) return logOutcome('silent', checked.reason, result);
  const sent = await send(summon, checked.text);
  logOutcome(sent ? 'replied' : 'reply-failed', undefined, result);
}

async function sendOffDuty(summon: Summon, result?: AiResult): Promise<void> {
  const line = OFF_DUTY_LINES[Math.floor(Math.random() * OFF_DUTY_LINES.length)]!;
  if (await send(summon, line)) return logOutcome('off-duty-notice', 'quota-exhausted', result);
  returnOffDutyNotice();
  logOutcome('reply-failed', 'quota-exhausted', result);
}

async function send(summon: Summon, text: string): Promise<boolean> {
  const [messageId] = await replyMessageWithIds(summon.replyToken, [{ type: 'text', text }]);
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
): void {
  logger.info(
    {
      outcome,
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
