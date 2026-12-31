// Notion 快照 → 要寫進 Postgres 的列。純函式：不打 API、不碰資料庫。
// 資料有問題一律記進 issues，不默默丟掉；blocking 的問題會讓正式匯入拒絕寫入。

import { blocksToMarkdown, parsePaymentMethods, type PaymentMethodRow } from './markdown.js';
import {
  ANNOUNCEMENT_KEYS,
  PAYMENT_PAGE,
  type CalendarPage,
  type NotionDate,
  type Snapshot,
  type UserPage,
} from './notion.js';

export interface MemberRow {
  lineUserId: string | null;
  name: string | null;
  lineDisplayName: string | null;
  isAdmin: boolean;
  lineGroups: string[];
  lineRooms: string[];
  messageCount: number;
}
export interface SeasonRow {
  name: string;
  defaultCourts: number;
  guestFee: number;
  location: string;
  rentalCount: number;
  courtHourlyPrice: number;
  pricePerPerson: number | null;
  refundPerPerson: number | null;
  balance: number | null;
  note: string | null;
}
export interface ActivityRow {
  date: string;
  startTime: string;
  endTime: string;
  type: '打球' | '打球暫停';
  season: number | null;
  courts: number | null;
  note: string | null;
}
export interface TransactionRow {
  occurredOn: string;
  category: string;
  /** 正的是收入，負的是支出。 */
  amount: number;
  member: number | null;
  payerText: string | null;
  season: number | null;
  note: string | null;
}

/** 所有表的列。`member`、`season`、`activity` 是同一份 Dataset 裡陣列的索引；陣列順序就是插入順序。 */
export interface Dataset {
  members: MemberRow[];
  seasons: SeasonRow[];
  seasonMembers: { season: number; member: number }[];
  activities: ActivityRow[];
  leaves: { activity: number; member: number }[];
  guests: { activity: number; member: number; seq: number }[];
  transactions: TransactionRow[];
  announcements: { key: string; bodyMarkdown: string }[];
  paymentMethods: PaymentMethodRow[];
}

export interface Issue {
  blocking: boolean;
  category: string;
  detail: string;
}

/**
 * 一個零打字串怎麼對到人。`map` 是 guest-map 指定的、`userId` 是用 LINE userId 對到的，
 * 這兩種匯入後顯示名本來就可能跟原字串不同。`skipped` 是 guest-map 標 null，`unmatched` 對不到人，兩者都不匯入。
 */
export interface GuestEntry {
  date: string;
  text: string;
  /** lineName：用名冊成員 LINE 帳號的暱稱對到（2026-09 以前的手寫字串用暱稱，不是名冊名）。 */
  via: 'auto' | 'map' | 'userId' | 'lineName' | 'skipped' | 'unmatched';
}

export interface Transformed {
  data: Dataset;
  issues: Issue[];
  /** 照 Notion 的順序，每個零打字串一筆。 */
  guests: GuestEntry[];
  calendarTimes: { dateOnly: number; withTime: number };
}

/** key 是零打字串或其中的名字；值是成員顯示名或 LINE userId，null 表示不匯入。 */
export type GuestMap = Record<string, string | null>;

const SEASON_DEFAULTS = { courts: 2, guestFee: 170, rentalCount: 0, hourlyPrice: 450 } as const;
const CATEGORIES = ['雜項', '贊助', '零打', '季租繳費', '設備/耗材', '場地費', '退款'];
const SEASON_LINKED_CATEGORIES = ['季租繳費', '場地費'];
const REMINDER_TYPES = ['繳費', '報名'];
const ACTIVITY_TYPES = [...REMINDER_TYPES, '打球', '打球暫停'];
const FRIEND = '的朋友';
const OLD_FRIEND = '朋友';
const LINE_USER_ID = /^U[0-9a-f]{32}$/;

