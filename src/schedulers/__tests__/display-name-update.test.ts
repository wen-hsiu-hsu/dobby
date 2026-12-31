import { describe, it, expect, vi, beforeEach } from 'vitest';
import { updateDisplayNames } from '../display-name-update.js';
import { query } from '../../services/db/pool.js';
import { getProfile } from '../../services/line/profile-service.js';
import { logger } from '../../utils/logger.js';
import { seedMembers, useTestDatabase } from '../../test-utils/database.js';

vi.mock('../../services/line/profile-service.js');
vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

const getProfileMock = vi.mocked(getProfile);

const names = () => query('SELECT name, line_display_name AS "lineName" FROM members ORDER BY id');

const account = (lineUserId: string, lineDisplayName: string, lineGroups = ['group-1'], name?: string) =>
  seedMembers({ lineUserId, lineDisplayName, lineGroups, ...(name && { name }) });

describe('updateDisplayNames', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('updates the LINE name from the group member profile and leaves the roster name alone', async () => {
    await account('user-alice', 'OldAlice', ['group-1'], '王小明');
    getProfileMock.mockResolvedValue({ userId: 'user-alice', displayName: 'Alice' });

    await updateDisplayNames();

    expect(getProfileMock).toHaveBeenCalledWith('user-alice', 'group-1');
    expect(await names()).toEqual([{ name: '王小明', lineName: 'Alice' }]);
  });

  it('does not look up roster members who have no LINE account', async () => {
    await seedMembers({ name: 'Bob' });

    await updateDisplayNames();

    expect(getProfileMock).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { updated: 0, unchanged: 0, skipped: 0, failed: 0, total: 0 },
      'Display name update complete',
    );
  });

  it('falls back to the next group when the user has left an earlier one', async () => {
    await account('user-carol', 'OldCarol', ['group-left', 'group-current']);
    getProfileMock.mockImplementation(async (userId, groupId) =>
      groupId === 'group-left' ? null : { userId, displayName: 'Carol' },
    );

    await updateDisplayNames();

    expect(getProfileMock).toHaveBeenNthCalledWith(1, 'user-carol', 'group-left');
    expect(getProfileMock).toHaveBeenNthCalledWith(2, 'user-carol', 'group-current');
    expect(await names()).toEqual([{ name: null, lineName: 'Carol' }]);
  });

  it('keeps the old name when no known group resolves a profile', async () => {
    await account('user-dave', 'Dave', ['group-a', 'group-b']);
    getProfileMock.mockResolvedValue(null);

    await expect(updateDisplayNames()).resolves.toBeUndefined();

    expect(await names()).toEqual([{ name: null, lineName: 'Dave' }]);
  });

  it('counts every account in exactly one bucket, and one failure does not stop the rest', async () => {
    await account('user-broken', 'Z');
    await account('user-changed', 'Old');
    await account('user-same', 'Same');
    await account('user-nogroup', 'X', []);
    await account('user-unresolved', 'Y');
    getProfileMock.mockImplementation(async (userId) => {
      if (userId === 'user-changed') return { userId, displayName: 'New' };
      if (userId === 'user-same') return { userId, displayName: 'Same' };
      if (userId === 'user-broken') throw new Error('boom');
      return null;
    });

    await updateDisplayNames();

    expect((await names()).map((r) => r.lineName)).toEqual(['Z', 'New', 'Same', 'X', 'Y']);
    expect(logger.info).toHaveBeenCalledWith(
      { updated: 1, unchanged: 1, skipped: 2, failed: 1, total: 5 },
      'Display name update complete',
    );
  });
});
