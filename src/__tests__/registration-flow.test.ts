import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot, replyText } from '../test-utils/index.js';
import { lineClient } from '../config/line.js';
import { ALICE, BOB, readRoster, seedActivity, seedEventSeason, seedMembers, useTestDatabase } from '../test-utils/database.js';
import { query } from '../services/db/pool.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';

vi.mock('../config/line.js');

useTestDatabase();
const date = formatDate(getNextSaturday());
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
  await seedEventSeason();
  await seedActivity({ date });
});

const setSeasonCourts = (courts: number) => query('UPDATE seasons SET default_courts = $1', [courts]);
const EMPTY = { guests: [], absentees: [] };

describe('Registration flow', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('@Dobby +1 → 報名成功（season member）', async () => {
    // Alice is a season member, the activity has 0 guests
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    expect(messages.length).toBeGreaterThan(0);
    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect(msg.type).toBe('flex');
    expect(await readRoster(date)).toEqual({ guests: [['Alice', 1]], absentees: [] });
  });

  it('@Dobby +1 → 找不到活動（no activity that day）', async () => {
    await query('DELETE FROM activities');
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toBe(`找不到 ${date} 的活動`);
    expect(await query('SELECT * FROM guests')).toEqual([]);
  });

  it('@Dobby +1 → 找不到季租資料（season empty）', async () => {
    await query('DELETE FROM season_members');
    await query('DELETE FROM seasons');
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('季租');
    expect(await readRoster(date)).toEqual(EMPTY);
  });

  it('@Dobby +1 → 找不到帳號（user not registered）', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'unknown-user' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('找不到');
    expect(await readRoster(date)).toEqual(EMPTY);
  });

  it('@Dobby 假 → 請假成功（season member）', async () => {
    // Alice is in season members, not currently absent
    const bot = createTestBot();
    const messages = await bot.run('@Dobby 假', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('請假成功');
    expect(msg.type).toBe('flex');
    expect(await readRoster(date)).toEqual({ guests: [], absentees: ['Alice'] });
  });

  it('@Dobby +1 → 名額不足時仍回傳完整名額狀態，不是只有一句錯誤', async () => {
    await setSeasonCourts(0);
    const bot = createTestBot();

    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('名額不足');
    expect(replyText(msg)).toContain('剩餘名額：');
    expect(replyText(msg)).toContain('總人數：共');
    expect(await readRoster(date)).toEqual(EMPTY);
  });

  it('@Dobby +7 → 名額不足時，非管理員仍能報到剩餘名額上限，並在回應說明已達上限', async () => {
    await setSeasonCourts(1); // totalSlots = 1*7 - 2 + 0 = 5
    const bot = createTestBot();

    const messages = await bot.run('@Dobby +7', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect(replyText(msg)).toContain('名額已達上限，僅報名 5 位，您原本要求 7 位');
    expect(replyText(msg)).toContain('Alice的朋友 (5)');
    expect(replyText(msg)).not.toContain('Alice的朋友 (6)');
    expect(replyText(msg)).toContain('剩餘名額：0 人');
    expect((await readRoster(date)).guests).toEqual([1, 2, 3, 4, 5].map((seq) => ['Alice', seq]));
  });

  it('@Dobby @Bob +1 → 非管理員代他人報名應被拒絕', async () => {
    // user-alice is not admin in the default fixture
    const bot = createTestBot();
    const messages = await bot.run('@Dobby @Bob +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toBe('你不是管理員');
    expect(msg.type).toBe('text');
    expect(await readRoster(date)).toEqual(EMPTY);
  });

  it('@Dobby @Bob 假 → 非管理員代他人請假應被拒絕', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby @Bob 假', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toBe('你不是管理員');
    expect(msg.type).toBe('text');
    expect(await readRoster(date)).toEqual(EMPTY);
  });

  it('@Dobby @Bob +1 → 管理員可代他人報名', async () => {
    await seedMembers({ lineUserId: 'user-boss', isAdmin: true });
    const bot = createTestBot();

    const messages = await bot.run('@Dobby @Bob +1', { userId: 'user-boss' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect((await readRoster(date)).guests).toEqual([['Bob', 1]]);
  });

  it('群組裡沒看過的帳號第一次發言就 +1：先建成員再報名，用他的 LINE 名稱', async () => {
    const bot = createTestBot();
    vi.mocked(lineClient.getGroupMemberProfile).mockResolvedValue({ userId: 'user-new', displayName: '新朋友' });

    const messages = await bot.run('@Dobby +1', { userId: 'user-new', groupId: 'group-1' });

    expect(replyText(messages[0]!)).toContain('1. 新朋友\n');
    expect(await query('SELECT name, line_groups, message_count FROM members WHERE line_user_id = $1', ['user-new'])).toEqual([
      { name: '新朋友', line_groups: ['group-1'], message_count: 1 },
    ]);
  });

  it('管理員代報名冊上的季租成員（沒連 LINE 帳號）→ 寫「名字的朋友」', async () => {
    await seedMembers({ lineUserId: 'user-boss', isAdmin: true });
    const bot = createTestBot();

    const messages = await bot.run('@Dobby @Bob +1', { userId: 'user-boss' });

    expect(replyText(messages[0]!)).toContain('Bob的朋友');
  });

  it('@Dobby 假 → 拒絕非 season member', async () => {
    // 沒有名冊名的帳號不在任何季租名單上
    await seedMembers({ lineUserId: 'user-guest', lineDisplayName: 'Guest' });
    const bot = createTestBot();

    const messages = await bot.run('@Dobby 假', { userId: 'user-guest' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('季租');
    expect(await readRoster(date)).toEqual(EMPTY);
  });
});
