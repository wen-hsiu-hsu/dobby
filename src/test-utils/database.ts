import { afterAll, beforeAll, beforeEach } from 'vitest';
import { env } from '../config/env.js';
import { closePool, hasPendingQueries, query } from '../services/db/pool.js';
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
