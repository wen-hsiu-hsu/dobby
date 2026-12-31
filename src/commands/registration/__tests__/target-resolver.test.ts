import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveTarget } from '../target-resolver.js';
import * as peopleRepo from '../../../services/notion/people-repository.js';
import { seedMembers, useTestDatabase } from '../../../test-utils/database.js';

vi.mock('../../../services/notion/people-repository.js');

useTestDatabase();

/** Notion 人員清單：季租名單和請假人用的 page ID。 */
const ROSTER: Record<string, string> = { Alice: 'person-1', Bob: 'person-2' };

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(peopleRepo.findByName).mockImplementation(async (name) =>
    ROSTER[name] ? { pageId: ROSTER[name], name, hasPaid: true } : null,
  );
  await seedMembers(
    { lineUserId: 'u-alice', name: 'Alice', lineDisplayName: 'alice-line' },
    { lineUserId: 'u-newbie', lineDisplayName: 'Bob' },
    { name: 'Bob' },
  );
});

describe('resolveTarget (self)', () => {
  it('uses the roster name and its People page', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-alice')).toEqual({ personPageId: 'person-1', displayName: 'Alice', resolvedVia: 'self' });
  });

  it('uses the LINE name, and never a same-named person on the roster, when the account has no roster name', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-newbie')).toEqual({ personPageId: '', displayName: 'Bob', resolvedVia: 'self' });
  });

  it('is null for an account that has no member row', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-stranger')).toBeNull();
  });
});

describe('resolveTarget (someone else)', () => {
  it('reports resolvedVia "mention" when the mentioned account has a member row', async () => {
    const result = await resolveTarget({ isSelf: false, targetUserId: 'u-alice', targetName: 'whatever' }, 'u-newbie');

    expect(result).toEqual({ personPageId: 'person-1', displayName: 'Alice', resolvedVia: 'mention' });
  });

  it('reports resolvedVia "mention-name-fallback" when the mentioned account has no row and the roster name matches', async () => {
    const result = await resolveTarget({ isSelf: false, targetUserId: 'u-stranger', targetName: 'Bob' }, 'u-alice');

    expect(result).toEqual({ personPageId: 'person-2', displayName: 'Bob', resolvedVia: 'mention-name-fallback' });
  });

  it('reports resolvedVia "name" for a mention without a userId (LINE PC version)', async () => {
    const result = await resolveTarget({ isSelf: false, targetName: 'Bob' }, 'u-alice');

    expect(result).toEqual({ personPageId: 'person-2', displayName: 'Bob', resolvedVia: 'name' });
  });

  it('resolves a roster person who is missing from the People list as a non-member', async () => {
    await seedMembers({ name: 'Carol' });

    const result = await resolveTarget({ isSelf: false, targetName: 'Carol' }, 'u-alice');

    expect(result).toEqual({ personPageId: '', displayName: 'Carol', resolvedVia: 'name' });
  });

  it('does not take a People page whose name differs only in case', async () => {
    await seedMembers({ lineUserId: 'u-lower', name: 'alice' });
    vi.mocked(peopleRepo.findByName).mockResolvedValue({ pageId: 'person-1', name: 'Alice', hasPaid: true });

    expect(await resolveTarget({ isSelf: true }, 'u-lower')).toEqual({ personPageId: '', displayName: 'alice', resolvedVia: 'self' });
  });

  it('is null for a name that is not on the roster, even if a LINE account uses it as display name', async () => {
    expect(await resolveTarget({ isSelf: false, targetName: 'alice-line' }, 'u-alice')).toBeNull();
  });
});
