import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot } from '../../test-utils/index.js';
import { ALICE, BOB, seedAnnouncements, seedMembers, seedPaymentMethods, useTestDatabase } from '../../test-utils/database.js';
import { query } from '../../services/db/pool.js';
import { logger } from '../../utils/logger.js';
import { BADGE_COLORS } from '../flex-card-parts.js';
import { FLEX_ICONS } from '../../config/flex-assets.js';
import { heroTitleOf } from './name-list-nav.js';

vi.mock('../../services/notion/notion-fetch.js');
vi.mock('../../config/line.js');
vi.mock('../../services/mutex.js');
vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();
beforeEach(() => seedMembers(ALICE, BOB));

// 2026-10-01 PAYMENT_V2 的實際內容
const seedRealMethods = () =>
  seedPaymentMethods(['永豐銀行 （807）', '20201800934932', '請備註名字'], ['Line Pay Money'], ['現金']);

const run = (command = '@Dobby 付款') => createTestBot().run(command, { userId: 'user-alice' });

/** 付款卡 body 的每一格：名稱／帳號／備註文字，以及複製按鈕的 clipboard action（沒有按鈕就是 undefined）。 */
function methodRowsOf(bubble: any) {
  const rows = bubble.body.contents[0].contents as any[];
  return rows.map((r) => ({
    texts: r.contents[0].contents.map((t: any) => t.text),
    copy: r.contents[1]?.action,
  }));
}

describe('handlePayment (@Dobby 付款 / payment)', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('replies a payment card with one row per method and a copy button only on rows with an account', async () => {
    await seedRealMethods();
    const messages = await run('@Dobby payment');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'flex',
      altText: '永豐銀行 （807） 20201800934932 (請備註名字)\nLine Pay Money\n現金',
    });
    const bubble = (messages[0] as any).contents;
    expect(heroTitleOf(bubble)).toEqual({ badgeColor: BADGE_COLORS.lime, title: '付款資訊', countLabel: undefined });
    expect(JSON.stringify(bubble.hero)).toContain(FLEX_ICONS.creditCardDark);
    expect(JSON.stringify(bubble.hero)).toContain('共 3 種付款方式');
    expect(methodRowsOf(bubble)).toEqual([
      {
        texts: ['永豐銀行 （807）', '20201800934932', '請備註名字'],
        copy: { type: 'clipboard', label: '複製帳號', clipboardText: '20201800934932' },
      },
      { texts: ['Line Pay Money'], copy: undefined },
      { texts: ['現金'], copy: undefined },
    ]);
    // 沒有補充說明時 body 只有列表
    expect(bubble.body.contents).toHaveLength(1);
  });

  it('shows the PAYMENT_V2 note under the list and appends it to altText', async () => {
    await seedRealMethods();
    await seedAnnouncements({ PAYMENT_V2: '轉帳後請私訊管理員' });
    const messages = await run();

    const bubble = (messages[0] as any).contents;
    expect(bubble.body.contents[1]).toMatchObject({ type: 'text', text: '轉帳後請私訊管理員' });
    expect((messages[0] as any).altText).toBe(
      '永豐銀行 （807） 20201800934932 (請備註名字)\nLine Pay Money\n現金\n轉帳後請私訊管理員',
    );
  });

  it('shows 「（未命名）」 for an account-only row (Flex text must not be empty)', async () => {
    await seedPaymentMethods(['', '999']);
    const messages = await run();

    expect(methodRowsOf((messages[0] as any).contents)).toEqual([
      { texts: ['（未命名）', '999'], copy: { type: 'clipboard', label: '複製帳號', clipboardText: '999' } },
    ]);
  });

  it('replies the note as plain text when there is no payment method', async () => {
    await seedAnnouncements({ PAYMENT_V2: '永豐 (807) 20201800934932\n現金' });
    const messages = await run();

    expect(messages).toEqual([{ type: 'text', text: '永豐 (807) 20201800934932\n現金' }]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('ignores a whitespace-only note', async () => {
    await seedRealMethods();
    await seedAnnouncements({ PAYMENT_V2: '   ' });
    const messages = await run();

    const bubble = (messages[0] as any).contents;
    expect(bubble.body.contents).toHaveLength(1);
    expect((messages[0] as any).altText).toBe('永豐銀行 （807） 20201800934932 (請備註名字)\nLine Pay Money\n現金');
  });

  it('drops the copy button when the account is over the 1000-char clipboard limit (LINE would reject the message)', async () => {
    await seedPaymentMethods(['永豐', '1'.repeat(1001)], ['郵局', '1'.repeat(1000)]);
    const messages = await run();

    const rows = methodRowsOf((messages[0] as any).contents);
    expect(rows[0]!.copy).toBeUndefined();
    expect(rows[1]!.copy).toMatchObject({ type: 'clipboard' });
  });

  it('replies "付款資訊為空" when there is neither a method nor a note', async () => {
    const messages = await run();

    expect(messages).toEqual([{ type: 'text', text: '付款資訊為空' }]);
  });

  it('falls back to plain text when the card would exceed the Flex size limit', async () => {
    await seedPaymentMethods(
      ...Array.from({ length: 80 }, (_, i): [string, string, string] => [`銀行${i}`, `${1000000 + i}`, '請備註名字']),
    );
    const messages = await run();

    expect(messages).toHaveLength(1);
    expect(messages[0]?.type).toBe('text');
    expect((messages[0] as any).text).toContain('銀行79 1000079 (請備註名字)');
  });

  it('replies a system error when the database query fails', async () => {
    await query('ALTER TABLE payment_methods RENAME TO payment_methods_gone');
    try {
      const messages = await run();

      expect(messages).toEqual([{ type: 'text', text: '系統錯誤，請稍後再試' }]);
    } finally {
      await query('ALTER TABLE payment_methods_gone RENAME TO payment_methods');
    }
  });
});
