import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot, replyText } from '../test-utils/index.js';
import {
  ALICE,
  BOB,
  readRoster,
  seedActivity,
  seedAnnouncements,
  seedEventSeason,
  seedMembers,
  seedSeason,
  useTestDatabase,
} from '../test-utils/database.js';
import { query } from '../services/db/pool.js';
import { lineClient } from '../config/line.js';
import { env } from '../config/env.js';
import { sendWeeklyPush } from '../schedulers/weekly-push.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';

vi.mock('../config/line.js');

useTestDatabase();
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
});

// 類型=打球暫停 的那週，讀活動的地方都當成不打球。

const makeAliceAdmin = () => query('UPDATE members SET is_admin = true WHERE line_user_id = $1', ['user-alice']);

afterEach(() => {
  vi.resetAllMocks();
});

const seedPausedNextSaturday = (roster: { guests?: Array<[string]>; absentees?: string[] } = {}) =>
  seedActivity({ date: formatDate(getNextSaturday()), paused: true, ...roster });
const nextRoster = () => readRoster(formatDate(getNextSaturday()));

describe('暫停週的請假／銷假', () => {
  beforeEach(async () => {
    await seedEventSeason();
  });

  it.each([
    ['@Dobby 假', []],
    ['@Dobby 銷假', ['Alice']],
  ])('%s → 名單不動，回一句本週活動暫停', async (text, absentees) => {
    await seedPausedNextSaturday({ absentees });
    const messages = await createTestBot().run(text, { userId: 'user-alice' });

    expect(messages).toEqual([{ type: 'text', text: '本週活動暫停，不用請假' }]);
    expect((await nextRoster()).absentees).toEqual(absentees);
  });

  it.each(['@Dobby 假 @Bob', '@Dobby 銷假 @Bob'])('管理員代他人 %s → 一樣不寫', async (text) => {
    await makeAliceAdmin();
    await seedPausedNextSaturday();
    const messages = await createTestBot().run(text, { userId: 'user-alice' });

    expect(messages).toEqual([{ type: 'text', text: '本週活動暫停，不用請假' }]);
    expect((await nextRoster()).absentees).toEqual([]);
  });
});

describe('暫停週的報名（維持現狀）', () => {
  beforeEach(async () => {
    await seedEventSeason();
  });

  it('+1 照舊拒絕，不寫入', async () => {
    await seedPausedNextSaturday();
    const messages = await createTestBot().run('@Dobby +1', { userId: 'user-alice' });

    expect(replyText(messages[0]!)).toContain('本次活動已暫停，無法報名');
    expect((await nextRoster()).guests).toEqual([]);
  });

  it('-1 照常取消已有的報名', async () => {
    await seedPausedNextSaturday({ guests: [['Alice']] });
    const messages = await createTestBot().run('@Dobby -1', { userId: 'user-alice' });

    expect(replyText(messages[0]!)).toContain('取消');
    expect((await nextRoster()).guests).toEqual([]);
  });
});

describe('週日推播', () => {
  beforeEach(async () => {
    await seedEventSeason();
    await seedPausedNextSaturday();
  });

  it('下週六暫停 → 只推一句「下週停打」', async () => {
    const original = env.DOBBY_GROUP_IDS;
    env.DOBBY_GROUP_IDS = ['group-1'];
    try {
      createTestBot();
      await sendWeeklyPush();

      expect(vi.mocked(lineClient.pushMessage)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(lineClient.pushMessage).mock.calls[0]![0]).toMatchObject({
        to: 'group-1',
        messages: [{ type: 'text', text: '下週停打' }],
      });
    } finally {
      env.DOBBY_GROUP_IDS = original;
    }
  });

  it('@Dobby next 維持暫停卡', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages[0]!.type).toBe('flex');
    expect(replyText(messages[0]!)).toContain('本週活動暫停');
  });
});

describe('公告的日期列表', () => {
  beforeEach(async () => {
    // 2027-01-05（二）→ 本季 2027-Q1
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-05T04:00:00Z'));
    await seedSeason({ name: '2026-Q4', members: ['Alice'], refundPerPerson: 100, balance: 0 });
    const seasonId = await seedSeason({
      name: '2027-Q1',
      members: ['Alice', 'Bob'],
      actualFeePerPerson: 1800,
      refundPerPerson: 100,
      balance: 0,
    });
    await seedActivity({ date: '2027-01-30', seasonId });
    await seedActivity({ date: '2027-02-06', seasonId, paused: true });
    await seedActivity({ date: '2027-02-13', seasonId });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('@Dobby 公告 的 {LIST_ALL_DATES} 不列暫停的日期', async () => {
    await seedAnnouncements({ NEWS_TEMPLATE: '日期 {LIST_ALL_DATES}' });
    const bot = createTestBot();
    const messages = await bot.run('@Dobby 公告', { userId: 'user-alice' });

    const text = replyText(messages[0]!);
    expect(text).toContain('1/30');
    expect(text).toContain('2/13');
    expect(text).not.toContain('2/06');
  });

  it('@Dobby season 的 {PLAY_DATES} 不列暫停的日期', async () => {
    await seedAnnouncements({ NEWS_TEMPLATE: '日期 {LIST_ALL_DATES}', NEW_SEASON: '{NEW_SEASON_NEWS}\n---\n日期 {PLAY_DATES}' });
    await makeAliceAdmin();
    const bot = createTestBot();
    const messages = await bot.run('@Dobby season 2027Q1', { userId: 'user-alice' });

    const all = messages.map((m) => JSON.stringify(m)).join('\n');
    expect(all).toContain('1/30');
    expect(all).toContain('2/13');
    expect(all).not.toContain('2/06');
  });
});
