import { describe, expect, it } from 'vitest';
import { createNotionClient, fetchSnapshot } from '../../../scripts/migrate-from-notion/notion.js';
import { formatReport, transform, type GuestMap, type Transformed } from '../../../scripts/migrate-from-notion/transform.js';
import {
  block,
  day,
  DB,
  emptyData,
  fakeNotion,
  lineId,
  noSleep,
  person,
  season,
  table,
  transaction,
  user,
  type FakeData,
} from './fake-notion.js';

async function run(data: Partial<FakeData>, guestMap: GuestMap = {}, today = '2026-04-01'): Promise<Transformed> {
  const client = createNotionClient({ apiKey: 'fake', fetch: fakeNotion({ ...emptyData(), ...data }), sleep: noSleep });
  return transform(await fetchSnapshot(client, DB), guestMap, today);
}

const categories = (result: Transformed, blocking: boolean) =>
  result.issues.filter((i) => i.blocking === blocking).map((i) => i.category);

/** 零打列換成好讀的 `[成員顯示名, seq]`。 */
const guestRows = ({ data }: Transformed) =>
  data.guests.map((g) => [data.members[g.member]!.name ?? data.members[g.member]!.lineDisplayName, g.seq]);

describe('零打字串', () => {
  const people = [person('p-a', '甲'), person('p-b', '乙')];
  const users = [
    user('u-c', { userId: lineId('c'), name: '丙暱稱' }),
    user('u-b', { userId: lineId('b'), name: '乙暱稱', person: 'p-b' }),
  ];
  const seasons = [season('s1', '2026-Q1', ['p-a'])];
  const withGuests = (guests: string[], guestMap: GuestMap = {}) =>
    run({ people, users, seasons, calendar: [day('d', '2026-01-03', { guests, season: 's1' })] }, guestMap);

  it('四種寫法都對到人並帶出序號', async () => {
    const result = await withGuests(['甲的朋友', '甲的朋友 (2)', '乙', '乙 (3)']);
    expect(guestRows(result)).toEqual([['甲', 1], ['甲', 2], ['乙', 1], ['乙', 3]]);
    expect(result.issues.filter((i) => i.category === '匯入後零打顯示名和 Notion 不同')).toEqual([]);
  });

  it('2026-09 以前的手寫格式 `X朋友+N`、`X+N` 也對到人', async () => {
    const result = await withGuests(['甲朋友', '甲朋友+2', '乙+3']);
    expect(guestRows(result)).toEqual([['甲', 1], ['甲', 2], ['乙', 3]]);
    expect(result.guests.map((g) => g.via)).toEqual(['auto', 'auto', 'auto']);
  });

  it('名冊成員 LINE 帳號的暱稱也對得到（舊手寫字串用暱稱）', async () => {
    const result = await withGuests(['乙暱稱朋友', '乙暱稱+2']);
    expect(guestRows(result)).toEqual([['乙', 1], ['乙', 2]]);
    expect(result.guests.map((g) => g.via)).toEqual(['lineName', 'lineName']);
  });

  it('沒連名冊的帳號用暱稱對，U 開頭的值用 LINE userId 對', async () => {
    const result = await withGuests(['丙暱稱', `${lineId('b')} (2)`]);
    expect(guestRows(result)).toEqual([['丙暱稱', 1], ['乙', 2]]);
    expect(result.guests.map((g) => g.via)).toEqual(['auto', 'userId']);
  });

  it('對不到人的不匯入，dry-run 列出字串和 guest-map 範本', async () => {
    const result = await withGuests(['路人的朋友 (2)', '甲的朋友']);
    expect(guestRows(result)).toEqual([['甲', 1]]);
    const report = formatReport(result);
    expect(report).toContain('「路人的朋友 (2)」 2026-01-03');
    expect(report).toContain('"路人": null');
  });

  it('guest-map 用名字指定對象、null 表示不匯入', async () => {
    const result = await withGuests(['路人', '路人的朋友 (2)', '過客'], { 路人: '甲', 過客: null });
    expect(guestRows(result)).toEqual([['甲', 1], ['甲', 2]]);
    expect(result.guests.map((g) => g.via)).toEqual(['map', 'map', 'skipped']);
  });

  it('guest-map 指到不存在的成員會擋下匯入', async () => {
    const result = await withGuests(['路人'], { 路人: '沒這個人' });
    expect(categories(result, true)).toEqual(['guest-map 指到不存在的成員']);
  });

  it('兩個字串撞到同一序號時，guest-map 那筆讓位', async () => {
    const result = await withGuests(['路人', '甲的朋友'], { 路人: '甲' });
    expect(guestRows(result)).toEqual([['甲', 2], ['甲', 1]]);
  });

  it('季租身分和字串不符時列出顯示名的差異', async () => {
    const result = await withGuests(['甲', '乙的朋友']);
    expect(result.issues.filter((i) => i.category === '匯入後零打顯示名和 Notion 不同').map((i) => i.detail)).toEqual([
      '2026-01-03「甲」→「甲的朋友」',
      '2026-01-03「乙的朋友」→「乙」',
    ]);
  });
});

