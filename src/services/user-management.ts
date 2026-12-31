import { logger } from '../utils/logger.js';
import * as memberRepo from './db/member-repository.js';
import { getProfile } from './line/profile-service.js';

type TrackContext = { groupId?: string; multiChatId?: string };

/** Never rejects, so callers can fire-and-forget or await it. */
export function trackUser(userId: string, context: TrackContext): Promise<void> {
  return record(userId, context, true).catch((err) =>
    logger.warn({ err, userId }, 'User tracking failed (non-blocking)')
  );
}

/** Joining isn't a message, so message_count is left alone. */
export async function trackJoinedMember(
  userId: string,
  context: TrackContext,
  displayName: string | null
): Promise<void> {
  await record(userId, context, false, displayName);
}

/** `displayName`: undefined = not looked up yet; null = looked up but unavailable (don't retry). */
async function record(
  userId: string,
  context: TrackContext,
  isMessage: boolean,
  displayName?: string | null
): Promise<void> {
  const sighting = { groupId: context.groupId, roomId: context.multiChatId, isMessage };
  if (await memberRepo.recordSighting(userId, sighting)) return;

  // Without a groupId this is the friend-profile lookup, same as member-joined-handler.
  const name = displayName !== undefined ? displayName : ((await getProfile(userId, context.groupId))?.displayName ?? null);
  const created = await memberRepo.createFromLine(userId, name, sighting);
  if (!created) {
    // A concurrent event (join + first message) created the row first; this one still counts.
    await memberRepo.recordSighting(userId, sighting);
    return;
  }
  if (created.rosterName === 'taken') {
    logger.warn({ memberId: created.id }, 'Roster name already taken, left empty');
  }
  logger.info({ memberId: created.id, rosterName: created.rosterName }, 'New member created');
  // userId 是身分識別資訊，只放 debug（ADR 0005）。
  logger.debug({ userId, memberId: created.id }, 'New member created detail');
}
