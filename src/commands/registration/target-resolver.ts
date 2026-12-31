import * as memberRepo from '../../services/db/member-repository.js';
import * as peopleRepo from '../../services/notion/people-repository.js';
import type { RegistrationTarget } from '../../types/commands.js';
import type { Member } from '../../types/models.js';

export interface ResolvedTarget {
  /**
   * 人員清單的 page ID。季租名單（`報名人`）和行事曆 `請假人` 還在 Notion，比對和寫入都用它。
   * 沒有名冊名、或人員清單沒有這個名字時是 ''（視同非季租成員）。
   */
  personPageId: string;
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

// 名冊名是 Postgres 跟 Notion 人員清單唯一的對應（匯入時 `name` 就是人員清單的 `Name`）。
// 季租名單和請假改讀 Postgres 之後，這次查詢和 personPageId 一起拿掉（ADR 0027）。
async function toTarget(member: Member, resolvedVia: ResolvedTarget['resolvedVia']): Promise<ResolvedTarget> {
  const person = member.name ? await peopleRepo.findByName(member.name) : null;
  return {
    // 名字要完全一樣才算：Notion 的 title 比對分不分大小寫沒有確認過，`name` 的唯一鍵分大小寫
    personPageId: person && person.name === member.name ? person.pageId : '',
    displayName: member.name ?? member.lineDisplayName ?? '',
    resolvedVia,
  };
}