describe('成員合併', () => {
  it('有 Registered name 的併成一列，其他各自成列', async () => {
    const { data } = await run({
      people: [person('p-a', '甲'), person('p-b', '乙')],
      users: [
        user('u-a', { userId: lineId('a'), name: '甲暱稱', person: 'p-a', admin: true, groups: ['G1'], messages: 7 }),
        user('u-c', { userId: lineId('c'), name: '丙暱稱' }),
      ],
    });
    expect(data.members).toEqual([
      expect.objectContaining({ name: '甲', lineUserId: lineId('a'), lineDisplayName: '甲暱稱', isAdmin: true, lineGroups: ['G1'], messageCount: 7 }),
      expect.objectContaining({ name: '乙', lineUserId: null, lineDisplayName: null }),
      expect.objectContaining({ name: null, lineUserId: lineId('c'), lineDisplayName: '丙暱稱' }),
    ]);
  });

  it('同一個 userId 的兩筆合併；兩個帳號連同一人時管理員帳號拿到名冊列', async () => {
    const result = await run({
      people: [person('p-a', '甲')],
      users: [
        user('u1', { userId: lineId('1'), name: '舊帳號', person: 'p-a', messages: 50 }),
        user('u2', { userId: lineId('2'), name: '新帳號', person: 'p-a', admin: true }),
        user('u3', { userId: lineId('2'), name: '新帳號', groups: ['G2'], messages: 3 }),
      ],
    });
    expect(result.data.members).toEqual([
      expect.objectContaining({ name: '甲', lineUserId: lineId('2'), lineGroups: ['G2'], messageCount: 3 }),
      expect.objectContaining({ name: null, lineUserId: lineId('1'), lineDisplayName: '舊帳號' }),
    ]);
    expect(categories(result, false)).toEqual(
      expect.arrayContaining(['同一個 LINE 帳號有多筆 USERS（合併）', '多個帳號連到同一個人員']),
    );
  });

  it('人員清單同名會擋下匯入', async () => {
    const result = await run({ people: [person('p-1', '甲'), person('p-2', '甲')] });
    expect(categories(result, true)).toEqual(['人員清單同名']);
  });
});

describe('行事曆', () => {
  it.each([
    ['只有日期', '2026-01-03', undefined, '20:00', '22:00'],
    ['有起訖時刻', '2026-01-03T19:00:00.000+08:00', '2026-01-03T21:30:00.000+08:00', '19:00', '21:30'],
    ['只有開始時刻', '2026-01-03T18:00:00.000+08:00', undefined, '18:00', '20:00'],
    ['別的時區換回台北', '2026-01-02T17:00:00.000Z', undefined, '01:00', '03:00'],
  ])('%s', async (_name, start, end, startTime, endTime) => {
    const { data } = await run({ calendar: [day('d', start, { end })] });
    expect(data.activities[0]).toMatchObject({ date: '2026-01-03', startTime, endTime });
  });

  it('日期樣子的名稱丟掉，其他名稱接到 note 前面；繳費列併進同一天', async () => {
    const result = await run({
      calendar: [
        day('d1', '2026-01-03', { name: '2026/1/3 (六)', note: '帶水' }),
        day('d2', '2026-01-10', { name: '過年停打', type: '打球暫停', note: '休息' }),
        day('d3', '2026-01-10', { name: '收錢', type: '繳費' }),
        day('d4', '2026-01-17', { name: '開放報名', type: '報名' }),
      ],
    });
    expect(result.data.activities).toEqual([
      expect.objectContaining({ date: '2026-01-03', type: '打球', note: '帶水' }),
      expect.objectContaining({ date: '2026-01-10', type: '打球暫停', note: '過年停打\n休息\n收錢' }),
    ]);
    expect(result.issues.map((i) => i.detail).join('\n')).toContain('2026-01-17 報名「開放報名」');
  });

  it('有人報名的繳費列當打球匯入', async () => {
    const { data } = await run({
      people: [person('p-a', '甲')],
      calendar: [day('d', '2026-01-03', { type: '繳費', guests: ['甲'] })],
    });
    expect(data.activities).toHaveLength(1);
    expect(data.guests).toHaveLength(1);
  });

  it('同一天兩筆打球、場地數超過 3 會擋下匯入；0 面當未填', async () => {
    const result = await run({
      calendar: [day('d1', '2026-01-03'), day('d2', '2026-01-03'), day('d3', '2026-01-10', { courts: 4 }), day('d4', '2026-01-17', { courts: 0 })],
    });
    expect(categories(result, true)).toEqual(['同一天有多筆活動', '場地數超過 3']);
    expect(result.data.activities.at(-1)!.courts).toBeNull();
  });

  it('行事曆預設名稱「🏸打球日」「⚠️ 季打暫停一日」不搬進 note，其他名稱照接', async () => {
    const { data } = await run({
      calendar: [
        day('d1', '2026-01-03', { name: '🏸打球日', note: '帶水' }),
        day('d2', '2026-01-10', { name: '⚠️ 季打暫停一日', type: '打球暫停' }),
        day('d3', '2026-01-17', { name: '尾牙場' }),
      ],
    });
    expect(data.activities.map((a) => a.note)).toEqual(['帶水', null, '尾牙場']);
  });

  it('沒有日期的頁面列在提醒裡', async () => {
    const result = await run({ calendar: [day('d', null, { name: '待定' })] });
    expect(result.data.activities).toEqual([]);
    expect(categories(result, false)).toContain('行事曆頁沒有日期，不匯入');
  });
});

