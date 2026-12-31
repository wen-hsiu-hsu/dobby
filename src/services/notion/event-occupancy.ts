import * as calendarRepo from './calendar-repository.js';
import { occupancyOf, type EventOccupancy } from '../event-occupancy.js';
import type { CalendarEvent, Season } from '../../types/models.js';
import { logger } from '../../utils/logger.js';

/**
 * 只給報名／請假用：它們還寫 Notion 行事曆，活動狀態也要從那裡讀。
 * 季資料由呼叫端傳入（進鎖前已經查過，bot 不會寫它）。
 */
export async function getCalendarOccupancy(date: string, season: Season): Promise<EventOccupancy<CalendarEvent> | null> {
  const event = await calendarRepo.findByDate(date);
  if (!event) {
    logger.info({ date, hasEvent: false, hasSeason: true }, 'Event occupancy unavailable: no event or season for date');
    return null;
  }
  return occupancyOf(event, season);
}
