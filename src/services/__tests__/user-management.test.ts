import { describe, it, expect, vi, beforeEach } from 'vitest';
import { trackUser, trackJoinedMember } from '../user-management.js';
import { query } from '../db/pool.js';
import { getProfile } from '../line/profile-service.js';
import { logger } from '../../utils/logger.js';
import { seedMembers, useTestDatabase } from '../../test-utils/database.js';

vi.mock('../line/profile-service.js');
vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

useTestDatabase();

const profile = (displayName: string) => ({ userId: 'user-1', displayName });

const members = () =>
  query(
    `SELECT line_user_id AS "lineUserId", name, line_display_name AS "lineDisplayName", is_admin AS "isAdmin",
       line_groups AS groups, line_rooms AS rooms, message_count AS messages FROM members ORDER BY id`,
  );

beforeEach(() => {
  vi.mocked(getProfile).mockReset();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.info).mockClear();
});

describe('first message from a new LINE account', () => {
  it('creates one member with the group display name as both roster name and LINE name', async () => {
    vi.mocked(getProfile).mockResolvedValue(profile('Alice'));

    await trackUser('user-1', { groupId: 'group-1' });

    expect(getProfile).toHaveBeenCalledWith('user-1', 'group-1');
    expect(await members()).toEqual([
      { lineUserId: 'user-1', name: 'Alice', lineDisplayName: 'Alice', isAdmin: false, groups: ['group-1'], rooms: [], messages: 1 },
    ]);
  });

  it('records the room and uses the friend profile when seen in a multi-person chat', async () => {
    vi.mocked(getProfile).mockResolvedValue(profile('Bob'));

    await trackUser('user-1', { multiChatId: 'room-1' });

    expect(getProfile).toHaveBeenCalledWith('user-1', undefined);
    expect(await members()).toMatchObject([{ name: 'Bob', groups: [], rooms: ['room-1'] }]);
  });

  it('leaves the roster name empty and stores the userId as LINE name when there is no profile', async () => {
    vi.mocked(getProfile).mockResolvedValue(null);

    await trackUser('user-1', { groupId: 'group-1' });

    expect(await members()).toMatchObject([{ name: null, lineDisplayName: 'user-1' }]);
  });
});

describe('joining the group', () => {
  it('creates the member without counting a message and without looking the profile up again', async () => {
    await trackJoinedMember('user-1', { groupId: 'group-1' }, 'Alice');

    expect(getProfile).not.toHaveBeenCalled();
    expect(await members()).toMatchObject([{ lineUserId: 'user-1', name: 'Alice', groups: ['group-1'], messages: 0 }]);
  });

  it('does not retry the lookup when the caller already found no profile', async () => {
    await trackJoinedMember('user-1', { groupId: 'group-1' }, null);

    expect(getProfile).not.toHaveBeenCalled();
    expect(await members()).toMatchObject([{ name: null, lineDisplayName: 'user-1' }]);
  });
});

describe('a display name someone on the roster already uses', () => {
  it('leaves the new roster name empty, leaves the other member alone and warns', async () => {
    await seedMembers({ name: 'Alice' });
    vi.mocked(getProfile).mockResolvedValue(profile('Alice'));

    await trackUser('user-1', { groupId: 'group-1' });

    expect(await members()).toMatchObject([
      { lineUserId: null, name: 'Alice', groups: [], messages: 0 },
      { lineUserId: 'user-1', name: null, lineDisplayName: 'Alice', groups: ['group-1'], messages: 1 },
    ]);
    const [created] = await query("SELECT id FROM members WHERE line_user_id = 'user-1'");
    expect(logger.warn).toHaveBeenCalledWith({ memberId: created!.id }, 'Roster name already taken, left empty');
  });

  it('gives the name to only one of two same-named accounts arriving at once', async () => {
    vi.mocked(getProfile).mockImplementation(async (userId) => ({ userId, displayName: 'Alice' }));

    await Promise.all([trackUser('user-1', { groupId: 'group-1' }), trackUser('user-2', { groupId: 'group-1' })]);

    const rows = await members();
    expect(rows.map((r) => r.lineUserId).sort()).toEqual(['user-1', 'user-2']);
    expect(rows.map((r) => r.name).sort()).toEqual(['Alice', null]);
    expect(rows.map((r) => r.lineDisplayName)).toEqual(['Alice', 'Alice']);
  });
});

describe('concurrent events for one account', () => {
  it('two first messages create one member that counted both', async () => {
    vi.mocked(getProfile).mockResolvedValue(profile('Alice'));

    await Promise.all([trackUser('user-1', { groupId: 'group-1' }), trackUser('user-1', { groupId: 'group-2' })]);

    const rows = await members();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Alice', messages: 2 });
    expect((rows[0]!.groups as string[]).sort()).toEqual(['group-1', 'group-2']);
  });

  it('a join followed at once by the first message creates one member with one message', async () => {
    vi.mocked(getProfile).mockResolvedValue(profile('Alice'));

    await Promise.all([
      trackJoinedMember('user-1', { groupId: 'group-1' }, 'Alice'),
      trackUser('user-1', { groupId: 'group-1' }),
    ]);

    expect(await members()).toMatchObject([{ name: 'Alice', groups: ['group-1'], messages: 1 }]);
    expect(await members()).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('a known account', () => {
  it('merges a new group and counts the message without touching names or admin', async () => {
    await seedMembers({ lineUserId: 'user-1', name: '王小明', lineDisplayName: 'Ming', isAdmin: true, lineGroups: ['group-1'] });

    await trackUser('user-1', { groupId: 'group-2' });
    await trackUser('user-1', { groupId: 'group-2' });

    expect(getProfile).not.toHaveBeenCalled();
    expect(await members()).toEqual([
      { lineUserId: 'user-1', name: '王小明', lineDisplayName: 'Ming', isAdmin: true, groups: ['group-1', 'group-2'], rooms: [], messages: 2 },
    ]);
  });
});

describe('when the database write fails', () => {
  // 群組 ID 帶 NUL 字元，Postgres 會拒收
  const broken = { groupId: 'group-\u0000' };

  it('trackUser only warns, so the message is still handled', async () => {
    await expect(trackUser('user-1', broken)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), 'User tracking failed (non-blocking)');
  });

  it('trackJoinedMember passes the error to its caller', async () => {
    await expect(trackJoinedMember('user-1', broken, 'Alice')).rejects.toThrow();
  });
});
