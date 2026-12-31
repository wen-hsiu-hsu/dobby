import cron from 'node-cron';
import type { messagingApi } from '@line/bot-sdk';
import { pushMessage } from '../services/line/push-service.js';
import * as activityRepo from '../services/db/activity-repository.js';
import { getEventOccupancy } from '../services/event-occupancy.js';
import { buildWeeklyStatusReply } from '../commands/weekly-status-message.js';
import { env } from '../config/env.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';
import { logger } from '../utils/logger.js';
import { runWithContext } from '../utils/request-context.js';

/**
 * Wrapped in runWithContext so each cron run gets its own reqId — the /logs
 * 頁面把「排程」事件當成一個 reqId 分組來顯示，沒有 reqId 每次執行都會被
 * 併成同一組，看不出這是哪一次跑的。
 */
export async function sendWeeklyPush(): Promise<void> {
  return runWithContext(() => doSendWeeklyPush());
}

async function doSendWeeklyPush(): Promise<void> {
  try {
    const groupIds = env.DOBBY_GROUP_IDS;
    if (groupIds.length === 0) {
      logger.error('Weekly push aborted: DOBBY_GROUP_IDS is not set');
      return;
    }

    const nextSaturday = formatDate(getNextSaturday());
    // 暫停週只送一句話，不送 `@Dobby next` 那張暫停卡（ADR 0011 的後續變更）。這句話用不到季資料，
    // 那一季還沒建也要送得出去。
    const isPaused = (await activityRepo.findByDate(nextSaturday))?.isPaused ?? false;
    const occupancy = isPaused ? null : await getEventOccupancy(nextSaturday);
    if (!isPaused && !occupancy) {
      logger.error({ nextSaturday }, 'Weekly push aborted: no calendar/season data for date');
      return;
    }

    const messages: messagingApi.Message[] = occupancy
      ? [buildWeeklyStatusReply(occupancy, nextSaturday)]
      : [{ type: 'text', text: '下週停打' }];

    let succeeded = 0;
    let failed = 0;
    for (const groupId of groupIds) {
      try {
        await pushMessage(groupId, messages);
        succeeded++;
      } catch (err) {
        // Isolate per-group failures so one bad group ID doesn't stop the rest of the batch.
        logger.error({ err, groupId }, 'Failed to push weekly message to group, skipping');
        failed++;
      }
      // No delay here: LINE's push endpoint rate limit is 2,000 req/s per channel
      // (official docs), far beyond what looping over a handful of group IDs will
      // ever approach.
    }

    logger.info({ nextSaturday, succeeded, failed, total: groupIds.length }, 'Weekly push complete');
  } catch (err) {
    logger.error({ err }, 'Weekly push failed');
  }
}

export function startWeeklyPush(): void {
  // Every Sunday at 09:00 Asia/Taipei
  cron.schedule('0 9 * * 0', sendWeeklyPush, { timezone: 'Asia/Taipei' });
  logger.info('Weekly push scheduler started');
}
