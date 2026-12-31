// 測試用 Postgres 伺服器的位址和範本資料庫。globalSetup 也會 import 這支，所以不能依賴
// src/config/env.ts（那時測試用的環境變數還沒設）。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

export const LOCAL_CONTAINER = 'dobby-test-db';
export const LOCAL_PORT = 55432;

export function serverUrl(): string {
  return process.env['TEST_DATABASE_URL'] ?? `postgres://dobby:dobby@127.0.0.1:${LOCAL_PORT}/postgres`;
}

export function databaseUrl(database: string): string {
  const url = new URL(serverUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

export function schemaSql(): string {
  return readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8');
}

/** 名稱帶 schema.sql 的雜湊：schema 一改就建新的範本，多份工作目錄同時跑也不會互相蓋掉。 */
export function templateName(): string {
  return `dobby_schema_${createHash('sha256').update(schemaSql()).digest('hex').slice(0, 12)}`;
}

export async function runSql(database: string, ...statements: string[]): Promise<pg.QueryResult[]> {
  const client = new pg.Client({ connectionString: databaseUrl(database), connectionTimeoutMillis: 3000 });
  await client.connect();
  try {
    const results: pg.QueryResult[] = [];
    for (const statement of statements) results.push(await client.query(statement));
    return results;
  } finally {
    await client.end();
  }
}
