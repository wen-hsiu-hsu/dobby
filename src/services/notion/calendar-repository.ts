import { env } from '../../config/env.js';
import { notionPost, notionPatch } from './notion-fetch.js';
import {
  getDate,
  getMultiSelect,
  getNumber,
  getRelation,
  getSelect,
  setRelation,
  setMultiSelect,
} from './property-helpers.js';
import { withPurpose } from '../../utils/request-context.js';
import type { CalendarEvent } from '../../types/models.js';
import type { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints.js';

// 場地數只接受正整數；0／負數／小數視為未填（null），讓容量計算 fallback 到當季預設。
// 「本週不打」應該用 類型=打球暫停 表示，不是場地數填 0。
function readCourts(page: PageObjectResponse): number | null {
  const courts = getNumber(page.properties, '場地數');
  return courts !== null && Number.isInteger(courts) && courts > 0 ? courts : null;
}

// Notion 頁面上的 relation 只給前 25 筆。請假是整包覆寫，拿截斷的清單寫回去會洗掉後面的人，所以直接失敗。
function readAbsentees(page: PageObjectResponse): string[] {
  const ids = getRelation(page.properties, '請假人');
  if (ids.length >= 25) throw new Error(`請假人有 ${ids.length} 筆以上，可能被 Notion 截斷`);
  return ids;
}

function pageToEvent(page: PageObjectResponse): CalendarEvent {
  const p = page.properties;
  return {
    pageId: page.id,
    date: getDate(p, '時間') ?? '',
    absentees: readAbsentees(page),
    guests: getMultiSelect(p, '零打'),
    isPaused: getSelect(p, '類型') === '打球暫停',
    courts: readCourts(page),
  };
}

export async function findByDate(date: string): Promise<CalendarEvent | null> {
  return withPurpose('查詢指定日期的活動資料', async () => {
    const response = await notionPost(`/databases/${env.NOTION_DB_CALENDAR}/query`, {
      filter: { property: '時間', date: { equals: date } },
    }) as any;
    if (response.results.length === 0) return null;
    return pageToEvent(response.results[0] as PageObjectResponse);
  });
}

// updateAbsentees 是整包覆寫（非增量 patch），呼叫端必須確保傳入完整的 absentees 清單
// （目前唯一來源是 pageToEvent()，清單可能截斷時它直接丟錯；不要用其他管道拼湊這個陣列）
export async function updateAbsentees(pageId: string, absenteePageIds: string[]): Promise<void> {
  return withPurpose('寫入活動的請假名單', async () => {
    await notionPatch(`/pages/${pageId}`, {
      properties: { 請假人: setRelation(absenteePageIds) },
    });
  });
}

export async function updateGuests(pageId: string, guests: string[]): Promise<void> {
  return withPurpose('寫入活動的零打(guest)名單', async () => {
    await notionPatch(`/pages/${pageId}`, {
      properties: { 零打: setMultiSelect(guests) },
    });
  });
}
