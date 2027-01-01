import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleLeave } from '../leave-handler.js';
import * as seasonRepo from '../../../services/db/season-repository.js';
import { resolveTarget } from '../target-resolver.js';
import { replyMessage } from '../../../services/line/reply-service.js';
import { logger } from '../../../utils/logger.js';
import { getSeasonNameForDate, formatDate, getNextSaturday } from '../../../utils/date-utils.js';
import { replyText as sharedReplyText } from '../../../test-utils/index.js';
import {
  ALICE,
  readRoster,
  seedActivity,
  seedMembers,
  seedSeason,
  useTestDatabase,
  type ActivitySeed,
} from '../../../test-utils/database.js';
import { FLEX_ICONS } from '../../../config/flex-assets.js';
import { BADGE_COLORS } from '../flex-status-card.js';
import { cardHeroSummary } from './card-nav.js';

// 真的實作，包一層讓單一測試能讓查詢失敗或卡住
vi.mock('../../../services/db/season-repository.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/db/season-repository.js')>();
  return { ...actual, findByName: vi.fn(actual.findByName) };
});
vi.mock('../target-resolver.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../target-resolver.js')>();
  return { ...actual, resolveTarget: vi.fn(actual.resolveTarget) };
});
vi.mock('../../../services/line/reply-service.js');
vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

const event = {
  replyToken: 'token',
  message: { text: '@Dobby 假' },
  source: { userId: 'user-alice' },
};

const eventDate = () => formatDate(getNextSaturday());
const writtenAbsentees = async (date = eventDate()) => (await readRoster(date)).absentees;

type WeekSeed = Partial<ActivitySeed> & { seasonMembers?: string[] };

/** 活動日那一季（成員預設只有 Alice、2 面場）和當天的活動。 */
async function seedWeek({ seasonMembers = ['Alice'], ...activity }: WeekSeed = {}): Promise<void> {
  const date = activity.date ?? eventDate();
  await seedSeason({ name: getSeasonNameForDate(date), members: seasonMembers, courts: 2, guestFee: 200 });
  await seedActivity({ ...activity, date });
}

beforeEach(async () => {
  vi.resetAllMocks();
  // id 照順序：Alice 是 1、Bob 是 2
  await seedMembers(ALICE, { lineUserId: 'user-bob', name: 'Bob' });
});

// text/textV2 → .text、flex → .altText——請假結果現在多半是 Flex 卡片，不能再假設是純文字。
function reply(): { type: string; text?: string; altText?: string; contents?: any } {
  const [, messages] = vi.mocked(replyMessage).mock.calls[0]!;
  return messages[0] as any;
}

function replyText(): string {
  return sharedReplyText(reply() as any);
}

// 卡片 contents 本身（徽章底色／圖示／標題／副標題），見 card-nav.ts。呼叫端須確認
// reply().type === 'flex'，否則 .contents 是 undefined。
function cardSummary() {
  return cardHeroSummary(reply().contents);
}

