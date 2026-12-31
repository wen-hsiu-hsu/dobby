// 只給報名／請假用：行事曆的 `請假人` 還是人員清單的 relation。
import { env } from '../../config/env.js';
import { notionGet, notionPost } from './notion-fetch.js';
import { getTitle } from './property-helpers.js';
import { withPurpose } from '../../utils/request-context.js';
import type { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints.js';

// 名字要完全一樣才算：Notion 的 title 比對分不分大小寫沒有確認過，`members.name` 的唯一鍵分大小寫
export async function findPageIdByName(name: string): Promise<string | null> {
  return withPurpose('依姓名查詢成員資料', async () => {
    const response = await notionPost(`/databases/${env.NOTION_DB_PEOPLE}/query`, {
      filter: { property: 'Name', title: { equals: name } },
    }) as { results: PageObjectResponse[] };
    const page = response.results[0];
    return page && getTitle(page.properties, 'Name') === name ? page.id : null;
  });
}

/** 逐筆 GET，每筆之間 400ms（Notion 約 3 req/s）。輸出照 `pageIds` 的順序。 */
export async function findNamesByPageIds(pageIds: string[]): Promise<string[]> {
  return withPurpose('查詢活動請假人姓名', async () => {
    const names: string[] = [];
    for (const [i, id] of pageIds.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, 400));
      const page = await notionGet(`/pages/${id}`) as PageObjectResponse;
      names.push(getTitle(page.properties, 'Name'));
    }
    return names;
  });
}
