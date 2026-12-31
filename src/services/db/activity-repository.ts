import type { Activity } from '../../types/models.js';
import { getSeasonNameForDate } from '../../utils/date-utils.js';
import { guestPrefix } from '../../utils/guest-name.js';
import { withPurpose } from '../../utils/request-context.js';
import { query, transaction, type Query } from './pool.js';

// `changeByDate` 逾時丟這個；呼叫端只依賴 repository，不直接 import pool
export { TransactionTimeoutError } from './pool.js';

interface GuestRow {
  host: string;
  hostId: number;
  seq: number;
  hostIsSeasonMember: boolean;
}

interface LeaveRow {
  memberId: number;
  name: string;
}

interface ActivityRow {
  date: string;
  isPaused: boolean;
  courts: number | null;
  guests: GuestRow[];
  leaves: LeaveRow[];
}

function guestName({ host, seq, hostIsSeasonMember }: GuestRow): string {
  const prefix = guestPrefix(host, hostIsSeasonMember);
  return seq === 1 ? prefix : `${prefix} (${seq})`;
}

async function selectActivity(run: Query, date: string): Promise<ActivityRow | undefined> {
  // 代報人算不算季租成員看活動日那一季，不看 `season_id`（ADR 0008）
  const [row] = await run<ActivityRow>(
    `SELECT a.date, a.type = '打球暫停' AS "isPaused", a.courts,
       COALESCE((
         SELECT json_agg(json_build_object(
           'memberId', m.id,
           'name', COALESCE(m.name, m.line_display_name, '')
         ) ORDER BY l.id)
         FROM leaves l JOIN members m ON m.id = l.member_id
         WHERE l.activity_id = a.id
       ), '[]') AS leaves,
       COALESCE((
         SELECT json_agg(json_build_object(
           'host', COALESCE(m.name, m.line_display_name, ''),
           'hostId', m.id,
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
  return row;
}

function toActivity({ date, isPaused, courts, guests, leaves }: ActivityRow): Activity {
  return { date, isPaused, courts, guests: guests.map(guestName), absentees: leaves.map((l) => l.name) };
}

export function findByDate(date: string): Promise<Activity | null> {
  return withPurpose('查詢指定日期的活動資料', async () => {
    const row = await selectActivity(query, date);
    return row ? toActivity(row) : null;
  });
}

/** 鎖住的活動，加上這次操作的成員自己的狀態。 */
export interface LockedActivity extends Activity {
  /** 這個成員代報了幾位 */
  ownGuests: number;
  onLeave: boolean;
}

export type ActivityChange =
  | { type: 'addGuests'; count: number }
  /** 從序號最大的開始刪 */
  | { type: 'removeGuests'; count: number }
  | { type: 'setLeave'; absent: boolean };

function applyChange(run: Query, activityId: number, memberId: number, change: ActivityChange): Promise<unknown> {
  switch (change.type) {
    case 'addGuests':
      return withPurpose('新增零打', () =>
        run(
          `INSERT INTO guests (activity_id, member_id, seq)
           SELECT $1::bigint, $2::bigint,
             COALESCE((SELECT max(seq) FROM guests WHERE activity_id = $1 AND member_id = $2), 0) + n
           FROM generate_series(1, $3::int) AS n`,
          [activityId, memberId, change.count],
        ),
      );
    case 'removeGuests':
      return withPurpose('取消零打', () =>
        run(
          `DELETE FROM guests WHERE id IN (
             SELECT id FROM guests WHERE activity_id = $1 AND member_id = $2 ORDER BY seq DESC LIMIT $3
           )`,
          [activityId, memberId, change.count],
        ),
      );
    case 'setLeave':
      return change.absent
        ? withPurpose('新增請假', () =>
            run('INSERT INTO leaves (activity_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [activityId, memberId]),
          )
        : withPurpose('取消請假', () =>
            run('DELETE FROM leaves WHERE activity_id = $1 AND member_id = $2', [activityId, memberId]),
          );
  }
}

interface ChangeRequest {
  date: string;
  memberId: number;
  /** 超過這個時間就放棄，什麼都不寫（`pool.ts` 的 `transaction`） */
  deadline: number;
  /** 拿到活動的列鎖時呼叫 */
  onLocked: () => void;
}

/**
 * 在一個 transaction 裡鎖住活動列、把鎖住的名單交給 `decide`、套用它回傳的 `change`。
 * 回傳寫入前後的名單；這天沒有活動回 null。同一天的寫入因此一個接一個（後台新增、
 * 刪除零打鎖的是同一列）。
 */
export function changeByDate<D extends { change?: ActivityChange | undefined }>(
  { date, memberId, deadline, onLocked }: ChangeRequest,
  decide: (locked: LockedActivity) => D,
): Promise<{ before: LockedActivity; after: Activity; decision: D } | null> {
  return withPurpose('鎖定活動並修改名單', () =>
    transaction(deadline, async (run) => {
      const [locked] = await run<{ id: number }>('SELECT id FROM activities WHERE date = $1 FOR UPDATE', [date]);
      if (!locked) return null;
      onLocked();

      // 名單要在拿到鎖「之後」另一句查：併進上面那句的話，子查詢讀的是開始等鎖時的快照，
      // 會漏掉前一個人剛寫入的資料而超賣（ADR 0028）。
      const row = (await selectActivity(run, date))!;
      const before: LockedActivity = {
        ...toActivity(row),
        ownGuests: row.guests.filter((g) => g.hostId === memberId).length,
        onLeave: row.leaves.some((l) => l.memberId === memberId),
      };
      const decision = decide(before);
      if (!decision.change) return { before, after: before, decision };

      await applyChange(run, locked.id, memberId, decision.change);
      return { before, after: toActivity((await selectActivity(run, date))!), decision };
    }),
  );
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
