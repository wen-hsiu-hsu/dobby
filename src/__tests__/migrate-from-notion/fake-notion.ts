// 假的 Notion API：匯入腳本會打的端點用記憶體裡的合成資料回。名字全部是編的。

export const DB = {
  users: 'db-users',
  people: 'db-people',
  season: 'db-season',
  calendar: 'db-calendar',
  announcement: 'db-announcement',
  transactions: 'db-transactions',
};

export const ENV = {
  NOTION_API_KEY: 'fake-key',
  NOTION_DB_USERS: DB.users,
  NOTION_DB_PEOPLE: DB.people,
  NOTION_DB_SEASON: DB.season,
  NOTION_DB_CALENDAR: DB.calendar,
  NOTION_DB_ANNOUNCEMENT: DB.announcement,
};

export const lineId = (digit: string): string => `U${digit.repeat(32)}`;

const richText = (value: string) => (value ? [{ plain_text: value }] : []);
const relation = (ids: string[]) => ({ type: 'relation', relation: ids.map((id) => ({ id })) });
const titleProp = (v: string) => ({ type: 'title', title: richText(v) });
const textProp = (v: string) => ({ type: 'rich_text', rich_text: richText(v) });
const numberProp = (v: number | null) => ({ type: 'number', number: v });
const selectProp = (v: string | null) => ({ type: 'select', select: v ? { name: v } : null });
const multiProp = (v: string[]) => ({ type: 'multi_select', multi_select: v.map((name) => ({ name })) });
const dateProp = (start: string | null, end: string | null = null) => ({
  type: 'date',
  date: start ? { start, end } : null,
});

let sequence = 0;
function page(id: string, properties: Record<string, object>) {
  sequence++;
  return {
    id,
    created_time: new Date(Date.UTC(2025, 0, 1, 0, 0, sequence)).toISOString(),
    properties: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, { id: encodeURIComponent(name), ...value }])),
  };
}

export const user = (
  id: string,
  f: { userId: string; name: string; person?: string; admin?: boolean; groups?: string[]; messages?: number },
) =>
  page(id, {
    user_id: titleProp(f.userId),
    'Custom Name': textProp(f.name),
    is_admin: { type: 'checkbox', checkbox: f.admin ?? false },
    groups: multiProp(f.groups ?? []),
    'multi-chat': multiProp([]),
    message_counts: numberProp(f.messages ?? 0),
    'Registered name': relation(f.person ? [f.person] : []),
  });

export const person = (id: string, name: string, settled = true) =>
  page(id, { Name: titleProp(name), 結清: { type: 'formula', formula: { type: 'boolean', boolean: settled } } });

export const season = (
  id: string,
  name: string,
  members: string[],
  numbers: Partial<Record<'courts' | 'guestFee' | 'rentals' | 'hourly' | 'price' | 'refund' | 'balance', number>> = {},
) =>
  page(id, {
    季租時段: titleProp(name),
    場地數: numberProp(numbers.courts ?? null),
    零打費用: numberProp(numbers.guestFee ?? null),
    地點: textProp('測試球館'),
    '租借次數 (2hrs)': numberProp(numbers.rentals ?? null),
    '每場/小時 定價': numberProp(numbers.hourly ?? null),
    每人實際收費: numberProp(numbers.price ?? null),
    季打退費: numberProp(numbers.refund ?? null),
    結餘: numberProp(numbers.balance ?? null),
    備註: textProp(''),
    報名人: relation(members),
  });

export const day = (
  id: string,
  date: string | null,
  f: {
    name?: string;
    type?: string | null;
    end?: string;
    courts?: number;
    note?: string;
    season?: string;
    absentees?: string[];
    guests?: string[];
  } = {},
) =>
  page(id, {
    名稱: titleProp(f.name ?? ''),
    時間: dateProp(date, f.end ?? null),
    類型: selectProp(f.type === undefined ? '打球' : f.type),
    場地數: numberProp(f.courts ?? null),
    詳細內容: textProp(f.note ?? ''),
    季度: relation(f.season ? [f.season] : []),
    請假人: relation(f.absentees ?? []),
    零打: multiProp(f.guests ?? []),
  });

