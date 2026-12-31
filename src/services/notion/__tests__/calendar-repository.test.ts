import { describe, it, expect, vi, beforeEach } from 'vitest';
import { notionPost, notionPatch } from '../notion-fetch.js';
import { findByDate, updateAbsentees } from '../calendar-repository.js';

vi.mock('../notion-fetch.js');

const notionPostMock = vi.mocked(notionPost);
const notionPatchMock = vi.mocked(notionPatch);

function makePage(properties: Record<string, unknown>, id = 'calendar-page-1') {
  return { id, properties };
}

function absenteesRelation(count: number) {
  return {
    type: 'relation',
    relation: Array.from({ length: count }, (_, i) => ({ id: `absentee-${i}` })),
  };
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    時間: { type: 'date', date: { start: '2026-05-09', end: null, time_zone: null } },
    請假人: absenteesRelation(0),
    零打: { type: 'multi_select', multi_select: [] },
    類型: { type: 'select', select: { id: 'x', name: '正常', color: 'default' } },
    ...overrides,
  };
}

describe('calendar-repository', () => {
  beforeEach(() => {
    notionPostMock.mockReset();
    notionPatchMock.mockReset();
  });

  describe('findByDate', () => {
    it('reads the 請假人 page ids in the order Notion returns them', async () => {
      notionPostMock.mockResolvedValue({ results: [makePage(baseProps({ 請假人: absenteesRelation(24) }))] });

      const event = await findByDate('2026-05-09');

      expect(event?.absentees).toEqual(Array.from({ length: 24 }, (_, i) => `absentee-${i}`));
    });

    // 請假是整包覆寫：拿被截斷的清單寫回去會洗掉後面的人
    it('throws instead of returning a 請假人 list that Notion may have truncated', async () => {
      notionPostMock.mockResolvedValue({ results: [makePage(baseProps({ 請假人: absenteesRelation(25) }))] });

      await expect(findByDate('2026-05-09')).rejects.toThrow('可能被 Notion 截斷');
    });

    it('returns null when no results', async () => {
      notionPostMock.mockResolvedValue({ results: [] });

      const event = await findByDate('2026-01-01');

      expect(event).toBeNull();
    });

    it('reads 場地數 as the week-specific court count', async () => {
      notionPostMock.mockResolvedValue({
        results: [makePage(baseProps({ 場地數: { type: 'number', number: 1 } }))],
      });

      const event = await findByDate('2026-05-09');

      expect(event?.courts).toBe(1);
    });

    it('returns courts=null when 場地數 is empty or the property is missing', async () => {
      notionPostMock.mockResolvedValueOnce({
        results: [makePage(baseProps({ 場地數: { type: 'number', number: null } }))],
      });
      notionPostMock.mockResolvedValueOnce({ results: [makePage(baseProps())] });

      expect((await findByDate('2026-05-09'))?.courts).toBeNull();
      expect((await findByDate('2026-05-09'))?.courts).toBeNull();
    });

    it.each([0, -1, 1.5])('treats non-positive-integer 場地數 (%s) as unset', async (value) => {
      notionPostMock.mockResolvedValue({
        results: [makePage(baseProps({ 場地數: { type: 'number', number: value } }))],
      });

      expect((await findByDate('2026-05-09'))?.courts).toBeNull();
    });
  });

  describe('updateAbsentees', () => {
    it('patches the relation property with the full given list (pass-through)', async () => {
      notionPatchMock.mockResolvedValue(undefined);

      await updateAbsentees('calendar-page-1', ['p1', 'p2', 'p3']);

      expect(notionPatchMock).toHaveBeenCalledWith('/pages/calendar-page-1', {
        properties: { 請假人: { relation: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] } },
      });
    });
  });
});
