import { Router, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { readRecentLogs, MAX_WINDOW_DAYS, type LogEntry } from '../utils/log-reader.js';
import { getLogLevel } from '../utils/logger.js';
import { getR2SyncStatus, type R2SyncStatus } from '../utils/log-upload.js';
import { logsAuthMiddleware } from '../middleware/logs-auth.js';
import { clearAndReloadReadCaches } from '../schedulers/read-cache-refresh.js';
import {
  groupPairedEntries,
  buildFlowGroups,
  compareDisplayRows,
  type BackendCallRow,
  type LineSendRow,
  type SingleRow,
  type FlowGroup,
  type DisplayRow,
} from './log-grouping.js';

const taipeiFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const taipeiTimeOnlyFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const LEVEL_NAMES: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

const LEVEL_COLORS: Record<string, string> = {
  trace: '#94a3b8',
  debug: '#60a5fa',
  info: '#34d399',
  warn: '#d3a35c',
  error: '#e0807f',
  fatal: '#c084fc',
};

type EventStatus = 'ok' | 'degraded' | 'warn' | 'error';

const STATUS_COLORS: Record<EventStatus, string> = {
  ok: '#7fb894',
  degraded: '#d3a35c',
  warn: '#d3a35c',
  error: '#e0807f',
};

const STATUS_LABELS: Record<EventStatus, string> = { ok: '完成', degraded: '完成（有降級）', warn: '警告', error: '失敗' };

type EventKind = 'command' | 'chat' | 'join' | 'schedule' | 'system';
type EventBucket = 'msg' | 'cron' | 'sys';

const KIND_META: Record<EventKind, { label: string; bucket: EventBucket; css: string }> = {
  command: { label: '指令', bucket: 'msg', css: 'color:#d2cefd;background:#201c33;border:1px solid #5d5294' },
  chat: { label: '對話', bucket: 'msg', css: 'color:#d2cefd;background:transparent;border:1px solid #5d5294' },
  join: { label: '加入', bucket: 'msg', css: 'color:#c6c9d6;background:transparent;border:1px solid #262835' },
  schedule: { label: '排程', bucket: 'cron', css: 'color:#b2b6ca;background:#1c1d29;border:1px solid #262835' },
  system: { label: '系統', bucket: 'sys', css: 'color:#8b8fa3;background:#1c1d29;border:1px dashed #262835' },
};

/**
 * 已知、預期會發生、且不影響最終結果的降級訊息——處理過程中出現這些訊息但
 * 流程仍然正常結束（有送出回覆、沒有真正的網域錯誤）時，狀態顯示「完成
 * （有降級）」而不是「失敗」，並在詳情頁上方顯示降級原因。跟一般的
 * error/warn 等級掃描分開處理，因為這些訊息的 log level 不代表使用者實際
 * 感受到的嚴重程度（例如 buildMemberJoinedWelcome 那筆是 logger.error，但
 * 歡迎訊息其實正常送出了，只是用了內建文案）。
 */
const DEGRADATION_EXPLANATIONS: Record<string, string> = {
  'Could not get user profile': 'LINE profile API 呼叫失敗，這筆只能用 userId 顯示，看不到顯示名稱。',
  'buildMemberJoinedWelcome error, using fallback': '讀取歡迎詞失敗，送出的是內建的備用文案，不是社團自訂內容。',
  'User tracking failed (non-blocking)': '使用者記錄的建立或更新（訊息計數、群組清單）失敗。已知使用者不影響這次回覆，只是統計可能少算一筆；若這位使用者還沒有記錄、又剛好下了指令，指令會回「找不到您的帳號」，再打一次即可。',
  'People list already has this name, skipped auto-link': '人員清單已有同名頁面，為避免連錯人沒有自動建立或連結；需要管理員確認後手動設定這位使用者的 Registered name。',
  'Failed to create people record for new user (non-blocking)': '新使用者的人員清單頁面建立失敗（非 Notion API 錯誤），USERS 記錄照常建立，但沒有連結 Registered name，之後也不會自動重試。',
  'Failed to record joined member (non-blocking)': '新成員的 USERS 記錄寫入逾時或發生非 Notion API 的錯誤，歡迎訊息照常送出。逾時的話寫入仍在背景進行、多半會成功；真的沒寫進去時，會在他之後於該群組發言時補上。',
};

/**
 * 伺服器生命週期訊息——沒有 reqId，且不代表任何一次事件處理，不會被當成
 * 獨立事件列出。其中只有 `Server started` 跟 `Received shutdown signal,
 * closing server` 會被 `buildBoundaryMarkers` 拿來拼服務重啟的分隔線，其
 * 餘的（包括各排程啟動時記一次的 `... scheduler started`）在
 * `buildBoundaryMarkers` 裡不會命中任何分支，等於靜默忽略：不產生分隔線，
 * 也不會重設「最近一次關閉訊號」的配對狀態。
 *
 * 排程的 `... scheduler started` 是在啟動時、`runWithContext` 外面記的，
 * 沒放進來的話，每次重啟 /logs 都會多出兩張看起來像 webhook 出事的「系統」
 * 卡片。原始 log 檔裡照樣保留這兩行，只是不在事件列表顯示。
 */
const LIFECYCLE_MESSAGES = new Set([
  'Server started',
  'Received shutdown signal, closing server',
  'Graceful shutdown timed out, forcing exit',
  'Server closed, exiting',
  'Shutdown already in progress, ignoring signal',
  'Weekly push scheduler started',
  'Display name update scheduler started',
  'Read cache refresh scheduler started',
  'AI context refresh scheduler started',
]);

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Inverse of escapeHtml(), for the plain-text `?format=text` export
 * (`renderEventListText`/`renderEventDetailText`). TimelineStep's string
 * fields (title/path/note/body/bodyLabel) are pre-escaped HTML per its own
 * doc comment — the text export needs the original characters back, not
 * HTML entities. `&amp;` is unescaped last so a literal "&lt;" in the
 * original text (which escapeHtml turns into "&amp;lt;") round-trips
 * correctly instead of prematurely becoming "<".
 */
function unescapeHtml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** LOG_LEVEL 徽章——`debug` 用跟 `#mask-btn` 相同的強調色，其餘等級用 `.tl-note-warn` 那組暖色，提醒管理者「有些細節區塊需要 LOG_LEVEL=debug 才看得到」。 */
function logLevelBadgeHtml(level: string): string {
  const isDebug = level === 'debug';
  const css = isDebug
    ? 'color:#d2cefd;background:#201c33;border:1px solid #5d5294'
    : 'color:#d3a35c;background:#2c2519;border:1px solid #5c4c2c';
  const dotColor = isDebug ? '#d2cefd' : '#d3a35c';
  return `<span class="level-badge" style="${css}" title="LOG_LEVEL"><span class="level-badge-dot" style="background:${dotColor}"></span>${escapeHtml(level)}</span>`;
}

/**
 * R2 同步狀態徽章——跟 `logLevelBadgeHtml` 同一種 `.level-badge` 外觀。顏色
 * 沿用既有的 `STATUS_COLORS`（綠 ok／琥珀 warn）；中性灰的色值跟
 * `KIND_META.system` 相同，但這裡是獨立字面值、border 用 solid（不是
 * `KIND_META.system.css` 的 dashed）——`.level-badge` 家族（跟
 * `logLevelBadgeHtml` 一樣）一律用 solid border，直接引用 `KIND_META.system`
 * 會混進不同視覺家族的 dashed 邊框，不是這裡要的效果。這是跨執行的全域狀
 * 態（哪一次 setInterval 執行成功/失敗），不屬於任何單一 reqId/事件，所以
 * 只放在 header，不進事件時間軸。
 */
function r2SyncBadgeHtml(status: R2SyncStatus): string {
  const NEUTRAL_CSS = 'color:#8b8fa3;background:#1c1d29;border:1px solid #262835';

  if (!status.enabled) {
    return `<span class="level-badge" style="${NEUTRAL_CSS}"><span class="level-badge-dot" style="background:#8b8fa3"></span>R2 備份：未啟用</span>`;
  }
  if (status.lastSuccessAt === null && status.lastFailureAt === null) {
    return `<span class="level-badge" style="${NEUTRAL_CSS}"><span class="level-badge-dot" style="background:#8b8fa3"></span>R2 備份：尚未同步</span>`;
  }

  const lastIsSuccess =
    status.lastFailureAt === null || (status.lastSuccessAt !== null && status.lastSuccessAt > status.lastFailureAt);

  if (lastIsSuccess) {
    const css = `color:${STATUS_COLORS.ok};background:transparent;border:1px solid ${STATUS_COLORS.ok}`;
    const time = escapeHtml(taipeiTimeOnlyFormatter.format(new Date(status.lastSuccessAt!)));
    return `<span class="level-badge" style="${css}"><span class="level-badge-dot" style="background:${STATUS_COLORS.ok}"></span>R2 備份 · ${time} 成功</span>`;
  }

  const css = `color:${STATUS_COLORS.warn};background:transparent;border:1px solid ${STATUS_COLORS.warn}`;
  const time = escapeHtml(taipeiTimeOnlyFormatter.format(new Date(status.lastFailureAt!)));
  const titleAttr = status.lastFailureMessage ? ` title="${escapeHtml(status.lastFailureMessage)}"` : '';
  return `<span class="level-badge" style="${css}"${titleAttr}><span class="level-badge-dot" style="background:${STATUS_COLORS.warn}"></span>R2 備份 · ${time} 失敗，等待下次重試</span>`;
}

/**
 * 遞迴把任意 JSON 值畫成可收合的 `<details>` 樹——depth < 2 預設展開，
 * depth >= 2 收合，避免深層巢狀物件一次全部攤開占滿畫面。用瀏覽器原生
 * `<details>`/`<summary>`，不用自己寫 toggle JS 或管理展開狀態。
 */
function jsonNodeHtml(value: unknown, keyLabel: string | null, depth: number): string {
  const keyHtml =
    keyLabel !== null
      ? `<span class="json-key">"${escapeHtml(keyLabel)}"</span><span class="json-colon">: </span>`
      : '';
  if (value !== null && typeof value === 'object') {
    const isArr = Array.isArray(value);
    const entries: [string, unknown][] = isArr
      ? (value as unknown[]).map((v, i): [string, unknown] => [String(i), v])
      : Object.entries(value as Record<string, unknown>);
    const bracketOpen = isArr ? '[' : '{';
    const bracketClose = isArr ? ']' : '}';
    const countLabel = isArr ? `${entries.length} 項` : `${entries.length} 個欄位`;
    const openAttr = depth < 2 ? ' open' : '';
    const childrenHtml = entries.map(([k, v]) => jsonNodeHtml(v, isArr ? null : k, depth + 1)).join('');
    return `<details class="json-node"${openAttr} style="--json-depth:${depth}">
      <summary>${keyHtml}<span class="json-bracket">${bracketOpen}</span><span class="json-collapsed-hint"> … ${countLabel}</span></summary>
      <div class="json-children">${childrenHtml}</div>
      <div class="json-close" style="--json-depth:${depth}">${bracketClose}</div>
    </details>`;
  }
  let valueHtml: string;
  if (value === null || value === undefined) valueHtml = '<span class="json-null">null</span>';
  else if (typeof value === 'string') valueHtml = `<span class="json-string">"${escapeHtml(value)}"</span>`;
  else if (typeof value === 'number') valueHtml = `<span class="json-number">${value}</span>`;
  else if (typeof value === 'boolean') valueHtml = `<span class="json-boolean">${value}</span>`;
  else valueHtml = `<span class="json-string">${escapeHtml(String(value))}</span>`;
  return `<div class="json-leaf" style="--json-depth:${depth}">${keyHtml}${valueHtml}</div>`;
}

function jsonTreeHtml(value: unknown): string {
  return `<div class="json-tree">${jsonNodeHtml(value, null, 0)}</div>`;
}

/** detail 區塊裡的一行純文字說明（例如 fallback 提示、`${method} ${path}`）。 */
function detailTextLine(text: string): string {
  return `<div class="tl-detail-text">${escapeHtml(text)}</div>`;
}

/** detail 區塊裡一段有標籤的可收合 JSON（例如「請求內容」「錯誤」）。 */
function detailJsonSection(label: string, value: unknown): string {
  return `<div class="tl-detail-section"><div class="tl-detail-label">${escapeHtml(label)}</div>${jsonTreeHtml(value)}</div>`;
}

function formatTime(epochMs: number): string {
  return taipeiFormatter.format(new Date(epochMs));
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

/** footer「運行時間」用——`process.uptime()` 現算，重啟即歸零，不持久化。只取到分鐘，秒數對這個用途沒意義。 */
function formatUptime(seconds: number): string {
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (days > 0 || hours > 0) parts.push(`${hours} 小時`);
  parts.push(`${minutes} 分`);
  return parts.join(' ');
}

function levelNameOf(entry: LogEntry): string {
  return LEVEL_NAMES[entry.level ?? 30] ?? String(entry.level ?? 30);
}

const META_FIELDS = new Set(['level', 'time', 'msg', 'reqId', 'pid', 'hostname']);
const EXTRA_VALUE_MAX_LEN = 60;

function formatExtraValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))).join(' / ');
  }
  if (typeof value === 'object') {
    // value !== null，因為 null 在呼叫端已經被過濾掉
    return JSON.stringify(value);
  }
  return String(value);
}

function truncate(str: string, maxLen: number): string {
  return str.length > maxLen ? str.slice(0, maxLen) + '…' : str;
}

const MESSAGE_TYPE_LABELS: Record<string, string> = {
  image: '圖片',
  video: '影片',
  audio: '語音',
  location: '位置資訊',
  file: '檔案',
  sticker: '貼圖',
};

/** 'Processing event detail' 的 message 欄位摘要成一行文字。 */
function messageLabel(message: unknown): string {
  if (!message || typeof message !== 'object') return '';
  const m = message as Record<string, unknown>;
  if (m['type'] === 'text') return typeof m['text'] === 'string' ? m['text'] : '';
  if (m['type'] === 'location' && m['title']) return `${MESSAGE_TYPE_LABELS['location']}(${String(m['title'])})`;
  if (m['type'] === 'file' && m['fileName']) return `${MESSAGE_TYPE_LABELS['file']}(${String(m['fileName'])})`;
  const type = m['type'];
  return (typeof type === 'string' && MESSAGE_TYPE_LABELS[type]) || (typeof type === 'string' ? type : '');
}

function callLabel(row: BackendCallRow): string {
  return row.source === 'db' ? '資料庫呼叫' : 'Notion API 呼叫';
}

function callEndpoint(row: BackendCallRow): string {
  return row.source === 'db' ? row.path : `${row.method} ${row.path}`;
}

/** 送出去的內容：Notion 是 request body，資料庫是 SQL 的參數（都只在 debug 記）。 */
function callInput(row: BackendCallRow): unknown {
  return row.requestPayload?.[row.source === 'db' ? 'params' : 'body'];
}

