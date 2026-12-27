import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchHolidays, parseHolidays } from '../holidays.js';

// Rows as the API sent them on 2026-12-27. The 調整放假日 and 補行上班日 rows are made up: 2026 and 2027 have none.
const row = (date: string, holidaycategory: string, name: string | null, description = '', isholiday = '是') => ({
  date,
  year: date.slice(0, 4),
  name,
  isholiday,
  holidaycategory,
  description,
});

const newYear = row('20270101', '放假之紀念日及節日', '中華民國開國紀念日', '全國各機關學校放假一日。');
const year2026 = [
  row('20261225', '放假之紀念日及節日', '行憲紀念日', '全國各機關學校放假一日。'),
  row('20261226', '星期六、星期日', null),
  row('20260903', '特定節日', '軍人節', '軍人依國防部規定辦理。'),
  row('20260220', '補假', null, '小年夜補假'),
  row('20260501', '特定節日', '勞動節', '全國各機關學校及勞工放假一日。'),
];

const fetchMock = vi.fn();
const respondWith = (bodies: Record<string, unknown>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const year = /year%20eq%20(\d{4})/.exec(url)![1]!;
    return new Response(JSON.stringify(bodies[year]));
  });

vi.stubGlobal('fetch', fetchMock);
afterEach(() => fetchMock.mockReset());

describe('parseHolidays', () => {
  it('drops weekends and 軍人節, and keeps the other marked days', () => {
    expect(parseHolidays(JSON.stringify(year2026)).map((h) => `${h.date} ${h.name}`)).toEqual([
      '2026-12-25 行憲紀念日',
      '2026-02-20 小年夜補假',
      '2026-05-01 勞動節',
    ]);
  });

  it('names a nameless row after its description, and flags 補行上班日', () => {
    const body = JSON.stringify([
      row('20270108', '調整放假日', null, '調整放假一日'),
      row('20270109', '補行上班日', null, '補行上班', '否'),
    ]);

    expect(parseHolidays(body)).toEqual([
      { date: '2027-01-08', name: '調整放假一日', isMakeupWorkday: false },
      { date: '2027-01-09', name: '補行上班', isMakeupWorkday: true },
    ]);
  });

  it.each([
    ['the firewall page', '<html><head><title>Request Rejected</title></head></html>'],
    ['an object', '{"message":"error"}'],
    ['rows of another shape', '[{"日期":"20270101"}]'],
  ])('throws on %s', (_, body) => {
    expect(() => parseHolidays(body)).toThrow();
  });
});

describe('fetchHolidays', () => {
  it('asks for this year and the next in December, a whole year per page, and merges them by date', async () => {
    respondWith({ '2026': [year2026[0]], '2027': [newYear] });

    const holidays = await fetchHolidays(new Date('2026-12-27T12:00:00+08:00'));

    expect(holidays.map((h) => h.date)).toEqual(['2026-12-25', '2027-01-01']);
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/json')[1]).sort()).toEqual([
      '?$filter=year%20eq%202026&size=1000',
      '?$filter=year%20eq%202027&size=1000',
    ]);
  });

  it('keeps this year when the next one is not published yet', async () => {
    respondWith({ '2027': [newYear], '2028': [] });

    await expect(fetchHolidays(new Date('2027-12-01T12:00:00+08:00'))).resolves.toHaveLength(1);
  });

  it.each([
    ['2026-11-30T15:59:00Z', 1],
    ['2026-11-30T16:00:00Z', 2], // 12/1 00:00 in Taipei
    ['2026-12-31T16:00:00Z', 1], // 1/1 00:00 in Taipei
  ])('counts years by the Taipei calendar (%s)', async (now, requests) => {
    respondWith({ '2026': [], '2027': [] });

    await fetchHolidays(new Date(now));

    expect(fetchMock).toHaveBeenCalledTimes(requests);
  });

  it('rejects when the server refuses, even with a readable body', async () => {
    fetchMock.mockResolvedValue(new Response('[]', { status: 503 }));

    await expect(fetchHolidays(new Date('2027-03-01T12:00:00+08:00'))).rejects.toThrow('503');
  });
});
