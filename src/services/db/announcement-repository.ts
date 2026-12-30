import { withPurpose } from '../../utils/request-context.js';
import { parseMarkdown, type MarkdownBlock } from '../markdown.js';
import { query } from './pool.js';

/** `PAYMENT_V2` 是付款方式列表下方的補充說明（列表本身在 `payment_methods`）。 */
export type AnnouncementKey = 'NEWS_TEMPLATE' | 'NEW_SEASON' | 'PAYMENT_V2' | 'WELCOME_MESSAGE' | 'INTRODUCE';

/** 沒有這個公告回 null。 */
export function findByKey(key: AnnouncementKey): Promise<MarkdownBlock[] | null> {
  return withPurpose(`查詢公告 ${key}`, async () => {
    const [row] = await query<{ body_markdown: string }>('SELECT body_markdown FROM announcements WHERE key = $1', [key]);
    return row ? parseMarkdown(row.body_markdown) : null;
  });
}
