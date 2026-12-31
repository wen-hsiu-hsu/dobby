import { getEventOccupancy } from '../services/event-occupancy.js';
import { buildWeeklyStatusReply } from './weekly-status-message.js';
import { replyMessage } from '../services/line/reply-service.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';
import { logger } from '../utils/logger.js';

// Open to every member (ADR 0019). The card must stay identical to the weekly push (ADR 0011;
// in a paused week the push sends only「下週停打」).
export async function handleNextEvent(replyToken: string): Promise<void> {
  try {
    const nextSat = getNextSaturday();
    const dateStr = formatDate(nextSat);

    const occupancy = await getEventOccupancy(dateStr);

    if (!occupancy) {
      await replyMessage(replyToken, [{ type: 'text', text: `找不到 ${dateStr} 的活動` }]);
      return;
    }

    await replyMessage(replyToken, [buildWeeklyStatusReply(occupancy, dateStr)]);
  } catch (err) {
    logger.error({ err }, 'Next event handler error');
    await replyMessage(replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
  }
}
