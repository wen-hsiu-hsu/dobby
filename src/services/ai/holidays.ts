// New Taipei City open data: the national office calendar, one row per marked day.
import { z } from 'zod';
import { formatTaipeiDate } from '../../utils/date-utils.js';

const ENDPOINT = 'https://data.ntpc.gov.tw/api/datasets/308dcd75-6434-45bc-a95f-584da4fed251/json';
const TIMEOUT_MS = 10_000;

export interface Holiday {
  /** Taipei calendar day, YYYY-MM-DD. */
  date: string;
  name: string;
  /** 補行上班日: a day worked to make up for a day off, usually a Saturday. */
  isMakeupWorkday: boolean;
}

const rowsSchema = z.array(
  z.object({
    date: z.string().regex(/^\d{8}$/),
    name: z.string().nullish(),
    holidaycategory: z.string(),
    description: z.string().nullish(),
  }),
);

/** Throws unless `body` is the JSON array the API documents. */
export function parseHolidays(body: string): Holiday[] {
  return rowsSchema
    .parse(JSON.parse(body))
    // 軍人節 is a day off for the military only.
    .filter((row) => row.holidaycategory !== '星期六、星期日' && row.name !== '軍人節')
    .map((row) => ({
      date: `${row.date.slice(0, 4)}-${row.date.slice(4, 6)}-${row.date.slice(6)}`,
      // 補假 and some 調整放假日 rows carry their name in `description`.
      name: row.name || row.description || row.holidaycategory,
      isMakeupWorkday: row.holidaycategory === '補行上班日',
    }));
}

async function fetchYear(year: number): Promise<Holiday[]> {
  // Without `size` the API stops at 30 rows. Its firewall rejects a `$filter` with Chinese text,
  // and answers a rejected request with HTTP 200 and an HTML page.
  const res = await fetch(`${ENDPOINT}?$filter=year%20eq%20${year}&size=1000`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Holiday API: HTTP ${res.status}`);
  return parseHolidays(await res.text());
}

/**
 * This year's holidays, plus next year's in December so a 30-day look ahead can cross New Year.
 * A year that is not published yet comes back empty. Rejects if either request fails.
 */
export async function fetchHolidays(now: Date): Promise<Holiday[]> {
  const today = formatTaipeiDate(now);
  const year = Number(today.slice(0, 4));
  const years = today.slice(5, 7) === '12' ? [year, year + 1] : [year];
  const holidays = (await Promise.all(years.map(fetchYear))).flat();
  return holidays.sort((a, b) => a.date.localeCompare(b.date));
}
