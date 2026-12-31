import { calculateTotalSlots, resolveCourts } from '../commands/registration/capacity-calculator.js';
import type { Activity, Season } from '../types/models.js';
import { getSeasonNameForDate } from '../utils/date-utils.js';
import { logger } from '../utils/logger.js';
import * as activityRepo from './db/activity-repository.js';
import * as seasonRepo from './db/season-repository.js';

export interface EventOccupancy<E = Activity> {
  event: E;
  season: Season;
  /** 本週實際採用的場地數（活動的場地數優先，未填則用當季預設），見 resolveCourts。 */
  courts: number;
  totalSlots: number;
  remainingSlots: number;
  totalPeople: number;
  presentSeasonMembers: number;
}

export function occupancyOf<E extends Pick<Activity, 'courts' | 'guests' | 'absentees'>>(
  event: E,
  season: Season,
): EventOccupancy<E> {
  const courts = resolveCourts(event, season);
  const totalSlots = calculateTotalSlots(event, season);
  const remainingSlots = Math.max(0, totalSlots - event.guests.length);
  const presentSeasonMembers = season.members.length - event.absentees.length;
  const totalPeople = presentSeasonMembers + event.guests.length;

  return { event, season, courts, totalSlots, remainingSlots, totalPeople, presentSeasonMembers };
}

/** 給只讀的地方（`next`、週報、AI 近況）。沒有活動或沒有季資料時回 null。 */
export async function getEventOccupancy(date: string): Promise<EventOccupancy | null> {
  const [event, season] = await Promise.all([
    activityRepo.findByDate(date),
    // Season is derived from the event date, not today — see getSeasonNameForDate
    seasonRepo.findByName(getSeasonNameForDate(date)),
  ]);
  if (!event || !season) {
    // 呼叫端只拿到 null，分不出是沒有活動還是沒有季資料。
    // 用 info 不用 warn：next 沒有活動是正常流程，/logs 的 groupStatus 會掃所有行的等級，
    // warn 會把這些事件標成「警告」。
    logger.info({ date, hasEvent: !!event, hasSeason: !!season }, 'Event occupancy unavailable: no event or season for date');
    return null;
  }
  return occupancyOf(event, season);
}
