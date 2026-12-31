import { withPurpose } from '../../utils/request-context.js';
import { query } from './pool.js';

/**
 * 有任何一季報名了、卻沒有同一人同一季的季租繳費。條件跟後台的 `SeasonMember::unpaid()` 一樣，
 * 兩邊都用 db/fixtures/owe-cases.sql 驗。照成員建立順序由新到舊排，跟舊版 Notion 查詢回傳的順序一樣（正式資料比對過）。
 */
export function findUnpaidNames(): Promise<string[]> {
  return withPurpose('查詢所有未結清費用的成員', async () => {
    const rows = await query<{ name: string }>(
      `SELECT COALESCE(m.name, m.line_display_name, '') AS name FROM members m
       WHERE EXISTS (
         SELECT 1 FROM season_members sm
         WHERE sm.member_id = m.id AND NOT EXISTS (
           SELECT 1 FROM transactions t
           WHERE t.member_id = sm.member_id AND t.season_id = sm.season_id AND t.category = '季租繳費'
         )
       )
       ORDER BY m.id DESC`,
    );
    return rows.map((r) => r.name);
  });
}
