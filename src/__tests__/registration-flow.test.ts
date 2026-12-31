import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot, replyText } from '../test-utils/index.js';
import { lineClient } from '../config/line.js';
import { ALICE, BOB, seedMembers, useTestDatabase } from '../test-utils/database.js';
import { query } from '../services/db/pool.js';

vi.mock('../services/notion/notion-fetch.js');
vi.mock('../config/line.js');
vi.mock('../services/mutex.js');

useTestDatabase();
beforeEach(() => seedMembers(ALICE, BOB));

describe('Registration flow', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('@Dobby +1 → 報名成功（season member）', async () => {
    // Default fixture: Alice (person-1) is a season member, calendar has 0 guests
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    expect(messages.length).toBeGreaterThan(0);
    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect(msg.type).toBe('flex');
    // Notion PATCH should have been called once to update guests
    expect(bot.notionPatchSpy).toHaveBeenCalledTimes(1);
  });

  it('@Dobby +1 → 找不到活動（calendar empty）', async () => {
    const bot = createTestBot({ calendar: { results: [] } });
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('找不到');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby +1 → 找不到季租資料（season empty）', async () => {
    const bot = createTestBot({ season: { results: [] } });
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('季租');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby +1 → 找不到帳號（user not registered）', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby +1', { userId: 'unknown-user' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('找不到');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby 假 → 請假成功（season member）', async () => {
    // Alice (person-1) is in season members, not currently absent
    const bot = createTestBot();
    const messages = await bot.run('@Dobby 假', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('請假成功');
    expect(msg.type).toBe('flex');
    // updateAbsentees should have been called
    expect(bot.notionPatchSpy).toHaveBeenCalledTimes(1);
  });

  it('@Dobby +1 → 名額不足時仍回傳完整名額狀態，不是只有一句錯誤', async () => {
    const bot = createTestBot({
      season: {
        results: [
          {
            id: 'season-page-1',
            object: 'page',
            properties: {
              季租時段: { type: 'title', title: [{ plain_text: '2026-Q2' }] },
              報名人: { type: 'relation', relation: [{ id: 'person-1' }, { id: 'person-2' }], has_more: false },
              場地數: { type: 'number', number: 0 },
              零打費用: { type: 'number', number: 200 },
            },
          },
        ],
      },
    });

    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('名額不足');
    expect(replyText(msg)).toContain('剩餘名額：');
    expect(replyText(msg)).toContain('總人數：共');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby +7 → 名額不足時，非管理員仍能報到剩餘名額上限，並在回應說明已達上限', async () => {
    const bot = createTestBot({
      season: {
        results: [
          {
            id: 'season-page-1',
            object: 'page',
            properties: {
              季租時段: { type: 'title', title: [{ plain_text: '2026-Q2' }] },
              報名人: { type: 'relation', relation: [{ id: 'person-1' }, { id: 'person-2' }], has_more: false },
              場地數: { type: 'number', number: 1 }, // totalSlots = 1*7 - 2 + 0 = 5
              零打費用: { type: 'number', number: 200 },
            },
          },
        ],
      },
    });

    const messages = await bot.run('@Dobby +7', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect(replyText(msg)).toContain('名額已達上限，僅報名 5 位，您原本要求 7 位');
    expect(replyText(msg)).toContain('Alice的朋友 (5)');
    expect(replyText(msg)).not.toContain('Alice的朋友 (6)');
    expect(replyText(msg)).toContain('剩餘名額：0 人');
    expect(bot.notionPatchSpy).toHaveBeenCalledTimes(1);
  });

  it('@Dobby @Bob +1 → 非管理員代他人報名應被拒絕', async () => {
    // user-alice is not admin in the default fixture
    const bot = createTestBot();
    const messages = await bot.run('@Dobby @Bob +1', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toBe('你不是管理員');
    expect(msg.type).toBe('text');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby @Bob 假 → 非管理員代他人請假應被拒絕', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby @Bob 假', { userId: 'user-alice' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toBe('你不是管理員');
    expect(msg.type).toBe('text');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby @Bob +1 → 管理員可代他人報名', async () => {
    await seedMembers({ lineUserId: 'user-boss', isAdmin: true });
    const bot = createTestBot();

    const messages = await bot.run('@Dobby @Bob +1', { userId: 'user-boss' });

    const msg = messages[0] as any;
    expect(replyText(msg)).toContain('報名成功');
    expect(bot.notionPatchSpy).toHaveBeenCalledTimes(1);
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
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });
});

// ── capacity-calculator unit tests (no bot needed) ──────────────────────────

describe('calculateAddCapacity', () => {
  it('adds guest when capacity available', async () => {
    const { calculateAddCapacity } = await import(
      '../commands/registration/capacity-calculator.js'
    );
    const event = { pageId: 'evt1', date: '2026-05-09', absentees: [], guests: [], isPaused: false, courts: null };
    const season = { members: ['p1', 'p2', 'p3'], courts: 2, pageId: 's1', name: '2026-Q2', guestFee: 200 };

    const result = calculateAddCapacity(event, season, 'Alice', 1, false);
    expect(result.canAdd).toBe(true);
    expect(result.newGuests).toContain('Alice');
  });
});
