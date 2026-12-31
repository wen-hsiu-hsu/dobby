import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getCalendarOccupancy } from '../event-occupancy.js';
import * as calendarRepo from '../calendar-repository.js';
import { logger } from '../../../utils/logger.js';

vi.mock('../calendar-repository.js');
vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const event = { pageId: 'evt-1', date: '2026-05-09', absentees: ['p-absent'], guests: ['Guest 1'], isPaused: false, courts: null };

const season = {
  id: 1,
  name: '2026-Q2',
  members: [1, 2, 3].map((memberId) => ({ memberId, name: `M${memberId}`, lineName: null })),
  courts: 2,
  guestFee: 200,
  location: '',
  weekCounts: 0,
  courtPricePerHour: 450,
  actualFeePerPerson: null,
  refundPerPerson: null,
  balance: null,
  totalPrice: 0,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(calendarRepo.findByDate).mockResolvedValue(event);
});

describe('getCalendarOccupancy', () => {
  it('computes slots from the Notion calendar page and the given season, keeping the page id for the write', async () => {
    const occupancy = await getCalendarOccupancy('2026-05-09', season);

    expect(occupancy).toMatchObject({ totalSlots: 12, remainingSlots: 11 });
    expect(occupancy?.event.pageId).toBe('evt-1');
    expect(occupancy?.season).toBe(season);
  });

  it('returns null and logs at info level when the calendar has no page for the date', async () => {
    vi.mocked(calendarRepo.findByDate).mockResolvedValue(null);

    expect(await getCalendarOccupancy('2026-05-09', season)).toBeNull();

    expect(logger.info).toHaveBeenCalledWith(
      { date: '2026-05-09', hasEvent: false, hasSeason: true },
      'Event occupancy unavailable: no event or season for date',
    );
    // warn 會讓報名「找不到活動」在 /logs 被標成「警告」
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
