import cron from 'node-cron';
import { env } from '../config/env.js';
import { groupStatusLine, setGroupStatus, setHolidays } from '../services/ai/context.js';
import { fetchHolidays } from '../services/ai/holidays.js';
import { summarizeGroup } from '../services/ai/memory.js';
import { getEventOccupancy } from '../services/notion/event-occupancy.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';
import { logger } from '../utils/logger.js';
import { runWithContext } from '../utils/request-context.js';

export const GROUP_STATUS_INTERVAL_MS = 10 * 60 * 1000;

// Both jobs keep the previous result on failure. Their messages are matched by /logs
// (SCHEDULE_ORIGIN_MARKERS in routes/logs.ts).
export async function refreshGroupStatus(): Promise<void> {
  return runWithContext(async () => {
    try {
      const date = formatDate(getNextSaturday());
      const occupancy = await getEventOccupancy(date);
      const status = occupancy ? groupStatusLine(occupancy, date) : undefined;
      setGroupStatus(status, Date.now());
      logger.info({ status }, 'AI group status refresh complete');
    } catch (err) {
      logger.warn({ err }, 'AI group status refresh failed');
    }
  });
}

export async function refreshHolidays(): Promise<void> {
  return runWithContext(async () => {
    try {
      const holidays = await fetchHolidays(new Date());
      setHolidays(holidays);
      logger.info({ count: holidays.length }, 'AI holiday refresh complete');
    } catch (err) {
      logger.warn({ err }, 'AI holiday refresh failed');
    }
  });
}

// One run for all groups, so one /logs event. A failed group waits for tomorrow.
export async function summarizeMemories(): Promise<void> {
  return runWithContext(async () => {
    for (const groupId of env.AI_GROUP_IDS) {
      try {
        await summarizeGroup(groupId, Date.now());
      } catch (err) {
        logger.warn({ err }, 'AI memory summary failed');
      }
    }
  });
}

export function startAiContextRefresh(): void {
  if (!env.AI_ENABLED) return;
  void refreshGroupStatus();
  setInterval(() => void refreshGroupStatus(), GROUP_STATUS_INTERVAL_MS);
  void refreshHolidays();
  cron.schedule('5 0 * * *', refreshHolidays, { timezone: 'Asia/Taipei' });
  // Cloudflare's free quota resets at 08:00 in Taipei, so the summary never eats a day's last summons.
  cron.schedule('10 8 * * *', summarizeMemories, { timezone: 'Asia/Taipei' });
  logger.info('AI context refresh scheduler started');
}
