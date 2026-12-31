import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEventOccupancy } from '../event-occupancy.js';
import * as activityRepo from '../db/activity-repository.js';
import * as seasonRepo from '../db/season-repository.js';
import { logger } from '../../utils/logger.js';

vi.mock('../db/activity-repository.js');
vi.mock('../db/season-repository.js');
vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const event = {
  date: '2026-05-09',
  isPaused: false,
  courts: null,
  guests: ['Guest 1'],
  absentees: ['Absent'],
};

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
  vi.mocked(activityRepo.findByDate).mockResolvedValue(event);
  vi.mocked(seasonRepo.findByName).mockResolvedValue(season);
});

describe('getEventOccupancy', () => {
  it("looks up the event date's season by name", async () => {
    await getEventOccupancy('2026-05-09');

    expect(seasonRepo.findByName).toHaveBeenCalledWith('2026-Q2');
  });

  it("uses the event date's season, not today's, when the date is already in the next quarter", async () => {
    // 季末最後一週查下週六（已跨到下一季），不能拿今天所在的季度去算名額
    await getEventOccupancy('2026-10-03');

    expect(seasonRepo.findByName).toHaveBeenCalledWith('2026-Q4');
  });

  it('computes slots and attendance from event + season', async () => {
    const occupancy = await getEventOccupancy('2026-05-09');

    // totalSlots = courts*7 - members + absentees = 2*7 - 3 + 1 = 12
    expect(occupancy?.totalSlots).toBe(12);
    // remainingSlots = totalSlots - guests.length = 12 - 1 = 11
    expect(occupancy?.remainingSlots).toBe(11);
    // presentSeasonMembers = members - absentees = 3 - 1 = 2
    expect(occupancy?.presentSeasonMembers).toBe(2);
    // totalPeople = presentSeasonMembers + guests.length = 2 + 1 = 3
    expect(occupancy?.totalPeople).toBe(3);
  });

  it('returns null when the event does not exist', async () => {
    vi.mocked(activityRepo.findByDate).mockResolvedValue(null);

    expect(await getEventOccupancy('2026-05-09')).toBeNull();
  });

  it('logs which lookup came back empty at info level, so callers that only see null can be told apart', async () => {
    vi.mocked(seasonRepo.findByName).mockResolvedValue(null);

    expect(await getEventOccupancy('2026-05-09')).toBeNull();

    expect(logger.info).toHaveBeenCalledWith(
      { date: '2026-05-09', hasEvent: true, hasSeason: false },
      'Event occupancy unavailable: no event or season for date',
    );
    // warn 會讓 next 事件在 /logs 被標成「警告」
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('does not log the unavailable line when both event and season exist', async () => {
    await getEventOccupancy('2026-05-09');

    expect(logger.info).not.toHaveBeenCalled();
  });

  it("uses the activity's court count over the season default for slots, but not attendance", async () => {
    vi.mocked(activityRepo.findByDate).mockResolvedValue({ ...event, courts: 3 });

    const occupancy = await getEventOccupancy('2026-05-09');

    expect(occupancy?.courts).toBe(3);
    // totalSlots = 3*7 - 3 + 1 = 19
    expect(occupancy?.totalSlots).toBe(19);
    expect(occupancy?.presentSeasonMembers).toBe(2);
    // season record itself is left untouched — the default stays visible to callers
    expect(occupancy?.season.courts).toBe(2);
  });
});
