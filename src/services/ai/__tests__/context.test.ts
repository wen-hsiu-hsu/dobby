import { beforeEach, describe, expect, it } from 'vitest';
import type { EventOccupancy } from '../../notion/event-occupancy.js';
import { contextLines, groupStatusLine, resetContext, setGroupStatus, setHolidays } from '../context.js';
import type { Holiday } from '../holidays.js';

// 12/27 00:30 in Taipei, still 12/26 in UTC.
const now = Date.parse('2026-12-26T16:30:00Z');
const HOUR = 60 * 60 * 1000;

const holiday = (date: string, name: string, isMakeupWorkday = false): Holiday => ({ date, name, isMakeupWorkday });

const occupancy = (isPaused: boolean) =>
  ({ event: { isPaused, absentees: ['p1', 'p2'] }, remainingSlots: 3 }) as unknown as EventOccupancy;

beforeEach(() => resetContext());

describe('groupStatusLine', () => {
  it('gives the date, the open slots and how many are away', () => {
    expect(groupStatusLine(occupancy(false), '2027-01-02')).toBe('下次打球：1/2（六），零打剩 3 個名額，請假 2 人。');
  });

  it('says only that nobody plays when the court is suspended', () => {
    expect(groupStatusLine(occupancy(true), '2027-01-02')).toBe('這週六場地暫停，不打球。');
  });
});

describe('contextLines', () => {
  it('has nothing to add before the first refresh', () => {
    expect(contextLines(now)).toEqual([]);
  });

  it('keeps a group status for an hour, then leaves it out', () => {
    setGroupStatus('下次打球：…', now);

    expect(contextLines(now + HOUR)).toEqual(['下次打球：…']);
    expect(contextLines(now + HOUR + 1)).toEqual([]);
  });

  it('drops the group status when there is no next session', () => {
    setGroupStatus('下次打球：…', now);
    setGroupStatus(undefined, now);

    expect(contextLines(now)).toEqual([]);
  });

  it('lists the holidays from today through day 30, by the Taipei date', () => {
    setHolidays([
      holiday('2026-12-26', '昨天'),
      holiday('2026-12-27', '今天'),
      holiday('2027-01-01', '中華民國開國紀念日'),
      holiday('2027-01-26', '第三十天'),
      holiday('2027-01-27', '第三十一天'),
    ]);

    expect(contextLines(now)).toEqual(['近期假日：12/27（日）今天、1/1（五）中華民國開國紀念日、1/26（二）第三十天']);
  });

  it('gives a make-up workday its own line, after the holidays', () => {
    setHolidays([holiday('2027-01-01', '元旦'), holiday('2027-01-09', '補行上班', true)]);

    expect(contextLines(now)).toEqual(['近期假日：1/1（五）元旦', '1/9（六）補行上班']);
  });
});
