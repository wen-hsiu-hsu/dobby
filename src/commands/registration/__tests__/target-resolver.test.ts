import { describe, it, expect, beforeEach } from 'vitest';
import { resolveTarget } from '../target-resolver.js';
import { seedMembers, useTestDatabase } from '../../../test-utils/database.js';

useTestDatabase();

// 清表時序號歸零，三個人的 id 依序是 1、2、3
beforeEach(async () => {
  await seedMembers(
    { lineUserId: 'u-alice', name: 'Alice', lineDisplayName: 'alice-line' },
    { lineUserId: 'u-newbie', lineDisplayName: 'Bob' },
    { name: 'Bob' },
  );
});

const alice = { memberId: 1, rosterName: 'Alice', displayName: 'Alice' };
const bob = { memberId: 3, rosterName: 'Bob', displayName: 'Bob' };

describe('resolveTarget (self)', () => {
  it('uses the roster name', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-alice')).toEqual({ ...alice, resolvedVia: 'self' });
  });

  it('uses the LINE name, and never a same-named person on the roster, when the account has no roster name', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-newbie')).toEqual({ memberId: 2, rosterName: null, displayName: 'Bob', resolvedVia: 'self' });
  });

  it('is null for an account that has no member row', async () => {
    expect(await resolveTarget({ isSelf: true }, 'u-stranger')).toBeNull();
  });
});

describe('resolveTarget (someone else)', () => {
  it('reports resolvedVia "mention" when the mentioned account has a member row', async () => {
    const result = await resolveTarget({ isSelf: false, targetUserId: 'u-alice', targetName: 'whatever' }, 'u-newbie');

    expect(result).toEqual({ ...alice, resolvedVia: 'mention' });
  });

  it('reports resolvedVia "mention-name-fallback" when the mentioned account has no row and the roster name matches', async () => {
    const result = await resolveTarget({ isSelf: false, targetUserId: 'u-stranger', targetName: 'Bob' }, 'u-alice');

    expect(result).toEqual({ ...bob, resolvedVia: 'mention-name-fallback' });
  });

  it('reports resolvedVia "name" for a mention without a userId (LINE PC version)', async () => {
    const result = await resolveTarget({ isSelf: false, targetName: 'Bob' }, 'u-alice');

    expect(result).toEqual({ ...bob, resolvedVia: 'name' });
  });

  it('is null for a name that is not on the roster, even if a LINE account uses it as display name', async () => {
    expect(await resolveTarget({ isSelf: false, targetName: 'alice-line' }, 'u-alice')).toBeNull();
  });
});
