// 匯入和對帳用的極簡 Notion 讀取：只讀不寫，每個請求間隔 400ms（Notion 約 3 req/s）。
// 刻意不 import src/services/notion/，P7 刪掉 bot 的 Notion 程式不影響這裡。
// 欄位不存在或型別不對一律丟錯：默默讀成空值的話，改過欄名的那一欄會整欄消失。

const NOTION_VERSION = '2022-06-28';
const BASE_URL = 'https://api.notion.com/v1';
const THROTTLE_MS = 400;
const MAX_ATTEMPTS = 5;
const RELATION_PAGE_LIMIT = 25;

/** 要搬的公告頁。`PAYMENT`（舊付款頁）不搬。 */
export const ANNOUNCEMENT_KEYS = ['NEWS_TEMPLATE', 'WELCOME_MESSAGE', 'INTRODUCE', 'NEW_SEASON'] as const;
export const PAYMENT_PAGE = 'PAYMENT_V2';

export interface Block {
  id: string;
  type: string;
  has_children?: boolean;
  children?: Block[];
  [key: string]: any;
}

export interface UserPage {
  id: string;
  createdTime: string;
  userId: string;
  customName: string;
  isAdmin: boolean;
  groups: string[];
  rooms: string[];
  messageCount: number;
  personIds: string[];
}
export interface PersonPage {
  id: string;
  name: string;
  /** Notion 公式 `結清` 的值。 */
  settled: boolean;
}
export interface SeasonPage {
  id: string;
  name: string;
  courts: number | null;
  guestFee: number | null;
  location: string;
  rentalCount: number | null;
  hourlyPrice: number | null;
  pricePerPerson: number | null;
  refundPerPerson: number | null;
  balance: number | null;
  note: string;
  memberIds: string[];
}
export interface NotionDate {
  start: string;
  end: string | null;
}
export interface CalendarPage {
  id: string;
  name: string;
  time: NotionDate | null;
  type: string | null;
  courts: number | null;
  note: string;
  seasonIds: string[];
  absenteeIds: string[];
  guests: string[];
}
export interface TransactionPage {
  id: string;
  title: string;
  time: NotionDate | null;
  category: string | null;
  income: number | null;
  expense: number | null;
  payerIds: string[];
  payerText: string;
  seasonIds: string[];
  note: string;
}
export interface Snapshot {
  users: UserPage[];
  people: PersonPage[];
  seasons: SeasonPage[];
  calendar: CalendarPage[];
  transactions: TransactionPage[];
  announcements: { name: string; blocks: Block[] }[];
  /** 「所有公告」裡不搬的頁面標題，只給報告列出。 */
  otherAnnouncements: string[];
}

export interface DatabaseIds {
  users: string;
  people: string;
  season: string;
  calendar: string;
  announcement: string;
}

