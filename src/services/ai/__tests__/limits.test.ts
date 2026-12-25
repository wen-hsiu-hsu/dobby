import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimSummon,
  markQuotaExhausted,
  recentAiReplyIds,
  releaseSummon,
  rememberAiReplyId,
  resetLimits,
} from '../limits.js';

const NOON = Date.parse('2026-12-25T12:00:00Z');
const HOUR = 60 * 60 * 1000;

/** Claims and releases at once, so only the counts and cooldowns are left behind. */
function summonAt(now: number, userId = 'u1', groupId = 'g1') {
  const decision = claimSummon({ groupId, userId, isRedelivery: false, now });
  if (decision.action === 'call') releaseSummon(groupId);
  return decision;
}

const call = { action: 'call' };
const skipped = (reason: string) => ({ action: 'skip', reason });

beforeEach(resetLimits);

describe('claimSummon', () => {
  it('allows the 30th summon of the day in a group and not the 31st', () => {
    for (let i = 0; i < 29; i++) summonAt(NOON + i * 60_000, `u${i}`);

    expect(summonAt(NOON + 29 * 60_000, 'u29')).toEqual(call);
    expect(summonAt(NOON + 30 * 60_000, 'u30')).toEqual(skipped('daily-cap'));
    expect(summonAt(NOON + 30 * 60_000, 'u30', 'g2')).toEqual(call);
  });

  it('starts counting again at 00:00 UTC', () => {
    for (let i = 0; i < 30; i++) summonAt(NOON + i * 60_000, `u${i}`);
    const midnight = Date.parse('2026-12-26T00:00:00Z');

    expect(summonAt(midnight - 1, 'u30')).toEqual(skipped('daily-cap'));
    expect(summonAt(midnight, 'u30')).toEqual(call);
  });

  it('makes one person wait 60 seconds, across groups', () => {
    summonAt(NOON);

    expect(summonAt(NOON + 59_999, 'u1', 'g2')).toEqual(skipped('cooldown-user'));
    expect(summonAt(NOON + 60_000, 'u1', 'g2')).toEqual(call);
  });

  it('makes a group wait 20 seconds, whoever calls', () => {
    summonAt(NOON);

    expect(summonAt(NOON + 19_999, 'u2')).toEqual(skipped('cooldown-group'));
    expect(summonAt(NOON + 20_000, 'u2')).toEqual(call);
  });

  it('reports the group cooldown when the same person calls twice in a row', () => {
    summonAt(NOON);

    expect(summonAt(NOON + 10_000)).toEqual(skipped('cooldown-group'));
  });

  it('gives up while the group already has a call running, however long it takes', () => {
    expect(claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: NOON })).toEqual(call);

    expect(summonAt(NOON + HOUR, 'u2')).toEqual(skipped('in-flight'));
    expect(summonAt(NOON + HOUR, 'u2', 'g2')).toEqual(call);

    releaseSummon('g1');
    expect(summonAt(NOON + HOUR, 'u3')).toEqual(call);
  });

  it('never answers a redelivery, and does not count it', () => {
    expect(claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: true, now: NOON })).toEqual(skipped('redelivery'));
    expect(summonAt(NOON)).toEqual(call);
  });
});

describe('exhausted quota', () => {
  it('owes the off-duty line once, then stays quiet until 00:00 UTC', () => {
    expect(markQuotaExhausted(NOON)).toBe(true);
    expect(markQuotaExhausted(NOON + HOUR)).toBe(false);

    expect(summonAt(NOON + HOUR)).toEqual({ action: 'off-duty' });
    expect(summonAt(NOON + 2 * HOUR, 'u2', 'g2')).toEqual(skipped('quota-exhausted'));
    expect(summonAt(Date.parse('2026-12-25T23:59:59Z'), 'u3')).toEqual(skipped('quota-exhausted'));
    expect(summonAt(Date.parse('2026-12-26T00:00:00Z'), 'u3')).toEqual(call);
  });
});

describe('recent AI reply IDs', () => {
  it('keeps the latest 50', () => {
    for (let i = 0; i <= 50; i++) rememberAiReplyId(`m${i}`, NOON);

    const ids = recentAiReplyIds(NOON);
    expect(ids.size).toBe(50);
    expect(ids.has('m0')).toBe(false);
    expect(ids.has('m50')).toBe(true);
  });

  it('forgets one after 24 hours', () => {
    rememberAiReplyId('m1', NOON);

    expect(recentAiReplyIds(NOON + 24 * HOUR - 1).has('m1')).toBe(true);
    expect(recentAiReplyIds(NOON + 24 * HOUR).has('m1')).toBe(false);
  });
});
