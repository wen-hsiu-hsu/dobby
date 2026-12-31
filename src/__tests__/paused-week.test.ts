import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot, replyText } from '../test-utils/index.js';
import {
  ALICE,
  BOB,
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
import calendarFixture from '../test-utils/fixtures/calendar.json' with { type: 'json' };

vi.mock('../services/notion/notion-fetch.js');
vi.mock('../config/line.js');
vi.mock('../services/mutex.js');

useTestDatabase();
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
});

// 類型=打球暫停 的那週，讀活動的地方都當成不打球。報名／請假讀 Notion 行事曆，其他讀 activities。

type Page = (typeof calendarFixture.results)[number];

function calendarPage(id: string, date: string, opts: { paused?: boolean; guests?: string[]; absentees?: string[] } = {}): Page {
  const base = calendarFixture.results[0]!;
  return {
    ...base,
    id,
    properties: {
      ...base.properties,
      時間: { type: 'date', date: { start: date, end: null, time_zone: null } },
      類型: { type: 'select', select: { name: opts.paused ? '打球暫停' : '打球' } } as any,
      零打: { type: 'multi_select', multi_select: (opts.guests ?? []).map((name) => ({ name })) } as any,
      請假人: { type: 'relation', relation: (opts.absentees ?? []).map((id) => ({ id })), has_more: false } as any,
    },
  };
}

const pausedWeek = { calendar: { results: [calendarPage('cal-paused', '2026-05-09', { paused: true })] } };

const makeAliceAdmin = () => query('UPDATE members SET is_admin = true WHERE line_user_id = $1', ['user-alice']);

afterEach(() => {
  vi.resetAllMocks();
});

/** 下週六暫停：`activities` 那一列，給讀 Postgres 的週報和 `next` 用。 */
const seedPausedNextSaturday = () => seedActivity({ date: formatDate(getNextSaturday()), paused: true });

describe('暫停週的請假／銷假', () => {
  beforeEach(async () => {
    await seedEventSeason();
  });

  it.each([
    ['@Dobby 假', {}],
    ['@Dobby 銷假', { absentees: ['person-1'] }],
  ])('%s → 不寫 Notion，回一句本週活動暫停', async (text, opts) => {
    const bot = createTestBot({ calendar: { results: [calendarPage('cal-paused', '2026-05-09', { paused: true, ...opts })] } });
    const messages = await bot.run(text, { userId: 'user-alice' });

    expect(messages).toEqual([{ type: 'text', text: '本週活動暫停，不用請假' }]);
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it.each(['@Dobby 假 @Bob', '@Dobby 銷假 @Bob'])('管理員代他人 %s → 一樣不寫 Notion', async (text) => {
    await makeAliceAdmin();
    const bot = createTestBot(pausedWeek);
    const messages = await bot.run(text, { userId: 'user-alice' });

    expect(messages).toEqual([{ type: 'text', text: '本週活動暫停，不用請假' }]);
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });
});

describe('暫停週的報名（維持現狀）', () => {
  beforeEach(async () => {
    await seedEventSeason();
  });

  it('+1 照舊拒絕，不寫 Notion', async () => {
    const bot = createTestBot(pausedWeek);
    const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

    expect(replyText(messages[0]!)).toContain('本次活動已暫停，無法報名');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('-1 照常取消已有的報名，寫回 Notion', async () => {
    const bot = createTestBot({ calendar: { results: [calendarPage('cal-paused', '2026-05-09', { paused: true, guests: ['Alice的朋友'] })] } });
    const messages = await bot.run('@Dobby -1', { userId: 'user-alice' });

    expect(replyText(messages[0]!)).toContain('取消');
    expect(bot.notionPatchSpy).toHaveBeenCalledTimes(1);
    expect(bot.notionPatchSpy.mock.calls[0]![1]).toEqual({ properties: { 零打: { multi_select: [] } } });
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
      const bot = createTestBot();
      await sendWeeklyPush();

      expect(vi.mocked(lineClient.pushMessage)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(lineClient.pushMessage).mock.calls[0]![0]).toMatchObject({
        to: 'group-1',
        messages: [{ type: 'text', text: '下週停打' }],
      });
      expect(bot.notionPatchSpy).not.toHaveBeenCalled();
    } finally {
      env.DOBBY_GROUP_IDS = original;
    }
  });

  it('@Dobby next 維持暫停卡', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages[0]!.type).toBe('flex');
    expect(replyText(messages[0]!)).toContain('本週活動暫停');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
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
