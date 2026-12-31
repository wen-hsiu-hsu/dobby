// 重新讀一次 Notion，跟 Postgres 逐項比對。全部相同回 0，有差異回 1。用法見 README.md。
// 兩層檢查：
//   1. 照 Notion 原始欄位和 SQL 各算一次再比（筆數、欠費名單、零打顯示名、請假人、報名人）。
//   2. 每張表每一欄和「這次讀到的 Notion 應該匯成什麼」比，抓寫壞或事後被改的列。

import { parseArgs } from 'node:util';
import type pg from 'pg';
import { readGuestMap, readNotion, runIfMain, taipeiToday, type Deps } from './cli.js';
import { databaseClient, readDataset } from './db.js';
import type { CalendarPage, Snapshot } from './notion.js';
import {
  formatReport,
  guestDisplay,
  splitGuest,
  TABLE_NAMES,
  taipeiDateTime,
  transform,
  type Dataset,
  type GuestMap,
  type Transformed,
} from './transform.js';

export interface ReconcileOptions {
  today: string;
  /** 放行已經過去的活動裡只差「的朋友」的零打（季租身分後來變了；bot 只回覆本週的名單）。 */
  allowPastDisplayDiff: boolean;
}

export interface Reconciliation {
  ok: boolean;
  report: string;
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

/** a 有、b 沒有的（重複值照次數算）。 */
function minus(a: string[], b: string[]): string[] {
  const remaining = new Map<string, number>();
  for (const v of b) remaining.set(v, (remaining.get(v) ?? 0) + 1);
  return a.filter((v) => {
    const count = remaining.get(v) ?? 0;
    if (count > 0) remaining.set(v, count - 1);
    return count === 0;
  });
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

const calendarByDate = (snapshot: Snapshot): Map<string, CalendarPage[]> =>
  groupBy(
    snapshot.calendar.filter((p) => p.time),
    (p) => taipeiDateTime(p.time!.start).date,
  );

/** 各表應有筆數，盡量直接從 Notion 原始資料數。members = 名冊數＋沒連名冊的帳號數。 */
function expectedCounts(snapshot: Snapshot, expected: Transformed): Record<keyof Dataset, number> {
  const personIds = new Set(snapshot.people.map((p) => p.id));
  const known = (ids: string[]) => unique(ids).filter((id) => personIds.has(id));
  const users = [...groupBy(snapshot.users.filter((u) => u.userId), (u) => u.userId).values()];
  // 每個帳號最多併進一個名冊列，每個名冊列最多併一個帳號
  const merged = new Set(users.flatMap((pages) => known(pages.flatMap((p) => p.personIds)).slice(0, 1)));
  const seasons = snapshot.seasons.filter((s) => s.name);
  const days = [...calendarByDate(snapshot).values()].filter((pages) =>
    pages.some((p) => !['繳費', '報名'].includes(p.type ?? '') || p.guests.length > 0 || p.absenteeIds.length > 0),
  );
  const notImported = expected.guests.filter((g) => g.via === 'skipped' || g.via === 'unmatched').length;
  const emptyTransactions = expected.issues.filter((i) => i.category === '收支明細整列空白，不匯入').length;
  return {
    members: snapshot.people.length + users.length - merged.size,
    seasons: seasons.length,
    seasonMembers: seasons.reduce((sum, s) => sum + known(s.memberIds).length, 0),
    activities: days.length,
    leaves: days.reduce((sum, pages) => sum + known(pages.flatMap((p) => p.absenteeIds)).length, 0),
    guests: days.flat().reduce((sum, p) => sum + p.guests.length, 0) - notImported,
    transactions: snapshot.transactions.length - emptyTransactions,
    announcements: expected.data.announcements.length,
    paymentMethods: expected.data.paymentMethods.length,
  };
}

/** 一張表的每一列轉成不含資料庫 id 的字串，兩邊才能比。 */
function canonical(d: Dataset): Record<keyof Dataset, string[]> {
  const row = (value: object) => JSON.stringify(value, Object.keys(value).sort());
  const member = (i: number | null) => {
    if (i === null) return null;
    const m = d.members[i]!;
    return m.lineUserId ?? m.name ?? `（無名）${m.lineDisplayName}`;
  };
  const season = (i: number | null) => (i === null ? null : d.seasons[i]!.name);
  /** 名單的順序就是 bot 列出的順序，所以每列帶上在那一季／那場活動裡的位置。 */
  const ordered = <T>(rows: T[], parent: (r: T) => string, describe: (r: T) => object) =>
    [...groupBy(rows, parent)].flatMap(([key, group]) => group.map((r, position) => row({ key, position, ...describe(r) })));

  return {
    // message_count 由 bot 持續累加，另外比
    members: d.members.map(({ messageCount: _, ...m }) => row(m)),
    seasons: d.seasons.map(row),
    seasonMembers: ordered(d.seasonMembers, (r) => season(r.season)!, (r) => ({ member: member(r.member) })),
    activities: d.activities.map((a) => row({ ...a, season: season(a.season) })),
    leaves: ordered(d.leaves, (r) => d.activities[r.activity]!.date, (r) => ({ member: member(r.member) })),
    guests: ordered(d.guests, (r) => d.activities[r.activity]!.date, (r) => ({ member: member(r.member), seq: r.seq })),
    transactions: d.transactions.map((t) => row({ ...t, member: member(t.member), season: season(t.season) })),
    announcements: d.announcements.map(row),
    paymentMethods: d.paymentMethods.map(row),
  };
}

export async function reconcile(
  snapshot: Snapshot,
  guestMap: GuestMap,
  database: pg.Client,
  options: ReconcileOptions,
): Promise<Reconciliation> {
  const expected = transform(snapshot, guestMap, options.today);
  if (expected.issues.some((i) => i.blocking)) {
    return { ok: false, report: `${formatReport(expected)}\n\nNotion 資料有阻擋問題，先修好再對帳` };
  }
  const actual = await readDataset(database);
  const query = async (sql: string): Promise<any[]> => (await database.query(sql)).rows;
  const lines: string[] = [];
  let failures = 0;
  const check = (title: string, differences: string[]) => {
    failures += differences.length;
    lines.push(`${differences.length === 0 ? 'OK  ' : '不符'} ${title}`, ...differences.map((d) => `       ${d}`));
  };
  const info: string[] = [];

  const counts = expectedCounts(snapshot, expected);
  const countDifferences: string[] = [];
  lines.push('各表筆數（Notion → Postgres）');
  for (const [key, table] of Object.entries(TABLE_NAMES) as [keyof Dataset, string][]) {
    const found = actual[key].length;
    lines.push(`  ${table}: ${counts[key]} → ${found}`);
    if (found !== counts[key]) countDifferences.push(`${table} 應有 ${counts[key]}，實際 ${found}`);
  }
  check('各表筆數', countDifferences);

  const nameOf = new Map(snapshot.people.map((p) => [p.id, p.name]));
  const names = (ids: string[]) => unique(ids).flatMap((id) => nameOf.get(id) ?? []);
  const sqlName = "COALESCE(m.name, m.line_display_name, '')";

  const unsettled = snapshot.people.filter((p) => !p.settled).map((p) => p.name);
  const owing = (
    await query(`
      SELECT ${sqlName} AS name FROM members m
      WHERE EXISTS (
        SELECT 1 FROM season_members sm
        WHERE sm.member_id = m.id AND NOT EXISTS (
          SELECT 1 FROM transactions t
          WHERE t.member_id = sm.member_id AND t.season_id = sm.season_id AND t.category = '季租繳費'))`)
  ).map((r) => r.name as string);
  check(`欠費名單（結清 = false，Notion ${unsettled.length} 人）`, [
    ...minus(unsettled, owing).map((n) => `Notion 有、SQL 沒有：${n}`),
    ...minus(owing, unsettled).map((n) => `SQL 有、Notion 沒有：${n}`),
  ]);

  /** 同一組 key 的名單要一模一樣，含順序。 */
  const compareLists = (wanted: Map<string, string[]>, rows: { key: string; name: string }[]) => {
    const found = groupBy(rows, (r) => r.key);
    return unique([...wanted.keys(), ...found.keys()]).flatMap((key) => {
      const a = JSON.stringify(wanted.get(key) ?? []);
      const b = JSON.stringify((found.get(key) ?? []).map((r) => r.name));
      return a === b ? [] : [`${key}：Notion ${a}，Postgres ${b}`];
    });
  };

  const days = calendarByDate(snapshot);
  check(
    '每個活動的請假人',
    compareLists(
      new Map([...days].map(([date, pages]) => [date, names(pages.flatMap((p) => p.absenteeIds))])),
      await query(`
        SELECT a.date::text AS key, ${sqlName} AS name FROM leaves l
        JOIN activities a ON a.id = l.activity_id JOIN members m ON m.id = l.member_id
        ORDER BY a.date, l.id`),
    ),
  );
  check(
    '每季的報名人',
    compareLists(
      new Map(snapshot.seasons.filter((s) => s.name).map((s) => [s.name, names(s.memberIds)])),
      await query(`
        SELECT s.name AS key, ${sqlName} AS name FROM season_members sm
        JOIN seasons s ON s.id = sm.season_id JOIN members m ON m.id = sm.member_id
        ORDER BY s.id, sm.id`),
    ),
  );

  // 零打顯示名：SQL 端照 bot 的規則組字串，跟 Notion 原字串比
  const rebuilt = groupBy(
    await query(`
      SELECT a.date::text AS date, ${sqlName} AS name, g.seq, EXISTS (
        SELECT 1 FROM season_members sm JOIN seasons s ON s.id = sm.season_id
        WHERE sm.member_id = g.member_id AND s.name = to_char(a.date, 'YYYY-"Q"Q')
      ) AS is_season_member
      FROM guests g JOIN activities a ON a.id = g.activity_id JOIN members m ON m.id = g.member_id
      ORDER BY a.date, g.id`),
    (r) => r.date as string,
  );
  const nameAndSeq = (text: string) => {
    const { name, seq } = splitGuest(text);
    return `${name} ${seq}`;
  };
  const viaOf = new Map(expected.guests.map((g) => [`${g.date}\n${g.text}`, g.via]));
  const guestDifferences: string[] = [];
  for (const date of unique([...days.keys(), ...rebuilt.keys()])) {
    const wanted = (days.get(date) ?? [])
      .flatMap((p) => p.guests)
      .filter((text) => !['skipped', 'unmatched'].includes(viaOf.get(`${date}\n${text}`)!));
    const found = (rebuilt.get(date) ?? []).map((r) => guestDisplay(r.name, r.is_season_member, r.seq));
    if (wanted.length !== found.length) {
      guestDifferences.push(`${date}：Notion ${JSON.stringify(wanted)}，Postgres ${JSON.stringify(found)}`);
      continue;
    }
    wanted.forEach((text, i) => {
      if (text === found[i]) return;
      const difference = `${date}：「${text}」顯示成「${found[i]}」`;
      const via = viaOf.get(`${date}\n${text}`);
      const reasons: Record<string, string> = { map: 'guest-map 指定', userId: 'LINE userId', lineName: 'LINE 暱稱' };
      if (via && reasons[via]) info.push(`${difference}（${reasons[via]}）`);
      else if (options.allowPastDisplayDiff && date < options.today && nameAndSeq(text) === nameAndSeq(found[i]!)) {
        info.push(`${difference}（過去的活動，放行）`);
      }
      else guestDifferences.push(difference);
    });
  }
  check('每個活動的零打顯示名', guestDifferences);

  const wantedRows = canonical(expected.data);
  const foundRows = canonical(actual);
  const fieldDifferences = (Object.keys(TABLE_NAMES) as (keyof Dataset)[]).flatMap((key) => [
    ...minus(wantedRows[key], foundRows[key]).map((r) => `${TABLE_NAMES[key]} 少了 ${r}`),
    ...minus(foundRows[key], wantedRows[key]).map((r) => `${TABLE_NAMES[key]} 多了 ${r}`),
  ]);
  check('每張表的欄位內容和順序', fieldDifferences);

  const notionMessages = new Map(expected.data.members.flatMap((m) => (m.lineUserId ? [[m.lineUserId, m.messageCount]] : [])));
  let spokeSinceImport = 0;
  const messageDifferences = actual.members.flatMap((m) => {
    const now = m.lineUserId ? notionMessages.get(m.lineUserId) : undefined;
    if (now === undefined || m.messageCount === now) return [];
    if (m.messageCount < now) {
      spokeSinceImport++;
      return [];
    }
    return [`${m.lineDisplayName}：Postgres ${m.messageCount} 大於 Notion ${now}`];
  });
  check('發言次數（Notion 只增不減）', messageDifferences);
  if (spokeSinceImport > 0) info.push(`${spokeSinceImport} 人在匯入後又有發言，發言次數以重新匯入為準`);

  if (info.length > 0) lines.push('', '預期中的差異', ...info.map((i) => `  - ${i}`));
  const notImported = expected.guests.filter((g) => g.via === 'skipped' || g.via === 'unmatched');
  if (notImported.length > 0) {
    lines.push('', `沒有匯入的零打：${notImported.length}`, ...notImported.map((g) => `  - ${g.date}「${g.text}」`));
  }
  lines.push('', failures === 0 ? '對帳通過' : `對帳失敗：${failures} 項不符`);
  return { ok: failures === 0, report: lines.join('\n') };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const { values } = parseArgs({
    args: argv,
    options: { 'guest-map': { type: 'string' }, 'allow-past-display-diff': { type: 'boolean' } },
  });
  const guestMap = await readGuestMap(values['guest-map']);
  const database = databaseClient(env.DATABASE_URL);
  await database.connect();
  try {
    const { snapshot, timing } = await readNotion(env, deps);
    const { ok, report } = await reconcile(snapshot, guestMap, database, {
      today: deps.today ?? taipeiToday(),
      allowPastDisplayDiff: values['allow-past-display-diff'] ?? false,
    });
    log(report);
    log(timing);
    return ok ? 0 : 1;
  } finally {
    await database.end();
  }
}

await runIfMain(import.meta.url, main);
