/** `members` 的一列：LINE 帳號、名冊上的人，或兩者合一（docs/members.md）。 */
export interface Member {
  id: number;
  /** null 表示名冊上還沒連 LINE 帳號的人 */
  lineUserId: string | null;
  /** 名冊名；null 表示這個 LINE 帳號還沒連到名冊 */
  name: string | null;
  lineDisplayName: string | null;
  isAdmin: boolean;
  lineGroups: string[];
}

/** 有 LINE 帳號的成員，才能 @ 到、才能同步顯示名稱。 */
export type AccountMember = Member & { lineUserId: string };

/** 一季的季租資料（`seasons` 加上 `season_members`）。 */
export interface Season {
  id: number;
  /** YYYY-QN */
  name: string;
  /** 照加入順序 */
  members: SeasonMember[];
  courts: number;
  guestFee: number;
  location: string;
  /** 本季租借次數（一次 2 小時），可能有半次 */
  weekCounts: number;
  courtPricePerHour: number;
  actualFeePerPerson: number | null;
  refundPerPerson: number | null;
  balance: number | null;
  /** 場租總金額：場地數 × 租借次數 × 定價 × 2 */
  totalPrice: number;
}

export interface SeasonMember {
  memberId: number;
  /** 名冊名，沒有名冊名的用 LINE 顯示名 */
  name: string;
  /** 有 LINE 帳號時的顯示名，@ 人用 */
  lineName: string | null;
}

/** 一場活動（`activities` 加上 `guests`、`leaves`）。兩份名單都是顯示名、照加入順序。 */
export interface Activity {
  date: string;
  isPaused: boolean;
  courts: number | null;
  guests: string[];
  absentees: string[];
}

export interface CalendarEvent {
  pageId: string;
  date: string;
  absentees: string[]; // relation pageIds of People (請假人)
  guests: string[]; // multi_select names (零打)
  isPaused: boolean; // 類型 === '打球暫停'
  courts: number | null; // 場地數 — 本週場地數，null 表示未填（改用當季預設 SeasonRecord.courts）
}

export interface SeasonRecord {
  pageId: string;
  name: string; // format: YYYY-QN (e.g. "2025-Q1") — 季租時段
  members: string[]; // relation pageIds of People — 報名人
  courts: number; // 場地數
  guestFee: number; // 零打費用
  location: string; // 地點
  weekCounts: number; // 租借次數 (2hrs) — 本季總租借次數
  courtPricePerHour: number; // 每場/小時 定價 — 場租說明用（season 公告）
  actualFeePerPerson: number | null; // 每人實際收費 — 季打每人實際要繳的金額，null 表示未填
  refundPerPerson: number | null; // 季打退費 — 這一季結束後每人退多少，季末才填，null 表示未填
  balance: number | null; // 結餘 — 季末才填，null 表示未填
  totalPrice: number | null; // 場租總金額（formula）
  playDatePageIds: string[]; // 打球日（relation → Calendar），用於公告列出本季所有打球日期
}

export interface PersonRecord {
  pageId: string;
  name: string;
  hasPaid: boolean;
}

