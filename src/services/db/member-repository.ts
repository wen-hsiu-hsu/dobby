import { withPurpose } from '../../utils/request-context.js';
import type { AccountMember, Member } from '../../types/models.js';
import { query } from './pool.js';

const SELECT_MEMBER = `SELECT id, line_user_id AS "lineUserId", name, line_display_name AS "lineDisplayName",
  is_admin AS "isAdmin", line_groups AS "lineGroups" FROM members`;

export function findByLineUserId(lineUserId: string): Promise<Member | null> {
  return withPurpose('依 LINE userId 查詢成員', async () => {
    const [row] = await query<Member>(`${SELECT_MEMBER} WHERE line_user_id = $1`, [lineUserId]);
    return row ?? null;
  });
}

export function findByName(name: string): Promise<Member | null> {
  return withPurpose('依名冊名查詢成員', async () => {
    const [row] = await query<Member>(`${SELECT_MEMBER} WHERE name = $1`, [name]);
    return row ?? null;
  });
}

/** 有多位管理員時固定取 id 最小的。沒有 LINE 帳號的管理員 @ 不到，略過。 */
export function findAdmin(): Promise<AccountMember | null> {
  return withPurpose('查詢管理員帳號', async () => {
    const [row] = await query<AccountMember>(
      `${SELECT_MEMBER} WHERE is_admin AND line_user_id IS NOT NULL ORDER BY id LIMIT 1`,
    );
    return row ?? null;
  });
}

export function findAccounts(): Promise<AccountMember[]> {
  return withPurpose('查詢全部有 LINE 帳號的成員', () =>
    query<AccountMember>(`${SELECT_MEMBER} WHERE line_user_id IS NOT NULL ORDER BY id`),
  );
}

/** 在哪裡看到這個帳號。`isMessage` 是 false 表示加入群組，不算一次發言。 */
export interface Sighting {
  groupId?: string | undefined;
  roomId?: string | undefined;
  isMessage: boolean;
}

/**
 * 帳號已經有成員列就記下群組、聊天室和發言數，回 true；沒有回 false。
 * 一句 UPDATE 完成合併和累加，同一人的多則訊息同時進來也不會互相蓋掉。
 */
export function recordSighting(lineUserId: string, sighting: Sighting): Promise<boolean> {
  return withPurpose('記錄成員的發言與群組', async () => {
    const rows = await query(
      `UPDATE members SET
         line_groups = CASE WHEN $2::text IS NULL OR $2 = ANY(line_groups) THEN line_groups ELSE array_append(line_groups, $2) END,
         line_rooms = CASE WHEN $3::text IS NULL OR $3 = ANY(line_rooms) THEN line_rooms ELSE array_append(line_rooms, $3) END,
         message_count = message_count + $4,
         updated_at = now()
       WHERE line_user_id = $1
       RETURNING id`,
      [lineUserId, sighting.groupId ?? null, sighting.roomId ?? null, sighting.isMessage ? 1 : 0],
    );
    return rows.length > 0;
  });
}

export interface CreatedMember {
  id: number;
  /** `taken`：名冊上已經有人叫這個名字；`none`：查不到顯示名稱。兩者的名冊名都留空。 */
  rosterName: 'set' | 'taken' | 'none';
}

/**
 * 替第一次看到的 LINE 帳號建一列，名冊名先填顯示名。同名的人可能是另一個人，
 * 名冊名留空讓管理員決定要不要合併。這個帳號已經有列（別的事件剛建好）時回 null。
 */
export function createFromLine(
  lineUserId: string,
  displayName: string | null,
  sighting: Sighting,
): Promise<CreatedMember | null> {
  return withPurpose('建立新成員', async () => {
    const insert = (name: string | null, onConflict: string) =>
      query<{ id: number }>(
        `INSERT INTO members (line_user_id, name, line_display_name, line_groups, line_rooms, message_count)
         VALUES ($1, $2, $3, $4, $5, $6)
         ${onConflict} DO NOTHING
         RETURNING id`,
        [
          lineUserId,
          name,
          displayName ?? lineUserId,
          sighting.groupId ? [sighting.groupId] : [],
          sighting.roomId ? [sighting.roomId] : [],
          sighting.isMessage ? 1 : 0,
        ],
      );

    if (displayName !== null) {
      // 不指定欄位：撞到帳號或名冊名都不寫入
      const [row] = await insert(displayName, 'ON CONFLICT');
      if (row) return { id: row.id, rosterName: 'set' };
    }
    const [row] = await insert(null, 'ON CONFLICT (line_user_id)');
    return row ? { id: row.id, rosterName: displayName === null ? 'none' : 'taken' } : null;
  });
}

export function updateLineDisplayName(id: number, displayName: string): Promise<void> {
  return withPurpose('更新成員的 LINE 顯示名稱', async () => {
    await query('UPDATE members SET line_display_name = $2, updated_at = now() WHERE id = $1', [id, displayName]);
  });
}