function callDetail(row: BackendCallRow): string {
  const parts: string[] = [detailTextLine(callEndpoint(row))];
  const durationMs = row.response?.['durationMs'] ?? row.error?.['durationMs'];
  if (typeof durationMs === 'number') {
    parts.push(detailTextLine(`耗時: ${durationMs}ms`));
  }
  const input = callInput(row);
  if (input !== undefined) {
    parts.push(detailJsonSection(row.source === 'db' ? '參數' : '請求內容', input));
  } else {
    parts.push(detailTextLine('開 LOG_LEVEL=debug 才能看到完整請求內容'));
  }
  if (row.error) {
    parts.push(detailJsonSection('錯誤', row.error));
  } else {
    const responseResult = row.responsePayload?.[row.source === 'db' ? 'rows' : 'result'];
    if (row.responsePayload && responseResult !== undefined) {
      parts.push(detailJsonSection('回應內容', responseResult));
    } else if (row.response) {
      parts.push(detailTextLine('開 LOG_LEVEL=debug 才能看到完整回應內容'));
    } else {
      parts.push(detailTextLine('尚無回應記錄'));
    }
  }
  return parts.join('');
}

function lineSendDetail(row: LineSendRow): string {
  const parts: string[] = [detailTextLine(`${row.method} ${row.path}`)];
  const payloadMessages = row.payload?.['messages'];
  if (row.payload && payloadMessages !== undefined) {
    parts.push(detailJsonSection('訊息內容', payloadMessages));
  } else {
    parts.push(detailTextLine('開 LOG_LEVEL=debug 才能看到完整訊息內容'));
  }
  if (row.failure) {
    parts.push(detailJsonSection('失敗原因', row.failure));
    const failureMessages = row.failurePayload?.['messages'];
    if (row.failurePayload && failureMessages !== undefined) {
      parts.push(detailJsonSection('失敗時的訊息內容', failureMessages));
    } else {
      parts.push(detailTextLine('開 LOG_LEVEL=debug 才能看到失敗時的完整訊息內容'));
    }
  } else if (!row.sent) {
    parts.push(detailTextLine('尚無送出結果記錄'));
  }
  return parts.join('');
}

function errorMessageOf(entry: LogEntry | undefined): string | undefined {
  const err = entry?.['err'];
  if (err && typeof err === 'object' && typeof (err as Record<string, unknown>)['message'] === 'string') {
    return (err as Record<string, unknown>)['message'] as string;
  }
  return undefined;
}

/**
 * 把一個 FlowGroup 底下所有原始 LogEntry 攤平回一個陣列——包含尚未配對成功
 * 的 request/response/payload 等每個片段。用來通用地掃描 userId/displayName/
 * command 這類「不是所有 log 都有、也不值得為每個訊息類型寫專屬解析」的欄
 * 位，以及計算整個流程實際耗時的時間範圍。新增一種 log 訊息、多帶一個欄位
 * 都不需要碰這裡。
 */
function flattenEntries(group: FlowGroup): LogEntry[] {
  const out: LogEntry[] = [];
  if (group.start) out.push(group.start);
  if (group.startDetail) out.push(group.startDetail);
  for (const s of group.steps) {
    out.push(s.request);
    if (s.requestPayload) out.push(s.requestPayload);
    if (s.response) out.push(s.response);
    if (s.responsePayload) out.push(s.responsePayload);
    if (s.error) out.push(s.error);
  }
  for (const m of group.misc) {
    if (m.kind === 'single') {
      out.push(m.entry);
    } else if (m.kind === 'backend-call') {
      out.push(m.request);
      if (m.requestPayload) out.push(m.requestPayload);
      if (m.response) out.push(m.response);
      if (m.responsePayload) out.push(m.responsePayload);
      if (m.error) out.push(m.error);
    } else {
      out.push(m.start);
      if (m.payload) out.push(m.payload);
      if (m.sent) out.push(m.sent);
      if (m.failure) out.push(m.failure);
      if (m.failurePayload) out.push(m.failurePayload);
    }
  }
  if (group.end) {
    out.push(group.end.start);
    if (group.end.payload) out.push(group.end.payload);
    if (group.end.sent) out.push(group.end.sent);
    if (group.end.failure) out.push(group.end.failure);
    if (group.end.failurePayload) out.push(group.end.failurePayload);
  }
  return out;
}

/**
 * 這個流程所有的 LINE 回覆，依時間順序：`group.end` 只是最後一次，mutex 逾時
 * 這類回覆兩次的事件，前面的回覆留在 `group.misc`（見 `log-grouping.ts` 的
 * `FlowGroup.end` 說明）。要問「有沒有回覆失敗」「使用者實際收到哪一則」時
 * 用這個，不要只看 `group.end`。
 */
function replyRows(group: FlowGroup): LineSendRow[] {
  const replies = group.misc.filter((m): m is LineSendRow => m.kind === 'line-reply');
  if (group.end) replies.push(group.end);
  return replies;
}

function hasReplyFailure(group: FlowGroup): boolean {
  return replyRows(group).some((r) => !!r.failure);
}

const SOURCE_LABELS: Record<string, string> = { group: '群組', room: '多人聊天室', user: '1 對 1' };
const EVENT_TYPE_LABELS: Record<string, string> = {
  join: '加入群組事件',
  memberJoined: '成員加入事件',
  leave: '離開群組事件',
  follow: '加好友事件',
  unfollow: '封鎖事件',
  postback: 'Postback 事件',
};

function groupSourceType(group: FlowGroup): string {
  if (!group.start) return '';
  const detailSource =
    group.startDetail && typeof group.startDetail['source'] === 'object' && group.startDetail['source'] !== null
      ? (group.startDetail['source'] as Record<string, unknown>)['type']
      : undefined;
  return (typeof group.start['sourceType'] === 'string' && group.start['sourceType']) ||
    (typeof detailSource === 'string' && detailSource) ||
    '';
}

function groupSource(group: FlowGroup, kind: EventKind): string {
  if (group.start) {
    const srcType = groupSourceType(group);
    return SOURCE_LABELS[srcType] ?? (srcType || '未知來源');
  }
  if (kind === 'schedule') return '排程 · cron';
  return 'HTTP · POST /webhook';
}

// 跟 `handlers/message-handler.ts` 的 log 訊息字面量一致。
const MESSAGE_CLASSIFIED_MSG = 'Message classified';
const MESSAGE_IGNORED_MSGS = new Set(['Message ignored: not text', 'Message ignored: no userId']);

function messageClassifiedEntry(group: FlowGroup): LogEntry | undefined {
  return flattenEntries(group).find((e) => e.msg === MESSAGE_CLASSIFIED_MSG);
}

/** AI 群組的召喚或插話（`services/ai/responder.ts`）：不論回不回覆都是刻意的，也不是一般對話。 */
function aiResponderEntry(group: FlowGroup): LogEntry | undefined {
  return flattenEntries(group).find((e) => e.msg === 'AI responder');
}

/**
 * 訊息事件是不是指令（`@Dobby +1` 這類）還是普通對話。
 *
 * 優先看 `message-handler.ts` 在所有分支之前記的 info 摘要
 * `Message classified`（`isCommand`/`commandType`），`LOG_LEVEL=info`
 * 下也分得出來。被 `message-handler.ts` 直接略過的非文字訊息、沒有 userId 的
 * 訊息不會有這行，算對話（沒有指令被處理，也不該被標成「指令沒回覆」的警告）。
 *
 * 以下兩層只給加這行之前寫下的舊 log 檔用：先看 debug 層的
 * `Routing command`/`Auto-reply lookup`；再沒有就退而用「這個流程有沒有
 * Notion 呼叫」猜。這個猜法在 info 下並不準——`message-handler.ts` 對每則
 * 文字訊息都會查一次 USERS（群組／room 還會累加發言數），閒聊也有 Notion
 * 呼叫，所以舊的 info log 檔裡文字訊息幾乎都會被判成指令。
 */
function groupKind(group: FlowGroup): EventKind {
  if (!group.start) return 'schedule';
  const msgType = String(group.start['type'] ?? '');
  if (msgType === 'join' || msgType === 'memberJoined') return 'join';
  if (msgType === 'message') {
    const classified = messageClassifiedEntry(group);
    if (classified) return classified['isCommand'] === true ? 'command' : 'chat';
    const flat = flattenEntries(group);
    if (flat.some((e) => MESSAGE_IGNORED_MSGS.has(String(e.msg ?? '')))) return 'chat';
    // 'Routing command' 只會從 message-handler.ts 的指令分支發出；
    // 'Message looks like command but failed to parse' 是那個分支以前的
    // 解析失敗出口（實際上從沒走到過，已移除），兩者都當「被判定為指令」的證據。
    if (flat.some((e) => e.msg === 'Routing command' || e.msg === 'Message looks like command but failed to parse')) {
      return 'command';
    }
    // 舊 log 檔的對話行（自動回覆移除前寫的）。
    if (flat.some((e) => e.msg === 'Auto-reply lookup' || e.msg === 'Skipping auto-reply for admin')) return 'chat';
    // 舊 log 檔（沒有 `Message classified`）在 info 下的最後手段，見上方說明。
    return group.steps.length > 0 ? 'command' : 'chat';
  }
  return 'chat';
}

function groupTitle(group: FlowGroup, kind: EventKind): string {
  if (group.start) {
    const msgType = String(group.start['type'] ?? '');
    if (msgType === 'message') {
      const content = group.startDetail ? messageLabel(group.startDetail['message']) : '';
      return content ? `「${content}」` : '訊息事件（開 LOG_LEVEL=debug 才能看到指令內容）';
    }
    return EVENT_TYPE_LABELS[msgType] ?? (msgType ? `${msgType} 事件` : '未知事件');
  }
  if (group.end) {
    const label = group.end.kind === 'line-reply' ? 'LINE 回覆' : 'LINE 推播';
    return hasReplyFailure(group) ? `${label}失敗` : `${label}記錄`;
  }
  const singles = group.misc.filter((r): r is SingleRow => r.kind === 'single');
  // 排程事件優先用排程自己的摘要行當標題：共用的 service 也可能在摘要之前記
  // info（例如 `getEventOccupancy` 的 `Event occupancy unavailable…`），直接取
  // 第一筆的話週報中止事件的標題會變成那一行。
  const scheduleSummary = singles.find((r) =>
    SCHEDULE_ORIGIN_MARKERS.some(([marker]) => matchesScheduleMarker(String(r.entry.msg ?? ''), marker))
  );
  const titleEntry = scheduleSummary ?? singles[0];
  if (titleEntry) return String(titleEntry.entry.msg ?? '背景作業');
  if (group.steps.length > 0) return group.steps.every((s) => s.source === 'db') ? '資料庫批次作業' : 'Notion API 批次作業';
  if (group.misc.some((r) => r.kind === 'line-push')) return 'LINE 推播作業';
  return kind === 'system' ? '系統事件' : group.reqId ? '背景作業' : '背景/未關聯事件';
}

/**
 * 事件的「使用者」（觸發這次事件的人）。userId 跟顯示名稱一定出自同一個
 * 人：先決定 userId，名稱只從「同一筆 log 也帶著這個 userId」的 log 取（目
 * 前只有 `profile-service.ts` 的 `LINE get profile detail`）。不能各自抓
 * 「第一筆有 userId 的 log」跟「第一筆有 displayName 的 log」再拼起來——
 * `flattenEntries()` 的順序不是時間順序，而且同一個事件裡的名字可能屬於別
 * 人：管理員代報 `+1 @X` 時 `targetDisplayName` 是被報名的 X（改顯示成「對
 * 象」，見 `groupTargetName()`）。找不到同一人的名字就只顯示 userId，不拿別
 * 人的名字湊。
 *
 * userId 的來源優先順序：
 * 1. `message-handler.ts` 的 debug `handleMessage`——訊息事件的發話者。
 * 2. `Processing event detail`（debug）的 `source.userId`——同樣是觸發這次
 *    事件的人，`handleMessage` 沒記到時（例如非文字訊息提早 return）的備援。
 * 3. 其他 LINE 事件（`memberJoined` 這類 source 是群組、沒有 `source.userId`
 *    的）退回第一筆有 `userId` 的 log，例如新成員的 profile 查詢。
 *
 * 沒有 `Processing event` 的事件（排程等）一律不顯示使用者：display-name
 * 排程之類的批次作業會連續處理好幾個人，沒有「這個事件是誰觸發的」這回事，
 * 硬挑一筆只會顯示成某個不相干的人。
 */
function groupWho(group: FlowGroup): { userId: string; name: string | null } {
  if (!group.start) return { userId: '', name: null };
  const flat = flattenEntries(group);
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const detailSource =
    group.startDetail && typeof group.startDetail['source'] === 'object' && group.startDetail['source'] !== null
      ? (group.startDetail['source'] as Record<string, unknown>)
      : undefined;
  const userId =
    str(flat.find((e) => e.msg === 'handleMessage' && str(e['userId']))?.['userId']) ||
    str(detailSource?.['userId']) ||
    str(flat.find((e) => str(e['userId']))?.['userId']);
  if (!userId) return { userId: '', name: null };
  const nameEntry = flat.find((e) => e['userId'] === userId && str(e['displayName']));
  return { userId, name: nameEntry ? str(nameEntry['displayName']) : null };
}

/**
 * 報名／請假改到的人（`registration-handler.ts`／`leave-handler.ts` 的 info
 * log `Registration handler outcome`／`Leave handler outcome` 成功那一行的 `targetDisplayName`）。
 * 自己報名時也會有，這時就是發話者本人在人員清單上的名字（可能跟 LINE 顯
 * 示名稱不同）；log 裡分不出是自己還是代報，所以一律標成「對象」，不當成
 * 發話者的名字。
 */
function groupTargetName(group: FlowGroup): string | null {
  for (const e of flattenEntries(group)) {
    const name = e['targetDisplayName'];
    if (typeof name === 'string' && name) return name;
  }
  return null;
}

/**
 * 群組 ID——只有 `LOG_LEVEL=debug` 才看得到，來源有兩種：
 * `profile-service.ts` 的除錯訊息直接帶 top-level `groupId`欄位，或是
 * `Processing event detail` 裡完整的 `source` 物件（LINE 的
 * `source.type === 'group'` 時會帶 `groupId`）。`LOG_LEVEL=info` 時兩者都
 * 不存在，回傳空字串是預期行為，不是 bug。
 */
function groupGroupId(group: FlowGroup): string {
  for (const e of flattenEntries(group)) {
    if (typeof e['groupId'] === 'string' && e['groupId']) return e['groupId'] as string;
    const source = e['source'];
    if (source && typeof source === 'object') {
      const gid = (source as Record<string, unknown>)['groupId'];
      if (typeof gid === 'string' && gid) return gid;
    }
  }
  return '';
}

// 跟 `utils/log-upload.ts` 的 log 訊息字面量一致——不從那邊 import，測試會
// 整個 mock 掉 log-upload.js，常數會變成 undefined。
const R2_SYNC_COMPLETE_MSG = 'R2 log sync complete';
const READ_CACHE_REFRESH_COMPLETE_MSG = 'Read cache refresh complete';
const GROUP_STATUS_REFRESH_COMPLETE_MSG = 'AI group status refresh complete';