describe('季租紀錄', () => {
  it('空白欄位套 bot 的預設值', async () => {
    const { data } = await run({ seasons: [season('s', '2026-Q1', [])] });
    expect(data.seasons[0]).toMatchObject({
      defaultCourts: 2,
      guestFee: 170,
      rentalCount: 0,
      courtHourlyPrice: 450,
      pricePerPerson: null,
      refundPerPerson: null,
      balance: null,
    });
  });

  it('租借次數可以有半次', async () => {
    const result = await run({ seasons: [season('s', '2025-Q2', [], { rentals: 12.5 })] });
    expect(categories(result, true)).toEqual([]);
    expect(result.data.seasons[0]!.rentalCount).toBe(12.5);
  });

  it('超過 25 位的報名人照 relation 順序全部搬', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `p-${i}`);
    const { data } = await run({
      people: ids.map((id) => person(id, `球友${id}`)),
      seasons: [season('s', '2026-Q1', [...ids].reverse())],
    });
    expect(data.seasonMembers.map((r) => data.members[r.member]!.name)).toEqual([...ids].reverse().map((id) => `球友${id}`));
  });
});

describe('收支明細', () => {
  it.each([
    ['缺時間', { category: '雜項', income: 1 }, '收支明細缺時間'],
    ['缺項目', { date: '2026-01-03', income: 1 }, '收支明細缺項目'],
    ['金額不是整數', { date: '2026-01-03', category: '雜項', income: 1.5 }, '數值不是整數'],
    ['季租繳費、場地費以外填了季度', { date: '2026-01-03', category: '零打', season: 's' }, '季租繳費、場地費以外的項目填了子項｜季租繳費'],
  ])('%s 會擋下匯入', async (_name, fields, category) => {
    const result = await run({ seasons: [season('s', '2026-Q1', [])], transactions: [transaction('t', fields)] });
    expect(categories(result, true)).toEqual([category]);
  });

  it('場地費可以連季度（付給哪一季的場租）', async () => {
    const result = await run({
      seasons: [season('s', '2026-Q1', [])],
      transactions: [transaction('t', { date: '2026-01-03', category: '場地費', expense: 23400, season: 's' })],
    });
    expect(categories(result, true)).toEqual([]);
    expect(result.data.transactions).toEqual([expect.objectContaining({ category: '場地費', season: 0 })]);
  });

  it('整列空白的略過並列出，金額空白當 0', async () => {
    const result = await run({
      transactions: [transaction('t1', {}), transaction('t2', { date: '2026-01-03', category: '場地費', expense: 900 })],
    });
    expect(result.data.transactions).toEqual([expect.objectContaining({ amount: -900, season: null })]);
    expect(categories(result, false)).toContain('收支明細整列空白，不匯入');
  });

  it('收入記正數、支出記負數；兩欄都有值記差額並列出', async () => {
    const result = await run({
      transactions: [
        transaction('t1', { date: '2026-01-03', category: '零打', income: 190 }),
        transaction('t2', { date: '2026-01-04', category: '雜項', income: 500, expense: 120 }),
        transaction('t3', { date: '2026-01-05', category: '雜項', income: 0, expense: 80 }),
      ],
    });
    expect(result.data.transactions.map((t) => t.amount)).toEqual([190, 380, -80]);
    expect(result.issues.filter((i) => i.category === '收支明細收入、支出都有值（金額記兩者的差）')).toEqual([
      { blocking: false, category: '收支明細收入、支出都有值（金額記兩者的差）', detail: '2026-01-04 雜項 收入 500 支出 120 ' },
    ]);
  });
});

describe('公告和付款方式', () => {
  it('付款表格變成付款方式，表格外的文字另存', async () => {
    const result = await run({
      announcements: [
        {
          name: 'PAYMENT_V2',
          blocks: [table([['帳號', '名稱', '備註'], ['000-123', '測試銀行', ''], ['', '', ''], ['', '現金', '給管理員']]), block('paragraph', '請備註姓名')],
        },
        { name: 'PAYMENT', blocks: [block('paragraph', '舊的')] },
      ],
    });
    expect(result.data.paymentMethods).toEqual([
      { name: '測試銀行', account: '000-123', note: null, sortOrder: 1 },
      { name: '現金', account: null, note: '給管理員', sortOrder: 2 },
    ]);
    expect(result.data.announcements).toEqual([{ key: 'PAYMENT_V2', bodyMarkdown: '請備註姓名' }]);
  });

  it('付款表格沒開標題列會擋下匯入', async () => {
    const result = await run({ announcements: [{ name: 'PAYMENT_V2', blocks: [table([['名稱']], false)] }] });
    expect(categories(result, true)).toEqual(['付款表格讀不到']);
  });
});
