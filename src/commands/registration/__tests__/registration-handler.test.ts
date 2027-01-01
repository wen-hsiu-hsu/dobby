import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleRegistration } from '../registration-handler.js';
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
import { cardHeroSummary, guestRows } from './card-nav.js';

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

function makeEvent(text: string, mentionees: any[] = [], userId = 'user-alice') {
  return {
    replyToken: 'token',
    message: { text, mention: { mentionees } },
    source: { userId },
  };
}

const eventDate = () => formatDate(getNextSaturday());
const writtenGuests = async (date = eventDate()) => (await readRoster(date)).guests;
/** 序號 1 到 `count` 的零打列。 */
const rowsOf = (who: string, count: number): Array<[string, number]> =>
  Array.from({ length: count }, (_, i) => [who, i + 1]);

type WeekSeed = Partial<ActivitySeed> & { seasonMembers?: string[]; seasonCourts?: number };

/** 活動日那一季（成員預設只有 Alice、2 面場）和當天的活動。 */
async function seedWeek({ seasonMembers = ['Alice'], seasonCourts = 2, ...activity }: WeekSeed = {}): Promise<void> {
  const date = activity.date ?? eventDate();
  await seedSeason({ name: getSeasonNameForDate(date), members: seasonMembers, courts: seasonCourts, guestFee: 200 });
  await seedActivity({ ...activity, date });
}

function reply(): { type: string; text?: string; altText?: string; contents?: any } {
  const [, messages] = vi.mocked(replyMessage).mock.calls[0]!;
  return messages[0] as any;
}

// text/textV2 → .text、flex → .altText——報名結果現在多半是 Flex 卡片，不能再假設是純文字。
function replyText(): string {
  return sharedReplyText(reply() as any);
}

// 卡片 contents 本身（徽章底色／圖示／標題／副標題），見 card-nav.ts。呼叫端須確認
// reply().type === 'flex'，否則 .contents 是 undefined。
function cardSummary() {
  return cardHeroSummary(reply().contents);
}

beforeEach(async () => {
  vi.resetAllMocks();
  // id 照順序：Alice 是 1、Bob 是 2
  await seedMembers(ALICE, { lineUserId: 'user-bob', name: 'Bob' });
});

