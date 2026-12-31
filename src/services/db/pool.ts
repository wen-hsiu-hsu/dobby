import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

// node-pg 預設把 bigint 回成字串、date 回成本地午夜的 Date（台北時區轉 ISO 會差一天）。
// 這裡的 id 和筆數遠小於 2^53；日期整個 bot 都用 'YYYY-MM-DD' 字串。
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000 });
// 閒置連線斷掉（資料庫重啟）時 pool 會丟 'error'，沒人接的話整個程序會掛掉
pool.on('error', (err) => logger.warn({ err }, 'Idle database connection failed'));

/**
 * 跑一句 SQL，回傳資料列。`/logs` 靠這裡的四種訊息和 `callId` 把一次呼叫併成
 * 一步（`routes/log-grouping.ts`），呼叫端用 `withPurpose` 標目的。
 * 參數和結果只記在 debug。
 */
export async function query<Row extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<Row[]> {
  const callId = randomBytes(3).toString('hex');
  const statement = sql.replace(/\s+/g, ' ').trim();
  logger.info({ sql: statement, callId }, 'DB query');
  logger.debug({ params, callId }, 'DB query payload');
  const startedAt = Date.now();
  try {
    const result = await pool.query<Row>(sql, params);
    logger.info({ callId, durationMs: Date.now() - startedAt, rowCount: result.rowCount }, 'DB query done');
    logger.debug({ callId, rows: result.rows }, 'DB query rows');
    return result.rows;
  } catch (err) {
    logger.error({ sql: statement, callId, durationMs: Date.now() - startedAt, err }, 'DB query failed');
    throw err;
  }
}

/** 還有查詢在跑或排隊。測試清表前要等沒人 await 的寫入結束（test-utils/database.ts）。 */
export function hasPendingQueries(): boolean {
  return pool.waitingCount > 0 || pool.idleCount < pool.totalCount;
}

export function closePool(): Promise<void> {
  return pool.end();
}
