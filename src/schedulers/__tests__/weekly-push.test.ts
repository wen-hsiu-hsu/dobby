import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sendWeeklyPush } from '../weekly-push.js';
import * as activityRepo from '../../services/db/activity-repository.js';
import * as seasonRepo from '../../services/db/season-repository.js';
import { pushMessage } from '../../services/line/push-service.js';
import { logger } from '../../utils/logger.js';
import { env } from '../../config/env.js';
import { formatDate, getNextSaturday } from '../../utils/date-utils.js';
import { cardHeroSummary } from '../../commands/registration/__tests__/card-nav.js';
import type { Activity, Season } from '../../types/models.js';

// Fixed so `getNextSaturday()` inside weekly-push.ts always resolves the same way,
// regardless of what day it is when the suite actually runs (see TODO.md 測試技術債
// 2026-09-27: hardcoded date strings previously expired as real time passed).
const FAKE_NOW = new Date('2026-01-14T12:00:00+08:00'); // Wednesday

vi.mock('../../services/db/activity-repository.js');
vi.mock('../../services/db/season-repository.js');
vi.mock('../../services/line/push-service.js');
vi.mock('../../config/env.js', () => ({ env: { DOBBY_GROUP_IDS: ['group-test-1'] } }));
// logger.ts wraps pino in a Proxy with a `get`-only trap that always reads
// straight off the underlying pino instance, ignoring anything a spy would
// set on the exported object — vi.spyOn(logger, 'error') is a silent no-op
// against it. Mock the whole module instead, matching this repo's other
// logger-asserting tests (e.g. log-cleanup.test.ts).
vi.mock('../../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const findByDateMock = vi.mocked(activityRepo.findByDate);
const findByNameMock = vi.mocked(seasonRepo.findByName);
const pushMessageMock = vi.mocked(pushMessage);
const loggerErrorMock = vi.mocked(logger.error);
const loggerInfoMock = vi.mocked(logger.info);

const seasonMembers = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ memberId: i + 1, name: `M${i + 1}`, lineName: null }));

function makeActivity(overrides: Partial<Activity> = {}): Activity {
  return { date: '2026-09-20', absentees: [], guests: [], isPaused: false, courts: null, ...overrides };
}

function makeSeason(overrides: Partial<Season> = {}): Season {
  return {
    id: 1,
    name: '2026-Q3',
    members: [],
    courts: 2,
    guestFee: 170,
    location: '某體育館',
    weekCounts: 12,
    courtPricePerHour: 450,
    actualFeePerPerson: null,
    refundPerPerson: null,
    balance: null,
    totalPrice: 12000,
    ...overrides,
  };
}

// 推播訊息現在是 Flex 卡片（見 weekly-status-message.ts 的 buildWeeklyStatusReply），
// 沒有 .text 欄位——用 altText 當精簡文字版斷言內容，跟報名／請假卡片的既有測試
// 慣例（test-utils/reply-text.ts 的 replyText()）一致。
function pushedAltText(): string {
  const [, messages] = pushMessageMock.mock.calls[0]!;
  return (messages[0] as { altText: string }).altText;
}

function pushedBubble(): any {
  const [, messages] = pushMessageMock.mock.calls[0]!;
  return (messages[0] as { contents: unknown }).contents;
}

