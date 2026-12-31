import type { messagingApi } from '@line/bot-sdk';
import * as announcementRepo from './db/announcement-repository.js';
import { findAdmin } from './db/member-repository.js';
import { blocksToText } from './markdown.js';
import { logger } from '../utils/logger.js';

function buildTextV2(
  text: string,
  substitution: Record<string, messagingApi.SubstitutionObject>,
): messagingApi.TextMessageV2 {
  return { type: 'textV2', text, substitution };
}

function mentionUser(userId: string): messagingApi.MentionSubstitutionObject {
  return { type: 'mention', mentionee: { type: 'user', userId } };
}

const FALLBACK_JOIN_TEXT = `大家好！我是 Dobby 🧤\n有任何問題歡迎輸入 @Dobby 指令 查看指令列表！`;
const FALLBACK_MEMBER_TEXT = (displayName: string) =>
  `歡迎 ${displayName} 加入！\n輸入 @Dobby 指令 查看我能做什麼！`;

/**
 * Build welcome message when the bot joins a group.
 * Uses the WELCOME_MESSAGE announcement if available,
 * replacing {MANAGER} with a mention of the admin user.
 */
export async function buildJoinWelcome(): Promise<messagingApi.Message> {
  try {
    const [blocks, admin] = await Promise.all([
      announcementRepo.findByKey('WELCOME_MESSAGE'),
      findAdmin(),
    ]);

    if (!blocks || !admin) {
      return { type: 'text', text: FALLBACK_JOIN_TEXT };
    }

    const text = blocksToText(blocks);
    if (!text) return { type: 'text', text: FALLBACK_JOIN_TEXT };

    return buildTextV2(text, {
      MANAGER: mentionUser(admin.lineUserId),
    });
  } catch (err) {
    logger.error({ err }, 'buildJoinWelcome error, using fallback');
    return { type: 'text', text: FALLBACK_JOIN_TEXT };
  }
}

/**
 * Build welcome message when a new member joins the group.
 * Uses the WELCOME_MESSAGE announcement if available,
 * replacing {NEW_FRIEND} and {MANAGER} with mentions.
 */
export async function buildMemberJoinedWelcome(
  newMemberUserId: string,
  displayName: string,
): Promise<messagingApi.Message> {
  try {
    const [blocks, admin] = await Promise.all([
      announcementRepo.findByKey('WELCOME_MESSAGE'),
      findAdmin(),
    ]);

    if (!blocks || !admin) {
      return { type: 'text', text: FALLBACK_MEMBER_TEXT(displayName) };
    }

    const text = blocksToText(blocks);
    if (!text) return { type: 'text', text: FALLBACK_MEMBER_TEXT(displayName) };

    return buildTextV2(text, {
      NEW_FRIEND: mentionUser(newMemberUserId),
      MANAGER: mentionUser(admin.lineUserId),
    });
  } catch (err) {
    logger.error({ err, newMemberUserId }, 'buildMemberJoinedWelcome error, using fallback');
    return { type: 'text', text: FALLBACK_MEMBER_TEXT(displayName) };
  }
}
