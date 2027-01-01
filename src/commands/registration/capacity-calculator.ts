import type { Activity } from '../../types/models.js';

export interface SeasonData {
  members: readonly unknown[];
  courts: number;        // 場地數
}

/** 要新增（或取消）幾位；被拒時是給使用者看的原因。 */
export type CapacityResult =
  | { error: string }
  | {
      count: number;
      /** Set when the requested delta was reduced to fit remaining capacity (non-admin only). */
      cappedAt?: number;
    };

/**
 * 本週實際採用的場地數：行事曆當週有填就用它，沒填才用當季預設。
 * 所有會用到場地數的地方（名額計算、週報顯示）都必須經過這裡，不要直接讀 season.courts，
 * 否則會出現「報名用行事曆場地數、銷假或顯示卻用季預設」的不一致。
 * 唯一例外是 news 的 {COURT_COUNT}：那是季公告，刻意顯示當季預設。見 docs/adr/0007-calendar-courts-fallback-in-one-place.md。
 */
export function resolveCourts(event: Pick<Activity, 'courts'>, seasonData: Pick<SeasonData, 'courts'>): number {
  return event.courts ?? seasonData.courts;
}

/**
 * 每面場地可容納的人數上限。season-announcement.ts 的公告 baseline 計算也用同一個數字
 * （語意相同：每面場地固定容納這麼多人），故從這裡 export 共用，避免兩處各自定義後
 * 悄悄失去同步。兩處的計算公式本身不同——這裡另外套用 resolveCourts()（行事曆場地數優先
 * 於當季預設）並扣掉請假人數，season-announcement.ts 算的是「當季預設、零請假」的
 * 公告用 baseline——但「每面場地幾人」這個數字本身沒有理由不同。
 */
export const COURTS_DENSITY = 7;

export function calculateTotalSlots(event: Pick<Activity, 'absentees' | 'courts'>, seasonData: SeasonData): number {
  return resolveCourts(event, seasonData) * COURTS_DENSITY - seasonData.members.length + event.absentees.length;
}

export function calculateAddCapacity(
  event: Pick<Activity, 'isPaused' | 'absentees' | 'courts' | 'guests'>,
  seasonData: SeasonData,
  delta: number,
  isAdmin = false
): CapacityResult {
  if (event.isPaused) {
    return { error: '本次活動已暫停，無法報名' };
  }

  // 可報名數 = 總名額 - 已報名零打數量
  const availableSlots = calculateTotalSlots(event, seasonData) - event.guests.length;

  if (!isAdmin && delta > availableSlots) {
    if (availableSlots <= 0) {
      return { error: `名額不足，目前剩餘 ${Math.max(0, availableSlots)} 個名額` };
    }
    // Partially fulfill up to the remaining capacity instead of rejecting outright.
    return { count: availableSlots, cappedAt: availableSlots };
  }

  return { count: delta };
}

export function calculateRemoveCapacity(ownGuests: number, targetName: string, delta: number): CapacityResult {
  if (ownGuests === 0) {
    return { error: `找不到 ${targetName} 的報名紀錄` };
  }

  const count = Math.min(Math.abs(delta), ownGuests);
  if (count === 0) {
    // delta is 0 (e.g. "-0"/"+0"): there's a registration to remove, but the request
    // asked to remove none of it. Must not report success — nothing would change.
    return { error: '取消數量需大於 0' };
  }
  return { count };
}
