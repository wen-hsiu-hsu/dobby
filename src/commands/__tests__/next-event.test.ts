import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestBot } from '../../test-utils/create-test-bot.js';
import { replyText } from '../../test-utils/index.js';
import { cardHeroSummary } from '../registration/__tests__/card-nav.js';
import { ALICE, BOB, holdActivityLock, seedActivity, seedEventSeason, seedMembers, useTestDatabase } from '../../test-utils/database.js';
import { formatDate, getNextSaturday } from '../../utils/date-utils.js';

vi.mock('../../config/line.js');

useTestDatabase();
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
  await seedEventSeason();
  await seedActivity({ date: formatDate(getNextSaturday()) });
});

describe('next-event', () => {
  it('shows members the same card as admins, with nothing else', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages).toHaveLength(1);
    expect(messages[0]?.type).toBe('flex');
    expect(cardHeroSummary((messages[0] as any).contents).title).toBe('本週打球');
  });

  it('answers without waiting while the activity row is locked for a write', async () => {
    const bot = createTestBot();
    const release = await holdActivityLock(formatDate(getNextSaturday()));

    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });
    await release();

    expect(messages).toHaveLength(1);
    expect(messages[0]?.type).toBe('flex');
  });

  it('shows the same status card as the weekly push for admin without query params', async () => {
    await seedMembers({ lineUserId: 'admin-user', isAdmin: true });
    const bot = createTestBot();
    const messages = await bot.run('@Dobby next', { userId: 'admin-user' });

    expect(messages[0]?.type).toBe('flex');
    const bubble = (messages[0] as any).contents;
    const summary = cardHeroSummary(bubble);
    expect(summary.title).toBe('本週打球');
    expect(summary.subtitle).toBe('不能到請喊聲');

    // seedEventSeason: courts=3, members=[Alice, Bob]; the activity has no absentees or guests
    // calculateTotalSlots: courts(3)*7 - members(2) + absentees(0) = 19
    const altText = replyText(messages[0]);
    expect(altText).toContain('零打名額 19 人');
    expect(altText).toContain('$200/人');
    expect(altText).toContain('請假：無');

    // 底部保留三顆按鈕，跟報名卡片相同、也是 next 可以拿來手動補發週報的原因
    const footer = bubble.footer.contents;
    expect(footer.map((b: any) => b.action.text)).toEqual(['@Dobby +1', '@Dobby -1', '@Dobby 假']);
  });
});