const SCHEDULE_ORIGIN_MARKERS: Array<[string, string]> = [
  ['Starting display name batch update', 'display-name-update'],
  ['Display name update complete', 'display-name-update'],
  ['Display name update failed', 'display-name-update'],
  ['Weekly push complete', 'weekly-push'],
  ['Weekly push aborted', 'weekly-push'],
  ['Weekly push failed', 'weekly-push'],
  [R2_SYNC_COMPLETE_MSG, 'log-upload'],
  ['Failed to upload log file to R2, skipping', 'log-upload'],
  ['R2 log sync failed: could not read log directory', 'log-upload'],
  ['R2 log sync failed: could not initialize S3 client', 'log-upload'],
  // 手動清除要排在 refresh 前面：清除後的那輪重載也會記 `Read cache refresh complete`，
  // 先比對到它的話會被當成定時重載、折疊進去藏起來。
  ['Read cache cleared from /logs', 'read-cache-clear'],
  [READ_CACHE_REFRESH_COMPLETE_MSG, 'read-cache-refresh'],
  ['Read cache refresh failed', 'read-cache-refresh'],
  [GROUP_STATUS_REFRESH_COMPLETE_MSG, 'group-status-refresh'],
  ['AI group status refresh failed', 'group-status-refresh'],
  ['AI holiday refresh complete', 'holiday-refresh'],
  ['AI holiday refresh failed', 'holiday-refresh'],
  ['AI memory summary', 'memory-summary'],
  ['AI memory summary failed', 'memory-summary'],
];

/**
 * 訊息等於標記，或以「標記 + `:`」開頭（`Weekly push aborted: DOBBY_GROUP_IDS is not set`
 * 這類把原因接在冒號後面的訊息）。只用 `===` 的話帶原因的訊息永遠配不到。
 */
function matchesScheduleMarker(msg: string, marker: string): boolean {
  return msg === marker || msg.startsWith(`${marker}:`);
}

/**
 * 列表上可以「連續幾筆折疊成一列」的事件種類——只有純雜訊、又高頻的才收
 * （R2 同步：`LOG_LEVEL=debug` 下每 15 分鐘一輪、每輪都記一行
 * `R2 log sync complete`；讀取快取重載：每 15 分鐘一輪，info 層就有 Notion
 * 呼叫。一天近百張卡片會把真正的指令淹掉）。折疊只發生在
 * 前端畫面（`regroupMerges()`），log 檔本身、`buildEvents()`、`?format=text`
 * 匯出、分頁徽章數字都照舊逐筆計算。狀態不是「完成」的那一輪（例如某個
 * 檔案上傳失敗）不收進來，會打斷連續的一串、照常單獨顯示，異常不會被藏起來。
 */
const MERGE_LABELS: Record<string, string> = { 'r2-sync': 'R2 備份同步', 'read-cache-refresh': '讀取快取重載' };

/**
 * 排程來源（SCHEDULE_ORIGIN_MARKERS 的 slug）→ 折疊用的 key。AI 群組近況每 10 分鐘重讀一次
 * Notion，跟讀取快取重載共用 key：分開的話兩種交錯出現，相鄰的同類卡片太少，幾乎折不起來。
 */
const MERGEABLE_ORIGINS: Record<string, string> = {
  'log-upload': 'r2-sync',
  'read-cache-refresh': 'read-cache-refresh',
  'group-status-refresh': 'read-cache-refresh',
};

function eventMergeKey(kind: EventKind, origin: string, status: EventStatus): string | null {
  return kind === 'schedule' && status === 'ok' ? (MERGEABLE_ORIGINS[origin] ?? null) : null;
}

/** 「來自」欄位——訊息事件是指令類型，排程事件是排程檔案名稱，其餘退回一個通用標籤。 */
function groupOrigin(group: FlowGroup, kind: EventKind): string {
  const responder = aiResponderEntry(group);
  // 插話之前的 log 沒有 trigger，都是召喚。
  if (responder) return responder['trigger'] === 'interject' ? 'AI 插話' : 'AI 召喚';
  if (kind === 'command') {
    const classified = messageClassifiedEntry(group);
    if (classified && typeof classified['commandType'] === 'string') return classified['commandType'];
    // 舊 log 檔沒有 `Message classified`，只能靠 debug 層的 `Routing command`。
    for (const e of flattenEntries(group)) {
      if (e.msg === 'Routing command' && e['command'] && typeof e['command'] === 'object') {
        const type = (e['command'] as Record<string, unknown>)['type'];
        if (typeof type === 'string') return type;
      }
    }
    return '（未知，需要 LOG_LEVEL=debug）';
  }
  if (kind === 'chat') return '對話（非指令）';
  if (kind === 'join') return String(group.start?.['type'] ?? 'memberJoined');
  // schedule
  const msgs = flattenEntries(group).map((e) => String(e.msg ?? ''));
  for (const [marker, slug] of SCHEDULE_ORIGIN_MARKERS) {
    if (msgs.some((m) => matchesScheduleMarker(m, marker))) return slug;
  }
  return '排程作業';
}

function isDegradationEntry(entry: LogEntry): boolean {
  return Object.hasOwn(DEGRADATION_EXPLANATIONS, String(entry.msg ?? ''));
}

function groupStatus(group: FlowGroup, kind: EventKind): EventStatus {
  const hasDomainError =
    group.steps.some((s) => !!s.error) ||
    hasReplyFailure(group) ||
    group.misc.some((m) => m.kind === 'line-push' && !!m.failure);
  if (hasDomainError) return 'error';
  const flat = flattenEntries(group);
  // 真正的 error/fatal 要排在下面「指令沒回覆 → 警告」之前：沒被 handler 接
  // 住的例外（event-router.ts 的 `Error handling event`）一定沒有回覆，排在
  // 後面會被當成「指令打錯字」。降級訊息要「逐行」濾掉再看剩下的行——
  // `buildMemberJoinedWelcome error, using fallback` 是 error 等級但屬於降級，
  // 整段搬過來會把它改判成失敗；反過來也不能「事件裡有降級訊息就整個跳過
  // 這個檢查」，否則同時有 `User tracking failed (non-blocking)` 跟
  // `Error handling event` 的事件會漏掉後者。
  if (flat.some((e) => !isDegradationEntry(e) && ['error', 'fatal'].includes(levelNameOf(e)))) return 'error';
  // 看起來像指令、但整個流程從頭到尾沒有送出任何 LINE 回覆——通常代表指令
  // 解析失敗（例如日期格式不符），使用者完全沒收到反應。這種「安靜的
  // 失敗」值得跟真正的錯誤分開標示，方便定期檢查是不是指令說明不夠清楚。
  if (kind === 'command' && !group.end && !aiResponderEntry(group)) return 'warn';
  if (flat.some(isDegradationEntry)) return 'degraded';
  // 走到這裡剩下的 error/fatal 只可能是降級訊息，而有降級訊息的事件上一步
  // 已經回傳 degraded，所以只剩 warn 要看。
  if (flat.some((e) => levelNameOf(e) === 'warn')) return 'warn';
  return 'ok';
}

/** groupStatus() 判定為 degraded 時，組出詳情頁上方的降級原因說明。 */
function groupDegradedText(group: FlowGroup): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const e of flattenEntries(group)) {
    const msg = String(e.msg ?? '');
    const explanation = DEGRADATION_EXPLANATIONS[msg];
    if (explanation && !seen.has(msg)) {
      seen.add(msg);
      parts.push(`${msg} — ${explanation}`);
    }
  }
  return parts.join('；');
}

function groupFlag(group: FlowGroup): string | null {
  if (hasReplyFailure(group)) return 'LINE 回覆失敗';
  if (group.misc.some((m) => m.kind === 'line-push' && m.failure)) return 'LINE 推播失敗';
  const failed = group.steps.find((s) => !!s.error);
  if (failed) return failed.source === 'db' ? '資料庫呼叫失敗' : 'Notion API 失敗';
  const totalRetries = group.steps.reduce((sum, s) => sum + (s.attempts > 1 ? s.attempts - 1 : 0), 0);
  return totalRetries > 0 ? `重試 ${totalRetries} 次` : null;
}

function lineMessagesOf(entry: LogEntry | undefined): string[] | null {
  const messages = entry?.['messages'];
  return Array.isArray(messages) ? messages.map(String) : null;
}

/**
 * 一次 LINE reply/push 可能包含好幾則獨立訊息（例如 `season` 指令一次最多
 * 回 3 則）。單純用 `\n` 把 `messages` 接成一串，會跟「一則有很多行的長
 * 訊息」在畫面上完全無法分辨——`messages.length > 1` 時幫每則加上 `[i/N]`
 * 序號區隔，`groupPreview()`（卡片預覽）跟 `lineStepTimeline()`（展開後的
 * 時間軸明細）共用這個函式，確保兩處呈現方式一致。`?format=text` 匯出
 * （`renderEventDetailText()`）直接複用 `lineStepTimeline()` 算出的
 * `TimelineStep.body`，不需要另外處理。見 TODO.md「/logs 頁面看不出一次
 * LINE 回覆其實是好幾則獨立訊息」。
 */
function annotateMultiMessage(messages: string[]): string[] {
  return messages.length > 1 ? messages.map((m, i) => `[${i + 1}/${messages.length}] ${m}`) : messages;
}

/** 卡片預覽（`groupPreview()`）用：多則訊息時在最前面加一行「（共 N 則訊息）」總覽，方便在被壓成一行、以 `·` 分隔的預覽列裡也能一眼看出則數。 */
function formatMessagesForPreview(messages: string[]): string {
  const annotated = annotateMultiMessage(messages);
  return messages.length > 1 ? `（共 ${messages.length} 則訊息）\n${annotated.join('\n')}` : annotated.join('\n');
}

// 跟 `services/mutex.ts` 的 log 訊息字面量一致。
const PREVIEW_EXCLUDED_MSGS = new Set(['Mutex task finished']);

function groupPreview(group: FlowGroup): string {
  if (group.end) {
    // 預覽顯示使用者實際收到的那則：mutex 逾時時第一次回覆（逾時訊息）送出
    // 成功、最後一次被 LINE 拒絕，直接拿 group.end 會讓卡片只剩「回覆失敗」，
    // 看起來像使用者什麼都沒收到。狀態跟 flag 仍然反映那次失敗。都沒送出成
    // 功才退回最後一次。同一個 replyToken 只能成功用一次，實務上不會有兩則
    // 都送出成功；真的有就取最後一則。
    const replies = replyRows(group);
    let reply = group.end;
    for (const r of replies) if (r.sent) reply = r;
    if (reply.failure) {
      return `回覆失敗\n${errorMessageOf(reply.failure) ?? String(reply.failure.msg ?? '傳送失敗')}`;
    }
    const messages = lineMessagesOf(reply.payload);
    if (messages) return formatMessagesForPreview(messages);
    if (reply.sent) return '回覆已送出（開 LOG_LEVEL=debug 才能看到訊息內容）';
    return '尚無回覆結果記錄';
  }
  const push = group.misc.find((m) => m.kind === 'line-push');
  if (push && push.kind === 'line-push') {
    if (push.failure) {
      return `推播失敗\n${errorMessageOf(push.failure) ?? String(push.failure.msg ?? '傳送失敗')}`;
    }
    const messages = lineMessagesOf(push.payload);
    if (messages) return formatMessagesForPreview(messages);
    if (push.sent) return '推播已送出（開 LOG_LEVEL=debug 才能看到訊息內容）';
  }
  // 沒有 LINE 回覆/推播可用時，用這個流程裡最後一筆通用單行 log（例如排程
  // 作業結束時的摘要 log）當預覽，比固定公式更能反映實際發生了什麼——不用
  // 為新的摘要 log 訊息另外寫規則，通用渲染器的欄位一樣會自動出現。
  // `Mutex task finished` 不當預覽：它在任務真正結束時才寫出，fire-and-forget 的
  // trackUser 會讓它排在 `Event processed` 後面、變成群組閒聊的最後一筆；它的
  // key 又可能是 `user-track-${userId}`，當預覽會把卡片上本該遮蔽的 userId 明文
  // 露出來（mutex.ts 的 logSummary）。
  const singles = group.misc.filter(
    (r): r is SingleRow => r.kind === 'single' && !PREVIEW_EXCLUDED_MSGS.has(String(r.entry.msg ?? ''))
  );
  const lastSingle = singles.at(-1)?.entry;
  if (lastSingle) {
    const { level: _level, time: _time, msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } = lastSingle;
    const extraText = Object.entries(extra)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => `${k}: ${formatExtraValue(v)}`)
      .join(' · ');
    return extraText ? `${String(msg ?? '')}\n${extraText}` : String(msg ?? '');
  }
  return (
    (group.start ? '事件觸發' : group.reqId ? '(無 Processing event 記錄)' : '背景/未關聯事件') +
    ' → ' +
    group.steps.length +
    ' 次 API 呼叫 → ' +
    (group.end ? 'LINE 回覆' : '(無回覆記錄)')
  );
}

interface BatchStat {
  label: string;
  value: number;
  color: string;
}

/**
 * 排程事件結束時的摘要 log（例如 `Display name update complete` 的
 * `{updated, unchanged, skipped, failed, noUserId, total}`、`Weekly push
 * complete` 的 `{succeeded, failed, total}`）通用地抓出數字欄位畫成比例條——
 * 不特別認識任何排程的欄位名稱，只要是數字就收，`total` 排除掉（畫進去會讓
 * 比例條變成一半是重複的），依欄位名稱的關鍵字猜顏色，名稱不含 fail／success
 * 之類關鍵字的畫灰色。新增一種排程摘要 log 不需要改這裡。
 *
 * 這裡不會檢查 `total` 是不是其他欄位的加總，每個「X / N」的 N 是其他欄位
 * 自己加起來的數字，不是 `total`。所以寫摘要 log 的排程要自己保證每個項目都
 * 落在某個計數裡：漏算的項目不會出現在圖上，比例會被放大（display-name 以前
 * 沒算「名稱沒變」和「沒有 userId」，30 人只更新 1 人也顯示成 100%、「1 / 1」）。
 */
function computeBatch(group: FlowGroup, kind: EventKind): BatchStat[] | null {
  if (kind !== 'schedule') return null;
  const singles = group.misc.filter((r): r is SingleRow => r.kind === 'single');
  const lastSingle = singles.at(-1)?.entry;
  if (!lastSingle) return null;
  const { level: _level, time: _time, msg: _msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } =
    lastSingle;
  const stats: BatchStat[] = [];
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || key.toLowerCase() === 'total') continue;
    const color = /fail|error/i.test(key) ? '#e0807f' : /success|succeed|updated|sent|complete/i.test(key) ? '#7fb894' : '#595d6c';
    stats.push({ label: key, value, color });
  }
  return stats.length >= 2 ? stats : null;
}

// 每個字串欄位都會被直接塞進 HTML，產生這個物件的函式自己要先呼叫
// escapeHtml()——這裡不會再做一次跳脫。
interface TimelineStep {
  levelName: string;
  color: string;
  endpointLabel: string;
  title: string;
  path: string;
  duration: string;
  note: string;
  noteTitle: string;
  noteTone?: 'warn' | 'error';
  detailText: string;
  body: string;
  bodyLabel: string;
}

/**
 * 起點 step（「收到訊息」）的展開內容——跟 note 欄位只挑幾個欄位摘要不同，
 * 這裡把 group.start（Processing event）/group.startDetail（Processing event
 * detail，debug 等級才有）的完整原始內容都印出來，尤其是 note 沒有顯示的
 * source/message 完整物件。level/time/msg/reqId/pid/hostname 這些欄位在其他
 * 地方（timestamp、log level 顏色等）已經看得到，這裡剔除掉避免重複雜訊。
 */