export interface NotionClientOptions {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface Page {
  id: string;
  created_time?: string;
  properties: Record<string, { id: string; type: string; [key: string]: any }>;
}

interface Paginated<T> {
  results: T[];
  has_more: boolean;
  next_cursor: string | null;
}

export function createNotionClient(options: NotionClientOptions) {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastStartedAt = 0;
  let requests = 0;

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      const wait = lastStartedAt + THROTTLE_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastStartedAt = Date.now();
      requests++;
      let res: Response | undefined;
      let failure: unknown;
      try {
        res = await doFetch(`${BASE_URL}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(60_000),
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
        if (res.ok) return await res.json();
      } catch (err) {
        failure = err;
      }
      const retryable = failure !== undefined || res!.status === 429 || res!.status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) {
        if (failure !== undefined) throw failure;
        throw new Error(`Notion ${method} ${path} 失敗：HTTP ${res!.status} ${(await res!.text()).slice(0, 300)}`);
      }
      const retryAfter = Number(res?.headers.get('Retry-After'));
      await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** (attempt - 1));
    }
  }

  async function paginate<T>(fetchPage: (cursor: string | undefined) => Promise<Paginated<T>>): Promise<T[]> {
    const results: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await fetchPage(cursor);
      results.push(...page.results);
      cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined;
    } while (cursor);
    return results;
  }

  const queryString = (cursor: string | undefined) =>
    new URLSearchParams({ page_size: '100', ...(cursor ? { start_cursor: cursor } : {}) });

  return {
    get requests() {
      return requests;
    },

    /** 照建立時間排，重跑匯入時插入順序（和 id）才會一樣。 */
    queryDatabase: (id: string) =>
      paginate<Page>((cursor) =>
        call('POST', `/databases/${id}/query`, {
          page_size: 100,
          sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
      ),

    getDatabase: (id: string): Promise<any> => call('GET', `/databases/${id}`),

    /** relation 在頁面物件上只給前 25 筆，超過的要走分頁端點。 */
    async relation(page: Page, name: string): Promise<string[]> {
      const value = property(page, name, 'relation') as { id: string }[];
      const info = page.properties[name]!;
      if (!info.has_more && value.length < RELATION_PAGE_LIMIT) return value.map((r) => r.id);
      const items = await paginate<{ relation: { id: string } }>((cursor) =>
        call('GET', `/pages/${page.id}/properties/${info.id}?${queryString(cursor)}`),
      );
      return items.map((i) => i.relation.id);
    },

    async blocks(blockId: string): Promise<Block[]> {
      const blocks = await paginate<Block>((cursor) => call('GET', `/blocks/${blockId}/children?${queryString(cursor)}`));
      for (const block of blocks) {
        if (block.has_children) block.children = await this.blocks(block.id);
      }
      return blocks;
    },
  };
}

export type NotionClient = ReturnType<typeof createNotionClient>;

function property(page: Page, name: string, type: string): any {
  const value = page.properties[name];
  if (!value || value.type !== type) {
    throw new Error(`Notion 欄位「${name}」不存在或型別不是 ${type}（頁面 ${page.id}）`);
  }
  return value[type];
}

export const plainText = (richText: { plain_text?: string }[] | undefined): string =>
  (richText ?? []).map((r) => r.plain_text ?? '').join('');

const title = (p: Page, name: string): string => plainText(property(p, name, 'title'));
const text = (p: Page, name: string): string => plainText(property(p, name, 'rich_text'));
const num = (p: Page, name: string): number | null => property(p, name, 'number');
const select = (p: Page, name: string): string | null => property(p, name, 'select')?.name ?? null;
const multi = (p: Page, name: string): string[] => property(p, name, 'multi_select').map((s: { name: string }) => s.name);
const date = (p: Page, name: string): NotionDate | null => {
  const value = property(p, name, 'date');
  return value ? { start: value.start, end: value.end ?? null } : null;
};

export async function fetchSnapshot(client: NotionClient, ids: DatabaseIds): Promise<Snapshot> {
  const users: UserPage[] = [];
  for (const p of await client.queryDatabase(ids.users)) {
    users.push({
      id: p.id,
      createdTime: p.created_time ?? '',
      userId: title(p, 'user_id'),
      customName: text(p, 'Custom Name'),
      isAdmin: property(p, 'is_admin', 'checkbox'),
      groups: multi(p, 'groups'),
      rooms: multi(p, 'multi-chat'),
      messageCount: num(p, 'message_counts') ?? 0,
      personIds: await client.relation(p, 'Registered name'),
    });
  }

  const people: PersonPage[] = (await client.queryDatabase(ids.people)).map((p) => {
    const formula = property(p, '結清', 'formula');
    if (formula?.type !== 'boolean') throw new Error(`Notion 公式「結清」不是 boolean（頁面 ${p.id}）`);
    return { id: p.id, name: title(p, 'Name'), settled: formula.boolean === true };
  });

  const seasons: SeasonPage[] = [];
  for (const p of await client.queryDatabase(ids.season)) {
    seasons.push({
      id: p.id,
      name: title(p, '季租時段'),
      courts: num(p, '場地數'),
      guestFee: num(p, '零打費用'),
      location: text(p, '地點'),
      rentalCount: num(p, '租借次數 (2hrs)'),
      hourlyPrice: num(p, '每場/小時 定價'),
      pricePerPerson: num(p, '每人實際收費'),
      refundPerPerson: num(p, '季打退費'),
      balance: num(p, '結餘'),
      note: text(p, '備註'),
      memberIds: await client.relation(p, '報名人'),
    });
  }

  const calendar: CalendarPage[] = [];
  for (const p of await client.queryDatabase(ids.calendar)) {
    calendar.push({
      id: p.id,
      name: title(p, '名稱'),
      time: date(p, '時間'),
      type: select(p, '類型'),
      courts: num(p, '場地數'),
      note: text(p, '詳細內容'),
      seasonIds: await client.relation(p, '季度'),
      absenteeIds: await client.relation(p, '請假人'),
      guests: multi(p, '零打'),
    });
  }

  // 收支明細沒有環境變數（bot 不讀它），從人員清單 `付款` relation 指向的資料庫找。
  const transactionsDb = (await client.getDatabase(ids.people)).properties?.['付款']?.relation?.database_id;
  if (!transactionsDb) throw new Error('人員清單沒有「付款」relation，找不到收支明細資料庫');
  const transactions: TransactionPage[] = [];
  for (const p of await client.queryDatabase(transactionsDb)) {
    transactions.push({
      id: p.id,
      title: title(p, '-'),
      time: date(p, '時間'),
      category: select(p, '項目'),
      income: num(p, '收入'),
      expense: num(p, '支出'),
      payerIds: await client.relation(p, '付款｜人'),
      payerText: text(p, '付款｜明細'),
      seasonIds: await client.relation(p, '子項｜季租繳費'),
      note: text(p, '備註 (付款方式、付款人、時間)'),
    });
  }

  const announcements: Snapshot['announcements'] = [];
  const otherAnnouncements: string[] = [];
  const wanted = new Set<string>([...ANNOUNCEMENT_KEYS, PAYMENT_PAGE]);
  for (const p of await client.queryDatabase(ids.announcement)) {
    const name = title(p, 'Name');
    if (wanted.has(name)) announcements.push({ name, blocks: await client.blocks(p.id) });
    else otherAnnouncements.push(name);
  }

  return { users, people, seasons, calendar, transactions, announcements, otherAnnouncements };
}
