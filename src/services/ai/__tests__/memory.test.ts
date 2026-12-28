import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../utils/logger.js';
import { addToWindow, resetWindows } from '../conversation-window.js';
import { addMemory, forgetMemory, listMemories, MAX_MEMORIES, resetMemories, summarizeGroup } from '../memory.js';
import { callAi, type AiResult } from '../workers-ai-client.js';

vi.mock('../workers-ai-client.js');
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const G = 'group-secret';
const NOW = Date.parse('2026-12-28T08:10:00+08:00');
const meta = { model: 'gemma', usedFallback: false, latencyMs: 900 };
const answer = (text: string): AiResult => ({ ...meta, ok: true, text, promptTokens: 3000, completionTokens: 60, neurons: 29 });

function chat(messageId: string, at: number, text = '下週要不要去唱歌', isDobby = false) {
  addToWindow(G, { messageId, at, name: isDobby ? 'Dobby' : '阿凱', text, isDobby });
}

function fill(count: number) {
  for (let i = 0; i < count; i++) addMemory(G, `記憶 ${i}`, 'admin', NOW);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  resetWindows();
  resetMemories();
});

describe('admin edits', () => {
  it('numbers memories and never reuses a number', () => {
    addMemory(G, '一', 'admin', NOW);
    addMemory(G, '二', 'admin', NOW);
    forgetMemory(G, 2);

    expect(addMemory(G, '三', 'admin', NOW)).toMatchObject({ ok: true, memory: { id: 3 } });
    expect(listMemories(G).map((m) => m.id)).toEqual([1, 3]);
  });

  it('refuses empty, over 50 characters, and a 41st memory', () => {
    expect(addMemory(G, '  ', 'admin', NOW)).toEqual({ ok: false, reason: 'empty' });
    expect(addMemory(G, '字'.repeat(51), 'admin', NOW)).toEqual({ ok: false, reason: 'too-long' });
    expect(addMemory(G, '字'.repeat(50), 'admin', NOW).ok).toBe(true);
    fill(MAX_MEMORIES - 1);
    expect(addMemory(G, '再一條', 'admin', NOW)).toEqual({ ok: false, reason: 'full' });
  });

  it("scrubs a phone number from an admin's memory too", () => {
    expect(addMemory(G, '阿明電話 0912-345-678', 'admin', NOW)).toMatchObject({ ok: true, memory: { text: '阿明電話 [電話]' } });
  });

  it('forgets nothing for a number it does not have', () => {
    addMemory(G, '一', 'admin', NOW);

    expect(forgetMemory(G, 9)).toBeUndefined();
    expect(listMemories(G)).toHaveLength(1);
  });
});

describe('summarizeGroup', () => {
  it('adds the new lines as AI memories, skipping one it already has', async () => {
    addMemory(G, '尾牙去吃熱炒', 'admin', NOW - 1000);
    chat('m1', NOW - 60_000);
    vi.mocked(callAi).mockResolvedValue(answer('- 尾牙去吃熱炒\n- 大家想下週去唱歌'));

    expect(await summarizeGroup(G, NOW)).toBe('added');

    expect(listMemories(G).map((m) => [m.text, m.source])).toEqual([
      ['尾牙去吃熱炒', 'admin'],
      ['大家想下週去唱歌', 'ai'],
    ]);
  });

  it('gives the AI more time than a summon gets', async () => {
    chat('m1', NOW - 60_000);
    vi.mocked(callAi).mockResolvedValue(answer('（無）'));

    await summarizeGroup(G, NOW);

    const [, deadlineAt, options] = vi.mocked(callAi).mock.calls[0]!;
    expect(options).toMatchObject({ timeoutMs: 30_000, maxTokens: 600, temperature: 0.3 });
    expect(deadlineAt).toBe(NOW + 70_000);
  });

  it('sends only the chat since the last run', async () => {
    chat('m1', NOW - 2 * 60_000, '第一天');
    vi.mocked(callAi).mockResolvedValue(answer('（無）'));
    await summarizeGroup(G, NOW);
    chat('m2', NOW - 60_000, '第二天');

    await summarizeGroup(G, NOW);

    const lastPrompt = vi.mocked(callAi).mock.calls[1]![0][1]!.content;
    expect(lastPrompt).toContain('第二天');
    expect(lastPrompt).not.toContain('第一天');
  });

  it('does not call the AI when nobody but Dobby spoke since the last run', async () => {
    chat('m1', NOW - 60_000, 'Dobby 醒著。', true);

    expect(await summarizeGroup(G, NOW)).toBe('nothing-new');
    expect(callAi).not.toHaveBeenCalled();
  });

  it('does not call the AI when the group is full, and warns', async () => {
    fill(MAX_MEMORIES);
    chat('m1', NOW - 60_000);

    expect(await summarizeGroup(G, NOW)).toBe('full');
    expect(callAi).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ outcome: 'full' }, 'AI memory summary');
  });

  it('stops adding at 40 and warns', async () => {
    fill(MAX_MEMORIES - 1);
    chat('m1', NOW - 60_000);
    vi.mocked(callAi).mockResolvedValue(answer('- 甲\n- 乙'));

    expect(await summarizeGroup(G, NOW)).toBe('full');
    expect(listMemories(G).at(-1)!.text).toBe('甲');
    expect(listMemories(G)).toHaveLength(MAX_MEMORIES);
  });

  it('reads the same chat again next time when the AI fails', async () => {
    chat('m1', NOW - 60_000, '還沒整理');
    vi.mocked(callAi).mockResolvedValueOnce({ ...meta, ok: false, kind: 'timeout' });
    vi.mocked(callAi).mockResolvedValueOnce(answer('（無）'));

    expect(await summarizeGroup(G, NOW)).toBe('ai-error');
    await summarizeGroup(G, NOW);

    expect(vi.mocked(callAi).mock.calls[1]![0][1]!.content).toContain('還沒整理');
  });

  it('scrubs a phone number the model wrote', async () => {
    chat('m1', NOW - 60_000);
    vi.mocked(callAi).mockResolvedValue(answer('- 阿凱的電話是 0912-345-678'));

    await summarizeGroup(G, NOW);

    expect(listMemories(G)[0]!.text).toBe('阿凱的電話是 [電話]');
  });

  it('logs counts, never the memories, the chat or the group', async () => {
    chat('m1', NOW - 60_000, '祕密聊天');
    vi.mocked(callAi).mockResolvedValue(answer('- 祕密記憶'));

    await summarizeGroup(G, NOW);

    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).toContain('"added":1');
    expect(logged).not.toMatch(/祕密|group-secret/);
  });
});
