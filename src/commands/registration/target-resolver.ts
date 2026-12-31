import * as memberRepo from '../../services/db/member-repository.js';
import type { RegistrationTarget } from '../../types/commands.js';
import type { Member } from '../../types/models.js';

export interface ResolvedTarget {
  memberId: number;
  /** 名冊名；null 表示這個帳號還沒連名冊。請假寫 Notion 時用它找人員清單。 */
  rosterName: string | null;
  displayName: string;
  /**
   * How the target was found, for the outcome log: the actor themself, a mention's member
   * row, a mention whose userId has no row so its text was looked up by roster name
   * instead, or a typed/PC-version `@Name` looked up by roster name.
   */
  resolvedVia: 'self' | 'mention' | 'mention-name-fallback' | 'name';
}

export async function resolveTarget(
  target: RegistrationTarget,
  actorUserId: string
): Promise<ResolvedTarget | null> {
  if (target.isSelf) {
    // Must be a known member; a roster name is optional (non-season members can still register as guests)
    const member = await memberRepo.findByLineUserId(actorUserId);
    return member ? toTarget(member, 'self') : null;
  }

  if (target.targetUserId) {
    const member = await memberRepo.findByLineUserId(target.targetUserId);
    if (member) return toTarget(member, 'mention');
    // Fall through to name lookup if the mentioned user has no member row
  }

  if (target.targetName) {
    const member = await memberRepo.findByName(target.targetName);
    if (member) return toTarget(member, target.targetUserId ? 'mention-name-fallback' : 'name');
  }

  return null;
}

function toTarget(member: Member, resolvedVia: ResolvedTarget['resolvedVia']): ResolvedTarget {
  return {
    memberId: member.id,
    rosterName: member.name,
    displayName: member.name ?? member.lineDisplayName ?? '',
    resolvedVia,
  };
}
