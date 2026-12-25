export const DAILY_SUMMON_CAP = 30;
const USER_COOLDOWN_MS = 60_000;
const GROUP_COOLDOWN_MS = 20_000;
const MAX_REPLY_IDS = 50;
const REPLY_ID_TTL_MS = 24 * 60 * 60 * 1000;

export type SkipReason =
  | 'redelivery'
  | 'quota-exhausted'
  | 'in-flight'
  | 'daily-cap'
  | 'cooldown-group'
  | 'cooldown-user';

export type SummonDecision =
  | { action: 'call' }
  | { action: 'off-duty' }
  | { action: 'skip'; reason: SkipReason };

export interface SummonAttempt {
  groupId: string;
  userId: string;
  isRedelivery: boolean;
  /** Epoch ms. */
  now: number;
}

// Memory only: a restart forgets the counts, the cooldowns and the exhausted quota.
const groups = new Map<string, { day: string; count: number; lastAt: number }>();
const userLastAt = new Map<string, number>();
const running = new Set<string>();
let quotaExhaustedDay: string | undefined;
let offDutyNoticeDay: string | undefined;
let replyIds: { id: string; at: number }[] = [];

// UTC dates, because Cloudflare resets the free quota at 00:00 UTC (08:00 in Taipei).
function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

const skip = (reason: SkipReason): SummonDecision => ({ action: 'skip', reason });

/**
 * Checks the limits and, on 'call', counts the summon and takes the group's slot, which the
 * caller gives back with releaseSummon(). Must stay synchronous: checking and taking the slot
 * in the same tick is what keeps one group from getting two replies.
 */
export function claimSummon({ groupId, userId, isRedelivery, now }: SummonAttempt): SummonDecision {
  if (isRedelivery) return skip('redelivery');

  const today = utcDay(now);
  if (quotaExhaustedDay === today) {
    return takeOffDutyNotice(now) ? { action: 'off-duty' } : skip('quota-exhausted');
  }
  if (running.has(groupId)) return skip('in-flight');

  const group = groups.get(groupId);
  const count = group?.day === today ? group.count : 0;
  if (count >= DAILY_SUMMON_CAP) return skip('daily-cap');
  if (group && now - group.lastAt < GROUP_COOLDOWN_MS) return skip('cooldown-group');
  const userAt = userLastAt.get(userId);
  if (userAt !== undefined && now - userAt < USER_COOLDOWN_MS) return skip('cooldown-user');

  groups.set(groupId, { day: today, count: count + 1, lastAt: now });
  userLastAt.set(userId, now);
  running.add(groupId);
  return { action: 'call' };
}

export function releaseSummon(groupId: string): void {
  running.delete(groupId);
}

/** True the first time for that day. */
export function markQuotaExhausted(at: number): boolean {
  const day = utcDay(at);
  if (quotaExhaustedDay === day) return false;
  quotaExhaustedDay = day;
  return true;
}

/** True once a day: the caller then owes the group the off-duty line. */
export function takeOffDutyNotice(at: number): boolean {
  const day = utcDay(at);
  if (offDutyNoticeDay === day) return false;
  offDutyNoticeDay = day;
  return true;
}

/** Gives the line back after a failed send: nobody saw it, so the next summon still owes it. */
export function returnOffDutyNotice(): void {
  offDutyNoticeDay = undefined;
}

export function rememberAiReplyId(id: string, now: number): void {
  replyIds = [...replyIds, { id, at: now }].slice(-MAX_REPLY_IDS);
}

export function recentAiReplyIds(now: number): Set<string> {
  return new Set(replyIds.filter((reply) => now - reply.at < REPLY_ID_TTL_MS).map((reply) => reply.id));
}

/** For tests: all of this is module state. */
export function resetLimits(): void {
  groups.clear();
  userLastAt.clear();
  running.clear();
  quotaExhaustedDay = undefined;
  offDutyNoticeDay = undefined;
  replyIds = [];
}