const seasonNameForDate = (date: string): string =>
  `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;

/** bot 回覆裡的零打顯示名。 */
export function guestDisplay(name: string, isSeasonMember: boolean, seq: number): string {
  const prefix = isSeasonMember ? `${name}${FRIEND}` : name;
  return seq === 1 ? prefix : `${prefix} (${seq})`;
}

/**
 * `X的朋友 (2)` → body `X的朋友`、name `X`、seq 2。
 * 2026-09 以前的手寫格式 `X朋友+2`、`X+2` 也拆成 name `X`、seq 2。
 */
export function splitGuest(text: string): { body: string; name: string; seq: number } {
  const match = /^(.+?)(?: \(([1-9]\d*)\)|\+([1-9]\d*))$/.exec(text);
  const body = match ? match[1]! : text;
  const marker = [FRIEND, OLD_FRIEND].find((m) => body.endsWith(m) && body.length > m.length);
  const name = marker ? body.slice(0, -marker.length) : body;
  return { body, name, seq: match ? Number(match[2] ?? match[3]) : 1 };
}

const taipei = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Notion 的日期值轉成台北的日期和時刻；只有日期的沒有時刻。 */
export function taipeiDateTime(value: string): { date: string; time: string | null } {
  if (value.length === 10) return { date: value, time: null };
  // 沒帶時區的值當成台北時間
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value)) return { date: value.slice(0, 10), time: value.slice(11, 16) };
  const parts = Object.fromEntries(taipei.formatToParts(new Date(value)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** 沒有時刻用平常時段 20:00–22:00；只有開始時刻用兩小時。 */
function activityTimes(time: NotionDate): { startTime: string; endTime: string } {
  const usual = { startTime: '20:00', endTime: '22:00' };
  const start = taipeiDateTime(time.start);
  if (!start.time) return usual;
  const end = time.end ? taipeiDateTime(time.end) : null;
  const hour = Number(start.time.slice(0, 2)) + 2;
  const twoHoursLater = hour > 23 ? '23:59' : `${String(hour).padStart(2, '0')}${start.time.slice(2)}`;
  const endTime = end?.date === start.date && end.time && end.time > start.time ? end.time : twoHoursLater;
  return endTime > start.time ? { startTime: start.time, endTime } : usual;
}

/** 行事曆的預設名稱，活動類型已經表達，不搬進 note。 */
const GENERIC_NAMES = ['🏸打球日', '⚠️ 季打暫停一日'];

/** `名稱` 只是把活動日期再寫一次（`2026-01-03`、`1/3 (六)`…）時不用搬進 note。 */
function repeatsDate(name: string, date: string): boolean {
  const core = name.trim().replace(/\s*([(（](週|周|星期)?[一二三四五六日][)）]|(週|周|星期)[一二三四五六日])$/, '');
  const match =
    /^(?:(\d{4})\s*[-/.年]\s*)?(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(core) ?? /^(\d{4})(\d\d)(\d\d)$/.exec(core);
  if (!match) return false;
  const [year, month, day] = date.split('-').map(Number);
  return (!match[1] || Number(match[1]) === year) && Number(match[2]) === month && Number(match[3]) === day;
}

/** 同一人有多個帳號時誰代表：管理員、發言多的、早建立的。 */
const byRank = (a: UserPage, b: UserPage) =>
  Number(b.isAdmin) - Number(a.isAdmin) || b.messageCount - a.messageCount || a.createdTime.localeCompare(b.createdTime);

const unique = <T>(values: T[]): T[] => [...new Set(values)];

type Report = (category: string, detail: string) => void;

function buildMembers(snapshot: Snapshot, block: Report, warn: Report) {
  const pagesByUser = new Map<string, UserPage[]>();
  for (const page of snapshot.users) {
    if (!page.userId) {
      warn('USERS 沒有 user_id，不匯入', `暱稱「${page.customName}」`);
      continue;
    }
    pagesByUser.set(page.userId, [...(pagesByUser.get(page.userId) ?? []), page]);
  }
  const accounts = [...pagesByUser.values()].map((pages) => {
    const ranked = [...pages].sort(byRank);
    const primary = ranked[0]!;
    if (pages.length > 1) warn('同一個 LINE 帳號有多筆 USERS（合併）', `「${primary.customName}」${pages.length} 筆`);
    return {
      ...primary,
      isAdmin: pages.some((p) => p.isAdmin),
      groups: unique(pages.flatMap((p) => p.groups)),
      rooms: unique(pages.flatMap((p) => p.rooms)),
      messageCount: pages.reduce((sum, p) => sum + p.messageCount, 0),
      personIds: unique(ranked.flatMap((p) => p.personIds)),
    };
  });

  const members: MemberRow[] = snapshot.people.map((p) => {
    if (!p.name) warn('人員清單有沒填姓名的頁面', p.id);
    return {
      lineUserId: null,
      name: p.name || null,
      lineDisplayName: null,
      isAdmin: false,
      lineGroups: [],
      lineRooms: [],
      messageCount: 0,
    };
  });
  const memberByPersonId = new Map(snapshot.people.map((p, i) => [p.id, i]));

  const claims = new Map<number, (typeof accounts)[number]>();
  for (const account of [...accounts].sort(byRank)) {
    const linked = account.personIds.flatMap((id) => memberByPersonId.get(id) ?? []);
    if (linked.length < account.personIds.length) warn('Registered name 指向不存在的人員頁', `「${account.customName}」`);
    if (linked.length > 1) warn('一個帳號連到多個人員（取第一個）', `「${account.customName}」`);
    const target = linked[0];
    if (target === undefined) continue;
    const owner = claims.get(target);
    if (owner) {
      warn(
        '多個帳號連到同一個人員',
        `「${members[target]!.name}」留給「${owner.customName}」，「${account.customName}」另成一列（name 留空）`,
      );
    } else {
      claims.set(target, account);
    }
  }

  const fields = (account: (typeof accounts)[number]) => ({
    lineUserId: account.userId,
    lineDisplayName: account.customName || null,
    isAdmin: account.isAdmin,
    lineGroups: account.groups,
    lineRooms: account.rooms,
    messageCount: account.messageCount,
  });
  const claimed = new Set(claims.values());
  for (const [index, account] of claims) Object.assign(members[index]!, fields(account));
  for (const account of accounts) {
    if (!claimed.has(account)) members.push({ name: null, ...fields(account) });
  }

  const names = members.flatMap((m) => m.name ?? []);
  for (const name of unique(names.filter((n, i) => names.indexOf(n) !== i))) {
    block('人員清單同名', `「${name}」有多頁`);
  }
  for (const member of members) {
    if (!member.name && member.lineDisplayName && names.includes(member.lineDisplayName)) {
      warn('沒連名冊的帳號和名冊成員同名', `「${member.lineDisplayName}」的零打字串算在名冊成員頭上`);
    }
  }
  return { members, memberByPersonId };
}

export function transform(snapshot: Snapshot, guestMap: GuestMap, today: string): Transformed {
  const issues: Issue[] = [];
  const block: Report = (category, detail) => issues.push({ blocking: true, category, detail });
  const warn: Report = (category, detail) => issues.push({ blocking: false, category, detail });
  const integer = <T extends number | null>(value: T, what: string): T => {
    if (value !== null && !Number.isInteger(value)) block('數值不是整數', `${what}：${value}`);
    return value;
  };

  const { members, memberByPersonId } = buildMembers(snapshot, block, warn);
  /** relation 指向的人員頁轉成成員索引；頁面不在人員清單裡的記下來。 */
  const resolvePeople = (ids: string[], what: string): number[] =>
    ids.flatMap((id) => {
      const member = memberByPersonId.get(id);
      if (member === undefined) warn('relation 指向不存在的人員頁', what);
      return member ?? [];
    });

  const seasons: SeasonRow[] = [];
  const seasonMembers: Dataset['seasonMembers'] = [];
  const seasonByPageId = new Map<string, number>();
  const seasonByName = new Map<string, number>();
  for (const page of snapshot.seasons) {
    if (!page.name) {
      warn('季租紀錄沒有季租時段，不匯入', `${page.id}，報名人 ${page.memberIds.length} 位`);
      continue;
    }
    if (seasonByName.has(page.name)) block('季租時段重複', page.name);
    if (!/^\d{4}-Q[1-4]$/.test(page.name)) warn('季租時段不是 YYYY-QN', page.name);
    const index = seasons.length;
    seasonByPageId.set(page.id, index);
    seasonByName.set(page.name, index);
    const whole = <T extends number | null>(value: T, field: string): T => integer(value, `${page.name} ${field}`);
    seasons.push({
      name: page.name,
      defaultCourts: whole(page.courts ?? SEASON_DEFAULTS.courts, '場地數'),
      guestFee: whole(page.guestFee ?? SEASON_DEFAULTS.guestFee, '零打費用'),
      location: page.location,
      // 單位是 2 小時一次，有半次（12.5）；bot 本來就當小數用
      rentalCount: page.rentalCount ?? SEASON_DEFAULTS.rentalCount,
      courtHourlyPrice: whole(page.hourlyPrice ?? SEASON_DEFAULTS.hourlyPrice, '每場/小時 定價'),
      pricePerPerson: whole(page.pricePerPerson, '每人實際收費'),
      refundPerPerson: whole(page.refundPerPerson, '季打退費'),
      balance: whole(page.balance, '結餘'),
      note: page.note || null,
    });
    for (const member of resolvePeople(page.memberIds, `${page.name} 報名人`)) {
      seasonMembers.push({ season: index, member });
    }
  }
  const seasonRoster = new Set(seasonMembers.map((r) => `${r.season}:${r.member}`));
  const isSeasonMember = (member: number, date: string) =>
    seasonRoster.has(`${seasonByName.get(seasonNameForDate(date))}:${member}`);

  // 零打字串對到人的順序：roster 姓名優先，沒連名冊的帳號用暱稱。
  const displayName = (member: number) => members[member]!.name ?? members[member]!.lineDisplayName ?? '';
  const rosterNames = new Map<string, number>();
  const accountNames = new Map<string, number[]>();
  const lineIds = new Map<string, number>();
  const linkedAccountNames = new Map<string, number[]>();
  members.forEach((m, i) => {
    if (m.lineUserId) lineIds.set(m.lineUserId, i);
    if (m.name && m.lineDisplayName) {
      linkedAccountNames.set(m.lineDisplayName, [...(linkedAccountNames.get(m.lineDisplayName) ?? []), i]);
    }
    if (m.name) rosterNames.set(m.name, i);
    else if (m.lineDisplayName) accountNames.set(m.lineDisplayName, [...(accountNames.get(m.lineDisplayName) ?? []), i]);
  });
  const byName = (name: string): number | undefined => {
    const unnamed = accountNames.get(name);
    return rosterNames.get(name) ?? (unnamed?.length === 1 ? unnamed[0] : undefined);
  };

  function resolveGuest(text: string): { via: GuestEntry['via']; member?: number; seq: number } {
    const { body, name, seq } = splitGuest(text);
    const key = [text, body, name].find((k) => Object.hasOwn(guestMap, k));
    if (key !== undefined) {
      const target = guestMap[key];
      if (target == null) return { via: 'skipped', seq };
      const member = lineIds.get(target) ?? byName(target);
      if (member !== undefined) return { via: 'map', member, seq };
      block('guest-map 指到不存在的成員', `「${key}」→「${target}」`);
      return { via: 'unmatched', seq };
    }
    for (const candidate of [body, name]) {
      const member = LINE_USER_ID.test(candidate) ? lineIds.get(candidate) : undefined;
      if (member !== undefined) return { via: 'userId', member, seq };
    }
    // 整串就是姓名時（姓名本身以「 (2)」結尾），不要拆序號
    const whole = byName(text);
    if (whole !== undefined) return { via: 'auto', member: whole, seq: 1 };
    for (const candidate of [body, name]) {
      const member = byName(candidate);
      if (member !== undefined) return { via: 'auto', member, seq };
    }
    // 名冊成員 LINE 帳號的暱稱（Notion USERS 存的是最新暱稱；寫下字串後改過名的就對不到，要用 guest-map）
    for (const candidate of [text, body, name]) {
      const found = linkedAccountNames.get(candidate);
      if (found?.length === 1) return { via: 'lineName', member: found[0], seq: candidate === text ? 1 : seq };
    }
    return { via: 'unmatched', seq };
  }

  const activities: ActivityRow[] = [];
  const leaves: Dataset['leaves'] = [];
  const guests: Dataset['guests'] = [];
  const guestEntries: GuestEntry[] = [];
  const calendarTimes = { dateOnly: 0, withTime: 0 };

  const pagesByDate = new Map<string, CalendarPage[]>();
  for (const page of snapshot.calendar) {
    if (page.type && !ACTIVITY_TYPES.includes(page.type)) block('不認得的行事曆類型', `${page.name}：${page.type}`);
    if (!page.time) {
      warn('行事曆頁沒有日期，不匯入', `「${page.name}」零打 ${page.guests.length}、請假 ${page.absenteeIds.length}`);
      continue;
    }
    const { date, time } = taipeiDateTime(page.time.start);
    calendarTimes[time ? 'withTime' : 'dateOnly']++;
    if (page.time.end && taipeiDateTime(page.time.end).date !== date) warn('跨日的日期範圍，只取開始日', date);
    pagesByDate.set(date, [...(pagesByDate.get(date) ?? []), page]);
  }

  for (const date of [...pagesByDate.keys()].sort()) {
    // 繳費／報名是提醒，不是活動；有人在上面報名或請假的話，bot 一直把它當打球日
    const isPlay = (p: CalendarPage) =>
      !REMINDER_TYPES.includes(p.type ?? '') || p.guests.length > 0 || p.absenteeIds.length > 0;
    const pages = pagesByDate.get(date)!;
    const plays = pages.filter(isPlay);
    const reminders = pages.filter((p) => !isPlay(p));
    const main = plays[0];
    if (!main) {
      for (const p of reminders) {
        const note = date >= today ? '（還沒到的日期：bot 現在會把這天當打球日）' : '';
        warn('繳費／報名列當天沒有活動，不匯入', `${date} ${p.type}「${p.name}」${p.note}${note}`);
      }
      continue;
    }
    if (plays.length > 1) block('同一天有多筆活動', `${date}：${plays.map((p) => p.type ?? '（空白）').join('、')}`);
    if (REMINDER_TYPES.includes(main.type ?? '')) warn('繳費／報名列有零打或請假，當打球匯入', `${date} ${main.type}`);
    for (const p of reminders) warn('繳費／報名列併入同一天活動的 note', `${date} ${p.type}「${p.name}」`);

    const notes = [main, ...reminders].flatMap((p) => {
      const extraName = p.name && !repeatsDate(p.name, date) && !GENERIC_NAMES.includes(p.name.trim()) ? p.name : '';
      if (extraName) warn('非日期的名稱（接到 note 前面）', `${date}「${extraName}」`);
      return [extraName, p.note].filter(Boolean);
    });

    const linked = main.seasonIds[0];
    const season = linked === undefined ? null : (seasonByPageId.get(linked) ?? null);
    const expectedSeason = seasonNameForDate(date);
    if (season === null && seasonByName.has(expectedSeason)) warn('活動沒連季度', `${date}（依日期是 ${expectedSeason}）`);
    if (season !== null && seasons[season]!.name !== expectedSeason) {
      warn('活動的季度和日期不符', `${date} 連到 ${seasons[season]!.name}`);
    }

    let courts = main.courts;
    if (courts !== null && (!Number.isInteger(courts) || courts <= 0)) {
      warn('場地數不是正整數，視為未填', `${date}：${courts}`);
      courts = null;
    }
    if (courts !== null && courts > 3) block('場地數超過 3', `${date}：${courts}`);

    const activity = activities.length;
    activities.push({
      date,
      ...activityTimes(main.time!),
      type: main.type === '打球暫停' ? '打球暫停' : '打球',
      season,
      courts,
      note: notes.join('\n') || null,
    });

    const absentees = unique(plays.flatMap((p) => p.absenteeIds));
    for (const member of resolvePeople(absentees, `${date} 請假人`)) leaves.push({ activity, member });

    const resolved = plays.flatMap((p) => p.guests).map((text) => ({ text, ...resolveGuest(text) }));
    // 兩個字串對到同一人同一序號時（例如 `X` 和 `X的朋友`），先讓自動對到的保留原序號
    const taken = new Set<string>();
    for (const entry of [...resolved].sort((a, b) => Number(a.via === 'map') - Number(b.via === 'map'))) {
      if (entry.member === undefined) continue;
      while (taken.has(`${entry.member}:${entry.seq}`)) entry.seq++;
      taken.add(`${entry.member}:${entry.seq}`);
    }
    for (const entry of resolved) {
      guestEntries.push({ date, text: entry.text, via: entry.via });
      if (entry.member === undefined) continue;
      guests.push({ activity, member: entry.member, seq: entry.seq });
      const shown = guestDisplay(displayName(entry.member), isSeasonMember(entry.member, date), entry.seq);
      if (shown !== entry.text) warn('匯入後零打顯示名和 Notion 不同', `${date}「${entry.text}」→「${shown}」`);
    }
  }

  const transactions: TransactionRow[] = [];
  for (const page of snapshot.transactions) {
    const empty =
      !page.time && !page.category && page.income === null && page.expense === null && !page.note && !page.title &&
      !page.payerText && page.payerIds.length === 0 && page.seasonIds.length === 0;
    if (empty) {
      warn('收支明細整列空白，不匯入', page.id);
      continue;
    }
    const occurredOn = page.time ? taipeiDateTime(page.time.start).date : '';
    const what = `${occurredOn || '（沒有時間）'} ${page.category ?? '（沒有項目）'} 收入 ${page.income ?? 0} 支出 ${page.expense ?? 0} ${page.payerText || page.note}`;
    if (!occurredOn) block('收支明細缺時間', what);
    if (!page.category) block('收支明細缺項目', what);
    else if (!CATEGORIES.includes(page.category)) block('收支明細不認得的項目', what);
    const payers = resolvePeople(page.payerIds, `收支 ${what}`);
    if (payers.length > 1) warn('收支明細有多個付款人（取第一個）', what);
    const seasonId = page.seasonIds[0];
    const season = seasonId === undefined ? null : (seasonByPageId.get(seasonId) ?? null);
    if (seasonId !== undefined && season === null) warn('收支明細的季度不存在', what);
    if (page.seasonIds.length > 1) warn('收支明細連到多個季度（取第一個）', what);
    // Notion 的 `結清` 不看項目，丟掉季度的話欠費名單會變。場地費連季度記的是付給哪一季的場租
    if (season !== null && !SEASON_LINKED_CATEGORIES.includes(page.category ?? '')) {
      block('季租繳費、場地費以外的項目填了子項｜季租繳費', what);
    }
    if (page.title) warn('收支明細的 `-` 欄有內容（不搬）', `${what}：「${page.title}」`);
    const income = integer(page.income ?? 0, `收支 ${what}`);
    const expense = integer(page.expense ?? 0, `收支 ${what}`);
    if (income !== 0 && expense !== 0) warn('收支明細收入、支出都有值（金額記兩者的差）', what);
    transactions.push({
      occurredOn,
      category: page.category ?? '',
      amount: income - expense,
      member: payers[0] ?? null,
      payerText: page.payerText || null,
      season,
      note: page.note || null,
    });
  }

  const announcements: Dataset['announcements'] = [];
  let paymentMethods: PaymentMethodRow[] = [];
  const pageNamed = (name: string) => {
    const pages = snapshot.announcements.filter((a) => a.name === name);
    if (pages.length > 1) block('公告頁同名', name);
    if (pages.length === 0) warn('找不到公告頁', name);
    return pages[0];
  };
  for (const key of ANNOUNCEMENT_KEYS) {
    const page = pageNamed(key);
    if (page) announcements.push({ key, bodyMarkdown: blocksToMarkdown(page.blocks) });
  }
  const payment = pageNamed(PAYMENT_PAGE);
  if (payment) {
    const methods = parsePaymentMethods(payment.blocks);
    if (!methods) block('付款表格讀不到', `${PAYMENT_PAGE} 要有開標題列、含「名稱」欄的表格`);
    paymentMethods = methods ?? [];
    const extra = blocksToMarkdown(payment.blocks.filter((b) => b.type !== 'table'));
    if (extra.trim()) {
      warn('PAYMENT_V2 表格外還有文字', `存成 announcements 的 ${PAYMENT_PAGE}`);
      announcements.push({ key: PAYMENT_PAGE, bodyMarkdown: extra });
    }
  }
  for (const name of snapshot.otherAnnouncements) warn('不搬的公告頁', name);

  return {
    data: {
      members,
      seasons,
      seasonMembers,
      activities,
      leaves,
      guests,
      transactions,
      announcements,
      paymentMethods,
    },
    issues,
    guests: guestEntries,
    calendarTimes,
  };
}

export const TABLE_NAMES: Record<keyof Dataset, string> = {
  members: 'members',
  seasons: 'seasons',
  seasonMembers: 'season_members',
  activities: 'activities',
  leaves: 'leaves',
  guests: 'guests',
  transactions: 'transactions',
  announcements: 'announcements',
  paymentMethods: 'payment_methods',
};

/** dry-run 和正式匯入都印這份。內容有真名，不要放進 repo。 */
export function formatReport({ data, issues, guests, calendarTimes }: Transformed): string {
  const lines = ['各表筆數'];
  for (const [key, table] of Object.entries(TABLE_NAMES)) lines.push(`  ${table}: ${data[key as keyof Dataset].length}`);
  lines.push(`行事曆時間格式：只有日期 ${calendarTimes.dateOnly} 頁、含時刻 ${calendarTimes.withTime} 頁`);

  for (const blocking of [true, false]) {
    const selected = issues.filter((i) => i.blocking === blocking);
    if (selected.length === 0) continue;
    lines.push('', `${blocking ? '阻擋問題（正式匯入會拒絕，先在 Notion 或 guest-map 修好）' : '提醒'}：${selected.length}`);
    for (const category of unique(selected.map((i) => i.category))) {
      const details = selected.filter((i) => i.category === category).map((i) => i.detail);
      lines.push(`  ${category}（${details.length}）`, ...details.map((d) => `    - ${d}`));
    }
  }

  const unmatched = guests.filter((g) => g.via === 'unmatched');
  const skipped = guests.filter((g) => g.via === 'skipped');
  if (skipped.length > 0) {
    lines.push('', `guest-map 指定不匯入的零打：${skipped.length}`, ...skipped.map((g) => `  - ${g.date}「${g.text}」`));
  }
  if (unmatched.length > 0) {
    lines.push('', `對不到人的零打字串（不會匯入）：${unmatched.length}`);
    for (const text of unique(unmatched.map((g) => g.text))) {
      const dates = unmatched.filter((g) => g.text === text).map((g) => g.date);
      lines.push(`  -「${text}」 ${dates.join('、')}`);
    }
    const template = Object.fromEntries(unmatched.map((g) => [splitGuest(g.text).name, null]));
    lines.push('guest-map 範本（值改成成員姓名或 LINE userId；null 表示不匯入）：', JSON.stringify(template, null, 2));
  }
  return lines.join('\n');
}
