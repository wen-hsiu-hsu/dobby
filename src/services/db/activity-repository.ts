import type { Activity } from '../../types/models.js';
import { getSeasonNameForDate } from '../../utils/date-utils.js';
import { withPurpose } from '../../utils/request-context.js';
import { query } from './pool.js';

interface GuestRow {
  /** 代報人的顯示名 */
  host: string;
  seq: number;
  hostIsSeasonMember: boolean;
}

/** 零打顯示名不存在資料庫，讀的時候組（docs/registration.md「Guest 命名規則」）。 */
function guestName({ host, seq, hostIsSeasonMember }: GuestRow): string {
  const prefix = hostIsSeasonMember ? `${host}的朋友` : host;
  return seq === 1 ? prefix : `${prefix} (${seq})`;
}

export function findByDate(date: string): Promise<Activity | null> {
  return withPurpose('查詢指定日期的活動資料', async () => {
    // 代報人算不算季租成員看活動日那一季，不看 `season_id`（ADR 0008）
    const [row] = await query<Omit<Activity, 'guests'> & { guests: GuestRow[] }>(
      `SELECT a.date, a.type = '打球暫停' AS "isPaused", a.courts,
         ARRAY(
           SELECT COALESCE(m.name, m.line_display_name, '')
           FROM leaves l JOIN members m ON m.id = l.member_id
           WHERE l.activity_id = a.id ORDER BY l.id
         ) AS absentees,
         COALESCE((
           SELECT json_agg(json_build_object(
             'host', COALESCE(m.name, m.line_display_name, ''),
             'seq', g.seq,
             'hostIsSeasonMember', EXISTS (
               SELECT 1 FROM season_members sm JOIN seasons s ON s.id = sm.season_id
               WHERE s.name = $2 AND sm.member_id = g.member_id
             )
           ) ORDER BY g.id)
           FROM guests g JOIN members m ON m.id = g.member_id
           WHERE g.activity_id = a.id
         ), '[]') AS guests
       FROM activities a WHERE a.date = $1`,
      [date, getSeasonNameForDate(date)],
    );
    return row ? { ...row, guests: row.guests.map(guestName) } : null;
  });
}

/** 一季真的會打球的日子（暫停週不算），給公告列日期用。 */
export function findPlayDates(seasonId: number): Promise<string[]> {
  return withPurpose('查詢本季所有打球日', async () => {
    const rows = await query<{ date: string }>(
      "SELECT date FROM activities WHERE season_id = $1 AND type <> '打球暫停' ORDER BY date",
      [seasonId],
    );
    return rows.map((r) => r.date);
  });
}
