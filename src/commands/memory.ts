import { env } from '../config/env.js';
import { addMemory, forgetMemory, listMemories, MAX_MEMORIES, MAX_MEMORY_CHARS } from '../services/ai/memory.js';
import type { Memory } from '../services/ai/state-store.js';
import { replyMessage } from '../services/line/reply-service.js';
import { CommandType, type ParsedCommand } from '../types/commands.js';

const DAY = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });
const SOURCE_LABEL: Record<Memory['source'], string> = { ai: 'AI', admin: '管理員' };

const memoryLine = (m: Memory) => `#${m.id}　${DAY.format(m.at)}　${SOURCE_LABEL[m.source]}　${m.text}`;

/**
 * Admin-only and direct-message-only. A direct message has no group, so these act on the one
 * group in AI_GROUP_IDS. With AI off they do nothing, as an unknown command would.
 */
export async function handleMemory(
  replyToken: string,
  command: ParsedCommand,
  isAdmin: boolean,
  sourceType: string,
): Promise<void> {
  if (!env.AI_ENABLED) return;
  const reply = (text: string) => replyMessage(replyToken, [{ type: 'text', text }]);

  if (!isAdmin) return reply('此指令僅限管理員使用');
  if (sourceType !== 'user') return reply('記憶指令請私訊 Dobby 使用');
  if (env.AI_GROUP_IDS.length !== 1) return reply('記憶指令只支援一個 AI 群組，請檢查 AI_GROUP_IDS');
  const groupId = env.AI_GROUP_IDS[0]!;
  const arg = command.memoryArg?.trim() ?? '';

  switch (command.type) {
    case CommandType.MEMORY_LIST: {
      const items = listMemories(groupId);
      const full = items.length >= MAX_MEMORIES ? ' 已滿' : '';
      const header = `群組記憶（${items.length}／${MAX_MEMORIES}${full}）`;
      return reply(items.length ? `${header}\n${items.map(memoryLine).join('\n')}` : `${header}\n目前沒有記憶`);
    }
    case CommandType.MEMORY_FORGET: {
      if (!/^#?\d+$/.test(arg)) return reply('請給記憶編號，例如 @Dobby 忘記 3');
      const id = Number(arg.replace('#', ''));
      const removed = forgetMemory(groupId, id);
      return reply(removed ? `已忘記 #${removed.id}：${removed.text}` : `找不到 #${id} 這條記憶`);
    }
    case CommandType.MEMORY_ADD: {
      const result = addMemory(groupId, arg, 'admin', Date.now());
      if (result.ok) return reply(`已記住 #${result.memory.id}：${result.memory.text}`);
      if (result.reason === 'empty') return reply('請給要記住的內容，例如 @Dobby 記住 尾牙去吃熱炒');
      if (result.reason === 'too-long') return reply(`記憶最多 ${MAX_MEMORY_CHARS} 字，這段有 ${[...arg].length} 字`);
      return reply(`記憶已滿（${MAX_MEMORIES}／${MAX_MEMORIES}），先用 @Dobby 忘記 <編號> 刪掉一些`);
    }
    default:
      return;
  }
}
