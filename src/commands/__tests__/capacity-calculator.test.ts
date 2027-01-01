import { describe, it, expect } from 'vitest';
import { calculateAddCapacity, calculateRemoveCapacity, calculateTotalSlots, resolveCourts } from '../registration/capacity-calculator.js';
import type { SeasonData } from '../registration/capacity-calculator.js';
import type { Activity } from '../../types/models.js';

const baseEvent: Activity = {
  date: '2024-01-06',
  absentees: [],
  guests: [],
  isPaused: false,
  courts: null,
};

// courts=2, members=3 → total capacity = 2×7 = 14, available = 14 - 3 + 0 - guests = 11 - guests
const season: SeasonData = {
  members: ['p1', 'p2', 'p3'],
  courts: 2,
};

const withGuests = (count: number): Activity => ({
  ...baseEvent,
  guests: Array.from({ length: count }, (_, i) => `Guest${i}`),
});

describe('calculateAddCapacity', () => {
  it('adds what was asked for when there is room', () => {
    expect(calculateAddCapacity(baseEvent, season, 2)).toEqual({ count: 2 });
  });

  it('returns error when paused, even for an admin', () => {
    expect(calculateAddCapacity({ ...baseEvent, isPaused: true }, season, 1, true)).toEqual({ error: '本次活動已暫停，無法報名' });
  });

  it('returns error when no slots available', () => {
    expect(calculateAddCapacity(withGuests(11), season, 1)).toEqual({ error: '名額不足，目前剩餘 0 個名額' });
  });

  it('shows 0 remaining slots, not a negative number, when guests already exceed total capacity', () => {
    // e.g. after a season/court change shrank capacity: availableSlots = 11 - 15 = -4
    expect(calculateAddCapacity(withGuests(15), season, 1)).toEqual({ error: '名額不足，目前剩餘 0 個名額' });
  });

  it('partially fulfills up to remaining capacity instead of rejecting outright (non-admin)', () => {
    // 11 slots total, 9 already taken → 2 remaining, but requesting 5
    expect(calculateAddCapacity(withGuests(9), season, 5)).toEqual({ count: 2, cappedAt: 2 });
  });

  it('admin is not capped even when the request exceeds remaining capacity', () => {
    expect(calculateAddCapacity(withGuests(9), season, 5, true)).toEqual({ count: 5 });
  });
});

describe('calculateRemoveCapacity', () => {
  it('removes what was asked for', () => {
    expect(calculateRemoveCapacity(3, 'Alice', -2)).toEqual({ count: 2 });
  });

  it('removes no more than the target has', () => {
    expect(calculateRemoveCapacity(1, 'Alice', -5)).toEqual({ count: 1 });
  });

  it('returns error when the target has no registration', () => {
    expect(calculateRemoveCapacity(0, 'Nobody', -1)).toEqual({ error: '找不到 Nobody 的報名紀錄' });
  });

  // delta=0 (a "-0"/"+0" command, which the parser's \d+ happily accepts) must not report a
  // no-op as a successful cancellation.
  describe('delta=0', () => {
    it.each([0, -0])('returns an error, not a no-op success, when the target has a registration (%s)', (delta) => {
      expect(calculateRemoveCapacity(1, 'Alice', delta)).toEqual({ error: '取消數量需大於 0' });
    });

    it('says "no registration found" when the target has none', () => {
      expect(calculateRemoveCapacity(0, 'Nobody', 0)).toEqual({ error: '找不到 Nobody 的報名紀錄' });
    });
  });
});

describe('calculateTotalSlots', () => {
  it('computes courts × 7 − season members + absentees', () => {
    // 2 courts × 7 = 14, minus 3 season members, plus 1 absentee = 12
    const event: Activity = { ...baseEvent, absentees: ['p4'] };
    expect(calculateTotalSlots(event, season)).toBe(12);
  });

  it('uses the activity court count over the season default when set', () => {
    // 1 court (activity) × 7 = 7, minus 3 season members, plus 1 absentee = 5
    const event: Activity = { ...baseEvent, absentees: ['p4'], courts: 1 };
    expect(calculateTotalSlots(event, season)).toBe(5);
  });
});

describe('resolveCourts', () => {
  it('prefers the activity court count', () => {
    expect(resolveCourts({ courts: 3 }, { courts: 2 })).toBe(3);
  });

  it('falls back to the season default when the activity court count is unset', () => {
    expect(resolveCourts({ courts: null }, { courts: 2 })).toBe(2);
  });
});

describe('calculateAddCapacity with an activity court override', () => {
  it('caps a non-admin request against the activity court count, not the season default', () => {
    // 1 court (activity) × 7 - 3 members + 0 absentees - 0 guests = 4 available
    // (season default of 2 courts would have allowed 11)
    expect(calculateAddCapacity({ ...baseEvent, courts: 1 }, season, 10)).toEqual({ count: 4, cappedAt: 4 });
  });
});
