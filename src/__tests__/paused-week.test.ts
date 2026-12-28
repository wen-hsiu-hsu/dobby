import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTestBot, replyText } from '../test-utils/index.js';
import { lineClient } from '../config/line.js';
import { env } from '../config/env.js';
import { sendWeeklyPush } from '../schedulers/weekly-push.js';
import seasonFixture from '../test-utils/fixtures/season.json' with { type: 'json' };
import usersFixture from '../test-utils/fixtures/users.json' with { type: 'json' };
import calendarFixture from '../test-utils/fixtures/calendar.json' with { type: 'json' };

vi.mock('../services/notion/notion-fetch.js');
vi.mock('../config/line.js');
vi.mock('../services/mutex.js');

// 行事曆 類型=打球暫停 的那週，所有讀行事曆的地方都當成不打球。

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

const adminUsers = {
  users: {
    results: [
      {
        ...usersFixture.results[0]!,
        properties: { ...usersFixture.results[0]!.properties, is_admin: { type: 'checkbox', checkbox: true } },
      },
    ],
  },
};

afterEach(() => {
  vi.resetAllMocks();
});

describe('暫停週的請假／銷假', () => {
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
    const bot = createTestBot({ ...pausedWeek, ...adminUsers });
    const messages = await bot.run(text, { userId: 'user-alice' });

    expect(messages).toEqual([{ type: 'text', text: '本週活動暫停，不用請假' }]);
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });
});

describe('暫停週的報名（維持現狀）', () => {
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
  it('下週六暫停 → 只推一句「下週停打」', async () => {
    const original = env.DOBBY_GROUP_IDS;
    env.DOBBY_GROUP_IDS = ['group-1'];
    try {
      const bot = createTestBot(pausedWeek);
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
    const bot = createTestBot(pausedWeek);
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages[0]!.type).toBe('flex');
    expect(replyText(messages[0]!)).toContain('本週活動暫停');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });
});

// 公告用的日期列表：季租紀錄 打球日 含暫停那週，列表要跳過它
const seasonWithPlayDates = {
  ...seasonFixture.results[0]!,
  properties: {
    ...seasonFixture.results[0]!.properties,
    打球日: { type: 'relation', relation: [{ id: 'cal-1' }, { id: 'cal-2' }, { id: 'cal-3' }], has_more: false },
    每人實際收費: { type: 'number', number: 1800 },
    季打退費: { type: 'number', number: 100 },
    結餘: { type: 'number', number: 0 },
  },
};
const playDatesCalendar = {
  results: [
    calendarPage('cal-1', '2027-01-30T20:00:00.000+08:00'),
    calendarPage('cal-2', '2027-02-06T20:00:00.000+08:00', { paused: true }),
    calendarPage('cal-3', '2027-02-13T20:00:00.000+08:00'),
  ],
};
const announcement = {
  results: [{ id: 'announce-dates', object: 'page', properties: { Name: { type: 'title', title: [{ plain_text: 'X', type: 'text' }] } } }],
};
function paragraph(text: string) {
  return { type: 'paragraph', paragraph: { rich_text: [{ plain_text: text, type: 'text' }] } };
}

describe('公告的日期列表', () => {
  it('@Dobby 公告 的 {LIST_ALL_DATES} 不列暫停的日期', async () => {
    const bot = createTestBot({
      season: { results: [seasonWithPlayDates] },
      calendar: playDatesCalendar,
      announcement,
      blocks: { 'announce-dates': { results: [paragraph('日期 {LIST_ALL_DATES}')] } },
    } as any);
    const messages = await bot.run('@Dobby 公告', { userId: 'user-alice' });

    const text = replyText(messages[0]!);
    expect(text).toContain('1/30');
    expect(text).toContain('2/13');
    expect(text).not.toContain('2/06');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });

  it('@Dobby season 的 {PLAY_DATES} 不列暫停的日期', async () => {
    const bot = createTestBot({
      ...adminUsers,
      season: { results: [seasonWithPlayDates] },
      calendar: playDatesCalendar,
      announcement,
      // NEW_SEASON 模板和 NEWS_TEMPLATE 都會讀到這頁（fixture 不看 filter）
      blocks: { 'announce-dates': { results: [paragraph('{NEW_SEASON_NEWS}'), { type: 'divider', divider: {} }, paragraph('日期 {PLAY_DATES}')] } },
    } as any);
    const messages = await bot.run('@Dobby season 2027Q1', { userId: 'user-alice' });

    const all = messages.map((m) => JSON.stringify(m)).join('\n');
    expect(all).toContain('1/30');
    expect(all).toContain('2/13');
    expect(all).not.toContain('2/06');
    expect(bot.notionPatchSpy).not.toHaveBeenCalled();
  });
});
