import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test-utils/database.js';
import { query } from '../pool.js';

useTestDatabase();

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
});