describe('handleRegistration', () => {
  it('registers a guest for a non-season-member (零打) self sign-up without the 的朋友 suffix', async () => {
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby +1', [], 'user-bob'), 1, false);

    expect(await writtenGuests()).toEqual([['Bob', 1]]);
    expect(replyText()).toContain('報名成功 ✅');
    expect(reply().type).toBe('flex');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.lime);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.checkDark)).toBe(true);
    expect(card.title).toBe('報名成功');
    expect(card.subtitle).toBe('Bob 報名 1 位');
  });

  it('caps a non-admin request that exceeds remaining capacity and reports cappedAt in the headline', async () => {
    // courts(1) * 7 - members(1) + absentees(0) = 6 available slots
    await seedWeek({ seasonCourts: 1 });

    await handleRegistration(makeEvent('@Dobby +10', [], 'user-bob'), 10, false);

    expect(await writtenGuests()).toEqual(rowsOf('Bob', 6));
    const text = replyText();
    expect(text).toContain('報名成功 ✅（名額已達上限，僅報名 6 位，您原本要求 10 位）');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.lime);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.checkDark)).toBe(true);
    expect(card.title).toBe('報名成功');
    expect(card.subtitle).toBe('Bob 報名 6 位（名額已滿，原本要求 10 位）');
  });

  it("caps +N against the activity's 場地數 when set, and shows the same total in the reply", async () => {
    // activity courts(1) * 7 - members(1) + absentees(0) = 6 slots;
    // the season default (2 courts) would have allowed 13 — must not be used for the gate
    await seedWeek({ seasonCourts: 2, courts: 1 });

    await handleRegistration(makeEvent('@Dobby +10', [], 'user-bob'), 10, false);

    expect(await writtenGuests()).toEqual(rowsOf('Bob', 6));
    const text = replyText();
    expect(text).toContain('僅報名 6 位');
    expect(text).toContain('零打名額 6 人');
  });

  it('marks only the newly added guest rows with the「新增」flag, not pre-existing ones', async () => {
    await seedMembers({ name: 'Existing' });
    await seedWeek({ guests: [['Existing']] });
    const event = makeEvent('@Dobby +2 @Bob', [{ type: 'user', userId: 'u-bob', index: 10, length: 4 }]);

    await handleRegistration(event, 2, true);

    expect(await writtenGuests()).toEqual([['Existing', 1], ['Bob', 1], ['Bob', 2]]);
    expect(guestRows(reply().contents)).toEqual([
      { name: 'Existing', isNew: false },
      { name: 'Bob', isNew: true },
      { name: 'Bob (2)', isNew: true },
    ]);
  });

  it('numbers a new guest after the highest one left, even with a gap below it', async () => {
    await seedWeek({ guests: [['Alice', 2]] });

    await handleRegistration(makeEvent('@Dobby +1'), 1, false);

    expect(await writtenGuests()).toEqual([['Alice', 2], ['Alice', 3]]);
    expect(guestRows(reply().contents)).toEqual([
      { name: 'Alice的朋友 (2)', isNew: false },
      { name: 'Alice的朋友 (3)', isNew: true },
    ]);
  });

  it('lets an admin register on behalf of another target even though target.isSelf is false', async () => {
    await seedWeek();
    const event = makeEvent('@Dobby +1 @Bob', [{ type: 'user', userId: 'u-bob', index: 10, length: 4 }]);

    await handleRegistration(event, 1, true);

    expect(replyMessage).not.toHaveBeenCalledWith('token', [{ type: 'text', text: '你不是管理員' }]);
    expect(await writtenGuests()).toEqual([['Bob', 1]]);
    expect(replyText()).toContain('報名成功 ✅');
  });

  it('rejects a non-admin trying to register someone else without writing', async () => {
    await seedWeek();
    const event = makeEvent('@Dobby +1 @Bob', [{ type: 'user', userId: 'u-bob', index: 10, length: 4 }]);

    await handleRegistration(event, 1, false);

    expect(replyText()).toBe('你不是管理員');
    expect(reply().type).toBe('text');
    expect(seasonRepo.findByName).not.toHaveBeenCalled();
    expect(await writtenGuests()).toEqual([]);
  });

  it('replies with the target parse error for a malformed (non-@) target, without writing', async () => {
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby +1 Charlie'), 1, true);

    expect(replyText()).toBe('指令格式錯誤：指定對象需使用 @Name');
    expect(reply().type).toBe('text');
    expect(seasonRepo.findByName).not.toHaveBeenCalled();
    expect(await writtenGuests()).toEqual([]);
  });

  it('replies with the parse error (not "你不是管理員") when a non-admin sends a malformed (non-@) target', async () => {
    // parseError is checked before the admin gate: a syntax mistake is not a permission
    // problem, and a non-admin should see the same "指令格式錯誤" a would-be admin sees,
    // not a misleading permission message.
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby +1 Charlie'), 1, false);

    expect(replyText()).toBe('指令格式錯誤：指定對象需使用 @Name');
    expect(seasonRepo.findByName).not.toHaveBeenCalled();
    expect(await writtenGuests()).toEqual([]);
  });

  it('replies when the actor cannot be resolved to a known account, without writing', async () => {
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby +1', [], 'user-stranger'), 1, false);

    expect(replyText()).toBe('找不到您的帳號，請先向管理員登記');
    expect(reply().type).toBe('text');
    expect(await writtenGuests()).toEqual([]);
  });

  it('names the missing target (not "your account") when an admin registers someone who cannot be resolved', async () => {
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby +1 @Charlie'), 1, true);

    expect(replyText()).toBe('找不到「Charlie」的資料，請確認名稱與人員清單一致');
    expect(await writtenGuests()).toEqual([]);
  });

  it('still replies "account not found" (not the season error) when both lookups come back empty', async () => {
    await handleRegistration(makeEvent('@Dobby +1', [], 'user-stranger'), 1, false);

    expect(replyText()).toBe('找不到您的帳號，請先向管理員登記');
  });

  it('looks up the season without waiting for the target lookup', async () => {
    await seedWeek();
    let finishResolve!: (v: NonNullable<Awaited<ReturnType<typeof resolveTarget>>>) => void;
    vi.mocked(resolveTarget).mockReturnValue(new Promise((r) => { finishResolve = r; }));

    const handling = handleRegistration(makeEvent('@Dobby +1'), 1, false);
    await Promise.resolve();
    expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({ isSelf: true }), 'user-alice');
    expect(seasonRepo.findByName).toHaveBeenCalled();

    finishResolve({ memberId: 1, displayName: 'Alice', resolvedVia: 'self' });
    await handling;
    expect(await writtenGuests()).toEqual([['Alice', 1]]);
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

    await handleRegistration(makeEvent('@Dobby +1'), 1, false);

    expect(replyMessage).toHaveBeenCalledTimes(1);
    expect(replyText()).toBe('系統錯誤，請稍後再試');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'Registration handler error');
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), 'Registration handler outcome');
    expect(await writtenGuests()).toEqual([]);
  });

  it('replies when the event season cannot be found, without writing', async () => {
    await seedActivity({ date: eventDate() });

    await handleRegistration(makeEvent('@Dobby +1'), 1, false);

    expect(replyText()).toBe(`找不到 ${getSeasonNameForDate(eventDate())} 季租資料`);
    expect(await writtenGuests()).toEqual([]);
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

      await handleRegistration(makeEvent('@Dobby +1'), 1, false);

      expect(seasonRepo.findByName).toHaveBeenCalledWith('2026-Q4');
      expect(seasonRepo.findByName).not.toHaveBeenCalledWith('2026-Q3');
      expect(await writtenGuests('2026-10-03')).toEqual([['Alice', 1]]);
    });

    it("registers a last-season member who isn't in the event season as 零打 themself, without 的朋友", async () => {
      await seedSeason({ name: '2026-Q3', members: ['Alice'] });
      await seedWeek({ seasonMembers: ['Bob'] });

      await handleRegistration(makeEvent('@Dobby +1'), 1, false);

      expect(guestRows(reply().contents)).toEqual([{ name: 'Alice', isNew: true }]);
    });

    it('replies with the event season name when that season has not been created yet', async () => {
      await seedSeason({ name: '2026-Q3', members: ['Alice'] });

      await handleRegistration(makeEvent('@Dobby +1'), 1, false);

      expect(replyText()).toBe('找不到 2026-Q4 季租資料');
    });
  });

  it('removes a guest entry on -1 and replies with the cancellation headline', async () => {
    await seedWeek({ guests: [['Alice']] });

    await handleRegistration(makeEvent('@Dobby -1'), -1, false);

    expect(await writtenGuests()).toEqual([]);
    expect(replyText()).toContain('取消報名成功 ✅');
    expect(reply().type).toBe('flex');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.gray);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.minusWhite)).toBe(true);
    expect(card.title).toBe('取消報名成功');
    expect(card.subtitle).toBe('Alice 取消 1 位');
  });

  it('replies with an error and does not write when there is no matching registration to remove', async () => {
    await seedWeek();

    await handleRegistration(makeEvent('@Dobby -1'), -1, false);

    expect(await writtenGuests()).toEqual([]);
    expect(replyText()).toContain('找不到 Alice 的報名紀錄');
    expect(reply().type).toBe('flex');

    const card = cardSummary();
    expect(card.badgeColor).toBe(BADGE_COLORS.orange);
    expect(card.badgeIconUrl.endsWith(FLEX_ICONS.banDark)).toBe(true);
    expect(card.title).toBe('無法取消');
  });

  describe('outcome log', () => {
    function outcomeSummary(): Record<string, unknown> {
      const calls = vi.mocked(logger.info).mock.calls.filter(([, msg]) => msg === 'Registration handler outcome');
      expect(calls).toHaveLength(1);
      return calls[0]![0] as Record<string, unknown>;
    }

    function outcomeDetail(): Record<string, unknown> | undefined {
      return vi.mocked(logger.debug).mock.calls.find(([, msg]) => msg === 'Registration handler outcome detail')?.[0] as
        | Record<string, unknown>
        | undefined;
    }

    it('logs "added" after a successful write, with names/userIds and the new entries only in the debug detail', async () => {
      await seedWeek({ guests: [['Bob']] });

      await handleRegistration(makeEvent('@Dobby +2'), 2, false);

      const date = eventDate();
      expect(outcomeSummary()).toEqual({
        outcome: 'added',
        date,
        seasonName: getSeasonNameForDate(date),
        requestedDelta: 2,
        isAdmin: false,
        isSelfSeasonMember: true,
        resolvedVia: 'self',
        courts: 2,
        totalSlots: 13,
        guestCountBefore: 1,
        guestCountAfter: 3,
        cappedAt: undefined,
        targetDisplayName: 'Alice',
      });
      expect(outcomeDetail()).toEqual({
        actorUserId: 'user-alice',
        targetMemberId: 1,
        addedGuests: ['Alice的朋友', 'Alice的朋友 (2)'],
      });
    });

    it('logs "added" with cappedAt when a non-admin request is trimmed to the remaining slots', async () => {
      // 1 court → 7 - 1 member = 6 slots; 5 taken → 1 left
      await seedWeek({ courts: 1, guests: rowsOf('Bob', 5) });

      await handleRegistration(makeEvent('@Dobby +3'), 3, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'added', requestedDelta: 3, cappedAt: 1, guestCountAfter: 6 });
    });

    it('logs "removed" with the removed entries only in the debug detail', async () => {
      await seedWeek({ guests: [['Alice'], ['Bob']] });

      await handleRegistration(makeEvent('@Dobby -1'), -1, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'removed', requestedDelta: -1, guestCountBefore: 2, guestCountAfter: 1 });
      expect(outcomeDetail()).toMatchObject({ removedGuests: ['Alice的朋友'] });
    });

    it('logs "no-registration" (info, not warn) when there is nothing to remove', async () => {
      await seedWeek();

      await handleRegistration(makeEvent('@Dobby -1'), -1, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'no-registration', requestedDelta: -1, guestCountBefore: 0 });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it.each<[string, number, Array<[string]>]>([
      ['+0', 0, []],
      ['+0', 0, [['Alice']]],
      // parseInt('-0') is -0, which must also count as zero
      ['-0', -0, []],
      ['-0', -0, [['Alice']]],
    ])('logs "zero-delta" for %s with guests %j (it goes down the removal path, not a rejected registration)', async (text, delta, guests) => {
      await seedWeek({ guests });

      await handleRegistration(makeEvent(`@Dobby ${text}`), delta, false);

      expect(await writtenGuests()).toHaveLength(guests.length);
      expect(outcomeSummary()).toMatchObject({ outcome: 'zero-delta' });

      const card = cardSummary();
      expect(card.badgeColor).toBe(BADGE_COLORS.orange);
      expect(card.badgeIconUrl.endsWith(FLEX_ICONS.banDark)).toBe(true);
      expect(card.title).toBe('無法取消');
    });

    it('logs "full" with the capacity numbers when no slot is left', async () => {
      // 8 season members on 1 court: 7 - 8 = -1 slots
      const others = ['M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'];
      await seedMembers(...others.map((name) => ({ name })));
      await seedWeek({ seasonMembers: ['Alice', ...others], courts: 1 });

      await handleRegistration(makeEvent('@Dobby +1'), 1, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'full', courts: 1, totalSlots: -1, guestCountBefore: 0 });

      const card = cardSummary();
      expect(card.badgeColor).toBe(BADGE_COLORS.orange);
      expect(card.badgeIconUrl.endsWith(FLEX_ICONS.banDark)).toBe(true);
      expect(card.title).toBe('名額不足');
      expect(card.subtitle).toBe('名額不足，目前剩餘 0 個名額');
    });

    it('logs "paused" when the event is paused, even for an admin', async () => {
      await seedWeek({ paused: true });

      await handleRegistration(makeEvent('@Dobby +1'), 1, true);

      expect(outcomeSummary()).toMatchObject({ outcome: 'paused', isAdmin: true });

      const card = cardSummary();
      expect(card.badgeColor).toBe(BADGE_COLORS.orange);
      expect(card.badgeIconUrl.endsWith(FLEX_ICONS.banDark)).toBe(true);
      expect(card.title).toBe('本週活動暫停');
      expect(card.subtitle).toBe('本次活動已暫停，無法報名');
    });

    it('logs isSelfSeasonMember false for an account that is not on the roster', async () => {
      await seedMembers({ lineUserId: 'user-line', lineDisplayName: 'alice-line' });
      await seedWeek();

      await handleRegistration(makeEvent('@Dobby +1', [], 'user-line'), 1, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'added', isSelfSeasonMember: false });
    });

    it('logs "parse-error" and "not-admin" before date/season are known', async () => {
      await handleRegistration(makeEvent('@Dobby +1 Bob'), 1, true);
      expect(outcomeSummary()).toEqual({ outcome: 'parse-error', requestedDelta: 1, isAdmin: true });

      vi.mocked(logger.info).mockClear();
      await handleRegistration(makeEvent('@Dobby @Bob +1', [{ type: 'user', userId: 'u-bob', index: 7, length: 4 }]), 1, false);
      expect(outcomeSummary()).toEqual({ outcome: 'not-admin', requestedDelta: 1, isAdmin: false });
    });

    it('logs "target-not-found" with what was asked for, keeping the typed name and userId in the debug detail', async () => {
      vi.mocked(resolveTarget).mockResolvedValue(null);

      await handleRegistration(makeEvent('@Dobby @Bob +1', [{ type: 'user', userId: 'u-bob', index: 7, length: 4 }]), 1, true);

      const summary = outcomeSummary();
      expect(summary).toMatchObject({ outcome: 'target-not-found', targetRequest: 'mention', requestedDelta: 1 });
      expect(summary).not.toHaveProperty('targetName');
      expect(outcomeDetail()).toEqual({ actorUserId: 'user-alice', targetUserId: 'u-bob', targetName: 'Bob' });
    });

    it('logs "season-not-found" with the season it looked for', async () => {
      await handleRegistration(makeEvent('@Dobby +1'), 1, false);

      expect(outcomeSummary()).toMatchObject({ outcome: 'season-not-found', seasonName: getSeasonNameForDate(eventDate()), resolvedVia: 'self' });
    });
  });
});
