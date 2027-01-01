import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createTestBot } from '../test-utils/index.js';
import { logger } from '../utils/logger.js';
import { ALICE, BOB, readRoster, seedActivity, seedEventSeason, seedMembers, useTestDatabase } from '../test-utils/database.js';
import { query } from '../services/db/pool.js';
import { formatDate, getNextSaturday } from '../utils/date-utils.js';

vi.mock('../config/line.js');
// logger is a Proxy over pino, so vi.spyOn can't hook it — mock the module instead.
vi.mock('../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();
const date = formatDate(getNextSaturday());
beforeEach(async () => {
  await seedMembers(ALICE, BOB);
  await seedEventSeason();
});

const seedOpenWeek = () => seedActivity({ date });
/** 1 court × 7 − 2 season members = 5 slots, all taken by guests. */
const seedFullWeek = () => seedActivity({ date, courts: 1, guests: [1, 2, 3, 4, 5].map((seq) => ['Bob', seq]) });

function outcomes(msg: string): Array<Record<string, unknown>> {
  return vi
    .mocked(logger.info)
    .mock.calls.filter(([, m]) => m === msg)
    .map(([fields]) => fields as unknown as Record<string, unknown>);
}

// End-to-end through message-handler → router → handler, so a branch that forgets its
// outcome line (or logs it twice, or at warn) shows up here.
describe('registration/leave outcome log (createTestBot)', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('Registration handler outcome', () => {
    it('added', async () => {
      await seedOpenWeek();
      await createTestBot().run('@Dobby +1', { userId: 'user-alice' });

      expect(outcomes('Registration handler outcome')).toEqual([
        expect.objectContaining({ outcome: 'added', requestedDelta: 1, isSelfSeasonMember: true, resolvedVia: 'self', guestCountAfter: 1 }),
      ]);
    });

    it('full', async () => {
      await seedFullWeek();
      await createTestBot().run('@Dobby +1', { userId: 'user-alice' });

      expect(outcomes('Registration handler outcome')).toEqual([
        expect.objectContaining({ outcome: 'full', courts: 1, totalSlots: 5, guestCountBefore: 5 }),
      ]);
      expect((await readRoster(date)).guests).toHaveLength(5);
    });

    it('no-registration', async () => {
      await seedOpenWeek();
      await createTestBot().run('@Dobby -1', { userId: 'user-alice' });

      expect(outcomes('Registration handler outcome')).toEqual([
        expect.objectContaining({ outcome: 'no-registration', requestedDelta: -1 }),
      ]);
    });

    it('event-not-found (logged by writeActivity, with only the date)', async () => {
      await createTestBot().run('@Dobby +1', { userId: 'user-alice' });

      expect(outcomes('Registration handler outcome')).toEqual([
        { outcome: 'event-not-found', date: expect.any(String) },
      ]);
    });
  });

  describe('Leave handler outcome', () => {
    it('leave-recorded', async () => {
      await seedOpenWeek();
      await createTestBot().run('@Dobby 假', { userId: 'user-alice' });

      expect(outcomes('Leave handler outcome')).toEqual([
        expect.objectContaining({ outcome: 'leave-recorded', totalSlotsBefore: 19, totalSlotsAfter: 20, absenteeCountAfter: 1 }),
      ]);
    });

    it('already-absent', async () => {
      await seedActivity({ date, absentees: ['Alice'] });
      await createTestBot().run('@Dobby 假', { userId: 'user-alice' });

      expect(outcomes('Leave handler outcome')).toEqual([
        expect.objectContaining({ outcome: 'already-absent', absenteeCountBefore: 1 }),
      ]);
      expect((await readRoster(date)).absentees).toEqual(['Alice']);
    });

    it('not-absent', async () => {
      await seedOpenWeek();
      await createTestBot().run('@Dobby 銷假', { userId: 'user-alice' });

      expect(outcomes('Leave handler outcome')).toEqual([expect.objectContaining({ outcome: 'not-absent', isCancel: true })]);
    });

    it('not-season-member', async () => {
      await query("DELETE FROM season_members WHERE member_id = (SELECT id FROM members WHERE name = 'Alice')");
      await createTestBot().run('@Dobby 假', { userId: 'user-alice' });

      expect(outcomes('Leave handler outcome')).toEqual([expect.objectContaining({ outcome: 'not-season-member' })]);
    });

    it('event-not-found', async () => {
      await createTestBot().run('@Dobby 假', { userId: 'user-alice' });

      expect(outcomes('Leave handler outcome')).toEqual([{ outcome: 'event-not-found', date: expect.any(String) }]);
    });
  });

  it('never logs an outcome at warn, and never puts a userId or name in a rejection/no-op info summary', async () => {
    await seedFullWeek();
    const bot = createTestBot();
    await bot.run('@Dobby +1', { userId: 'user-alice' });
    await bot.run('@Dobby -1', { userId: 'user-alice' });
    await bot.run('@Dobby 銷假', { userId: 'user-alice' });

    expect(vi.mocked(logger.warn).mock.calls.filter(([, m]) => String(m).endsWith('outcome'))).toEqual([]);
    const summaries = [...outcomes('Registration handler outcome'), ...outcomes('Leave handler outcome')];
    expect(summaries.map((x) => x['outcome'])).toEqual(['full', 'no-registration', 'not-absent']);
    // Alice is the target; guest entries would read "Alice的朋友".
    expect(JSON.stringify(summaries)).not.toMatch(/user-alice|Alice|的朋友/);
  });
});
