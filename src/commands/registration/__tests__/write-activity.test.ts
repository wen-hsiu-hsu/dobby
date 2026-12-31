import { describe, it, expect, vi, beforeEach } from 'vitest';
import pg from 'pg';
import { writeActivity, replyStatus } from '../write-activity.js';
import { replyMessage } from '../../../services/line/reply-service.js';
import { logger } from '../../../utils/logger.js';
import { env } from '../../../config/env.js';
import { buildStatusCardBubble, type StatusCardParams } from '../flex-status-card.js';
import {
  ALICE,
  holdActivityLock,
  readRoster,
  seedActivity,
  seedMembers,
  useTestDatabase,
} from '../../../test-utils/database.js';
import type { LockedActivity } from '../../../services/db/activity-repository.js';

vi.mock('../../../services/line/reply-service.js');
vi.mock('../flex-status-card.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../flex-status-card.js')>();
  return { ...actual, buildStatusCardBubble: vi.fn(actual.buildStatusCardBubble) };
});
vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

const DATE = '2026-05-09';
const addOne = () => ({ change: { type: 'addGuests' as const, count: 1 } });
const write = (decide: (locked: LockedActivity) => ReturnType<typeof addOne>, date = DATE) =>
  writeActivity('token', 'ctx', { date, memberId: 1 }, decide);
const guests = async () => (await readRoster(DATE)).guests;

const status: StatusCardParams = {
  date: DATE,
  headline: '報名成功 ✅',
  badgeColor: 'lime',
  badgeIcon: 'icon.png',
  title: '報名成功',
  subtitle: 'Alice 報名 1 位',
  guests: ['Alice'],
  totalSlots: 4,
  presentSeasonMembers: 8,
  guestFee: 200,
  absenteeNames: [],
  newGuestCount: 0,
};

beforeEach(async () => {
  vi.clearAllMocks();
  await seedMembers(ALICE);
});

describe('writeActivity', () => {
  it('replies "not found" when there is no activity that day, without logging an error', async () => {
    const decide = vi.fn(addOne);

    await expect(write(decide)).resolves.toBeNull();

    expect(replyMessage).toHaveBeenCalledWith('token', [{ type: 'text', text: `找不到 ${DATE} 的活動` }]);
    expect(decide).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    // An expected outcome, not a problem: info (not warn), under the caller's context.
    expect(logger.info).toHaveBeenCalledWith({ outcome: 'event-not-found', date: DATE }, 'ctx outcome');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('returns only after the write is committed and the row lock released', async () => {
    await seedActivity({ date: DATE });

    await write(addOne);

    const other = new pg.Client({ connectionString: env.DATABASE_URL });
    await other.connect();
    try {
      // NOWAIT fails right away if the activity row is still locked
      await other.query('SELECT 1 FROM activities WHERE date = $1 FOR UPDATE NOWAIT', [DATE]);
      const { rows } = await other.query('SELECT count(*)::int AS n FROM guests');
      expect(rows).toEqual([{ n: 1 }]);
    } finally {
      await other.end();
    }
  });

  it('gives up after 10 seconds of waiting for the row lock, writes nothing, and says so', async () => {
    await seedActivity({ date: DATE });
    const release = await holdActivityLock(DATE);
    const startedAt = Date.now();

    await expect(write(addOne)).resolves.toBeNull();

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(9_900);
    expect(replyMessage).toHaveBeenCalledTimes(1);
    expect(replyMessage).toHaveBeenCalledWith('token', [
      { type: 'text', text: '處理時間較長，這次操作可能已經完成，請勿重複操作。稍後可輸入「@Dobby next」查看目前名單。' },
    ]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'ctx timed out; nothing written');

    // Cancelled, not queued: nothing shows up once the lock is free.
    await release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await guests()).toEqual([]);
  }, 20_000);

  it('replies with a generic error, writes nothing and frees the row when the change fails', async () => {
    await seedActivity({ date: DATE });

    await expect(
      write(() => {
        throw new Error('boom');
      }),
    ).resolves.toBeNull();

    expect(replyMessage).toHaveBeenCalledWith('token', [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), 'ctx error');
    expect(await guests()).toEqual([]);

    // The connection went back to the pool clean: the next write gets through.
    await write(addOne);
    expect(await guests()).toEqual([['Alice', 1]]);
  });
});

describe('replyStatus', () => {
  it('sends the status card', async () => {
    await replyStatus('token', 'ctx', status);

    expect(replyMessage).toHaveBeenCalledWith('token', [expect.objectContaining({ type: 'flex' })]);
  });

  // By now the write has committed: "系統錯誤" would make the user resend `+1`.
  it('falls back to the headline, not "系統錯誤", when building the status card throws', async () => {
    vi.mocked(buildStatusCardBubble).mockImplementationOnce(() => {
      throw new Error('bad card');
    });

    await replyStatus('token', 'ctx', status);

    expect(replyMessage).toHaveBeenCalledTimes(1);
    expect(replyMessage).toHaveBeenCalledWith('token', [{ type: 'text', text: '報名成功 ✅\n（名額狀態暫時無法顯示）' }]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'ctx status card failed; replied with the headline only',
    );
    expect(logger.error).not.toHaveBeenCalled();
  });
});
