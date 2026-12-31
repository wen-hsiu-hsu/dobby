import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../config/env.js';
import { addMemory, listMemories, MAX_MEMORIES, resetMemories } from '../../services/ai/memory.js';
import { callAi } from '../../services/ai/workers-ai-client.js';
import { createTestBot, replyText } from '../../test-utils/index.js';
import { ALICE, BOB, seedMembers, useTestDatabase } from '../../test-utils/database.js';
import { query } from '../../services/db/pool.js';

vi.mock('../../services/notion/notion-fetch.js');
vi.mock('../../config/line.js');
vi.mock('../../services/mutex.js');
vi.mock('../../services/ai/workers-ai-client.js');

useTestDatabase();
beforeEach(() => seedMembers(ALICE, BOB));

const GROUP = 'group-ai';
const dm = { userId: 'user-alice' };
const NOW = Date.parse('2026-12-28T10:00:00+08:00');

const setAlice = (isAdmin: boolean) =>
  query('UPDATE members SET line_display_name = $1, is_admin = $2 WHERE line_user_id = $3', ['阿明', isAdmin, 'user-alice']);
beforeEach(() => setAlice(true));

const admin = () => createTestBot();
const say = async (text: string, user: { userId: string; groupId?: string } = dm) =>
  (await admin().run(text, user)).map(replyText);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  resetMemories();
  env.AI_ENABLED = true;
  env.AI_GROUP_IDS = [GROUP];
});

afterEach(() => {
  env.AI_ENABLED = false;
  env.AI_GROUP_IDS = [];
  vi.useRealTimers();
});

describe('@Dobby 記憶', () => {
  it('lists every memory with its number, day, source and the count', async () => {
    addMemory(GROUP, '阿凱要買新拍', 'ai', Date.parse('2026-12-20T09:00:00+08:00'));
    addMemory(GROUP, '尾牙去吃熱炒', 'admin', NOW);

    expect(await say('@Dobby 記憶')).toEqual([
      '群組記憶（2／40）\n#1　12/20　AI　阿凱要買新拍\n#2　12/28　管理員　尾牙去吃熱炒',
    ]);
    expect(callAi).not.toHaveBeenCalled();
  });

  it('says so when there are none, and when it is full', async () => {
    expect(await say('@Dobby 記憶')).toEqual(['群組記憶（0／40）\n目前沒有記憶']);

    for (let i = 0; i < MAX_MEMORIES; i++) addMemory(GROUP, `第 ${i} 條`, 'admin', NOW);
    expect((await say('@Dobby 記憶'))[0]).toMatch(/^群組記憶（40／40 已滿）/);
  });
});

describe('@Dobby 記住', () => {
  it('adds an admin memory and echoes its number', async () => {
    expect(await say('@Dobby 記住 尾牙去吃熱炒')).toEqual(['已記住 #1：尾牙去吃熱炒']);
    expect(listMemories(GROUP)).toEqual([{ id: 1, text: '尾牙去吃熱炒', at: NOW, source: 'admin' }]);
  });

  it('refuses over 50 characters, saying how long it was', async () => {
    expect(await say(`@Dobby 記住 ${'字'.repeat(51)}`)).toEqual(['記憶最多 50 字，這段有 51 字']);
    expect(listMemories(GROUP)).toEqual([]);
  });

  it('refuses when full', async () => {
    for (let i = 0; i < MAX_MEMORIES; i++) addMemory(GROUP, `第 ${i} 條`, 'admin', NOW);

    expect((await say('@Dobby 記住 再一條'))[0]).toMatch(/^記憶已滿（40／40）/);
  });

  it('asks for the content when there is none', async () => {
    expect((await say('@Dobby 記住'))[0]).toMatch(/^請給要記住的內容/);
  });
});

describe('@Dobby 忘記', () => {
  it('removes that memory and says what it was', async () => {
    addMemory(GROUP, '尾牙去吃熱炒', 'admin', NOW);

    expect(await say('@Dobby 忘記 1')).toEqual(['已忘記 #1：尾牙去吃熱炒']);
    expect(listMemories(GROUP)).toEqual([]);
  });

  it('says when the number does not exist, or is not a number', async () => {
    expect(await say('@Dobby 忘記 7')).toEqual(['找不到 #7 這條記憶']);
    expect((await say('@Dobby 忘記 帶拍'))[0]).toMatch(/^請給記憶編號/);
  });
});

describe('who and where', () => {
  it('refuses a non-admin', async () => {
    await setAlice(false);
    const replies = await createTestBot().run('@Dobby 記住 偷偷記', dm);

    expect(replies.map(replyText)).toEqual(['此指令僅限管理員使用']);
    expect(listMemories(GROUP)).toEqual([]);
  });

  it('asks an admin in a group to use a direct message', async () => {
    expect(await say('@Dobby 記住 群組裡記', { ...dm, groupId: GROUP })).toEqual(['記憶指令請私訊 Dobby 使用']);
    expect(listMemories(GROUP)).toEqual([]);
  });

  it('refuses when AI_GROUP_IDS is not exactly one group', async () => {
    env.AI_GROUP_IDS = [GROUP, 'group-2'];

    expect((await say('@Dobby 記憶'))[0]).toMatch(/只支援一個 AI 群組/);
  });

  it('does nothing with AI off, as an unknown command', async () => {
    env.AI_ENABLED = false;

    expect(await say('@Dobby 記住 尾牙')).toEqual([]);
    expect(listMemories(GROUP)).toEqual([]);
  });

  it('leaves "@Dobby 記住喔" to the AI in a group', async () => {
    vi.mocked(callAi).mockResolvedValue({ ok: false, kind: 'timeout', model: 'm', usedFallback: false, latencyMs: 1 });

    await say('@Dobby 記住喔', { ...dm, groupId: GROUP });

    expect(callAi).toHaveBeenCalledTimes(1);
  });
});
