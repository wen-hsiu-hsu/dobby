import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import cron from 'node-cron';
import { env } from '../../config/env.js';
import { contextLines, resetContext } from '../../services/ai/context.js';
import { getEventOccupancy, type EventOccupancy } from '../../services/notion/event-occupancy.js';
import { logger } from '../../utils/logger.js';
import { getReqId } from '../../utils/request-context.js';
import {
  GROUP_STATUS_INTERVAL_MS,
  refreshGroupStatus,
  refreshHolidays,
  startAiContextRefresh,
  summarizeMemories,
} from '../ai-context-refresh.js';
import { summarizeGroup } from '../../services/ai/memory.js';

vi.mock('node-cron');
vi.mock('../../services/notion/event-occupancy.js');
vi.mock('../../services/ai/memory.js');
vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// A Sunday, so the next session is 1/2.
const SUNDAY = Date.parse('2026-12-27T12:00:00+08:00');
const STATUS = '下次打球：1/2（六），零打剩 3 個名額，請假 1 人。';
const occupancy = { event: { isPaused: false, absentees: ['p1'] }, remainingSlots: 3 } as unknown as EventOccupancy;
const newYear = [{ date: '20270101', name: '元旦', holidaycategory: '放假之紀念日及節日', description: '' }];

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(SUNDAY);
  vi.resetAllMocks();
  resetContext();
  vi.mocked(getEventOccupancy).mockResolvedValue(occupancy);
  // In December both 2026 and 2027 are asked for.
  fetchMock.mockImplementation(async (url: string) => new Response(JSON.stringify(url.includes('2027') ? newYear : [])));
});

afterEach(() => {
  env.AI_ENABLED = false;
  env.AI_GROUP_IDS = [];
  vi.useRealTimers();
});

describe('refreshGroupStatus', () => {
  it("describes next Saturday's session, under its own reqId", async () => {
    let reqId: string | undefined;
    vi.mocked(getEventOccupancy).mockImplementation(async () => ((reqId = getReqId()), occupancy));

    await refreshGroupStatus();

    expect(getEventOccupancy).toHaveBeenCalledWith('2027-01-02');
    expect(contextLines(Date.now())).toEqual([STATUS]);
    expect(reqId).toBeTruthy();
    expect(logger.info).toHaveBeenCalledWith({ status: STATUS }, 'AI group status refresh complete');
  });

  it('keeps the last status when Notion fails, until it is an hour old', async () => {
    await refreshGroupStatus();
    vi.mocked(getEventOccupancy).mockRejectedValue(new Error('Notion 502'));

    await refreshGroupStatus();

    expect(contextLines(Date.now())).toEqual([STATUS]);
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'AI group status refresh failed');
    expect(contextLines(Date.now() + 61 * 60 * 1000)).toEqual([]);
  });

  it('drops the status when there is no calendar or season data for that date', async () => {
    await refreshGroupStatus();
    vi.mocked(getEventOccupancy).mockResolvedValue(null);

    await refreshGroupStatus();

    expect(contextLines(Date.now())).toEqual([]);
  });
});

describe('refreshHolidays', () => {
  it('keeps the previous holidays and warns once when the server answers with its firewall page', async () => {
    await refreshHolidays();
    fetchMock.mockImplementation(async () => new Response('<html>Request Rejected</html>'));

    await refreshHolidays();

    expect(contextLines(Date.now())).toEqual(['近期假日：1/1（五）元旦']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'AI holiday refresh failed');
  });
});

describe('summarizeMemories', () => {
  it('summarizes every AI group under one reqId, and goes on after one throws', async () => {
    env.AI_GROUP_IDS = ['g1', 'g2'];
    const reqIds: (string | undefined)[] = [];
    vi.mocked(summarizeGroup).mockImplementation(async (groupId) => {
      reqIds.push(getReqId());
      if (groupId === 'g1') throw new Error('boom');
      return 'added';
    });

    await summarizeMemories();

    expect(vi.mocked(summarizeGroup).mock.calls.map(([groupId]) => groupId)).toEqual(['g1', 'g2']);
    expect(new Set(reqIds).size).toBe(1);
    expect(reqIds[0]).toBeDefined();
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'AI memory summary failed');
  });
});

describe('startAiContextRefresh', () => {
  it('does nothing while the AI is off', async () => {
    env.AI_ENABLED = false;

    startAiContextRefresh();
    await vi.advanceTimersByTimeAsync(GROUP_STATUS_INTERVAL_MS);

    expect(getEventOccupancy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cron.schedule).not.toHaveBeenCalled();
  });

  it('refreshes both at startup, the status every 10 minutes, the holidays at 00:05 Taipei', async () => {
    env.AI_ENABLED = true;

    startAiContextRefresh();
    await vi.advanceTimersByTimeAsync(0);

    expect(contextLines(Date.now())).toEqual([STATUS, '近期假日：1/1（五）元旦']);
    expect(cron.schedule).toHaveBeenCalledWith('5 0 * * *', refreshHolidays, { timezone: 'Asia/Taipei' });
    expect(cron.schedule).toHaveBeenCalledWith('10 8 * * *', summarizeMemories, { timezone: 'Asia/Taipei' });

    await vi.advanceTimersByTimeAsync(GROUP_STATUS_INTERVAL_MS);

    expect(getEventOccupancy).toHaveBeenCalledTimes(2);
  });
});