export const transaction = (
  id: string,
  f: {
    date?: string;
    category?: string;
    income?: number;
    expense?: number;
    payer?: string;
    payerText?: string;
    season?: string;
    note?: string;
    title?: string;
  },
) =>
  page(id, {
    '-': titleProp(f.title ?? ''),
    時間: dateProp(f.date ?? null),
    項目: selectProp(f.category ?? null),
    收入: numberProp(f.income ?? null),
    支出: numberProp(f.expense ?? null),
    '付款｜人': relation(f.payer ? [f.payer] : []),
    '付款｜明細': textProp(f.payerText ?? ''),
    '子項｜季租繳費': relation(f.season ? [f.season] : []),
    '備註 (付款方式、付款人、時間)': textProp(f.note ?? ''),
  });

let blockSequence = 0;
export function block(type: string, text = '', extra: Record<string, unknown> = {}, children?: any[]): any {
  blockSequence++;
  return {
    id: `block-${blockSequence}`,
    type,
    has_children: !!children,
    [type]: { rich_text: richText(text), ...extra },
    ...(children && { children }),
  };
}

export const table = (rows: string[][], hasHeader = true) =>
  block(
    'table',
    '',
    { has_column_header: hasHeader, rich_text: undefined },
    rows.map((cells) => block('table_row', '', { cells: cells.map(richText), rich_text: undefined })),
  );

export interface FakeData {
  users: ReturnType<typeof user>[];
  people: ReturnType<typeof person>[];
  seasons: ReturnType<typeof season>[];
  calendar: ReturnType<typeof day>[];
  transactions: ReturnType<typeof transaction>[];
  announcements: { name: string; blocks: any[] }[];
}

export const emptyData = (): FakeData => ({
  users: [],
  people: [],
  seasons: [],
  calendar: [],
  transactions: [],
  announcements: [],
});

export function fakeNotion(data: FakeData) {
  const announcementPages = data.announcements.map((a, i) => page(`announcement-${i}`, { Name: titleProp(a.name) }));
  const databases: Record<string, any[]> = {
    [DB.users]: data.users,
    [DB.people]: data.people,
    [DB.season]: data.seasons,
    [DB.calendar]: data.calendar,
    [DB.transactions]: data.transactions,
    [DB.announcement]: announcementPages,
  };
  const pages = new Map(Object.values(databases).flat().map((p) => [p.id, p]));
  const children = new Map<string, any[]>(data.announcements.map((a, i) => [`announcement-${i}`, a.blocks]));
  const index = (blocks: any[]) => {
    for (const b of blocks) {
      if (b.children) {
        children.set(b.id, b.children);
        index(b.children);
      }
    }
  };
  data.announcements.forEach((a) => index(a.blocks));

  // 一頁只給 3 筆，順便走到分頁
  const paginate = (items: any[], cursor: string | null | undefined) => {
    const start = Number(cursor ?? 0);
    const next = start + 3;
    return { results: items.slice(start, next), has_more: next < items.length, next_cursor: next < items.length ? String(next) : null };
  };
  /** 跟 Notion 一樣：頁面上的 relation 只給前 25 筆。 */
  const truncate = (p: any) => ({
    ...p,
    properties: Object.fromEntries(
      Object.entries<any>(p.properties).map(([name, v]) => [
        name,
        v.type === 'relation' ? { ...v, relation: v.relation.slice(0, 25), has_more: v.relation.length > 25 } : v,
      ]),
    ),
  });

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/v1/', '').split('/');
    const cursor = url.searchParams.get('start_cursor');
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

    if (path[0] === 'databases' && path[2] === 'query') {
      const body = JSON.parse(String(init?.body));
      const result = paginate(databases[path[1]!]!, body.start_cursor);
      return json({ ...result, results: result.results.map(truncate) });
    }
    if (path[0] === 'databases' && path[1] === DB.people) {
      return json({ properties: { 付款: { relation: { database_id: DB.transactions } } } });
    }
    if (path[0] === 'pages' && path[2] === 'properties') {
      const property = Object.values<any>(pages.get(path[1]!)!.properties).find((v) => v.id === path[3]);
      return json(paginate(property.relation.map((r: { id: string }) => ({ relation: r })), cursor));
    }
    if (path[0] === 'blocks') {
      const blocks = children.get(path[1]!) ?? [];
      return json(paginate(blocks.map(({ children: _, ...b }) => b), cursor));
    }
    return new Response('not found', { status: 404 });
  };
}

export const noSleep = async (): Promise<void> => {};
