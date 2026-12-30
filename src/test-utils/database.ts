import { afterAll, beforeAll, beforeEach } from 'vitest';
import { env } from '../config/env.js';
import { closePool, query } from '../services/db/pool.js';
import { runSql, serverUrl, templateName } from './db-server.js';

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
