import { beforeEach, describe, expect, it } from 'vitest';
import type { Entry } from '../conversation-window.js';
import { wantsToInterject } from '../interjection.js';
import {
  backOffInterjection,
  claimInterjection,
  claimSummon,
  markQuotaExhausted,
  recordInterjection,
  releaseSummon,
  resetLimits,
} from '../limits.js';
import { interjectFactor, moodAt } from '../mood.js';

// 20:00 Friday in Taipei.
const FRI_EVENING = Date.parse('2026-12-25T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const chat = (minutesAgo: number, text = '晚上吃什麼', now = FRI_EVENING): Entry => ({
  messageId: `m-${minutesAgo}-${text}`,
  at: now - minutesAgo * MINUTE,
  name: '阿明',
  text,
  isDobby: false,
});

/** Five messages in the last ten minutes, the newest last. */
const lively = (now = FRI_EVENING) => [8, 6, 4, 2, 0].map((m) => chat(m, '晚上吃什麼', now));

const always = () => 0;
const never = () => 0.999;

describe('wantsToInterject', () => {
  it('rolls when the chat is lively and Dobby has been quiet', () => {
    expect(wantsToInterject(lively(), FRI_EVENING, 1, always)).toBe(true);
    expect(wantsToInterject(lively(), FRI_EVENING, 1, never)).toBe(false);
  });

  it('uses 3% times the mood factor', () => {
    expect(wantsToInterject(lively(), FRI_EVENING, 1, () => 0.029)).toBe(true);
    expect(wantsToInterject(lively(), FRI_EVENING, 1, () => 0.03)).toBe(false);
    expect(wantsToInterject(lively(), FRI_EVENING, 0.5, () => 0.016)).toBe(false);
    expect(wantsToInterject(lively(), FRI_EVENING, 1.5, () => 0.044)).toBe(true);
  });

  it('needs five messages from people in the last ten minutes', () => {
    const four = lively().slice(1);
    expect(wantsToInterject(four, FRI_EVENING, 1, always)).toBe(false);
    expect(wantsToInterject([chat(11), ...four], FRI_EVENING, 1, always)).toBe(false);
  });

  it('stays quiet from 23:00 to 08:00 in Taipei', () => {
    const late = Date.parse('2026-12-25T15:00:00Z'); // 23:00
    const early = Date.parse('2026-12-25T23:59:00Z'); // 07:59
    const morning = Date.parse('2026-12-26T00:00:00Z'); // 08:00
    expect(wantsToInterject(lively(late), late, 1, always)).toBe(false);
    expect(wantsToInterject(lively(early), early, 1, always)).toBe(false);
    expect(wantsToInterject(lively(morning), morning, 1, always)).toBe(true);
  });

  it('stays quiet for 30 minutes after Dobby spoke', () => {
    const dobby = (minutesAgo: number): Entry => ({ ...chat(minutesAgo), name: 'Dobby', isDobby: true });
    expect(wantsToInterject([dobby(29), ...lively()], FRI_EVENING, 1, always)).toBe(false);
    expect(wantsToInterject([dobby(30), ...lively()], FRI_EVENING, 1, always)).toBe(true);
  });

  it('stays quiet when the message or the 2 before it touch a sensitive topic', () => {
    const withSad = (index: number) => lively().map((entry, i) => (i === index ? { ...entry, text: '今天心情不好' } : entry));
    expect(wantsToInterject(withSad(4), FRI_EVENING, 1, always)).toBe(false);
    expect(wantsToInterject(withSad(2), FRI_EVENING, 1, always)).toBe(false);
    expect(wantsToInterject(withSad(1), FRI_EVENING, 1, always)).toBe(true);
  });

  it('does not take 「我先走了」 or 「好累」 for bad news', () => {
    const entries = [...lively().slice(0, 3), chat(1, '好累'), chat(0, '我先走了')];
    expect(wantsToInterject(entries, FRI_EVENING, 1, always)).toBe(true);
  });
});

describe('moodAt', () => {
  const MON_NOON = Date.parse('2026-12-28T04:00:00Z');
  const SAT_NOON = Date.parse('2026-12-26T04:00:00Z');

  it('is 厭世 on Monday in Taipei, even when thanked', () => {
    expect(moodAt(MON_NOON, '謝謝 Dobby')).toBe('厭世');
    // 07:00 Monday in Taipei is still Sunday in UTC.
    expect(moodAt(Date.parse('2026-12-27T23:00:00Z'), '')).toBe('厭世');
  });

  it('is 難得開心 on Saturday or when thanked', () => {
    expect(moodAt(SAT_NOON, '')).toBe('難得開心');
    expect(moodAt(FRI_EVENING, 'Dobby 謝啦')).toBe('難得開心');
  });

  it('is 平靜 otherwise', () => {
    expect(moodAt(FRI_EVENING, '晚上吃什麼')).toBe('平靜');
  });

  it('halves the interjection chance when 厭世 and raises it by half when 難得開心', () => {
    expect([interjectFactor('平靜'), interjectFactor('厭世'), interjectFactor('難得開心')]).toEqual([1, 0.5, 1.5]);
  });
});

describe('claimInterjection', () => {
  beforeEach(() => resetLimits());

  const claim = (now: number) => {
    const ok = claimInterjection('g1', false, now);
    if (ok) releaseSummon('g1');
    return ok;
  };

  it('allows 2 a day, at least 2 hours apart', () => {
    expect(claim(FRI_EVENING)).toBe(true);
    recordInterjection('g1', FRI_EVENING);
    expect(claim(FRI_EVENING + 2 * HOUR - 1)).toBe(false);
    expect(claim(FRI_EVENING + 2 * HOUR)).toBe(true);
    recordInterjection('g1', FRI_EVENING + 2 * HOUR);
    // 04:00 Taipei is still the same UTC day, and past the 2-hour gap.
    expect(claim(FRI_EVENING + 4 * HOUR)).toBe(false);
  });

  it('starts counting again at 08:00 in Taipei, when the quota resets', () => {
    const first = Date.parse('2026-12-25T20:00:00Z'); // 04:00 Saturday in Taipei, a UTC day
    recordInterjection('g1', first - 2 * HOUR);
    recordInterjection('g1', first);
    const sameUtcDay = Date.parse('2026-12-25T23:00:00Z');
    expect(claim(sameUtcDay)).toBe(false);
    expect(claim(Date.parse('2026-12-26T00:00:00Z'))).toBe(true);
  });

  it('counts nothing until recordInterjection', () => {
    for (let i = 0; i < 5; i++) expect(claim(FRI_EVENING + i)).toBe(true);
  });

  it('waits 10 minutes after a try that sent nothing', () => {
    backOffInterjection('g1', FRI_EVENING);
    expect(claim(FRI_EVENING + 10 * MINUTE - 1)).toBe(false);
    expect(claim(FRI_EVENING + 10 * MINUTE)).toBe(true);
  });

  it('gives way to a running summon, and holds the slot against one', () => {
    expect(claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: FRI_EVENING })).toEqual({ action: 'call' });
    expect(claimInterjection('g1', false, FRI_EVENING)).toBe(false);
    releaseSummon('g1');

    expect(claimInterjection('g1', false, FRI_EVENING)).toBe(true);
    expect(claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: FRI_EVENING })).toEqual({
      action: 'skip',
      reason: 'in-flight',
    });
  });

  it('never runs on a redelivered event or with the quota used up', () => {
    expect(claimInterjection('g1', true, FRI_EVENING)).toBe(false);
    markQuotaExhausted(FRI_EVENING);
    expect(claim(FRI_EVENING)).toBe(false);
  });
});