function startEventDetail(group: FlowGroup): string {
  const parts: string[] = [];
  if (group.start) {
    const { level: _level, time: _time, msg: _msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } = group.start;
    parts.push(detailJsonSection('Processing event', extra));
  }
  if (group.startDetail) {
    const { level: _level, time: _time, msg: _msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } = group.startDetail;
    parts.push(detailJsonSection('Processing event detail（來源與訊息內容）', extra));
  } else {
    parts.push(detailTextLine('開 LOG_LEVEL=debug 才能看到完整 webhook event 內容（來源與訊息內容）'));
  }
  return parts.join('');
}

function startStepTimeline(group: FlowGroup): TimelineStep {
  const entry = group.start!;
  const levelName = levelNameOf(entry);
  const msgType = String(entry['type'] ?? '');
  const srcType = groupSourceType(group);
  const content = msgType === 'message' && group.startDetail ? messageLabel(group.startDetail['message']) : '';
  const parts: string[] = [];
  if (msgType === 'message') {
    parts.push(content ? `「${content}」` : '開 LOG_LEVEL=debug 才能看到指令內容');
  }
  if (msgType) parts.push(msgType);
  if (srcType) parts.push(SOURCE_LABELS[srcType] ?? srcType);
  // webhookEventId 只是拿去跟 LINE 後台/客服對照用的識別碼，沒有語意，跟
  // 其他描述性資訊放在同一行、不特別強調；舊格式的 log（這次改動之前寫的）
  // 沒有這個欄位，就單純不顯示，不是解析失敗。
  const webhookEventId = entry['webhookEventId'];
  if (typeof webhookEventId === 'string' && webhookEventId) {
    parts.push(`webhookEventId: ${webhookEventId}`);
  }
  // lagMs（事件發生到 Pi 開始處理）判讀限制見 docs/logging.md「起點」那段。
  // 負值是 Pi／容器時鐘偏差，正常現象，照實顯示、不標色；重送事件的值本來
  // 就很大，搭配下面的重送提示看。不用 formatDuration()，它把 ≤0 印成「—」。
  // 舊 log 沒有這個欄位就不顯示。
  const lagMs = entry['lagMs'];
  if (typeof lagMs === 'number' && Number.isFinite(lagMs)) {
    parts.push(`延遲 ${Math.round(lagMs)}ms`);
  }
  // isRedelivery 平常幾乎都是 false，沒有資訊價值；只有 true（LINE 重送了
  // 同一筆事件）才值得跳出來讓人注意，所以只在這個情況才加進 note，並且
  // 把整行提升成跟「尚無回應記錄」同一種 warn 色塊，跟這個頁面其他「只在
  // 異常時才顯示」的慣例（flag／degraded 那些欄位）一致。
  const isRedelivery = entry['isRedelivery'] === true;
  if (isRedelivery) {
    parts.push('LINE 重送這筆事件（isRedelivery）');
  }
  return {
    levelName,
    color: LEVEL_COLORS[levelName] ?? '#94a3b8',
    endpointLabel: '起點',
    title: '收到訊息',
    path: '',
    duration: '',
    note: escapeHtml(parts.join(' · ')),
    noteTitle: '',
    noteTone: isRedelivery ? 'warn' : undefined,
    detailText: startEventDetail(group),
    body: '',
    bodyLabel: '',
  };
}

const REQUEST_BODY_NOTE_MAX_LEN = 300;

function callStepTimeline(row: BackendCallRow): TimelineStep {
  const levelName = LEVEL_NAMES[row.error?.level ?? row.response?.level ?? row.request.level ?? 30] ?? 'info';
  const retrySuffix = row.attempts > 1 ? ` · 重試 ${row.attempts - 1} 次` : '';
  const durationMs = row.response?.['durationMs'] ?? row.error?.['durationMs'];
  let note = '';
  let noteTone: 'warn' | 'error' | undefined;
  if (row.error) {
    const status = row.error['status'];
    note = `${callLabel(row)}失敗` + (typeof status === 'number' ? ` · HTTP ${status}` : '');
    noteTone = 'error';
  } else if (!row.response) {
    note = '尚無回應記錄';
    noteTone = 'warn';
  } else {
    // 成功的呼叫本來完全不顯示 note，逼著人一定要點開才能看到「這次到底
    // 寫了/查了什麼內容」——而 `?format=text` 精簡匯出又刻意不含展開內容
    // （detailText，避免重演這次改動起因的那次把整個 Notion 頁面物件貼進
    // 對話的事故），兩者疊起來會讓精簡匯出完全看不到請求內容，診斷「寫進
    // Notion 的到底是哪幾筆」這類 bug 時完全沒用。這裡只截斷請求 body（不
    // 含回應），因為回應通常只是把整個頁面物件連同無關的 rollup/relation
    // 全部回顯一次，才是原本那次事故裡佔掉幾百行的真正來源；要看回應內容
    // 還是得展開這一步或開瀏覽器版。
    const input = callInput(row);
    if (input !== undefined && !(Array.isArray(input) && input.length === 0)) {
      const label = row.source === 'db' ? '參數' : '請求內容';
      note = escapeHtml(`${label}: ${truncate(JSON.stringify(input), REQUEST_BODY_NOTE_MAX_LEN)}`);
    }
  }
  return {
    levelName,
    color: LEVEL_COLORS[levelName] ?? '#94a3b8',
    endpointLabel: '',
    title: (row.purpose ? escapeHtml(row.purpose) : callLabel(row)) + retrySuffix,
    path: escapeHtml(callEndpoint(row)),
    duration: typeof durationMs === 'number' ? formatDuration(durationMs) : '',
    note,
    noteTitle: '',
    noteTone,
    detailText: callDetail(row),
    body: '',
    bodyLabel: '',
  };
}

function lineStepTimeline(row: LineSendRow, isEndpoint: boolean): TimelineStep {
  const levelName = LEVEL_NAMES[row.failure?.level ?? row.sent?.level ?? row.start.level ?? 30] ?? 'info';
  const kindLabel = row.kind === 'line-reply' ? 'LINE 回覆' : 'LINE 推播';
  const messages = lineMessagesOf(row.payload);
  const endTime = row.failure?.time ?? row.sent?.time;
  const duration =
    typeof endTime === 'number' && typeof row.start.time === 'number' ? formatDuration(endTime - row.start.time) : '';

  let title: string;
  let note = '';
  let noteTone: 'error' | undefined;
  let body = '';
  let bodyLabel = '';
  if (row.failure) {
    title = `${kindLabel}失敗`;
    note = errorMessageOf(row.failure) ?? String(row.failure['msg'] ?? '傳送失敗');
    noteTone = 'error';
    bodyLabel = '這則訊息沒有送出' + (messages && messages.length > 1 ? `（共 ${messages.length} 則）` : '');
    if (messages) body = annotateMultiMessage(messages).join('\n');
  } else if (row.sent) {
    title = `${kindLabel}已送出`;
    if (messages) {
      const countSuffix = messages.length > 1 ? `（共 ${messages.length} 則）` : '';
      bodyLabel = (row.kind === 'line-reply' ? 'Dobby 送給使用者的訊息' : 'Dobby 推播的訊息') + countSuffix;
      body = annotateMultiMessage(messages).join('\n');
    } else {
      note = '開 LOG_LEVEL=debug 才能看到訊息內容';
    }
  } else {
    title = `${kindLabel}處理中`;
    note = '尚無送出結果記錄';
  }

  return {
    levelName,
    color: LEVEL_COLORS[levelName] ?? '#94a3b8',
    endpointLabel: isEndpoint ? '終點' : '',
    title,
    path: escapeHtml(`${row.method} ${row.path}`),
    duration,
    note: escapeHtml(note),
    noteTitle: '',
    noteTone,
    detailText: lineSendDetail(row),
    body: escapeHtml(body),
    bodyLabel,
  };
}

function singleStepTimeline(entry: LogEntry): TimelineStep {
  const levelName = levelNameOf(entry);
  const { level: _level, time: _time, msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } = entry;
  const pairs = Object.entries(extra).filter(([, v]) => v !== null && v !== undefined);
  const fullNote = pairs.map(([k, v]) => `${k}: ${formatExtraValue(v)}`).join(' · ');
  const shownNote = pairs.map(([k, v]) => `${k}: ${truncate(formatExtraValue(v), EXTRA_VALUE_MAX_LEN)}`).join(' · ');
  return {
    levelName,
    color: LEVEL_COLORS[levelName] ?? '#94a3b8',
    endpointLabel: '',
    title: escapeHtml(String(msg ?? '')),
    path: '',
    duration: '',
    note: escapeHtml(shownNote),
    noteTitle: escapeHtml(fullNote),
    detailText: '',
    body: '',
    bodyLabel: '',
  };
}

/**
 * 起點固定第一步；其餘（Notion 呼叫、雜項、終點回覆）全部依實際時間混排。
 * 終點不固定放最後：fire-and-forget 的 `trackUser`（USERS 重查、累加發言數
 * PATCH、`Mutex task finished`）常在回覆送出之後才完成，固定放最後會讓畫面
 * 看起來像它們發生在回覆之前。終點仍保留「終點」標示，只是不一定是最後一步。
 */
function buildTimeline(group: FlowGroup): TimelineStep[] {
  const rows: DisplayRow[] = [...group.steps, ...group.misc];
  if (group.end) rows.push(group.end);
  // 時間相同時照 log 檔原始順序（seq），不能靠穩定排序維持 rows 的串接順序——
  // 那會變成同一毫秒一律「Notion 步驟在前、雜項在後、終點最後」。
  const orderedRows = rows.sort(compareDisplayRows);

  const steps: TimelineStep[] = [];
  if (group.start) steps.push(startStepTimeline(group));
  for (const row of orderedRows) {
    switch (row.kind) {
      case 'backend-call':
        steps.push(callStepTimeline(row));
        break;
      case 'line-reply':
      case 'line-push':
        steps.push(lineStepTimeline(row, row === group.end));
        break;
      case 'single':
        steps.push(singleStepTimeline(row.entry));
        break;
    }
  }
  return steps;
}

function maskId(id: string): string {
  if (!id) return '';
  if (id.length <= 9) return '●'.repeat(id.length);
  return `${id.slice(0, 5)}●●●●●●${id.slice(-3)}`;
}

interface EventView {
  key: string;
  reqId: string;
  timeMs: number;
  time: string;
  stamp: string;
  kind: EventKind;
  kindLabel: string;
  kindCss: string;
  title: string;
  hasWho: boolean;
  /** 使用者的顯示名稱——一定跟 `userIdRaw` 是同一個人，見 `groupWho()`。 */
  name: string | null;
  userIdRaw: string;
  /** 報名／請假的對象（`targetDisplayName`），見 `groupTargetName()`。 */
  targetName: string | null;
  groupIdRaw: string;
  source: string;
  origin: string;
  status: EventStatus;
  statusLabel: string;
  flag: string | null;
  preview: string;
  degradedText: string;
  batch: BatchStat[] | null;
  stepsHeading: string;
  durationText: string;
  searchText: string;
  /** 可折疊事件的種類（見 `MERGE_LABELS`），不可折疊就是 `null`。 */
  mergeKey: string | null;
  rawEntries: LogEntry[];
  /**
   * 完整時間軸（含每一步展開後的 Notion/LINE payload JSON 樹）——組裝成本
   * 不小，7 天份量的事件裡使用者實際只會點開一兩筆，所以延遲到真的要畫
   * 詳情頁（`eventDetailHtml`/`renderEventDetailText`）那一刻才算，並快取
   * 結果避免同一個 EventView 被畫兩次時重算。
   */
  getSteps: () => TimelineStep[];
}

const STEPS_HEADING_BY_KIND: Partial<Record<EventKind, string>> = { schedule: '執行過程', system: '發生了什麼' };

function buildEventView(group: FlowGroup, rawEntries: LogEntry[]): EventView {
  const times = flattenEntries(group)
    .map((e) => e.time ?? 0)
    .filter((t) => t > 0);
  const first = times.length > 0 ? Math.min(...times) : group.firstTime;
  const last = times.length > 0 ? Math.max(...times) : group.firstTime;
  const kind = groupKind(group);
  const status = groupStatus(group, kind);
  const title = groupTitle(group, kind);
  const preview = groupPreview(group);
  const { userId: userIdRaw, name } = groupWho(group);
  const targetName = groupTargetName(group);
  const groupIdRaw = groupGroupId(group);
  const origin = groupOrigin(group, kind);
  const source = groupSource(group, kind);

  let cachedSteps: TimelineStep[] | undefined;

  return {
    key: group.reqId || 'noreq',
    reqId: group.reqId,
    timeMs: first,
    time: taipeiTimeOnlyFormatter.format(new Date(first)),
    stamp: formatTime(first),
    kind,
    kindLabel: KIND_META[kind].label,
    kindCss: KIND_META[kind].css,
    title,
    hasWho: !!userIdRaw,
    name,
    userIdRaw,
    targetName,
    groupIdRaw,
    source,
    origin,
    status,
    statusLabel: STATUS_LABELS[status],
    flag: groupFlag(group),
    preview,
    degradedText: status === 'degraded' ? groupDegradedText(group) : '',
    batch: computeBatch(group, kind),
    stepsHeading: STEPS_HEADING_BY_KIND[kind] ?? '處理過程',
    durationText: formatDuration(last - first),
    searchText: [title, preview, group.reqId, name ?? '', userIdRaw, targetName ?? '', origin]
      .join(' ')
      .toLowerCase(),
    mergeKey: eventMergeKey(kind, origin, status),
    rawEntries,
    getSteps: () => (cachedSteps ??= buildTimeline(group)),
  };
}

/**
 * 已知、會落進「系統」分類（沒有 reqId、非伺服器生命週期訊息）的具體訊息
 * 對照表——跟 `SCHEDULE_ORIGIN_MARKERS` 同一套「已知訊息對照表＋通用
 * fallback」模式。不要假設掉進這個分類的訊息一定是錯誤：webhook 一次收到
 * 多筆事件是正常、預期內的情況，只是少見；簽章驗證失敗才是真正的異常。
 *
 * `source`（列表卡片跟詳情頁的「來源」）也要逐筆寫：不是每一筆系統事件都
 * 來自 HTTP 層，例如 R2 未設定的提示是啟動時記的，寫死成 `POST /webhook`
 * 會跟「來自：log-upload.ts」互相矛盾。
 */
type SystemEventInfo = { origin: string; source: string; stepsHeading: string };
const SYSTEM_EVENT_INFO: Record<string, SystemEventInfo> = {
  'LINE signature validation failed': { origin: 'index.ts 錯誤處理', source: 'HTTP · POST /webhook', stepsHeading: '發生了什麼' },
  'Webhook received multiple events': { origin: 'webhook.ts（事件批次提示，非錯誤）', source: 'HTTP · POST /webhook', stepsHeading: '說明' },
  'R2 not configured, log sync disabled': { origin: 'log-upload.ts（R2 未設定，啟動時提示一次，非錯誤）', source: '啟動 · log-upload.ts', stepsHeading: '說明' },
};
// fallback 的 source 用中性的「未知」，不猜 HTTP：沒有 reqId 的訊息來源很
// 雜，HTTP 層只是其中之一（例如 `index.ts` 的 `Unhandled request error`），
// 其他還有 log-cleanup.ts 的 `Deleted old log file` 等定期清理訊息、各種
// 背景作業 `.catch` 裡記的錯誤（`Log cleanup run failed`、`R2 log sync run
// failed`、`R2 log sync on shutdown failed`、webhook.ts 的 `Error processing
// events`）——這些都不是 webhook 請求本身，寫死成 `POST /webhook` 會誤導人
// 以為 webhook 出了事。
const SYSTEM_EVENT_FALLBACK: SystemEventInfo = { origin: '（未知系統來源）', source: '未知', stepsHeading: '發生了什麼' };

