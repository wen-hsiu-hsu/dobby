import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestBot } from '../../test-utils/create-test-bot.js';
import { replyText } from '../../test-utils/index.js';
import { cardHeroSummary } from '../registration/__tests__/card-nav.js';
import * as mutex from '../../services/mutex.js';
import { ALICE, BOB, seedActivity, seedEventSeason, seedMembers, useTestDatabase } from '../../test-utils/database.js';
import { formatDate, getNextSaturday } from '../../utils/date-utils.js';

vi.mock('../../services/notion/notion-fetch.js');
vi.mock('../../config/line.js');
vi.mock('../../services/mutex.js');

useTestDatabase();
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
  await seedEventSeason();
  await seedActivity({ date: formatDate(getNextSaturday()) });
});

describe('next-event', () => {
  it('shows members the same card as admins, with nothing else when no task is pending', async () => {
    const bot = createTestBot();
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages).toHaveLength(1);
    expect(messages[0]?.type).toBe('flex');
    expect(cardHeroSummary((messages[0] as any).contents).title).toBe('本週打球');
  });

  it('adds a separate text warning after the unchanged card while registrations for the date are pending', async () => {
    const bot = createTestBot();
    vi.mocked(mutex.pendingTaskCount).mockReturnValue(3);
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    // The card stays the first message, identical to the weekly push (ADR 0011).
    expect(messages).toHaveLength(2);
    expect(messages[0]?.type).toBe('flex');
    expect(replyText(messages[1])).toContain('還有 3 筆報名／請假正在處理');
    expect(replyText(messages[1])).toContain('不要重複操作');
    // Counted on the event-date key that withFreshCalendarEvent locks.
    expect(mutex.pendingTaskCount).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  it('warns when a task was pending before the read even if it finished during it', async () => {
    const bot = createTestBot();
    // Before the read: 1 pending (the card may not reflect it); after: settled.
    vi.mocked(mutex.pendingTaskCount).mockReturnValueOnce(1).mockReturnValue(0);
    const messages = await bot.run('@Dobby next', { userId: 'user-alice' });

    expect(messages).toHaveLength(2);
    expect(replyText(messages[1])).toContain('還有 1 筆');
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
