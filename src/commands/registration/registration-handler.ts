import { replyMessage } from '../../services/line/reply-service.js';
import * as seasonRepo from '../../services/db/season-repository.js';
import { occupancyOf } from '../../services/event-occupancy.js';
import { writeActivity, replyStatus } from './write-activity.js';
import { resolveTarget } from './target-resolver.js';
import { calculateAddCapacity, calculateRemoveCapacity } from './capacity-calculator.js';
import { parseRegistrationTarget } from './registration-parser.js';
import { FLEX_ICONS } from '../../config/flex-assets.js';
import { logger } from '../../utils/logger.js';
import { logOutcome, describeTargetRequest, type RegistrationOutcome } from './outcome-log.js';
import { formatDate, getNextSaturday, getSeasonNameForDate } from '../../utils/date-utils.js';

// Also writeActivity's context, so its event-not-found line shares this `${LOG_CONTEXT} outcome` message.
const LOG_CONTEXT = 'Registration handler';

interface MessageEvent {
  replyToken: string;
  message: { text: string; mention?: unknown };
  source: { userId: string };
}

export async function handleRegistration(
  event: MessageEvent,
  delta: number,
  isAdmin = false
): Promise<void> {
  const target = parseRegistrationTarget(event as any);
  const actorUserId = event.source.userId;

  if (target.parseError) {
    logOutcome(LOG_CONTEXT, { outcome: 'parse-error', requestedDelta: delta, isAdmin }, { actorUserId });
    await replyMessage(event.replyToken, [{ type: 'text', text: target.parseError }]);
    return;
  }

  if (!target.isSelf && !isAdmin) {
    logOutcome(LOG_CONTEXT, { outcome: 'not-admin', requestedDelta: delta, isAdmin }, { actorUserId });
    await replyMessage(event.replyToken, [{ type: 'text', text: '你不是管理員' }]);
    return;
  }

  const nextSaturday = formatDate(getNextSaturday());

  // Season of the event date (e.g. "2026-Q4"), not today's — see getSeasonNameForDate
  const seasonName = getSeasonNameForDate(nextSaturday);
  // Independent lookups, run in parallel; the "account not found" reply still takes precedence.
  // writeActivity only catches its own errors, so a failure here must be replied to here.
  // Nothing is written yet, so "retry later" is safe.
  let resolved, activeSeason;
  try {
    [resolved, activeSeason] = await Promise.all([
      resolveTarget(target, event.source.userId),
      seasonRepo.findByName(seasonName),
    ]);
  } catch (err) {
    logger.error({ err }, `${LOG_CONTEXT} error`);
    await replyMessage(event.replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
    return;
  }
  const requestSummary = { date: nextSaturday, seasonName, requestedDelta: delta, isAdmin };
  if (!resolved) {
    logOutcome(
      LOG_CONTEXT,
      { outcome: 'target-not-found', ...requestSummary, targetRequest: describeTargetRequest(target) },
      { actorUserId, targetUserId: target.targetUserId, targetName: target.targetName }
    );
    // 代報時要講清楚是哪個對象查無；「找不到您的帳號」會讓管理員以為是自己的帳號有問題。
    const text = target.isSelf
      ? '找不到您的帳號，請先向管理員登記'
      : `找不到「${target.targetName ?? '指定對象'}」的資料，請確認名稱與人員清單一致`;
    await replyMessage(event.replyToken, [{ type: 'text', text }]);
    return;
  }
  const targetDetail = { actorUserId, targetMemberId: resolved.memberId };
  if (!activeSeason) {
    logOutcome(LOG_CONTEXT, { outcome: 'season-not-found', ...requestSummary, resolvedVia: resolved.resolvedVia }, targetDetail);
    await replyMessage(event.replyToken, [{ type: 'text', text: `找不到 ${seasonName} 季租資料` }]);
    return;
  }

  const isSelfSeasonMember = activeSeason.members.some((m) => m.memberId === resolved.memberId);

  const written = await writeActivity(
    event.replyToken,
    LOG_CONTEXT,
    { date: nextSaturday, memberId: resolved.memberId },
    (locked) => {
      const capacity =
        delta > 0
          ? calculateAddCapacity(locked, activeSeason, delta, isAdmin)
          : calculateRemoveCapacity(locked.ownGuests, resolved.displayName, delta);
      const change =
        'error' in capacity
          ? undefined
          : { type: delta > 0 ? ('addGuests' as const) : ('removeGuests' as const), count: capacity.count };
      return { capacity, change };
    }
  );
  if (!written) return;

  const { before, after, decision } = written;
  const { capacity } = decision;
  const { courts, totalSlots, presentSeasonMembers } = occupancyOf(after, activeSeason);
  const lockedSummary = {
    ...requestSummary,
    isSelfSeasonMember,
    resolvedVia: resolved.resolvedVia,
    courts,
    totalSlots,
    guestCountBefore: before.guests.length,
  };
  const card = {
    date: nextSaturday,
    guests: after.guests,
    totalSlots,
    presentSeasonMembers,
    guestFee: activeSeason.guestFee,
    absenteeNames: after.absentees,
  };

  if ('error' in capacity) {
    const outcome = rejectionOutcome(delta, before.isPaused);
    logOutcome(LOG_CONTEXT, { outcome, ...lockedSummary }, targetDetail);
    await replyStatus(event.replyToken, LOG_CONTEXT, {
      ...card,
      headline: capacity.error,
      badgeColor: 'orange',
      badgeIcon: FLEX_ICONS.banDark,
      title: rejectionCardTitle(outcome),
      subtitle: capacity.error,
      newGuestCount: 0,
    });
    return;
  }

  logOutcome(
    LOG_CONTEXT,
    {
      outcome: delta > 0 ? 'added' : 'removed',
      ...lockedSummary,
      guestCountAfter: after.guests.length,
      cappedAt: capacity.cappedAt,
      targetDisplayName: resolved.displayName,
    },
    delta > 0
      // New rows have the highest ids, so they are at the end of the list.
      ? { ...targetDetail, addedGuests: after.guests.slice(before.guests.length) }
      : { ...targetDetail, removedGuests: before.guests.filter((name) => !after.guests.includes(name)) }
  );

  let headline: string;
  let badgeColor: 'lime' | 'gray';
  let badgeIcon: string;
  let title: string;
  let subtitle: string;
  let newGuestCount = 0;
  if (delta <= 0) {
    headline = '取消報名成功 ✅';
    badgeColor = 'gray';
    badgeIcon = FLEX_ICONS.minusWhite;
    title = '取消報名成功';
    subtitle = `${resolved.displayName} 取消 ${capacity.count} 位`;
  } else {
    badgeColor = 'lime';
    badgeIcon = FLEX_ICONS.checkDark;
    title = '報名成功';
    newGuestCount = capacity.count;
    if (capacity.cappedAt !== undefined) {
      headline = `報名成功 ✅（名額已達上限，僅報名 ${capacity.cappedAt} 位，您原本要求 ${delta} 位）`;
      subtitle = `${resolved.displayName} 報名 ${capacity.cappedAt} 位（名額已滿，原本要求 ${delta} 位）`;
    } else {
      headline = '報名成功 ✅';
      subtitle = `${resolved.displayName} 報名 ${delta} 位`;
    }
  }

  await replyStatus(event.replyToken, LOG_CONTEXT, {
    ...card,
    headline,
    badgeColor,
    badgeIcon,
    title,
    subtitle,
    newGuestCount,
  });
}

/**
 * Which calculator rejection this was, derived from its inputs because CapacityResult
 * only carries the user-facing error text. Mirrors capacity-calculator.ts: an add is only
 * rejected when the event is paused or no slot is left; a removal of |delta| >= 1 only when
 * the target has no entry. `+0`/`-0` goes down the removal path and is always rejected —
 * as "找不到報名紀錄" or "取消數量需大於 0" depending on whether an entry exists — so it
 * gets its own outcome rather than a misleading "no registration". If the calculator gains
 * a new rejection path, add it here too.
 */
function rejectionOutcome(delta: number, isPaused: boolean): RegistrationOutcome {
  if (delta > 0) return isPaused ? 'paused' : 'full';
  return delta === 0 ? 'zero-delta' : 'no-registration';
}

/**
 * 拒絕卡片的標題文字，依 rejectionOutcome() 的四種結果對應。跟 outcome log 共用同一個
 * outcome 值，避免「log 判斷是這個分支，卡片標題卻用另一套邏輯」兩邊漂移。
 */
function rejectionCardTitle(outcome: RegistrationOutcome): string {
  switch (outcome) {
    case 'full':
      return '名額不足';
    case 'paused':
      return '本週活動暫停';
    case 'no-registration':
    case 'zero-delta':
      return '無法取消';
    default:
      return '操作失敗';
  }
}