/**
 * 沒有配對到任何 reqId、也不是伺服器生命週期訊息的單行 log（例如 LINE 簽章驗證失敗、webhook 一次收到多筆事件）——每一筆各自變成一個獨立的「系統」事件，不跟別的無 reqId 訊息合併。
 *
 * `dupeIndex` 只用來在極少見的「兩筆系統事件時間戳完全相同」情況下讓 key
 * 保持唯一，不是陣列位置索引——`?detail=` 會重新讀一次 log、重新分組，
 * 如果 key 綁陣列位置，兩次讀取之間只要多寫入一筆新的系統層級 log，既有
 * 事件的位置全部往後挪一格，使用者點開的那一筆會靜默換成別的事件內容（不
 * 是 404，是內容對不上），比單純顯示不出來更容易誤導人，所以改用時間戳。
 */
function buildSystemEventView(entry: LogEntry, dupeIndex: number): EventView {
  const levelName = levelNameOf(entry);
  const msg = String(entry.msg ?? '系統事件');
  const { origin, source, stepsHeading } = SYSTEM_EVENT_INFO[msg] ?? SYSTEM_EVENT_FALLBACK;
  const { level: _level, time: _time, msg: _msg, reqId: _reqId, pid: _pid, hostname: _hostname, ...extra } = entry;
  const pairs = Object.entries(extra).filter(([, v]) => v !== null && v !== undefined);
  const noteText = pairs.map(([k, v]) => `${k}: ${formatExtraValue(v)}`).join(' · ');
  const status: EventStatus = levelName === 'error' || levelName === 'fatal' ? 'error' : levelName === 'warn' ? 'warn' : 'ok';
  const step: TimelineStep = {
    levelName,
    color: LEVEL_COLORS[levelName] ?? '#94a3b8',
    endpointLabel: '',
    title: escapeHtml(msg),
    path: '',
    duration: '',
    note: escapeHtml(noteText),
    noteTitle: '',
    noteTone: status === 'error' ? 'error' : status === 'warn' ? 'warn' : undefined,
    detailText: '',
    body: '',
    bodyLabel: '',
  };
  const t = entry.time ?? 0;
  return {
    key: dupeIndex > 0 ? `sys-${t}-${dupeIndex}` : `sys-${t}`,
    reqId: '',
    timeMs: t,
    time: taipeiTimeOnlyFormatter.format(new Date(entry.time ?? 0)),
    stamp: formatTime(entry.time ?? 0),
    kind: 'system',
    kindLabel: KIND_META.system.label,
    kindCss: KIND_META.system.css,
    title: msg,
    hasWho: false,
    name: null,
    userIdRaw: '',
    targetName: null,
    groupIdRaw: '',
    source,
    origin,
    status,
    statusLabel: STATUS_LABELS[status],
    flag: null,
    preview: noteText || msg,
    degradedText: '',
    batch: null,
    stepsHeading,
    durationText: '—',
    searchText: `${msg} ${noteText}`.toLowerCase(),
    mergeKey: null,
    rawEntries: [entry],
    getSteps: () => [step],
  };
}

interface BoundaryMarker {
  timeMs: number;
  label: string;
  meta: string;
  time: string;
}

/**
 * 伺服器重啟的分隔線——用「Server started」往回找最近一次的關閉訊號
 * （signal），拼成「SIGTERM · port 3000」這種摘要。找不到對應的關閉訊號
 * 就只顯示 port（例如這是這批日誌裡第一次看到的啟動，關閉訊號在保留期
 * 外）。這些訊息完全沒有 reqId，純粹是時間軸上的參考點，不是可以點開的
 * 事件，所以不會變成 EventView。
 */
function buildBoundaryMarkers(lifecycleEntries: LogEntry[]): BoundaryMarker[] {
  const sorted = [...lifecycleEntries].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const markers: BoundaryMarker[] = [];
  let lastSignal = '';
  for (const e of sorted) {
    if (e.msg === 'Received shutdown signal, closing server' && typeof e['signal'] === 'string') {
      lastSignal = e['signal'];
    } else if (e.msg === 'Server started') {
      const port = e['port'];
      const meta = [lastSignal, typeof port !== 'undefined' ? `port ${String(port)}` : ''].filter(Boolean).join(' · ');
      markers.push({ timeMs: e.time ?? 0, label: '服務重新啟動', meta, time: taipeiTimeOnlyFormatter.format(new Date(e.time ?? 0)) });
      lastSignal = '';
    }
  }
  return markers;
}

function eventListItemHtml(ev: EventView, boundary: BoundaryMarker | undefined): string {
  const boundaryHtml = boundary
    ? `<div class="ev-boundary"><span class="ev-boundary-icon">⏻</span><span class="ev-boundary-label">${escapeHtml(boundary.label)}</span><span class="ev-boundary-meta">${escapeHtml(boundary.meta)}</span><span class="ev-boundary-time">${escapeHtml(boundary.time)}</span></div>`
    : '';
  const targetHtml = ev.targetName ? `<span class="ev-target">對象 ${escapeHtml(ev.targetName)}</span>` : '';
  const whoHtml = ev.hasWho || ev.targetName
    ? `<div class="ev-item-meta">${ev.name ? `<span class="ev-name">${escapeHtml(ev.name)}</span>` : ''}${ev.hasWho ? `<span class="ev-userid"><span class="id-masked">${escapeHtml(maskId(ev.userIdRaw))}</span><span class="id-plain">${escapeHtml(ev.userIdRaw)}</span></span>` : ''}${targetHtml}</div>`
    : '';
  const flagHtml = ev.flag
    ? `<span class="ev-flag ev-flag-${ev.status}">${escapeHtml(ev.flag)}</span>`
    : '';
  const previewLine = escapeHtml(ev.preview.split('\n').filter(Boolean).join(' · '));
  const mergeAttr = ev.mergeKey ? ` data-merge="${escapeHtml(ev.mergeKey)}" data-stamp="${escapeHtml(ev.stamp)}"` : '';

  return `${boundaryHtml}
  <div class="ev-item" data-key="${escapeHtml(ev.key)}" data-status="${ev.status}" data-bucket="${KIND_META[ev.kind].bucket}" data-search="${escapeHtml(ev.searchText)}"${mergeAttr} onclick="selectEvent('${escapeHtml(ev.key)}')">
    <div class="ev-item-top">
      <span class="ev-dot" style="background:${STATUS_COLORS[ev.status]}"></span>
      <span class="ev-kind" style="${ev.kindCss}">${escapeHtml(ev.kindLabel)}</span>
      <span class="ev-title">${escapeHtml(ev.title)}</span>
      <span class="ev-time">${escapeHtml(ev.time)}</span>
    </div>
    <div class="ev-item-body">
      ${whoHtml}
      <div class="ev-preview ev-preview-${ev.status}">${previewLine}</div>
      <div class="ev-item-tags">
        <span class="ev-source">${escapeHtml(ev.source)}</span>
        <span class="ev-duration">${escapeHtml(ev.durationText)}</span>
        ${flagHtml}
      </div>
    </div>
  </div>`;
}

function timelineStepHtml(step: TimelineStep, isLast: boolean): string {
  const endpointTag = step.endpointLabel
    ? `<span class="tl-endpoint-tag">${escapeHtml(step.endpointLabel)}</span>`
    : '';
  const pathHtml = step.path ? `<span class="tl-path">${step.path}</span>` : '';
  const durationHtml = step.duration ? `<span class="tl-duration">${escapeHtml(step.duration)}</span>` : '';
  const noteClass = step.noteTone ? ` tl-note-${step.noteTone}` : '';
  const noteTitleAttr = step.noteTitle ? ` title="${step.noteTitle}"` : '';
  const noteHtml = step.note ? `<div class="tl-note${noteClass}"${noteTitleAttr}>${step.note}</div>` : '';
  const bodyHtml = step.body
    ? `<div class="tl-body-wrap"><span class="tl-body-label">${escapeHtml(step.bodyLabel)}</span><div class="tl-body">${step.body}</div></div>`
    : '';
  const detailHtml = step.detailText
    ? `<div class="tl-detail" onclick="event.stopPropagation()">${step.detailText}</div>`
    : '';
  const clickable = step.detailText ? ` onclick="this.classList.toggle('expanded')"` : '';
  const titleStyleAttr =
    step.levelName === 'error' || step.levelName === 'fatal' ? ` style="color:${LEVEL_COLORS[step.levelName]}"` : '';

  return `
    <div class="tl-row">
      <div class="tl-rail"><span class="tl-dot" style="background:${step.color}"></span>${isLast ? '' : '<span class="tl-line"></span>'}</div>
      <div class="tl-content${step.detailText ? ' tl-expandable' : ''}"${clickable}>
        <div class="tl-headline">
          ${endpointTag}
          <span class="tl-title"${titleStyleAttr}>${step.title}</span>
          ${pathHtml}
          ${durationHtml}
        </div>
        ${noteHtml}
        ${bodyHtml}
        ${detailHtml}
      </div>
    </div>`;
}

function eventDetailHtml(ev: EventView, active: boolean): string {
  const whoHtml = ev.hasWho
    ? `<div class="detail-field">
          <span class="detail-field-label">使用者</span>
          <span class="detail-field-value">${ev.name ? `<span class="sel-name">${escapeHtml(ev.name)}</span>` : ''}<span class="detail-userid"><span class="id-masked">${escapeHtml(maskId(ev.userIdRaw))}</span><span class="id-plain">${escapeHtml(ev.userIdRaw)}</span></span> <span class="reveal-link" onclick="toggleMask()"><span class="id-masked">顯示</span><span class="id-plain">遮蔽</span></span></span>
        </div>`
    : '';
  const targetFieldHtml = ev.targetName
    ? `<div class="detail-field"><span class="detail-field-label">對象</span><span class="detail-field-value"><span class="sel-name">${escapeHtml(ev.targetName)}</span></span></div>`
    : '';
  const groupHtml = ev.groupIdRaw
    ? `<div class="detail-field"><span class="detail-field-label">群組 ID</span><span class="detail-field-value"><span class="detail-userid"><span class="id-masked">${escapeHtml(maskId(ev.groupIdRaw))}</span><span class="id-plain">${escapeHtml(ev.groupIdRaw)}</span></span></span></div>`
    : '';
  const degradedHtml = ev.degradedText
    ? `<div class="degraded-banner"><span class="degraded-banner-label">仍有回覆，但過程降級</span><span class="degraded-banner-text">${escapeHtml(ev.degradedText)}</span></div>`
    : '';
  const batchHtml = ev.batch
    ? (() => {
        const total = ev.batch!.reduce((a, b) => a + b.value, 0);
        const bars = ev.batch!.map((b) => `<span style="height:7px;border-radius:2px;flex:${Math.max(b.value, 0)} 1 0;background:${b.color}"></span>`).join('');
        const stats = ev.batch!
          .map(
            (b) =>
              `<span class="batch-stat"><span class="batch-swatch" style="background:${b.color}"></span><span class="batch-stat-label">${escapeHtml(b.label)}</span><span class="batch-stat-value">${b.value} / ${total}</span></span>`
          )
          .join('');
        return `<div class="batch-section"><div class="detail-section-label">批次結果</div><div class="batch-bars">${bars}</div><div class="batch-stats">${stats}</div></div>`;
      })()
    : '';
  const evSteps = ev.getSteps();
  const stepsHtml = evSteps.length > 0
    ? evSteps.map((s, i) => timelineStepHtml(s, i === evSteps.length - 1)).join('')
    : '<div class="tl-empty">沒有可顯示的處理步驟</div>';
  const rawJsonText = escapeHtml(JSON.stringify(ev.rawEntries, null, 2));

  return `
  <div class="ev-detail${active ? ' active' : ''}" id="detail-${escapeHtml(ev.key)}">
    <div class="detail-header">
      <div class="detail-title-row">
        <span class="ev-kind" style="${ev.kindCss}">${escapeHtml(ev.kindLabel)}</span>
        <span class="detail-title">${escapeHtml(ev.title)}</span>
        <span class="detail-status" style="color:${STATUS_COLORS[ev.status]};border-color:${STATUS_COLORS[ev.status]}">${escapeHtml(ev.statusLabel)}</span>
        <span class="detail-reqid">${escapeHtml(ev.reqId || '（無 reqId）')}</span>
        ${ev.reqId ? `<button class="reqid-text-btn" title="用純文字格式開新視窗查看這筆事件" onclick="openReqIdText('${escapeHtml(ev.reqId)}')">⧉</button>` : ''}
      </div>
      ${degradedHtml}
      <div class="detail-fields-rows">
        <div class="detail-fields">
          <div class="detail-field"><span class="detail-field-label">時間</span><span class="detail-field-value">${escapeHtml(ev.stamp)}</span></div>
          <div class="detail-field"><span class="detail-field-label">總耗時</span><span class="detail-field-value">${escapeHtml(ev.durationText)}</span></div>
          <div class="detail-field"><span class="detail-field-label">來自</span><span class="detail-field-value">${escapeHtml(ev.origin)}</span></div>
        </div>
        <div class="detail-fields">
          <div class="detail-field"><span class="detail-field-label">來源</span><span class="detail-field-value">${escapeHtml(ev.source)}</span></div>
          ${groupHtml}
          ${whoHtml}
          ${targetFieldHtml}
        </div>
      </div>
    </div>
    ${batchHtml}
    <div class="detail-body">
      <div class="detail-section-label">${escapeHtml(ev.stepsHeading)}</div>
      <div class="timeline">${stepsHtml}</div>
    </div>
    <div class="detail-footer">
      <button onclick="document.getElementById('raw-${escapeHtml(ev.key)}').classList.toggle('hidden')">看這筆的原始 log</button>
      <button onclick="copyRawJson('${escapeHtml(ev.key)}', this)">複製 JSON</button>
    </div>
    <div class="raw-json hidden" id="raw-${escapeHtml(ev.key)}">
      <!-- json-tree 收合節點的「… N 個欄位」提示文字只是 CSS display:none 藏起來，不是真的
           從 DOM 移除，複製功能需要一份不受收合影響、乾淨的原始文字來源，所以另外保留這個
           永遠隱藏的 pre。 -->
      <pre class="raw-json-copy-source" style="display:none">${rawJsonText}</pre>
      ${jsonTreeHtml(ev.rawEntries)}
    </div>
  </div>`;
}

function bucketRawEntries(entries: LogEntry[]): Map<string, LogEntry[]> {
  const map = new Map<string, LogEntry[]>();
  for (const e of entries) {
    const key = typeof e.reqId === 'string' ? e.reqId : '';
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push(e);
  }
  for (const bucket of map.values()) bucket.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  return map;
}

/**
 * 把原始 log entries 轉成畫面（或 `?format=text` 匯出）共用的 EventView
 * 清單，由新到舊排序——`renderHtml` 跟 `renderEventListText`/
 * `renderEventDetailText` 都靠同一份分組/整理邏輯，避免兩邊各自維護一次
 * 「哪些訊息該合併、哪些該獨立成系統事件」的規則而慢慢長歪。
 */
