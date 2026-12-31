// 報名和請假共用的寫入與回覆：照到達順序鎖活動列、處理失敗、回覆狀態卡。
import type { messagingApi } from '@line/bot-sdk';
import * as activityRepo from '../../services/db/activity-repository.js';
import { enterInOrder } from '../../services/entry-gate.js';
import { replyMessage } from '../../services/line/reply-service.js';
import { logger } from '../../utils/logger.js';
import { buildStatusCardAltText, buildStatusCardBubble, type StatusCardParams } from './flex-status-card.js';
import { logOutcome } from './outcome-log.js';

const TIMEOUT_REPLY = '處理時間較長，這次操作可能已經完成，請勿重複操作。稍後可輸入「@Dobby next」查看目前名單。';

const WRITE_BUDGET_MS = 10_000;

const pending = new Map<string, number>();

/** 這一天還沒寫完的報名／請假筆數（含在閘門排隊的），給 `next` 提醒用。 */
export function pendingWrites(date: string): number {
  return pending.get(date) ?? 0;
}

/**
 * `activityRepo.changeByDate` 加上排隊和失敗回覆。回 null 表示什麼都沒寫入，而且已經
 * 回覆過使用者。回傳時 transaction 已經 commit、鎖已經放開。
 */
export async function writeActivity<D extends { change?: activityRepo.ActivityChange | undefined }>(
  replyToken: string,
  context: string,
  { date, memberId }: { date: string; memberId: number },
  decide: (locked: activityRepo.LockedActivity) => D,
) {
  // 期限在排隊前就定下來，閘門裡的等待才算在 10 秒內（ADR 0028）。
  const deadline = Date.now() + WRITE_BUDGET_MS;
  let written;
  pending.set(date, pendingWrites(date) + 1);
  try {
    written = await enterInOrder((onLocked) => activityRepo.changeByDate({ date, memberId, deadline, onLocked }, decide));
  } catch (err: unknown) {
    if (err instanceof activityRepo.TransactionTimeoutError) {
      logger.warn({ err }, `${context} timed out; nothing written`);
      await replyMessage(replyToken, [{ type: 'text', text: TIMEOUT_REPLY }]);
    } else {
      logger.error({ err }, `${context} error`);
      await replyMessage(replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
    }
    return null;
  } finally {
    pending.set(date, pendingWrites(date) - 1);
  }

  if (!written) {
    // Handlers pass their own log context here, so this lands on the same
    // `${context} outcome` message as their other branches — just with fewer fields,
    // since request details (delta, season...) never reach this function.
    logOutcome(context, { outcome: 'event-not-found', date });
    await replyMessage(replyToken, [{ type: 'text', text: `找不到 ${date} 的活動` }]);
  }
  return written;
}

// By now the write (if any) has committed, so a failure here must not reach the generic
// "系統錯誤" reply: `+N` isn't idempotent and a retry would register twice. Fall back to the
// headline alone rather than a card with a missing or partial list.
export async function replyStatus(replyToken: string, context: string, status: StatusCardParams): Promise<void> {
  let reply: messagingApi.Message;
  try {
    reply = { type: 'flex', altText: buildStatusCardAltText(status), contents: buildStatusCardBubble(status) };
  } catch (err: unknown) {
    logger.warn({ err }, `${context} status card failed; replied with the headline only`);
    reply = { type: 'text', text: `${status.headline}\n（名額狀態暫時無法顯示）` };
  }
  await replyMessage(replyToken, [reply]);
}
