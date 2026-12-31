import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import pg from 'pg';
import { createTestBot } from '../../test-utils/index.js';
import * as memberRepo from '../../services/db/member-repository.js';
import { formatDate, getNextSaturday, getSeasonNameForDate } from '../../utils/date-utils.js';
import {
  ALICE,
  holdActivityLock,
  readRoster,
  seedActivity,
  seedMembers,
  seedSeason,
  useTestDatabase,
} from '../../test-utils/database.js';

// Drives handleMessage end to end with the real entry gate and a real database, to check the
// first-come-first-served guarantee from ADR 0018: the order messages arrive in, not the order
// their pre-lock lookups or database connections finish, decides who writes first.
vi.mock('../../config/line.js');
// 真的實作，包一層讓單一測試能讓某個人的成員查詢變慢
vi.mock('../../services/db/member-repository.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/db/member-repository.js')>();
  return { ...actual, findByLineUserId: vi.fn(actual.findByLineUserId) };
});

useTestDatabase();

const date = formatDate(getNextSaturday());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `userId` 的成員查詢等到回傳的函式被呼叫才繼續。 */
async function stallLookupOf(userId: string): Promise<() => void> {
  const { findByLineUserId } = await vi.importActual<typeof memberRepo>('../../services/db/member-repository.js');
  let resume!: () => void;
  const resumed = new Promise<void>((resolve) => {
    resume = resolve;
  });
  vi.mocked(memberRepo.findByLineUserId).mockImplementation(async (id) => {
    if (id === userId) await resumed;
    return findByLineUserId(id);
  });
  return resume;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await seedMembers(ALICE, { lineUserId: 'user-bob', name: 'Bob' }, { lineUserId: 'user-carol', name: 'Carol' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// 1:1 chats, so handleMessage skips trackUser and only the member lookup stands before routing.
describe('message ordering (real entry gate + real database)', () => {
  it('writes the earlier +1 first even when its member lookup finishes after a later +1', async () => {
    await seedSeason({ name: getSeasonNameForDate(date), members: ['Alice', 'Bob'], courts: 3 });
    await seedActivity({ date });
    const resumeAlice = await stallLookupOf('user-alice');
    const bot = createTestBot();

    const a = bot.run('@Dobby +1', { userId: 'user-alice' });
    const b = bot.run('@Dobby +1', { userId: 'user-bob' });
    // Bob's lookups are done by now: he is genuinely held at the gate, not just slow.
    await sleep(200);
    expect((await readRoster(date)).guests).toEqual([]);

    resumeAlice();
    await Promise.all([a, b]);

    expect((await readRoster(date)).guests).toEqual([['Alice', 1], ['Bob', 1]]);
  });

  it('puts leave and registration in the same line, since 假 frees a slot for the +1 behind it', async () => {
    // 7 season members on 1 court: no slot until one of them takes leave
    const others = ['M2', 'M3', 'M4', 'M5', 'M6', 'M7'];
    await seedMembers(...others.map((name) => ({ name })));
    await seedSeason({ name: getSeasonNameForDate(date), members: ['Alice', ...others], courts: 1 });
    await seedActivity({ date });
    const resumeAlice = await stallLookupOf('user-alice');
    const bot = createTestBot();

    const a = bot.run('@Dobby 假', { userId: 'user-alice' });
    const b = bot.run('@Dobby +1', { userId: 'user-bob' });
    await sleep(200);
    resumeAlice();
    await Promise.all([a, b]);

    expect(await readRoster(date)).toEqual({ guests: [['Bob', 1]], absentees: ['Alice'] });
  });

  // 號碼牌要等到前一個拿到列鎖才放下一個。只要前一個「呼叫了寫入」就放行的話，第一個拿連線
  // 比較慢時，後面的人會先排進資料庫的鎖佇列（ADR 0028）。
  it('writes in arrival order when the activity row is busy and the first one is slow to reach the database', async () => {
    await seedSeason({ name: getSeasonNameForDate(date), courts: 3 });
    await seedActivity({ date });
    const release = await holdActivityLock(date);
    const connect = pg.Pool.prototype.connect as (this: pg.Pool, ...args: unknown[]) => unknown;
    let slow = true;
    vi.spyOn(pg.Pool.prototype, 'connect').mockImplementation(function (this: pg.Pool, ...args: unknown[]) {
      // 有 callback 的是 pool.query；不帶參數的是 transaction 在拿連線
      if (args.length > 0 || !slow) return connect.apply(this, args);
      slow = false;
      return sleep(300).then(() => connect.apply(this));
    } as typeof pg.Pool.prototype.connect);
    const bot = createTestBot();

    const sent = ['user-alice', 'user-bob', 'user-carol'].map((userId) => bot.run('@Dobby +1', { userId }));
    await sleep(800);
    expect((await readRoster(date)).guests).toEqual([]);
    await release();
    await Promise.all(sent);

    expect((await readRoster(date)).guests).toEqual([['Alice', 1], ['Bob', 1], ['Carol', 1]]);
  });
});
