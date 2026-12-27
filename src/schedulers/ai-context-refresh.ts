import cron from 'node-cron';
import { env } from '../config/env.js';
import { groupStatusLine, setGroupStatus, setHolidays } from '../services/ai/context.js';
import { fetchHolidays } from '../services/ai/holidays.js';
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

export function startAiContextRefresh(): void {
  if (!env.AI_ENABLED) return;
  void refreshGroupStatus();
  setInterval(() => void refreshGroupStatus(), GROUP_STATUS_INTERVAL_MS);
  void refreshHolidays();
  cron.schedule('5 0 * * *', refreshHolidays, { timezone: 'Asia/Taipei' });
  logger.info('AI context refresh scheduler started');
}
