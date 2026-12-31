// What Dobby knows beyond the chat. Schedulers write it (schedulers/ai-context-refresh.ts), and a
// summon only reads it, so the group status adds no query or holiday API call to answering.
import { formatDate, formatTaipeiDate } from '../../utils/date-utils.js';
import type { EventOccupancy } from '../event-occupancy.js';
import type { Holiday } from './holidays.js';

/** Past this age the slot counts would mislead more than help. */
const GROUP_STATUS_MAX_AGE_MS = 60 * 60 * 1000;
const HOLIDAY_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

interface AiContext {
  groupStatus?: { line: string; updatedAt: number };
  holidays?: Holiday[];
}

let context: AiContext = {};

/** `date` is a calendar day (YYYY-MM-DD), so it is read as UTC to stay that day. */
function shortDate(date: string): string {
  const day = new Date(date);
  return `${day.getUTCMonth() + 1}/${day.getUTCDate()}（${'日一二三四五六'[day.getUTCDay()]}）`;
}

/** Counts only, never names. */
export function groupStatusLine({ event, remainingSlots }: EventOccupancy, date: string): string {
  if (event.isPaused) return '這週六場地暫停，不打球。';
  return `下次打球：${shortDate(date)}，零打剩 ${remainingSlots} 個名額，請假 ${event.absentees.length} 人。`;
}

/** `line` is undefined when there is no next session to describe. */
export function setGroupStatus(line: string | undefined, updatedAt: number): void {
  context.groupStatus = line === undefined ? undefined : { line, updatedAt };
}

export function setHolidays(holidays: Holiday[]): void {
  context.holidays = holidays;
}

export function resetContext(): void {
  context = {};
}

/** The extra 目前狀態 lines for a prompt built at `now`. */
export function contextLines(now: number): string[] {
  const { groupStatus, holidays = [] } = context;
  const lines: string[] = [];
  if (groupStatus && now - groupStatus.updatedAt <= GROUP_STATUS_MAX_AGE_MS) lines.push(groupStatus.line);

  const today = formatTaipeiDate(new Date(now));
  const last = formatDate(new Date(Date.parse(today) + HOLIDAY_WINDOW_DAYS * DAY_MS));
  const upcoming = holidays.filter((holiday) => holiday.date >= today && holiday.date <= last);

  const daysOff = upcoming.filter((holiday) => !holiday.isMakeupWorkday);
  if (daysOff.length > 0) {
    lines.push(`近期假日：${daysOff.map((holiday) => `${shortDate(holiday.date)}${holiday.name}`).join('、')}`);
  }
  for (const holiday of upcoming) {
    if (holiday.isMakeupWorkday) lines.push(`${shortDate(holiday.date)}補行上班`);
  }
  return lines;
}
