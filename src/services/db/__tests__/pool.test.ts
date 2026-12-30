import { describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test-utils/database.js';
import { logger } from '../../../utils/logger.js';
import { groupPairedEntries } from '../../../routes/log-grouping.js';
import type { LogEntry } from '../../../utils/log-reader.js';
import { query } from '../pool.js';

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

/** 這次呼叫記下的 log 行，依記錄順序排成 log 檔裡的樣子。 */
function loggedEntries(): LogEntry[] {
  const calls = [vi.mocked(logger.debug), vi.mocked(logger.info), vi.mocked(logger.error)].flatMap((fn) =>
    fn.mock.calls.map((args, i) => ({
      order: fn.mock.invocationCallOrder[i]!,
      entry: { level: 30, time: 0, msg: args[1], ...(args[0] as object) } as LogEntry,
    })),
  );
  return calls.sort((a, b) => a.order - b.order).map((c) => c.entry);
}

describe('query', () => {
  it('returns bigint ids and counts as numbers', async () => {
    await query("INSERT INTO members (name) VALUES ('甲'), ('乙')");

    expect(await query('SELECT id FROM members ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }]);
    expect(await query('SELECT count(*) AS n FROM members')).toEqual([{ n: 2 }]);
  });

  it('returns date columns as the stored YYYY-MM-DD string, not a timezone-shifted Date', async () => {
    await query("INSERT INTO activities (date, start_time, end_time) VALUES ('2026-05-09', '20:00', '22:00')");

    expect(await query('SELECT date, start_time FROM activities')).toEqual([{ date: '2026-05-09', start_time: '20:00:00' }]);
  });

  it('rejects with the database error', async () => {
    await expect(query('SELECT * FROM no_such_table')).rejects.toThrow('no_such_table');
  });

  it('logs lines that /logs pairs into one database step per query', async () => {
    vi.clearAllMocks();
    await query('SELECT $1::int AS n', [7]);
    await query('SELECT * FROM no_such_table').catch(() => {});

    const rows = groupPairedEntries(loggedEntries());

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      source: 'db',
      path: 'SELECT $1::int AS n',
      requestPayload: { params: [7] },
      responsePayload: { rows: [{ n: 7 }] },
    });
    expect(rows[1]).toMatchObject({ source: 'db', path: 'SELECT * FROM no_such_table' });
    expect((rows[1] as { error?: unknown }).error).toBeDefined();
  });
});