describe('sendWeeklyPush', () => {
  let nextSaturday: string;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FAKE_NOW);
    nextSaturday = formatDate(getNextSaturday());

    vi.resetAllMocks();
    env.DOBBY_GROUP_IDS = ['group-test-1'];
    findByDateMock.mockResolvedValue(makeActivity());
    findByNameMock.mockResolvedValue(makeSeason());
    pushMessageMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes the weekly message to the single configured group when data loads normally', async () => {
    await sendWeeklyPush();

    expect(pushMessageMock).toHaveBeenCalledTimes(1);
    const [to] = pushMessageMock.mock.calls[0]!;
    expect(to).toBe('group-test-1');
  });

  it('does not push and logs an error when DOBBY_GROUP_IDS is unset', async () => {
    env.DOBBY_GROUP_IDS = [];

    await sendWeeklyPush();

    expect(pushMessageMock).not.toHaveBeenCalled();
    expect(loggerErrorMock).toHaveBeenCalledWith('Weekly push aborted: DOBBY_GROUP_IDS is not set');
  });

  it('aborts and logs an error when there is no calendar event or season for the date', async () => {
    findByDateMock.mockResolvedValue(null);

    await sendWeeklyPush();

    expect(pushMessageMock).not.toHaveBeenCalled();
    expect(loggerErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ nextSaturday: expect.any(String) }),
      'Weekly push aborted: no calendar/season data for date'
    );
  });

  it('still pushes「下週停打」for a paused week whose season has not been created yet', async () => {
    findByDateMock.mockResolvedValue(makeActivity({ isPaused: true }));
    findByNameMock.mockResolvedValue(null);

    await sendWeeklyPush();

    expect(pushMessageMock).toHaveBeenCalledWith('group-test-1', [{ type: 'text', text: '下週停打' }]);
    expect(loggerErrorMock).not.toHaveBeenCalled();
  });

  it('pushes a flex status card, not a plain-text message', async () => {
    await sendWeeklyPush();

    const [, messages] = pushMessageMock.mock.calls[0]!;
    expect(messages[0]!.type).toBe('flex');
    const summary = cardHeroSummary(pushedBubble());
    expect(summary.title).toBe('本週打球');
  });

  it('builds a numbered guest list with filled and empty slots, and reports courts/fee/attendance', async () => {
    findByDateMock.mockResolvedValue(
      makeActivity({ date: nextSaturday, guests: ['小明', '小華'] })
    );
    // courts=1 -> totalSlots = 1*7 - members.length(3) + absentees.length(0) = 4
    findByNameMock.mockResolvedValue(makeSeason({ courts: 1, guestFee: 200, members: seasonMembers(3) }));

    await sendWeeklyPush();

    const bubble = pushedBubble();
    const summary = cardHeroSummary(bubble);
    // 活動沒填場地數，resolveCourts 用季預設(1)，跟季預設本身相同 -> 沒有「本週調整」
    expect(summary.subtitle).toBe('不能到請喊聲');

    const guestSection = bubble.body.contents[0].contents;
    expect(guestSection.map((row: any) => row.contents?.[1]?.text)).toEqual(
      expect.arrayContaining(['小明', '小華'])
    );

    const altText = pushedAltText();
    expect(altText).toContain(nextSaturday);
    expect(altText).toContain('零打名額 4 人 | $200/人');
    expect(altText).toContain('1. 小明');
    expect(altText).toContain('2. 小華');
    expect(altText).toContain('場地：1 面');
    expect(altText).not.toContain('本週調整');
    expect(altText).toContain('總人數：共 5 人'); // presentSeasonMembers(3) + guests(2)
    expect(altText).toContain('請假：無');
  });

  it('joins the absentee names with 、 when there are absentees', async () => {
    findByDateMock.mockResolvedValue(makeActivity({ absentees: ['小美', '小強'] }));

    await sendWeeklyPush();

    const bubble = pushedBubble();
    const leaveSection = bubble.body.contents[2];
    expect(leaveSection.contents[1].text).toBe('小美、小強');
    expect(pushedAltText()).toContain('請假：小美、小強');
  });

  it('shows 無 for absentees when there are none', async () => {
    findByDateMock.mockResolvedValue(makeActivity({ absentees: [] }));

    await sendWeeklyPush();

    const bubble = pushedBubble();
    const leaveSection = bubble.body.contents[2];
    expect(leaveSection.contents[1].text).toBe('無');
    expect(pushedAltText()).toContain('請假：無');
  });

  it('pushes to every configured group when there are multiple targets and all succeed', async () => {
    env.DOBBY_GROUP_IDS = ['group-1', 'group-2', 'group-3'];

    await sendWeeklyPush();

    expect(pushMessageMock).toHaveBeenCalledTimes(3);
    const calledTo = pushMessageMock.mock.calls.map((call) => call[0]);
    expect(calledTo).toEqual(['group-1', 'group-2', 'group-3']);
    expect(loggerInfoMock).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: 3, failed: 0, total: 3 }),
      expect.any(String)
    );
  });

  it('keeps pushing to the remaining groups when one group fails', async () => {
    env.DOBBY_GROUP_IDS = ['group-1', 'group-2', 'group-3'];
    pushMessageMock.mockImplementation(async (to) => {
      if (to === 'group-2') throw new Error('LINE API error');
    });

    await sendWeeklyPush();

    expect(pushMessageMock).toHaveBeenCalledTimes(3);
    const calledTo = pushMessageMock.mock.calls.map((call) => call[0]);
    expect(calledTo).toEqual(['group-1', 'group-2', 'group-3']);
    expect(loggerErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 'group-2' }),
      expect.any(String)
    );
    expect(loggerInfoMock).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: 2, failed: 1, total: 3 }),
      expect.any(String)
    );
  });

  it('logs a per-group error for every target and does not throw when all groups fail', async () => {
    env.DOBBY_GROUP_IDS = ['group-1', 'group-2'];
    pushMessageMock.mockRejectedValue(new Error('LINE API error'));

    await expect(sendWeeklyPush()).resolves.not.toThrow();

    expect(pushMessageMock).toHaveBeenCalledTimes(2);
    expect(loggerErrorMock).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'group-1' }), expect.any(String));
    expect(loggerErrorMock).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'group-2' }), expect.any(String));
    expect(loggerInfoMock).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: 0, failed: 2, total: 2 }),
      expect.any(String)
    );
  });
});
