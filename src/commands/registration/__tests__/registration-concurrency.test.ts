import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleRegistration } from '../registration-handler.js';
import { replyMessage } from '../../../services/line/reply-service.js';
import { changeByDate } from '../../../services/db/activity-repository.js';
import { query } from '../../../services/db/pool.js';
import { formatDate, getNextSaturday, getSeasonNameForDate } from '../../../utils/date-utils.js';
import { replyText } from '../../../test-utils/index.js';
import {
  ALICE,
  holdActivityLock,
  readRoster,
  seedActivity,
  seedMembers,
  seedSeason,
  useTestDatabase,
} from '../../../test-utils/database.js';

// 同一天的寫入靠活動的列鎖排隊（ADR 0028）。這裡直接叫 handler，沒有 entry gate 的號碼牌，
// 所以請求真的同時打到資料庫。
vi.mock('../../../services/line/reply-service.js');
vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

const date = formatDate(getNextSaturday());

function makeEvent(userId: string, text = '@Dobby +1') {
  return { replyToken: `token-${userId}`, message: { text, mention: { mentionees: [] } }, source: { userId } };
}

/** 沒有季租成員的一面場：剛好 7 個零打名額。 */
async function seedSevenSlots(): Promise<void> {
  await seedSeason({ name: getSeasonNameForDate(date), courts: 1 });
}

beforeEach(async () => {
  vi.clearAllMocks();
  await seedMembers(ALICE);
});

describe('concurrent registrations', () => {
  it('never oversells: 30 people at once for 7 slots leaves exactly 7, twenty times over', async () => {
    const players = Array.from({ length: 30 }, (_, i) => `user-${i}`);
    await seedMembers(...players.map((lineUserId) => ({ lineUserId, name: lineUserId })));
    await seedSevenSlots();
    await seedActivity({ date });

    for (let round = 0; round < 20; round++) {
      await query('DELETE FROM guests');
      vi.mocked(replyMessage).mockClear();

      await Promise.all(players.map((userId) => handleRegistration(makeEvent(userId), 1, false)));

      expect((await readRoster(date)).guests).toHaveLength(7);
      // 整包比對：失敗時看得到其他人收到什麼
      const tally: Record<string, number> = {};
      for (const [, messages] of vi.mocked(replyMessage).mock.calls) {
        const kind = replyText(messages[0]!).slice(0, 4);
        tally[kind] = (tally[kind] ?? 0) + 1;
      }
      expect(tally).toEqual({ 報名成功: 7, 名額不足: 23 });
    }
  }, 60_000);

  it('numbers one member’s rapid +1s 1 to 5, without a duplicate', async () => {
    await seedSevenSlots();
    await seedActivity({ date });

    await Promise.all(Array.from({ length: 5 }, () => handleRegistration(makeEvent('user-alice'), 1, false)));

    expect((await readRoster(date)).guests).toEqual([1, 2, 3, 4, 5].map((seq) => ['Alice', seq]));
  });

  it('cancels the highest numbers first, whatever order the rows were added in', async () => {
    await seedMembers({ name: 'Bob' });
    await seedSevenSlots();
    await seedActivity({ date, guests: [['Alice', 3], ['Bob'], ['Alice', 1], ['Alice', 2]] });

    await handleRegistration(makeEvent('user-alice', '@Dobby -2'), -2, false);

    expect((await readRoster(date)).guests).toEqual([['Bob', 1], ['Alice', 1]]);
  });

  it('does not block a write for another date behind one that is waiting', async () => {
    await seedActivity({ date: '2026-05-09' });
    await seedActivity({ date: '2026-05-16' });
    const release = await holdActivityLock('2026-05-09');
    const add = (day: string) =>
      changeByDate(
        { date: day, memberId: 1, deadline: Date.now() + 5_000, onLocked: () => {} },
        () => ({ change: { type: 'addGuests' as const, count: 1 } }),
      );

    let firstDone = false;
    const first = add('2026-05-09').then(() => {
      firstDone = true;
    });
    await add('2026-05-16');

    expect(firstDone).toBe(false);
    expect((await readRoster('2026-05-16')).guests).toEqual([['Alice', 1]]);

    await release();
    await first;
    expect((await readRoster('2026-05-09')).guests).toEqual([['Alice', 1]]);
  });
});
