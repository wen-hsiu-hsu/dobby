import type { messagingApi } from '@line/bot-sdk';
import * as announcementRepo from '../services/db/announcement-repository.js';
import { findAdmin } from '../services/db/member-repository.js';
import { blocksToText } from '../services/markdown.js';
import { replyMessage } from '../services/line/reply-service.js';
import { logger } from '../utils/logger.js';

export async function handleIntroduce(
  replyToken: string,
  actorUserId: string,
): Promise<void> {
  try {
    const [blocks, admin] = await Promise.all([
      announcementRepo.findByKey('INTRODUCE'),
      findAdmin(),
    ]);

    if (!blocks) {
      await replyMessage(replyToken, [{ type: 'text', text: '找不到自我介紹內容' }]);
      return;
    }

    const text = blocksToText(blocks);
    if (!text) {
      await replyMessage(replyToken, [{ type: 'text', text: '自我介紹內容為空' }]);
      return;
    }

    const substitution: Record<string, messagingApi.SubstitutionObject> = {
      USER: { type: 'mention', mentionee: { type: 'user', userId: actorUserId } },
    };
    if (admin) {
      substitution['MANAGER'] = {
        type: 'mention',
        mentionee: { type: 'user', userId: admin.lineUserId },
      };
    }

    const message: messagingApi.TextMessageV2 = { type: 'textV2', text, substitution };
    await replyMessage(replyToken, [message]);
  } catch (err) {
    logger.error({ err }, 'Introduce handler error');
    await replyMessage(replyToken, [{ type: 'text', text: '系統錯誤，請稍後再試' }]);
  }
}