describe('handleLeave', () => {
  it("looks up the event date's season by name, not just the first season record", async () => {
    await seedSeason({ name: '2020-Q1' });
    await seedWeek();

    await handleLeave(event, false, false);

    expect(seasonRepo.findByName).toHaveBeenCalledWith(getSeasonNameForDate(eventDate()));
    expect(await writtenAbsentees()).toEqual(['Alice']);
  });

  describe('in the last days of a quarter, when next Saturday is already in the next season', () => {
    beforeEach(() => {
      // 2026-09-27 (Sun) 13:00 Asia/Taipei → next Saturday is 2026-10-03 (Q4)
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-27T05:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("looks up the event date's season (Q4), not today's (Q3)", async () => {
      await seedWeek();

      await handleLeave(event, false, false);

      expect(seasonRepo.findByName).toHaveBeenCalledWith('2026-Q4');
      expect(seasonRepo.findByName).not.toHaveBeenCalledWith('2026-Q3');
      expect(await writtenAbsentees('2026-10-03')).toEqual(['Alice']);
    });

    it("rejects leave from a last-season member who isn't in the event season", async () => {
      await seedSeason({ name: '2026-Q3', members: ['Alice'] });
      await seedWeek({ seasonMembers: ['Bob'] });

      await handleLeave(event, false, false);

      expect(replyText()).toBe('請假/銷假功能僅限季租成員使用');
      expect(await writtenAbsentees('2026-10-03')).toEqual([]);
    });

    it('replies with the event season name (not "僅限季租成員") when that season has not been created yet', async () => {
      await seedSeason({ name: '2026-Q3', members: ['Alice'] });
      await seedActivity({ date: '2026-10-03' });

      await handleLeave(event, false, false);

      expect(replyText()).toBe('找不到 2026-Q4 季租資料');
      expect(await writtenAbsentees('2026-10-03')).toEqual([]);
    });
  });

  it('names the missing target (not "your data") when an admin files leave for someone who cannot be resolved', async () => {
    await handleLeave({ ...event, message: { text: '@Dobby 假 @Charlie' } }, false, true);

    expect(replyText()).toBe('找不到「Charlie」的資料，請確認名稱與人員清單一致');
  });

  it('still replies "not found" (not the season error) when both lookups come back empty', async () => {
    vi.mocked(resolveTarget).mockResolvedValue(null);
    vi.mocked(seasonRepo.findByName).mockResolvedValue(null);

    await handleLeave(event, false, false);

    expect(replyText()).toBe('找不到您的資料');
  });

  it('looks up the season without waiting for the target lookup', async () => {
    await seedWeek();
    let finishResolve!: (v: NonNullable<Awaited<ReturnType<typeof resolveTarget>>>) => void;
    vi.mocked(resolveTarget).mockReturnValue(new Promise((r) => { finishResolve = r; }));

    const handling = handleLeave(event, false, false);
    await Promise.resolve();
    expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({ isSelf: true }), 'user-alice');
    expect(seasonRepo.findByName).toHaveBeenCalled();

    finishResolve({ memberId: 1, displayName: 'Alice', resolvedVia: 'self' });
    await handling;
    expect(await writtenAbsentees()).toEqual(['Alice']);
  });

  // 寫入前的查詢 throw 時 writeActivity 還沒接手，handler 要自己回覆，否則例外一路丟到 event-router 只記 log。
  it.each([
    ['the target lookup', () => vi.mocked(resolveTarget).mockRejectedValue(new Error('db down'))],
    ['the season lookup', () => vi.mocked(seasonRepo.findByName).mockRejectedValue(new Error('db down'))],
    [
      'the season lookup (with the target not found)',
      () => {
        vi.mocked(resolveTarget).mockResolvedValue(null);
        vi.mocked(seasonRepo.findByName).mockRejectedValue(new Error('db down'));
      },
    ],
  ])('replies "系統錯誤" without writing when %s throws', async (_label, arrange) => {
    await seedWeek();
    arrange();

    await handleLeave(event, false, false);

    expect(replyMessage).toHaveBeenCalledTimes(1);
    expect(replyText()).toBe('系統錯誤，請稍後再試');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'Leave handler error');
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), 'Leave handler outcome');
    expect(await writtenAbsentees()).toEqual([]);
  });

  it('records leave for a season member who has no roster name', async () => {
    await seedMembers({ lineUserId: 'user-line', lineDisplayName: 'alice-line' });
    await seedWeek({ seasonMembers: ['alice-line'] });

    await handleLeave({ ...event, source: { userId: 'user-line' } }, false, false);

    expect(replyText()).toContain('請假成功 ✅');
    expect(await writtenAbsentees()).toEqual(['alice-line']);
  });

  it('replies with the full weekly status (not a bare one-liner) after leave is recorded', async () => {
    await seedWeek();

    await handleLeave(event, false, false);

    const text = replyText();

    expect(text).toContain('請假成功 ✅');
    expect(text).toContain('剩餘名額：');
    expect(text).toContain('請假：Alice');
    // courts(2) * 7 - members(1) + absentees(1, after leave) = 14
    expect(text).toContain('零打名額 14 人');
    expect(text).toContain('總人數：共');
    expect(reply().type).toBe('flex');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.blue);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.calendarXDark)).toBe(true);
    expect(card.title).toBe('請假成功');
    expect(card.subtitle).toBe('Alice 本週請假，零打名額 +1');
  });

  it('replies with full status (not a bare one-liner) when cancelling leave', async () => {
    await seedWeek({ absentees: ['Alice'] });

    await handleLeave(event, true, false);

    expect(await writtenAbsentees()).toEqual([]);
    const text = replyText();

    expect(text).toContain('銷假成功 ✅');
    expect(text).toContain('請假：無');
    // courts(2) * 7 - members(1) + absentees(0, after cancel) = 13
    expect(text).toContain('零打名額 13 人');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.lime);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.calendarCheckDark)).toBe(true);
    expect(card.title).toBe('銷假成功');
    expect(card.subtitle).toBe('Alice 已銷假，零打名額 −1');
  });

  it("recomputes slots after cancelling leave with the activity's 場地數, not the season default", async () => {
    await seedWeek({ absentees: ['Alice'], courts: 1 });

    await handleLeave(event, true, false);

    const text = replyText();
    expect(text).toContain('銷假成功 ✅');
    // activity courts(1) * 7 - members(1) + absentees(0, after cancel) = 6 (season default would give 13)
    expect(text).toContain('零打名額 6 人');
  });

  it('replies with full status + reason when already on leave (no write)', async () => {
    await seedWeek({ absentees: ['Alice'] });

    await handleLeave(event, false, false);

    expect(await writtenAbsentees()).toEqual(['Alice']);
    const text = replyText();

    expect(text).toContain('Alice 已請假，無需重複操作');
    expect(text).toContain('剩餘名額：');
    expect(reply().type).toBe('flex');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.gray);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.infoWhite)).toBe(true);
    expect(card.title).toBe('已經請過假');
    expect(card.subtitle).toBe('Alice 已請假，無需重複操作');
  });

  it('replies with full status + reason when cancelling leave without having leave recorded (no write)', async () => {
    await seedWeek();

    await handleLeave(event, true, false);

    expect(await writtenAbsentees()).toEqual([]);
    const text = replyText();

    expect(text).toContain('Alice 目前未請假');
    expect(text).toContain('剩餘名額：');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.gray);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.infoWhite)).toBe(true);
    expect(card.title).toBe('目前未請假');
    expect(card.subtitle).toBe('Alice 目前未請假');
  });

  it('replies with the parse error (not "你不是管理員") when a non-admin sends a malformed (non-@) target', async () => {
    // parseError is checked before the admin gate: a syntax mistake is not a permission
    // problem. leave-handler previously skipped this check entirely (registration-handler
    // had it, but only after the admin gate) — both must now report the same
    // "指令格式錯誤" to a non-admin instead of the misleading "你不是管理員".
    await seedWeek();
    const malformedEvent = {
      replyToken: 'token',
      message: { text: '@Dobby 假 Charlie' },
      source: { userId: 'user-alice' },
    };

    await handleLeave(malformedEvent, false, false);

    const text = replyText();
    expect(text).toBe('指令格式錯誤：指定對象需使用 @Name');
    expect(reply().type).toBe('text');
    expect(seasonRepo.findByName).not.toHaveBeenCalled();
    expect(await writtenAbsentees()).toEqual([]);
  });

  it('rejects a non-admin trying to operate leave for someone else via a valid @Name mention', async () => {
    // Sanity check that the parseError-before-admin-gate reorder didn't break the
    // existing admin gate for a syntactically valid @mention.
    await seedWeek();
    const mentionEvent = {
      replyToken: 'token',
      message: {
        text: '@Dobby 假 @Bob',
        mention: { mentionees: [{ type: 'user', userId: 'u-bob', index: 0, length: 4 }] },
      },
      source: { userId: 'user-alice' },
    };

    await handleLeave(mentionEvent, false, false);

    const text = replyText();
    expect(text).toBe('你不是管理員');
    expect(seasonRepo.findByName).not.toHaveBeenCalled();
    expect(await writtenAbsentees()).toEqual([]);
  });

  describe('outcome log', () => {
    function outcomeSummary(): Record<string, unknown> {
      const calls = vi.mocked(logger.info).mock.calls.filter(([, msg]) => msg === 'Leave handler outcome');
      expect(calls).toHaveLength(1);
      return calls[0]![0] as Record<string, unknown>;
    }

    const withAbsentees = () => seedWeek({ absentees: ['Alice'], guests: [['Bob']] });

    it('logs "leave-recorded" with slot numbers before/after, with actorUserId only in the debug detail', async () => {
      await seedWeek();

      await handleLeave(event, false, false);

      const date = formatDate(getNextSaturday());
      expect(outcomeSummary()).toEqual({
        outcome: 'leave-recorded',
        date,
        seasonName: getSeasonNameForDate(date),
        isCancel: false,
        isAdmin: false,
        resolvedVia: 'self',
        courts: 2,
        guestCount: 0,
        totalSlotsBefore: 13,
        absenteeCountBefore: 0,
        totalSlotsAfter: 14,
        absenteeCountAfter: 1,
        presentSeasonMembersAfter: 0,
        targetDisplayName: 'Alice',
      });
      expect(logger.debug).toHaveBeenCalledWith(
        { actorUserId: 'user-alice', targetMemberId: 1 },
        'Leave handler outcome detail',
      );
    });

    it('logs "leave-cancelled" after a successful cancel-leave write', async () => {
      await withAbsentees();

      await handleLeave(event, true, false);

      expect(outcomeSummary()).toMatchObject({
        outcome: 'leave-cancelled',
        isCancel: true,
        totalSlotsBefore: 14,
        totalSlotsAfter: 13,
        absenteeCountBefore: 1,
        absenteeCountAfter: 0,
        guestCount: 1,
      });
    });

    it('logs "already-absent" (info, not warn) without writing', async () => {
      await withAbsentees();

      await handleLeave(event, false, false);

      const summary = outcomeSummary();
      expect(summary).toMatchObject({ outcome: 'already-absent', absenteeCountBefore: 1, totalSlotsBefore: 14 });
      expect(summary).not.toHaveProperty('totalSlotsAfter');
      expect(summary).not.toHaveProperty('targetDisplayName');
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('logs "not-absent" when cancelling leave that was never recorded', async () => {
      await seedWeek();

      await handleLeave(event, true, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'not-absent', isCancel: true, absenteeCountBefore: 0 });
    });

    it('logs "not-season-member" before touching the activity', async () => {
      await seedWeek();
      vi.mocked(resolveTarget).mockResolvedValue({ memberId: 2, displayName: 'Bob', resolvedVia: 'mention' });

      await handleLeave(event, false, true);

      expect(await writtenAbsentees()).toEqual([]);
      expect(outcomeSummary()).toMatchObject({ outcome: 'not-season-member', resolvedVia: 'mention', isAdmin: true });
    });

    it('logs "season-not-found" and "target-not-found"', async () => {
      vi.mocked(seasonRepo.findByName).mockResolvedValue(null);
      await handleLeave(event, false, false);
      expect(outcomeSummary()).toMatchObject({ outcome: 'season-not-found', resolvedVia: 'self' });

      vi.mocked(logger.info).mockClear();
      vi.mocked(resolveTarget).mockResolvedValue(null);
      await handleLeave(event, false, false);
      expect(outcomeSummary()).toMatchObject({ outcome: 'target-not-found', targetRequest: 'self' });
    });

    it('logs "parse-error" and "not-admin" before date/season are known', async () => {
      await handleLeave({ ...event, message: { text: '@Dobby 假 Charlie' } }, false, true);
      expect(outcomeSummary()).toEqual({ outcome: 'parse-error', isCancel: false, isAdmin: true });

      vi.mocked(logger.info).mockClear();
      await handleLeave(
        { ...event, message: { text: '@Dobby 假 @Bob', mention: { mentionees: [{ type: 'user', userId: 'u-bob', index: 10, length: 4 }] } } },
        false,
        false,
      );
      expect(outcomeSummary()).toEqual({ outcome: 'not-admin', isCancel: false, isAdmin: false });
    });
  });
});
