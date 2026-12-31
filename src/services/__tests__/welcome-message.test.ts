import { describe, expect, it, vi } from 'vitest';
import { seedAnnouncements, useTestDatabase } from '../../test-utils/database.js';
import { findAdmin } from '../db/member-repository.js';
import { buildJoinWelcome, buildMemberJoinedWelcome } from '../welcome-message.js';

vi.mock('../db/member-repository.js');

useTestDatabase();

describe('welcome messages', () => {
  it('fills the WELCOME_MESSAGE announcement with mentions', async () => {
    vi.mocked(findAdmin).mockResolvedValue({ lineUserId: 'admin-user' } as never);
    await seedAnnouncements({ WELCOME_MESSAGE: '歡迎 {NEW_FRIEND}\n- 找 {MANAGER}' });

    const message = await buildMemberJoinedWelcome('new-user', '小明');

    expect(message).toMatchObject({
      type: 'textV2',
      text: '歡迎 {NEW_FRIEND}\n• 找 {MANAGER}',
      substitution: { MANAGER: { mentionee: { userId: 'admin-user' } } },
    });
  });

  it('falls back to the built-in greeting when there is no announcement', async () => {
    vi.mocked(findAdmin).mockResolvedValue({ lineUserId: 'admin-user' } as never);

    expect(await buildJoinWelcome()).toMatchObject({ type: 'text', text: expect.stringContaining('我是 Dobby') });
  });
});
