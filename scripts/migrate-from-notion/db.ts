// Dataset 寫進 Postgres、再讀回同一個形狀。只碰搬移的那幾張表，不動後台帳號 users 和 migrations。

import pg from 'pg';
import { TABLE_NAMES, type Dataset } from './transform.js';

/** 本機和 docker compose 的服務名。避免把匯入（會清空整批表）指到正式資料庫。 */
const ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1', 'db'];

export function databaseClient(url: string | undefined): pg.Client {
  if (!url) throw new Error('缺少 DATABASE_URL');
  const client = new pg.Client({ connectionString: url });
  // 看 pg 實際要連的主機：`?host=` 和 PGHOST 都會蓋掉網址上寫的那個
  if (!ALLOWED_HOSTS.includes(client.host)) {
    throw new Error(`DATABASE_URL 要連的主機是 ${client.host}，只允許 ${ALLOWED_HOSTS.join('、')}`);
  }
  return client;
}

/** 在一個 transaction 裡清空再重灌；中途失敗資料庫維持原狀。 */
export async function writeDataset(client: pg.Client, data: Dataset): Promise<void> {
  const insert = async (table: string, row: Record<string, unknown>): Promise<number> => {
    const columns = Object.keys(row);
    const placeholders = columns.map((_, i) => `$${i + 1}`);
    const { rows } = await client.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      Object.values(row),
    );
    return Number(rows[0].id);
  };

  await client.query('BEGIN');
  try {
    await client.query(`TRUNCATE ${Object.values(TABLE_NAMES).join(', ')} RESTART IDENTITY`);

    const memberIds: number[] = [];
    for (const m of data.members) {
      memberIds.push(
        await insert('members', {
          line_user_id: m.lineUserId,
          name: m.name,
          line_display_name: m.lineDisplayName,
          is_admin: m.isAdmin,
          line_groups: m.lineGroups,
          line_rooms: m.lineRooms,
          message_count: m.messageCount,
        }),
      );
    }
    const member = (index: number | null) => (index === null ? null : memberIds[index]);

    const seasonIds: number[] = [];
    for (const s of data.seasons) {
      seasonIds.push(
        await insert('seasons', {
          name: s.name,
          default_courts: s.defaultCourts,
          guest_fee: s.guestFee,
          location: s.location,
          rental_count: s.rentalCount,
          court_hourly_price: s.courtHourlyPrice,
          price_per_person: s.pricePerPerson,
          refund_per_person: s.refundPerPerson,
          balance: s.balance,
          note: s.note,
        }),
      );
    }
    const season = (index: number | null) => (index === null ? null : seasonIds[index]);

    for (const r of data.seasonMembers) {
      await insert('season_members', { season_id: season(r.season), member_id: member(r.member) });
    }

    const activityIds: number[] = [];
    for (const a of data.activities) {
      activityIds.push(
        await insert('activities', {
          date: a.date,
          start_time: a.startTime,
          end_time: a.endTime,
          type: a.type,
          season_id: season(a.season),
          courts: a.courts,
          note: a.note,
        }),
      );
    }

    for (const l of data.leaves) {
      await insert('leaves', { activity_id: activityIds[l.activity], member_id: member(l.member) });
    }
    for (const g of data.guests) {
      await insert('guests', { activity_id: activityIds[g.activity], member_id: member(g.member), seq: g.seq });
    }
    for (const t of data.transactions) {
      await insert('transactions', {
        occurred_on: t.occurredOn,
        category: t.category,
        income: t.income,
        expense: t.expense,
        member_id: member(t.member),
        payer_text: t.payerText,
        season_id: season(t.season),
        note: t.note,
      });
    }
    for (const a of data.announcements) {
      await insert('announcements', { key: a.key, body_markdown: a.bodyMarkdown });
    }
    for (const p of data.paymentMethods) {
      await insert('payment_methods', { name: p.name, account: p.account, note: p.note, sort_order: p.sortOrder });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

export async function readDataset(client: pg.Client): Promise<Dataset> {
  const select = async (sql: string): Promise<any[]> => (await client.query(sql)).rows;
  const indexById = (rows: { id: string }[]) => new Map(rows.map((r, i) => [r.id, i]));

  const members = await select('SELECT * FROM members ORDER BY id');
  const seasons = await select('SELECT * FROM seasons ORDER BY id');
  const activities = await select(
    'SELECT id, date::text AS date, start_time::text, end_time::text, type, season_id, courts, note FROM activities ORDER BY id',
  );
  const memberIndex = indexById(members);
  const seasonIndex = indexById(seasons);
  const activityIndex = indexById(activities);
  const member = (id: string | null) => (id === null ? null : memberIndex.get(id)!);
  const season = (id: string | null) => (id === null ? null : seasonIndex.get(id)!);

  return {
    members: members.map((m) => ({
      lineUserId: m.line_user_id,
      name: m.name,
      lineDisplayName: m.line_display_name,
      isAdmin: m.is_admin,
      lineGroups: m.line_groups,
      lineRooms: m.line_rooms,
      messageCount: m.message_count,
    })),
    seasons: seasons.map((s) => ({
      name: s.name,
      defaultCourts: s.default_courts,
      guestFee: s.guest_fee,
      location: s.location,
      rentalCount: Number(s.rental_count),
      courtHourlyPrice: s.court_hourly_price,
      pricePerPerson: s.price_per_person,
      refundPerPerson: s.refund_per_person,
      balance: s.balance,
      note: s.note,
    })),
    seasonMembers: (await select('SELECT season_id, member_id FROM season_members ORDER BY id')).map((r) => ({
      season: season(r.season_id)!,
      member: member(r.member_id)!,
    })),
    activities: activities.map((a) => ({
      date: a.date,
      startTime: a.start_time.slice(0, 5),
      endTime: a.end_time.slice(0, 5),
      type: a.type,
      season: season(a.season_id),
      courts: a.courts,
      note: a.note,
    })),
    leaves: (await select('SELECT activity_id, member_id FROM leaves ORDER BY id')).map((r) => ({
      activity: activityIndex.get(r.activity_id)!,
      member: member(r.member_id)!,
    })),
    guests: (await select('SELECT activity_id, member_id, seq FROM guests ORDER BY id')).map((r) => ({
      activity: activityIndex.get(r.activity_id)!,
      member: member(r.member_id)!,
      seq: r.seq,
    })),
    transactions: (
      await select(
        'SELECT occurred_on::text AS occurred_on, category, income, expense, member_id, payer_text, season_id, note FROM transactions ORDER BY id',
      )
    ).map((t) => ({
      occurredOn: t.occurred_on,
      category: t.category,
      income: t.income,
      expense: t.expense,
      member: member(t.member_id),
      payerText: t.payer_text,
      season: season(t.season_id),
      note: t.note,
    })),
    announcements: (await select('SELECT key, body_markdown FROM announcements ORDER BY key')).map((a) => ({
      key: a.key,
      bodyMarkdown: a.body_markdown,
    })),
    paymentMethods: (await select('SELECT name, account, note, sort_order FROM payment_methods ORDER BY sort_order')).map(
      (p) => ({ name: p.name, account: p.account, note: p.note, sortOrder: p.sort_order }),
    ),
  };
}
