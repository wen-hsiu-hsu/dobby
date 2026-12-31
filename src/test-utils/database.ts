import { afterAll, beforeAll, beforeEach } from 'vitest';
import { env } from '../config/env.js';
import { closePool, hasPendingQueries, query } from '../services/db/pool.js';
import { formatDate, getNextSaturday, getSeasonNameForDate } from '../utils/date-utils.js';
import { runSql, serverUrl, templateName } from './db-server.js';

// 在任何測試裝假時鐘之前先留一份
const realSetTimeout = globalThis.setTimeout;

/**
 * 給這個測試檔一個自己的資料庫（從範本複製，結構同 db/schema.sql），每個測試前清空。
 * 在測試檔最上層呼叫一次。資料庫名稱由 setup.ts 放進 DATABASE_URL。
 */
export function useTestDatabase(): void {
  const name = new URL(env.DATABASE_URL).pathname.slice(1);
  const maintenance = new URL(serverUrl()).pathname.slice(1);

  beforeAll(async () => {
    await runSql(maintenance, `CREATE DATABASE ${name} TEMPLATE ${templateName()}`);
  });

  beforeEach(async () => {
    // 上一個測試沒 await 的寫入（message-handler 對已知成員的 trackUser）要先跑完，
    // 不然它可能落在清表之後，查不到成員就建一筆，撞到這個測試放的資料
    while (hasPendingQueries()) await new Promise((resolve) => realSetTimeout(resolve, 5));
    const [{ tables }] = await query<{ tables: string }>(
      "SELECT string_agg(quote_ident(tablename), ', ') AS tables FROM pg_tables WHERE schemaname = 'public'",
    ) as [{ tables: string }];
    await query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await closePool();
    await runSql(maintenance, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
}

export async function seedAnnouncements(bodies: Record<string, string>): Promise<void> {
  for (const [key, body] of Object.entries(bodies)) {
    await query('INSERT INTO announcements (key, body_markdown) VALUES ($1, $2)', [key, body]);
  }
}

export async function seedPaymentMethods(...methods: Array<[name: string, account?: string, note?: string]>): Promise<void> {
  for (const [index, [name, account, note]] of methods.entries()) {
    await query('INSERT INTO payment_methods (name, account, note, sort_order) VALUES ($1, $2, $3, $4)', [
      name, account ?? null, note ?? null, index,
    ]);
  }
}

export interface MemberSeed {
  lineUserId?: string;
  name?: string;
  lineDisplayName?: string;
  isAdmin?: boolean;
  lineGroups?: string[];
}

/** 跟 fixtures/people.json 同一批人：Alice 連了 LINE 帳號 `user-alice`，Bob 只在名冊上。 */
export const ALICE: MemberSeed = { lineUserId: 'user-alice', name: 'Alice' };
export const BOB: MemberSeed = { name: 'Bob' };

export async function seedMembers(...members: MemberSeed[]): Promise<void> {
  for (const m of members) {
    await query(
      'INSERT INTO members (line_user_id, name, line_display_name, is_admin, line_groups) VALUES ($1, $2, $3, $4, $5)',
      [m.lineUserId ?? null, m.name ?? null, m.lineDisplayName ?? null, m.isAdmin ?? false, m.lineGroups ?? []],
    );
  }
}

/** 成員用名冊名指定，沒有名冊名的用 LINE 顯示名；要先 `seedMembers`。 */
async function memberId(who: string): Promise<number> {
  const [row] = await query<{ id: number }>('SELECT id FROM members WHERE COALESCE(name, line_display_name) = $1', [who]);
  if (!row) throw new Error(`測試沒有先放成員「${who}」`);
  return row.id;
}

export interface SeasonSeed {
  name: string;
  /** 照這個順序加入 */
  members?: string[];
  courts?: number;
  guestFee?: number;
  location?: string;
  weekCounts?: number;
  courtPricePerHour?: number;
  actualFeePerPerson?: number | null;
  refundPerPerson?: number | null;
  balance?: number | null;
}

export async function seedSeason(season: SeasonSeed): Promise<number> {
  const [{ id }] = await query<{ id: number }>(
    `INSERT INTO seasons (name, default_courts, guest_fee, location, rental_count, court_hourly_price,
       price_per_person, refund_per_person, balance)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      season.name, season.courts ?? 2, season.guestFee ?? 170, season.location ?? '', season.weekCounts ?? 0,
      season.courtPricePerHour ?? 450, season.actualFeePerPerson ?? null, season.refundPerPerson ?? null,
      season.balance ?? null,
    ],
  ) as [{ id: number }];
  for (const who of season.members ?? []) {
    await query('INSERT INTO season_members (season_id, member_id) VALUES ($1, $2)', [id, await memberId(who)]);
  }
  return id;
}

/** 下週六那一季，成員是 `ALICE` 和 `BOB`（對應行事曆和人員清單 fixture）。要先 `seedMembers(ALICE, BOB)`。 */
export function seedEventSeason(overrides: Partial<SeasonSeed> = {}): Promise<number> {
  const name = getSeasonNameForDate(formatDate(getNextSaturday()));
  return seedSeason({ name, members: ['Alice', 'Bob'], courts: 3, guestFee: 200, ...overrides });
}

export interface ActivitySeed {
  date: string;
  paused?: boolean;
  courts?: number;
  seasonId?: number;
  /** 代報的人和序號（預設 1），照這個順序加入 */
  guests?: Array<[who: string, seq?: number]>;
  absentees?: string[];
}

export async function seedActivity(activity: ActivitySeed): Promise<void> {
  const [{ id }] = await query<{ id: number }>(
    `INSERT INTO activities (date, start_time, end_time, type, season_id, courts)
     VALUES ($1, '20:00', '22:00', $2, $3, $4) RETURNING id`,
    [activity.date, activity.paused ? '打球暫停' : '打球', activity.seasonId ?? null, activity.courts ?? null],
  ) as [{ id: number }];
  for (const [who, seq = 1] of activity.guests ?? []) {
    await query('INSERT INTO guests (activity_id, member_id, seq) VALUES ($1, $2, $3)', [id, await memberId(who), seq]);
  }
  for (const who of activity.absentees ?? []) {
    await query('INSERT INTO leaves (activity_id, member_id) VALUES ($1, $2)', [id, await memberId(who)]);
  }
}