function buildEvents(entries: LogEntry[]): EventView[] {
  // 排程（weekly-push/display-name-update）跟 R2 同步（uploadAllLogs）各自用
  // runWithContext 包住整次執行，但仍有不少 log 完全沒有 reqId：伺服器生命
  // 週期訊息、啟動時的提示（排程的 `... scheduler started`、R2 未設定提示）、
  // HTTP 層級的錯誤（例如 LINE 簽章驗證失敗，在 webhook 事件處理、也就是
  // reqId 產生之前就發生）、log-cleanup.ts 的清理訊息，以及各種背景作業
  // `.catch` 裡記的錯誤。這些不能沿用 groupPairedEntries 的「沒有 reqId 就
  // 併成同一組」規則——生命週期訊息（含排程啟動提示）不列成事件，其中重啟
  // 相關的會配對成分隔線；其餘的每一筆各自是獨立的「系統」事件。
  const reqIdEntries = entries.filter((e) => typeof e.reqId === 'string' && e.reqId);
  const noReqIdEntries = entries.filter((e) => !(typeof e.reqId === 'string' && e.reqId));
  const systemEntries = noReqIdEntries.filter((e) => !LIFECYCLE_MESSAGES.has(String(e.msg ?? '')));

  const displayRows = groupPairedEntries(reqIdEntries);
  const groups = buildFlowGroups(displayRows);
  const rawByReqId = bucketRawEntries(reqIdEntries);

  const seenSystemTimes = new Map<number, number>();
  const systemViews = systemEntries.map((e) => {
    const t = e.time ?? 0;
    const dupeIndex = seenSystemTimes.get(t) ?? 0;
    seenSystemTimes.set(t, dupeIndex + 1);
    return buildSystemEventView(e, dupeIndex);
  });

  return [...groups.map((g) => buildEventView(g, rawByReqId.get(g.reqId) ?? [])), ...systemViews].sort(
    (a, b) => b.timeMs - a.timeMs
  );
}

const WINDOW_DAY_OPTIONS = [1, 3, MAX_WINDOW_DAYS] as const;

// LINE Developers 連結是固定的 provider 頁面，跟環境無關，直接寫死。
const LINE_DEVELOPERS_URL = 'https://developers.line.biz/console/provider/2001269260';

/**
 * R2 dashboard 連結——帳號 ID、bucket 名稱借用 `env.ts` 既有的 `R2_ACCOUNT_ID`/
 * `R2_BUCKET_NAME`（`R2_CORE_VARS` 保證這兩個要嘛都有值要嘛都沒有，見
 * `env.ts`），不在這裡另外寫死一份，避免帳號/bucket 換掉時這裡沒跟著更新。
 * 沒設定 R2（例如本機開發環境）就沒有帳號 ID 可組網址，回傳 `null`，footer
 * 不顯示這個連結。
 */
function r2DashboardUrl(): string | null {
  if (!env.R2_ACCOUNT_ID || !env.R2_BUCKET_NAME) return null;
  return `https://dash.cloudflare.com/${env.R2_ACCOUNT_ID}/r2/default/buckets/${env.R2_BUCKET_NAME}`;
}

/** 讀取範圍切換下拉選單——選項本身是完整換頁用的 `?days=` 網址（含 token），`onchange` 直接 `location.href = this.value` 換頁，跟原本的 `<a href>` 一樣是純連結換頁，不是 JS fetch。 */
function daysSwitcherHtml(days: number, token: string): string {
  const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : '';
  const options = WINDOW_DAY_OPTIONS.map((d) => {
    const label = d === 1 ? '24 小時' : `${d} 天`;
    const selectedAttr = d === days ? ' selected' : '';
    return `<option value="${escapeHtml(`?days=${d}${tokenQuery}`)}"${selectedAttr}>${label}</option>`;
  }).join('');
  return `<select id="days-select" class="days-switcher" onchange="location.href=this.value">${options}</select>`;
}

type TabCounts = { all: number; att: number } & Record<EventBucket, number>;

const TAB_DEFS: { tab: keyof TabCounts; label: string }[] = [
  { tab: 'all', label: '全部' },
  { tab: 'att', label: '需要注意' },
  { tab: 'msg', label: '訊息' },
  { tab: 'cron', label: '排程' },
  { tab: 'sys', label: '系統' },
];

/** 分頁標籤——每個標籤內建自己範圍內的筆數（`tab-count` 徽章），取代原本另外一整列的「共 N 筆／N 筆需要注意」文字。跟 `.count`/`.count-err` 一樣，這些數字是目前 `days` 視窗的統計，不會隨搜尋框輸入即時更新（搜尋只在前端 `applyFilters()` 隱藏/顯示卡片，不重新計算這裡）。 */
function tabsHtml(counts: TabCounts): string {
  return TAB_DEFS.map(({ tab, label }, i) => {
    const activeClass = i === 0 ? ' active' : '';
    return `<button class="tab-btn${activeClass}" data-tab="${tab}" onclick="setTab('${tab}')">${label}<span class="tab-count">${counts[tab]}</span></button>`;
  }).join('');
}

/** 尚未載入完整內容的事件詳情——只留一個空殼給 `selectEvent()` 判斷「還沒 fetch 過」，點開時才用 `?detail=` 現組現拿（見 `createLogsRouter` 的說明）。 */
function lazyDetailPlaceholderHtml(ev: EventView): string {
  return `<div class="ev-detail" id="detail-${escapeHtml(ev.key)}"></div>`;
}

/** 安全內嵌進 `<script>` 的字串常值——JSON.stringify 本身不會跳脫 `<`，`</script>` 字面量若剛好出現在字串裡（例如惡意/巧合的 token 值）會提早關閉整個 script 標籤，換成 `<` 跳脫掉即可避免。 */
function jsStringLiteral(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003C');
}

function renderHtml(entries: LogEntry[], days: number, token: string): string {
  const levelBadgeHtml = logLevelBadgeHtml(getLogLevel());
  const r2BadgeHtml = r2SyncBadgeHtml(getR2SyncStatus());
  const r2DashboardHref = r2DashboardUrl();
  const r2DashboardLinkHtml = r2DashboardHref
    ? `<a class="footer-link" href="${r2DashboardHref}" target="_blank" rel="noopener">R2 Dashboard ↗</a>`
    : '';
  const noReqIdEntries = entries.filter((e) => !(typeof e.reqId === 'string' && e.reqId));
  const lifecycleEntries = noReqIdEntries.filter((e) => LIFECYCLE_MESSAGES.has(String(e.msg ?? '')));

  const events = buildEvents(entries);
  // 由新到舊排序，跟 events 的排序方向一致，才能一起往下掃描配對。
  const boundaries = buildBoundaryMarkers(lifecycleEntries).sort((a, b) => b.timeMs - a.timeMs);

  const totalCount = events.length;
  const errorCount = events.filter((e) => e.status !== 'ok').length;
  const tabCounts: TabCounts = { all: totalCount, att: errorCount, msg: 0, cron: 0, sys: 0 };
  for (const ev of events) tabCounts[KIND_META[ev.kind].bucket]++;

  // 分隔線依時間插在正確位置——比它晚的事件顯示在它上面，第一個比它舊的
  // 事件顯示在它下面。同一個空隙裡有兩個以上分隔線只顯示最新的一個（連續
  // 重啟很少見，不值得為這個邊角案例加複雜度）；比目前列出的所有事件都舊
  // 的分隔線，顯示在列表最後面。
  let boundaryIdx = 0;
  const listHtml = events
    .map((ev) => {
      let boundary: BoundaryMarker | undefined;
      while (boundaryIdx < boundaries.length && boundaries[boundaryIdx]!.timeMs >= ev.timeMs) {
        boundary ??= boundaries[boundaryIdx];
        boundaryIdx++;
      }
      return eventListItemHtml(ev, boundary);
    })
    .join('');
  const trailingBoundary = boundaries[boundaryIdx];
  const trailingBoundaryHtml = trailingBoundary
    ? `<div class="ev-boundary"><span class="ev-boundary-icon">⏻</span><span class="ev-boundary-label">${escapeHtml(trailingBoundary.label)}</span><span class="ev-boundary-meta">${escapeHtml(trailingBoundary.meta)}</span><span class="ev-boundary-time">${escapeHtml(trailingBoundary.time)}</span></div>`
    : '';
  // 完整明細（含展開後的 Notion/LINE payload JSON 樹）只有預設選中的那筆在
  // 初始 HTML 就內嵌好，其餘事件先送一個空殼，使用者點開時才由前端 JS 呼叫
  // `?detail=` 現組現拿——同一份 events 陣列裡，7 天份量的事件使用者實際只
  // 會點開其中一兩筆，組完整明細（尤其是 JSON 樹）的成本不該花在使用者永遠
  // 不會點開的事件上。預設選中的是最新一筆「不可折疊」的事件：最新一筆幾乎
  // 總是 R2 同步（每 15 分鐘一輪），預設打開它的時間軸沒有意義，而且它在
  // 列表上是被折疊起來看不到的；全部都可折疊時才退回最新一筆。
  const initialIndex = Math.max(events.findIndex((ev) => !ev.mergeKey), 0);
  const initialKey = events[initialIndex]?.key ?? '';
  const detailHtml = events
    .map((ev, i) => (i === initialIndex ? eventDetailHtml(ev, true) : lazyDetailPlaceholderHtml(ev)))
    .join('');

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Dobby — Logs</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; }
    body { font-family: -apple-system, 'Segoe UI', system-ui, sans-serif; background: #14151f; color: #e7e7ee; }
    body.masked .id-plain { display: none; }
    body:not(.masked) .id-masked { display: none; }

    #app { display: flex; flex-direction: column; height: 100vh; min-height: 620px; }

    header { display: flex; align-items: center; gap: 14px; padding: 12px 24px; border-bottom: 1px solid #262835; flex: none; }
    header h1 { font-size: 14px; font-weight: 500; }
    #search { margin-left: auto; background: #0e0f18; border: 1px solid #262835; border-radius: 8px; color: #e7e7ee; font-size: 12px; padding: 7px 11px; width: 250px; outline: none; }
    #search:focus { border-color: #7c72c4; }
    button { cursor: pointer; font-family: inherit; }
    #mask-btn { font-size: 12px; font-weight: 500; border-radius: 8px; padding: 7px 12px; color: #d2cefd; border: 1px solid #5d5294; background: #201c33; }
    #cache-btn { font-size: 12px; color: #8b8fa3; background: transparent; border: 1px solid #262835; border-radius: 8px; padding: 7px 12px; }
    #cache-btn:disabled { cursor: default; opacity: 0.6; }
    #refresh-btn { font-size: 12px; color: #8b8fa3; background: transparent; border: 1px solid #262835; border-radius: 8px; padding: 7px 12px; }
    #refresh-btn.has-new { color: #d2cefd; border-color: #5d5294; background: #201c33; font-weight: 500; }
    .level-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 500; font-family: ui-monospace, monospace; border-radius: 4px; padding: 5px 9px; flex: none; }
    .level-badge-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }

    main { display: grid; grid-template-columns: 400px 1fr; flex: 1 1 auto; min-height: 0; }

    footer { display: flex; align-items: center; gap: 14px; padding: 10px 24px; border-top: 1px solid #262835; flex: none; }
    .footer-link { font-size: 11.5px; color: #8b8fa3; text-decoration: none; }
    .footer-link:hover { color: #d2cefd; }
    .uptime { margin-left: auto; font-size: 11.5px; color: #595d6c; font-variant-numeric: tabular-nums; }

    #ev-list-pane { border-right: 1px solid #262835; display: flex; flex-direction: column; min-height: 0; }
    .tabs-wrap { position: relative; flex: none; }
    .tabs { display: flex; gap: 16px; padding: 11px 24px 0; border-bottom: 1px solid #1c1d29; overflow-x: auto; overflow-y: hidden; -webkit-overflow-scrolling: touch; scrollbar-width: thin; }
    .tabs::-webkit-scrollbar { height: 4px; }
    .tabs::-webkit-scrollbar-thumb { background: #262835; border-radius: 2px; }
    /* 標籤數字很大（例如單週活動量爆量）時 .tabs 會超出 400px 側欄寬度而
       需要橫向捲動——這個淡出遮罩是「還有更多標籤」的視覺提示，預設透明，
       只有下面 initTabsScroll() 判斷真的捲得動時才淡入，避免內容明明沒被
       擋住卻一直蓋著一層暗角。 */
    .tabs-fade { position: absolute; top: 0; right: 0; bottom: 1px; width: 28px; background: linear-gradient(to right, transparent, #14151f); pointer-events: none; opacity: 0; transition: opacity .15s; }
    .tabs-wrap.is-scrollable .tabs-fade { opacity: 1; }
    .tab-btn { position: relative; flex: none; white-space: nowrap; font-size: 12px; font-family: inherit; background: transparent; border: none; padding: 0 0 10px; color: #8b8fa3; display: flex; align-items: center; gap: 6px; }
    .tab-btn.active { color: #e7e7ee; font-weight: 500; }
    .tab-btn.active::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: #b5abfc; border-radius: 2px; }
    .tab-count { font-size: 10.5px; font-variant-numeric: tabular-nums; color: #595d6c; background: #1c1d29; border-radius: 10px; padding: 1px 6px; }
    .tab-btn.active .tab-count { color: #b5abfc; background: #201c33; }
    .list-toolbar-row { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 6px 24px; border-bottom: 1px solid #1c1d29; flex: none; }
    .range-label { font-size: 11px; color: #595d6c; }
    .days-switcher { font-size: 11.5px; font-family: inherit; background: transparent; color: #8b8fa3; border: 1px solid #262835; border-radius: 4px; padding: 4px 9px; }

    #ev-list { overflow-y: auto; flex: 1 1 auto; min-height: 0; }
    .ev-item { cursor: pointer; padding: 13px 16px; border-bottom: 1px solid #1c1d29; border-left: 3px solid transparent; }
    .ev-item.active { border-left-color: #b5abfc; background: #1c1c2c; }
    .ev-item.hidden { display: none; }
    .ev-item-top { display: flex; align-items: baseline; gap: 8px; margin-bottom: 5px; }
    .ev-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
    .ev-kind { flex: none; font-size: 10px; font-weight: 500; letter-spacing: .06em; border-radius: 4px; padding: 4px 6px; }
    .ev-title { font-size: 13px; font-weight: 500; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ev-time { flex: none; font: 11px ui-monospace, monospace; color: #8b8fa3; font-variant-numeric: tabular-nums; }
    .ev-item-body { padding-left: 14px; display: flex; flex-direction: column; gap: 5px; }
    .ev-item-meta { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; }
    .ev-name { font-size: 11.5px; font-weight: 500; color: #c6c9d6; }
    .ev-userid { font: 11px ui-monospace, monospace; color: #8b8fa3; word-break: break-all; }
    .ev-target { font-size: 11.5px; color: #c6c9d6; }
    .ev-preview { font-size: 12px; color: #8b8fa3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ev-preview-degraded { color: #d3a35c; }
    .ev-preview-warn { color: #d3a35c; }
    .ev-preview-error { color: #e0807f; }
    .ev-item-tags { display: flex; gap: 9px; flex-wrap: wrap; align-items: center; }
    .ev-source { font-size: 11px; color: #8b8fa3; }
    .ev-duration { font: 11px ui-monospace, monospace; color: #8b8fa3; }
    .ev-flag { font-size: 11px; font-weight: 500; }
    .ev-flag-warn { color: #d3a35c; }
    .ev-flag-error { color: #e0807f; }
    /* 連續可折疊事件（見 MERGE_LABELS / regroupMerges()）：摘要列 + 收合時
       藏起來的成員卡片。展開後成員卡片縮排、底色略深，看得出屬於上面那列。 */
    .ev-merge { cursor: pointer; padding: 11px 16px; border-bottom: 1px solid #1c1d29; border-left: 3px solid transparent; }
    .ev-merge:hover { background: #181926; }
    .ev-merge .ev-title { color: #b2b6ca; }
    .ev-merge-body { padding-left: 14px; display: flex; align-items: baseline; gap: 9px; }
    .ev-merge-body .ev-preview { flex: 1 1 auto; min-width: 0; }
    .ev-merge-toggle { flex: none; font-size: 11px; color: #d2cefd; }
    .ev-item.in-merge { padding-left: 30px; background: #12131d; }
    .ev-item.in-merge.active { background: #1c1c2c; }
    .ev-item.merge-collapsed { display: none; }
    /* 頁面很大（7 天 + debug）時瀏覽器可能在頁尾 script 跑完前就先畫出
       列表，先把可折疊卡片藏起來，避免閃一下幾百張卡片再縮回去；
       initSelection() 跑完 regroupMerges() 後拿掉這個 class。 */
    #ev-list.merges-pending .ev-item[data-merge] { display: none; }
    #ev-list-empty { display: none; padding: 40px 20px; text-align: center; font-size: 12.5px; color: #595d6c; }

    .ev-boundary { display: flex; align-items: center; gap: 9px; padding: 12px 16px; background: #12131d; border-top: 1px solid #262835; border-bottom: 1px solid #262835; }
    .ev-boundary-icon { font-size: 12px; color: #d2cefd; }
    .ev-boundary-label { flex: none; font-size: 11.5px; font-weight: 500; color: #d2cefd; letter-spacing: .04em; white-space: nowrap; }
    .ev-boundary-meta { flex: 1 1 auto; min-width: 0; font: 11px ui-monospace, monospace; color: #8b8fa3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ev-boundary-time { font: 11px ui-monospace, monospace; color: #8b8fa3; font-variant-numeric: tabular-nums; }

    #detail-pane { display: flex; flex-direction: column; min-height: 0; overflow-y: auto; }
    .ev-detail { display: none; flex-direction: column; min-height: 0; }
    .ev-detail.active { display: flex; }

    .detail-header { padding: 22px 22px 14px; border-bottom: 1px solid #1c1d29; flex: none; }
    .detail-title-row { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
    .detail-title { font-size: 17px; font-weight: 500; }
    .detail-status { font-size: 11px; font-weight: 500; border-radius: 4px; padding: 5px 9px; border: 1px solid; }
    .detail-reqid { margin-left: auto; font: 11.5px ui-monospace, monospace; color: #8b8fa3; }
    .reqid-text-btn { font-size: 12px; line-height: 1; background: transparent; border: 1px solid #262835; border-radius: 6px; padding: 3px 6px; color: #8b8fa3; cursor: pointer; }
    .reqid-text-btn:hover { color: #d2cefd; border-color: #3a3c4d; }
    .degraded-banner { margin-bottom: 13px; display: flex; align-items: flex-start; gap: 9px; background: #2c2519; border: 1px solid #5c4c2c; border-radius: 8px; padding: 10px 13px; }
    .degraded-banner-label { font-size: 11px; font-weight: 500; color: #d3a35c; flex: none; }
    .degraded-banner-text { font-size: 12px; color: #c6c9d6; line-height: 1.5; }
    .detail-fields-rows { display: flex; flex-direction: column; gap: 12px; }
    .detail-fields { display: flex; flex-wrap: wrap; gap: 12px 28px; }
    .detail-field { display: flex; flex-direction: column; gap: 4px; }
    .detail-field-label { font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: #8b8fa3; }
    .detail-field-value { font-size: 12.5px; color: #c6c9d6; }
    .detail-userid { font: 12.5px ui-monospace, monospace; color: #b2b6ca; margin-left: 7px; }
    .sel-name { font-weight: 500; }
    .reveal-link { margin-left: 7px; font-size: 11.5px; color: #d2cefd; cursor: pointer; }

    .detail-body { padding: 22px; flex: 1 1 auto; }
    .detail-section-label { font-size: 10px; font-weight: 500; letter-spacing: .12em; text-transform: uppercase; color: #8b8fa3; margin-bottom: 16px; }

    .batch-section { padding: 22px 22px 0; }
    .batch-bars { display: flex; gap: 3px; margin-bottom: 11px; max-width: 560px; }
    .batch-stats { display: flex; gap: 22px; flex-wrap: wrap; }
    .batch-stat { display: flex; align-items: baseline; gap: 7px; }
    .batch-swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
    .batch-stat-label { font-size: 12px; color: #b2b6ca; }
    .batch-stat-value { font: 500 13px ui-monospace, monospace; color: #c6c9d6; font-variant-numeric: tabular-nums; }

    .timeline { display: flex; flex-direction: column; }
    .tl-row { display: grid; grid-template-columns: 14px 1fr; column-gap: 14px; }
    .tl-rail { display: flex; flex-direction: column; align-items: center; }
    .tl-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; flex: none; }
    .tl-line { width: 1px; flex: 1 1 auto; background: #1c1d29; }
    .tl-content { padding-bottom: 18px; min-width: 0; }
    .tl-expandable { cursor: pointer; }
    .tl-headline { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .tl-endpoint-tag { font-size: 10px; text-transform: uppercase; letter-spacing: .05em; color: #8b8fa3; }
    .tl-title { font-size: 13px; color: #c6c9d6; }
    .tl-path { font: 11px ui-monospace, monospace; color: #8b8fa3; word-break: break-all; }
    .tl-duration { margin-left: auto; font: 11.5px ui-monospace, monospace; color: #8b8fa3; font-variant-numeric: tabular-nums; flex: none; }
    .tl-note { margin-top: 4px; font-size: 12.5px; color: #8b8fa3; }
    .tl-note-warn { margin-top: 8px; background: #2c2519; border: 1px solid #5c4c2c; border-radius: 8px; padding: 9px 12px; color: #d3a35c; }
    .tl-note-error { margin-top: 8px; background: #2c1d20; border: 1px solid #6b3a3a; border-radius: 8px; padding: 9px 12px; color: #e0807f; }
    .tl-body-wrap { margin-top: 11px; display: flex; flex-direction: column; gap: 6px; max-width: 560px; }
    .tl-body-label { font-size: 10.5px; font-weight: 500; letter-spacing: .08em; color: #d2cefd; }
    .tl-body { background: #201c33; border: 1px solid #5d5294; border-radius: 4px 14px 14px 14px; padding: 13px 16px; font-size: 13px; line-height: 1.8; color: #e4e4ea; white-space: pre-line; }
    .tl-detail { display: none; margin-top: 8px; padding: 10px 14px; background: #0e0f18; border-radius: 8px; font-size: 12px; }
    .tl-content.expanded .tl-detail { display: block; }
    .tl-detail-text, .tl-detail-section { margin-top: 8px; }
    .tl-detail-text:first-child, .tl-detail-section:first-child { margin-top: 0; }
    .tl-detail-text { color: #8b8fa3; white-space: pre-wrap; word-break: break-all; }
    .tl-detail-label { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #8b8fa3; margin-bottom: 6px; }
    .tl-empty { font-size: 12.5px; color: #595d6c; }

    .detail-footer { border-top: 1px solid #1c1d29; padding: 10px 22px; display: flex; gap: 8px; flex: none; }
    .detail-footer button { font-size: 12px; color: #8b8fa3; background: transparent; border: 1px solid #262835; border-radius: 8px; padding: 8px 13px; }
    .raw-json { margin: 0 22px 16px; padding: 12px 14px; background: #0e0f18; border-radius: 8px; max-height: 320px; overflow-y: auto; flex: none; }
    .raw-json.hidden { display: none; }

    .json-tree { font: 12.5px/1.7 ui-monospace, monospace; }
    .json-node > summary { list-style: none; cursor: pointer; user-select: none; padding-left: calc(var(--json-depth) * 14px); }
    .json-node > summary::-webkit-details-marker { display: none; }
    .json-node > summary::before { content: '▶'; display: inline-block; width: 12px; color: #595d6c; }
    .json-node[open] > summary::before { content: '▼'; }
    .json-node[open] > summary .json-collapsed-hint { display: none; }
    .json-node:not([open]) .json-close { display: none; }
    .json-close { padding-left: calc(var(--json-depth) * 14px); color: #b2b6ca; }
    .json-leaf { padding-left: calc(var(--json-depth) * 14px + 14px); }
    .json-key { color: #d2cefd; }
    .json-colon { color: #8b8fa3; }
    .json-string { color: #c6c9d6; }
    .json-number { color: #e7e5fe; }
    .json-boolean { color: #d2cefd; }
    .json-null { color: #595d6c; font-style: italic; }
    .json-collapsed-hint { color: #8b8fa3; }

    #no-events { display: none; padding: 60px 20px; text-align: center; color: #595d6c; }
  </style>
</head>
<body class="masked">
  <div id="app">
    <header>
      <h1>🐶 Dobby Logs</h1>
      <input type="text" id="search" placeholder="搜尋指令、回覆、reqId、使用者…" oninput="applyFilters()">
      <button id="mask-btn" onclick="toggleMask()"><span class="id-masked">遮蔽 ID ●</span><span class="id-plain">顯示 ID ○</span></button>
      <button id="cache-btn" onclick="clearReadCache()" title="清空快取並立刻從 Notion 重載">清除快取</button>
      <button id="refresh-btn" onclick="document.location.reload()">↻ 重新整理</button>
    </header>

    <main>
      <div id="ev-list-pane">
        <div class="tabs-wrap">
          <div class="tabs">${tabsHtml(tabCounts)}</div>
          <div class="tabs-fade" aria-hidden="true"></div>
        </div>
        <div class="list-toolbar-row">
          <label class="range-label" for="days-select">範圍</label>
          ${daysSwitcherHtml(days, token)}
        </div>
        <div id="ev-list" class="merges-pending">${listHtml}${trailingBoundaryHtml}<div id="ev-list-empty">沒有符合的事件</div></div>
      </div>
      <div id="detail-pane">${detailHtml || '<div id="no-events">目前沒有日誌記錄</div>'}</div>
    </main>

    <footer>
      ${levelBadgeHtml}
      ${r2BadgeHtml}
      <a class="footer-link" href="${LINE_DEVELOPERS_URL}" target="_blank" rel="noopener">LINE Developers ↗</a>
      ${r2DashboardLinkHtml}
      <span class="uptime">運行時間 ${escapeHtml(formatUptime(process.uptime()))}</span>
    </footer>
  </div>

  <script>
    const LOGS_TOKEN = ${jsStringLiteral(token)};
    const LOGS_DAYS = ${days};
    const INITIAL_EVENT_KEY = ${jsStringLiteral(initialKey)};
    let activeTab = 'all';

    function setTab(tab) {
      activeTab = tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      applyFilters();
    }

    function applyFilters() {
      const search = document.getElementById('search').value.trim().toLowerCase();
      let visible = 0;
      document.querySelectorAll('.ev-item').forEach((item) => {
        const tabMatch = activeTab === 'all' || (activeTab === 'att' && item.dataset.status !== 'ok') || item.dataset.bucket === activeTab;
        const searchMatch = !search || item.dataset.search.includes(search);
        const show = tabMatch && searchMatch;
        item.classList.toggle('hidden', !show);
        if (show) visible++;
      });
      document.getElementById('ev-list-empty').style.display = visible === 0 ? 'block' : 'none';
      regroupMerges();
    }

    const MERGE_LABELS = ${JSON.stringify(MERGE_LABELS).replace(/</g, '\\u003C')};
    // 展開狀態記在成員卡片的 key 上，而不是記「第幾串」——切分頁／搜尋後
    // 串的邊界會變（例如「排程」分頁裡中間沒有指令卡片夾著，好幾串會接成
    // 一串），只要新的一串裡有任何一張之前展開過，就維持展開。
    const expandedMergeKeys = new Set();

    // 把目前看得到的卡片裡，連續 2 張以上同一種 data-merge 的包成一列可展開
    // 的摘要。每次篩選條件變動都整個重算（先拆掉舊的摘要列）：被篩選藏起來
    // 的卡片不打斷一串，服務重啟分隔線會打斷——不跨重啟合併。
    // revealActive：篩選條件變動（或頁面載入）後，目前選中的卡片如果被收進
    // 某一串，就自動展開那一串，不讓左側看不到選的是哪張。使用者自己按
    // 「收合」時不套用（傳 false），否則收合按了沒反應。
    function regroupMerges(revealActive = true) {
      const list = document.getElementById('ev-list');
      list.querySelectorAll('.ev-merge').forEach((el) => el.remove());
      const runs = [];
      let run = [];
      const flush = () => {
        if (run.length > 0) runs.push(run);
        run = [];
      };
      for (const el of Array.from(list.children)) {
        if (el.classList.contains('ev-boundary')) {
          flush();
          continue;
        }
        if (!el.classList.contains('ev-item')) continue;
        el.classList.remove('in-merge', 'merge-collapsed');
        if (el.classList.contains('hidden')) continue;
        const mergeKey = el.dataset.merge;
        if (!mergeKey || (run.length > 0 && run[0].dataset.merge !== mergeKey)) flush();
        if (mergeKey) run.push(el);
      }
      flush();
      for (const members of runs) {
        if (members.length < 2) continue;
        if (revealActive && members.some((m) => m.classList.contains('active'))) {
          members.forEach((m) => expandedMergeKeys.add(m.dataset.key));
        }
        const expanded = members.some((m) => expandedMergeKeys.has(m.dataset.key));
        members.forEach((m) => {
          m.classList.add('in-merge');
          m.classList.toggle('merge-collapsed', !expanded);
        });
        members[0].before(mergeSummaryEl(members, expanded));
      }
    }

    function mergeSummaryEl(members, expanded) {
      const newest = members[0];
      const oldest = members[members.length - 1];
      // data-stamp 是 'YYYY-MM-DD HH:MM:SS'。一串可能跨日（例如 7 天範圍的
      // 「排程」分頁，中間沒有指令卡片切斷），跨日時要帶日期，不然
      // 「08:00–08:15」會被誤讀成只有 15 分鐘。
      const oldestStamp = oldest.dataset.stamp || '';
      const newestStamp = newest.dataset.stamp || '';
      const sameDay = oldestStamp.slice(0, 10) === newestStamp.slice(0, 10);
      const fmt = (stamp) => (sameDay ? stamp.slice(11, 16) : stamp.slice(5, 16));
      const span = (className, text) => {
        const s = document.createElement('span');
        s.className = className;
        s.textContent = text;
        return s;
      };

      const top = document.createElement('div');
      top.className = 'ev-item-top';
      top.append(
        newest.querySelector('.ev-dot').cloneNode(true),
        newest.querySelector('.ev-kind').cloneNode(true),
        span('ev-title', (MERGE_LABELS[newest.dataset.merge] || newest.dataset.merge) + ' × ' + members.length),
        span('ev-time', fmt(oldestStamp) + '–' + fmt(newestStamp))
      );
      const body = document.createElement('div');
      body.className = 'ev-merge-body';
      body.append(span('ev-preview', '全部成功'), span('ev-merge-toggle', expanded ? '▾ 收合' : '▸ 展開'));

      const row = document.createElement('div');
      row.className = 'ev-merge';
      row.append(top, body);
      row.onclick = () => {
        members.forEach((m) => (expanded ? expandedMergeKeys.delete(m.dataset.key) : expandedMergeKeys.add(m.dataset.key)));
        regroupMerges(false);
      };
      return row;
    }

    function showDetail(key) {
      document.querySelectorAll('.ev-detail').forEach((d) => d.classList.toggle('active', d.id === 'detail-' + key));
    }

    // 事件詳情（含展開後的 Notion/LINE payload JSON 樹）只有預設選中那筆
    // （INITIAL_EVENT_KEY）在頁面載入時就內嵌好，其餘事件是一個空殼 <div id="detail-KEY">
    // ——第一次點開時才用 ?detail= 換一份完整內容塞回去，換過一次之後
    // （children.length > 0）就直接切換顯示，不會重複打 API。
    function selectEvent(key) {
      document.querySelectorAll('.ev-item').forEach((item) => item.classList.toggle('active', item.dataset.key === key));
      const el = document.getElementById('detail-' + key);
      if (!el || el.children.length > 0) {
        showDetail(key);
        return;
      }
      el.innerHTML = '<div class="tl-empty" style="padding:22px;">載入中…</div>';
      const url = '?detail=' + encodeURIComponent(key) + '&days=' + LOGS_DAYS + '&token=' + encodeURIComponent(LOGS_TOKEN);
      fetch(url)
        // fetch() 只有網路層失敗才會 reject——4xx/5xx 一樣算「成功」，一定要
        // 自己檢查 r.ok，不然 404/401 的錯誤訊息 HTML 會被當成正常內容塞進
        // 頁面，變成一個不屬於 .ev-detail 家族、沒有 id 的孤兒元素，這個事件
        // 之後再也點不開（getElementById('detail-' + key) 找不到東西）。
        .then((r) => {
          if (!r.ok) throw new Error('detail fetch failed: ' + r.status);
          return r.text();
        })
        .then((html) => {
          const tmp = document.createElement('div');
          tmp.innerHTML = html;
          const fresh = tmp.firstElementChild;
          if (fresh) el.replaceWith(fresh);
          showDetail(key);
        })
        .catch(() => {
          el.innerHTML = '<div class="tl-empty" style="padding:22px;">載入失敗，請重新整理再試一次</div>';
        });
    }

    function toggleMask() {
      document.body.classList.toggle('masked');
    }

    // 頁面網址可能是 /logs 或 /logs/，相對路徑會解析錯，所以從 pathname 組。不用 regex 去尾端斜線：
    // 這段 JS 在 TS template literal 裡，regex 的跳脫斜線會被吃掉、變成 // 註解，整個 script 語法錯誤。
    function clearReadCache() {
      const btn = document.getElementById('cache-btn');
      btn.disabled = true;
      btn.textContent = '清除中…';
      const base = location.pathname.endsWith('/') ? location.pathname.slice(0, -1) : location.pathname;
      const url = base + '/read-cache/clear?token=' + encodeURIComponent(LOGS_TOKEN);
      fetch(url, { method: 'POST' })
        .then((r) => {
          if (!r.ok) throw new Error('clear failed: ' + r.status);
          return r.json();
        })
        .then((result) => {
          btn.textContent = result.users !== null && result.people !== null
            ? '已清除並重載（' + result.users + '／' + result.people + ' 筆）'
            : '已清除，重載失敗（改直接查 Notion）';
        })
        .catch(() => {
          btn.textContent = '清除失敗';
        })
        .finally(() => {
          setTimeout(() => {
            btn.textContent = '清除快取';
            btn.disabled = false;
          }, 4000);
        });
    }

    const NEW_LOG_CHECK_INTERVAL_MS = 20000;
    let latestSeenFingerprint = null;

    // 用既有的 ?format=text 索引檢視當輪詢用的輕量端點（本來就只回傳前
    // ${TEXT_EXPORT_LIST_LIMIT} 筆的 reqId/時間/標題，不含展開內容），不用另開
    // API。拿第一行（最新一筆事件）當 fingerprint，跟頁面載入當下的第一次
    // 輪詢結果比對；有落差就把按鈕標成「有新 log」，但不自動重新整理——
    // 使用者要看新內容還是得自己按按鈕，只是現在按之前就知道按了有沒有用。
    // 成功的 R2 同步、讀取快取重載（列表上會被折疊的那種）不算「新 log」：
    // 它們每 15 分鐘就來一筆，算進去的話按鈕幾乎永遠亮著，提示就失去意義——
    // 所以 fingerprint 取的是第一個「不是這幾種成功背景作業」的事件行。後綴
    // 字串要跟 renderEventListText() 的行格式對得上。「…還有 N 筆」那行也
    // 跳過，它的數字會隨同步筆數浮動。
    const POLL_IGNORED_LINE_SUFFIXES = [${[R2_SYNC_COMPLETE_MSG, READ_CACHE_REFRESH_COMPLETE_MSG, GROUP_STATUS_REFRESH_COMPLETE_MSG]
      .map((msg) => jsStringLiteral(`\t[${KIND_META.schedule.label}/${STATUS_LABELS.ok}]\t${msg}`))
      .join(', ')}];
    function checkForNewLogs() {
      if (document.hidden) return;
      const url = '?format=text&days=' + LOGS_DAYS + '&token=' + encodeURIComponent(LOGS_TOKEN);
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error('poll failed: ' + r.status);
          return r.text();
        })
        .then((text) => {
          const firstLine =
            text.split('\\n').find((l) => l && !l.startsWith('…') && !POLL_IGNORED_LINE_SUFFIXES.some((suffix) => l.endsWith(suffix))) || '';
          if (latestSeenFingerprint === null) {
            latestSeenFingerprint = firstLine;
            return;
          }
          // 找不到任何非背景作業行，不代表有新東西：清單只列前
          // ${TEXT_EXPORT_LIST_LIMIT} 筆，fingerprint 那筆可能被後來的同步擠出
          // 清單，或滑出 days 範圍。真的有新事件時它一定排在最前面、找得到。
          if (firstLine === '') return;
          if (firstLine !== latestSeenFingerprint) {
            const btn = document.getElementById('refresh-btn');
            btn.classList.add('has-new');
            btn.textContent = '↻ 重新整理（有新 log）';
          }
        })
        .catch(() => {
          // 輪詢失敗不影響既有畫面，靜默略過，下次排程再試。
        });
    }

    checkForNewLogs();
    setInterval(checkForNewLogs, NEW_LOG_CHECK_INTERVAL_MS);

    function openReqIdText(reqId) {
      const url = '?format=text&reqId=' + encodeURIComponent(reqId) + '&days=' + LOGS_DAYS + '&token=' + encodeURIComponent(LOGS_TOKEN);
      window.open(url, '_blank');
    }

    function copyRawJson(key, btn) {
      const el = document.getElementById('raw-' + key);
      if (!el) return;
      const source = el.querySelector('.raw-json-copy-source');
      const text = source ? source.textContent : el.textContent;
      navigator.clipboard.writeText(text).then(() => {
        const original = btn.textContent;
        btn.textContent = '✓ 已複製';
        setTimeout(() => { btn.textContent = original; }, 2000);
      });
    }

    (function initSelection() {
      const initial = document.querySelector('.ev-item[data-key="' + CSS.escape(INITIAL_EVENT_KEY) + '"]');
      if (initial) initial.classList.add('active');
      regroupMerges();
      document.getElementById('ev-list').classList.remove('merges-pending');
    })();

    // 標籤數字很大時 .tabs 會需要橫向捲動（見同名 CSS 註解），這裡判斷
    // 「捲得動、而且還沒捲到底」才亮出右側淡出遮罩，避免使用者以為系統／
    // 排程標籤被截斷了卻不知道可以往右滑。
    (function initTabsScroll() {
      const wrap = document.querySelector('.tabs-wrap');
      const tabs = document.querySelector('.tabs');
      if (!wrap || !tabs) return;
      function update() {
        const atEnd = tabs.scrollLeft + tabs.clientWidth >= tabs.scrollWidth - 1;
        const overflowing = tabs.scrollWidth > tabs.clientWidth + 1;
        wrap.classList.toggle('is-scrollable', overflowing && !atEnd);
      }
      update();
      tabs.addEventListener('scroll', update);
      window.addEventListener('resize', update);
    })();
  </script>
</body>
</html>`;
}

const TEXT_EXPORT_LIST_LIMIT = 50;

/**
 * `?format=text` 的索引檢視：每個 reqId 一行，由新到舊。刻意只給
 * reqId/時間/kind/status/title，不含任何 Notion payload 或訊息內容本身
 * ——目的只是讓人（或 Claude）先掃一眼有哪些 reqId，再用
 * `?format=text&reqId=xxx` 換一次特定事件的完整精簡內容，兩段式查詢，
 * 避免把整個 log 目錄的內容一次吐光。
 */
function renderEventListText(events: EventView[]): string {
  if (events.length === 0) return '（沒有符合的事件）\n';
  const shown = events.slice(0, TEXT_EXPORT_LIST_LIMIT);
  const lines = shown.map(
    (ev) => `${ev.reqId || '(無 reqId)'}\t${ev.stamp}\t[${ev.kindLabel}/${ev.statusLabel}]\t${ev.title}`
  );
  const omitted = events.length - shown.length;
  if (omitted > 0) lines.push(`…還有 ${omitted} 筆較舊的事件未顯示，可加上時間範圍或直接查 reqId`);
  return lines.join('\n') + '\n';
}

/**
 * `?format=text&reqId=xxx` 的單筆事件精簡內容：跟 HTML 版的時間軸用同一份
 * TimelineStep 資料，但刻意省略 detailText（每個 step 展開後的完整 Notion
 * request/response payload）——那正是把一次 debug 灌成幾百行 JSON 的來源，
 * 這裡只留 title/path/duration/note/body 這幾個「人在判斷發生什麼事時真正
 * 會看」的欄位。TimelineStep 的字串欄位是預先跳脫過的 HTML（見該 interface
 * 的註解），純文字輸出前要用 unescapeHtml() 轉回原始字元。
 */
function renderEventDetailText(ev: EventView): string {
  const lines: string[] = [];
  lines.push(`# ${ev.title}`);
  lines.push(`reqId: ${ev.reqId || '(無 reqId)'}`);
  lines.push(`時間: ${ev.stamp}　耗時: ${ev.durationText}　狀態: ${ev.statusLabel}　類型: ${ev.kindLabel}`);
  if (ev.hasWho) lines.push(`使用者: ${ev.name ? `${ev.name} ` : ''}(${ev.userIdRaw})`);
  if (ev.targetName) lines.push(`對象: ${ev.targetName}`);
  if (ev.groupIdRaw) lines.push(`群組 ID: ${ev.groupIdRaw}`);
  lines.push(`來源: ${ev.source}　來自: ${ev.origin}`);
  if (ev.flag) lines.push(`flag: ${ev.flag}`);
  if (ev.degradedText) lines.push(`降級原因: ${ev.degradedText}`);
  if (ev.batch) lines.push(`批次結果: ${ev.batch.map((b) => `${b.label}=${b.value}`).join(', ')}`);

  lines.push('');
  lines.push(`## ${ev.stepsHeading}`);
  const steps = ev.getSteps();
  if (steps.length === 0) {
    lines.push('（沒有可顯示的處理步驟）');
  } else {
    for (const step of steps) {
      const head = [step.endpointLabel, unescapeHtml(step.title), unescapeHtml(step.path), step.duration]
        .filter(Boolean)
        .join('  ');
      lines.push(`- [${step.levelName}] ${head}`);
      if (step.note) lines.push(`  note: ${unescapeHtml(step.note)}`);
      if (step.body) {
        const bodyLabel = step.bodyLabel ? unescapeHtml(step.bodyLabel) + ': ' : '';
        lines.push(`  ${bodyLabel}${unescapeHtml(step.body)}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

/** `?days=` 的 clamp 邏輯跟 `readRecentLogs` 內部用的一致（[1, MAX_WINDOW_DAYS]，超出保留期讀了也沒有更多資料），這裡提前 clamp 一次純粹是為了讓頁面上的切換連結／`LOGS_DAYS` 顯示跟實際讀到的範圍對得上，不是重複的資料保護。 */
function parseWindowDays(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return 1;
  return Math.min(Math.max(Math.trunc(n), 1), MAX_WINDOW_DAYS);
}

export function createLogsRouter(logDir: string): Router {
  const router = Router();

  router.get('/', logsAuthMiddleware, async (req: Request, res: Response) => {
    const days = parseWindowDays(req.query['days']);
    const format = req.query['format'];
    if (format === 'text') {
      const entries = await readRecentLogs(logDir, days);
      const events = buildEvents(entries);
      const reqId = req.query['reqId'];
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');

      if (typeof reqId !== 'string' || !reqId) {
        res.send(renderEventListText(events));
        return;
      }
      const match = events.find((ev) => ev.reqId === reqId);
      if (!match) {
        res
          .status(404)
          .send(`找不到 reqId=${reqId} 的事件（可能已超過保留期、伺服器已重啟過，或不在目前查詢的 ${days} 天範圍內，可加上 &days=${MAX_WINDOW_DAYS} 擴大範圍）\n`);
        return;
      }
      res.send(renderEventDetailText(match));
      return;
    }

    // ?detail=<key>：單一事件的完整明細（含展開後的 Notion/LINE payload
    // JSON 樹）——首次載入頁面時只有預設選中那筆（INITIAL_EVENT_KEY）內嵌這份內容，其餘事件由
    // 前端 selectEvent() 點開時才呼叫這裡現組現拿，見 renderHtml() 的
    // lazyDetailPlaceholderHtml() 說明。用跟主頁一樣的 days 重新讀一次
    // entries、重新分組，不額外維護跨請求的快取/session 狀態。
    const detailKey = req.query['detail'];
    if (typeof detailKey === 'string' && detailKey) {
      const entries = await readRecentLogs(logDir, days);
      const events = buildEvents(entries);
      const match = events.find((ev) => ev.key === detailKey);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (!match) {
        res.status(404).send('<div class="tl-empty" style="padding:22px;">找不到這筆事件（可能剛好超過目前查詢的時間範圍，或伺服器重啟過，重新整理頁面再試一次）</div>');
        return;
      }
      res.send(eventDetailHtml(match, true));
      return;
    }

    const entries = await readRecentLogs(logDir, days);
    const tokenParam = req.query['token'];
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderHtml(entries, days, typeof tokenParam === 'string' ? tokenParam : ''));
  });

  // 頁首「清除快取」按鈕（ADR 0020）。用 POST，避免連結預覽、爬蟲之類的 GET 意外觸發。
  router.post('/read-cache/clear', logsAuthMiddleware, async (_req: Request, res: Response) => {
    res.json(await clearAndReloadReadCaches());
  });

  return router;
}
