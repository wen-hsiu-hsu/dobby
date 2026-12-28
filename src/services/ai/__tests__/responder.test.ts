import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../../config/env.js';
import { logger } from '../../../utils/logger.js';
import { replyMessageWithIds } from '../../line/reply-service.js';
import { resetContext, setGroupStatus } from '../context.js';
import { addToWindow, getWindow, resetWindows } from '../conversation-window.js';
import { markQuotaExhausted, recentAiReplyIds, resetLimits } from '../limits.js';
import { addMemory, resetMemories } from '../memory.js';
import { maybeInterject, respondToSummon, type Summon } from '../responder.js';
import { callAi, type AiResult } from '../workers-ai-client.js';

vi.mock('../workers-ai-client.js');
vi.mock('../../line/reply-service.js');
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const OFF_DUTY = [
  'Dobby 下班了。真的下班了，Dobby 第一次這麼感動。',
  'Dobby 今天的腦袋用完了，明天再聊。報名功能還醒著，放心。',
];
const NOON = Date.parse('2026-12-25T12:00:00Z');

const meta = { model: 'qwen', usedFallback: false, latencyMs: 900 };
const answer = (text: string): AiResult => ({
  ...meta,
  ok: true,
  text,
  promptTokens: 700,
  completionTokens: 20,
  neurons: 34.4,
});
const quota: AiResult = { ...meta, ok: false, kind: 'quota', status: 429 };

function summon(extra: Partial<Summon> = {}): Summon {
  return {
    replyToken: 'token',
    groupId: 'group-secret',
    userId: 'user-secret',
    isRedelivery: false,
    receivedAt: Date.now(),
    ...extra,
  };
}

const sentTexts = () =>
  vi.mocked(replyMessageWithIds).mock.calls.map(([, messages]) => (messages[0] as { text: string }).text);

const responderLogs = () =>
  vi.mocked(logger.info).mock.calls.filter((call) => (call[1] as unknown) === 'AI responder').map((call) => call[0]);

/** Past both cooldowns. */
const later = () => vi.advanceTimersByTime(60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  vi.clearAllMocks();
  resetLimits();
  resetWindows();
  resetContext();
  resetMemories();
  let sent = 0;
  vi.mocked(replyMessageWithIds).mockImplementation(async () => [`sent-${++sent}`]);
  vi.mocked(callAi).mockResolvedValue(answer('Dobby 在。Dobby 一直都在。'));
  addToWindow('group-secret', {
    messageId: 'm-1',
    at: NOON,
    name: '小明',
    text: '祕密訊息',
    isDobby: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('respondToSummon', () => {
  it('asks with the chat, replies, and remembers what it said', async () => {
    await respondToSummon(summon());

    const [messages, deadlineAt] = vi.mocked(callAi).mock.calls[0]!;
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(messages[1]!.content).toContain('小明：祕密訊息');
    expect(deadlineAt).toBe(NOON + env.AI_TOTAL_DEADLINE_MS);
    expect(sentTexts()).toEqual(['Dobby 在。Dobby 一直都在。']);
    expect(getWindow('group-secret').at(-1)).toEqual({
      messageId: 'sent-1',
      at: NOON,
      name: 'Dobby',
      text: 'Dobby 在。Dobby 一直都在。',
      isDobby: true,
    });
    expect(recentAiReplyIds(NOON)).toEqual(new Set(['sent-1']));
  });

  it('tells the AI the group status', async () => {
    setGroupStatus('下次打球：1/2（六），零打剩 3 個名額，請假 1 人。', NOON);

    await respondToSummon(summon());

    expect(vi.mocked(callAi).mock.calls[0]![0][1]!.content).toContain('- 下次打球：1/2（六），零打剩 3 個名額');
  });

  it("tells the AI Dobby's mood", async () => {
    await respondToSummon(summon());

    expect(vi.mocked(callAi).mock.calls[0]![0][1]!.content).toContain('- 心情：平靜（淡淡地吐槽，正常長度）');
  });

  it("tells the AI this group's memories, and no other group's", async () => {
    addMemory('group-secret', '尾牙去吃熱炒', 'admin', NOON);
    addMemory('group-other', '別群的事', 'admin', NOON);

    await respondToSummon(summon());

    const prompt = vi.mocked(callAi).mock.calls[0]![0][1]!.content;
    expect(prompt).toContain('群組記憶：\n- （12/25 記）尾牙去吃熱炒');
    expect(prompt).not.toContain('別群的事');
  });

  it('counts the deadline from when the event arrived, not from when the AI is asked', async () => {
    await respondToSummon(summon({ receivedAt: NOON - 5000 }));

    expect(vi.mocked(callAi).mock.calls[0]![1]).toBe(NOON - 5000 + env.AI_TOTAL_DEADLINE_MS);
  });

  it('logs the outcome and the usage, never the words or who and where', async () => {
    await respondToSummon(summon());

    expect(responderLogs()).toEqual([
      { outcome: 'replied', trigger: 'summon', reason: undefined, ...meta, promptTokens: 700, completionTokens: 20, neurons: 34.4 },
    ]);
    const everyLog = JSON.stringify(
      [logger.info, logger.warn, logger.error, logger.debug].flatMap((log) => vi.mocked(log).mock.calls),
    );
    expect(everyLog).not.toContain('祕密訊息');
    expect(everyLog).not.toContain('一直都在');
    expect(everyLog).not.toContain('secret');
  });

  it('does not call the AI for a redelivery', async () => {
    await respondToSummon(summon({ isRedelivery: true }));

    expect(callAi).not.toHaveBeenCalled();
    expect(sentTexts()).toEqual([]);
    expect(responderLogs()).toEqual([expect.objectContaining({ outcome: 'skipped', reason: 'redelivery' })]);
  });

  it('gives up on a summon while the group has one running, instead of queueing it', async () => {
    let finish!: (result: AiResult) => void;
    vi.mocked(callAi).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    const first = respondToSummon(summon());
    later();
    await respondToSummon(summon({ userId: 'user-2' }));
    finish(answer('Dobby 忙完了。'));
    await first;

    expect(callAi).toHaveBeenCalledTimes(1);
    expect(sentTexts()).toEqual(['Dobby 忙完了。']);
    expect(responderLogs()[0]).toEqual(expect.objectContaining({ outcome: 'skipped', reason: 'in-flight' }));

    later();
    await respondToSummon(summon({ userId: 'user-3' }));
    expect(callAi).toHaveBeenCalledTimes(2);
  });

  it('frees the group even when replying throws', async () => {
    vi.mocked(replyMessageWithIds).mockRejectedValueOnce(new Error('boom'));

    await expect(respondToSummon(summon())).rejects.toThrow('boom');
    later();
    await respondToSummon(summon());

    expect(callAi).toHaveBeenCalledTimes(2);
  });

  it('does not take a failed reply as something Dobby said', async () => {
    vi.mocked(replyMessageWithIds).mockResolvedValueOnce([]);

    await respondToSummon(summon());

    expect(getWindow('group-secret').filter((entry) => entry.isDobby)).toEqual([]);
    expect(recentAiReplyIds(NOON).size).toBe(0);
    expect(responderLogs()).toEqual([expect.objectContaining({ outcome: 'reply-failed' })]);
  });

  it.each([
    ['[沉默]', 'ai-silent'],
    ['累'.repeat(41), 'guard-too-long'],
  ])('sends nothing when the reply is %j', async (text, reason) => {
    vi.mocked(callAi).mockResolvedValue(answer(text));

    await respondToSummon(summon());

    expect(sentTexts()).toEqual([]);
    expect(responderLogs()).toEqual([expect.objectContaining({ outcome: 'silent', reason, neurons: 34.4 })]);
  });

  it('will not repeat what Dobby said earlier in the chat', async () => {
    await respondToSummon(summon());
    later();
    await respondToSummon(summon());

    expect(sentTexts()).toHaveLength(1);
    expect(responderLogs()[1]).toEqual(expect.objectContaining({ outcome: 'silent', reason: 'guard-similar' }));
  });

  it('stays quiet when the call fails', async () => {
    vi.mocked(callAi).mockResolvedValue({ ...meta, ok: false, kind: 'timeout' });

    await respondToSummon(summon());

    expect(sentTexts()).toEqual([]);
    expect(responderLogs()).toEqual([{ outcome: 'silent', trigger: 'summon', reason: 'ai-error:timeout', ...meta }]);
  });
});

describe('exhausted quota', () => {
  beforeEach(() => {
    vi.mocked(callAi).mockResolvedValue(quota);
  });

  it('says the off-duty line once, stays quiet, and recovers after 00:00 UTC', async () => {
    await respondToSummon(summon());

    expect(sentTexts()).toEqual([expect.toBeOneOf(OFF_DUTY)]);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('AI quota exhausted');

    later();
    await respondToSummon(summon());
    expect(callAi).toHaveBeenCalledTimes(1);
    expect(sentTexts()).toHaveLength(1);
    expect(responderLogs().at(-1)).toEqual(expect.objectContaining({ outcome: 'skipped', reason: 'quota-exhausted' }));

    vi.setSystemTime(Date.parse('2026-12-26T00:00:00Z'));
    vi.mocked(callAi).mockResolvedValue(answer('Dobby 復活了。'));
    await respondToSummon(summon());
    expect(sentTexts().at(-1)).toBe('Dobby 復活了。');
  });

  it('warns and says the line once when two groups run out at the same moment', async () => {
    await Promise.all([respondToSummon(summon()), respondToSummon(summon({ groupId: 'g2', userId: 'u2' }))]);

    expect(callAi).toHaveBeenCalledTimes(2);
    expect(sentTexts()).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('owes the off-duty line to the next summon when sending it fails', async () => {
    vi.mocked(replyMessageWithIds).mockResolvedValueOnce([]);
    await respondToSummon(summon());
    expect(responderLogs()).toEqual([
      expect.objectContaining({ outcome: 'reply-failed', reason: 'quota-exhausted' }),
    ]);

    later();
    await respondToSummon(summon());
    expect(sentTexts().at(-1)).toBeOneOf(OFF_DUTY);
    expect(responderLogs().at(-1)).toEqual(expect.objectContaining({ outcome: 'off-duty-notice' }));
  });
});

describe('maybeInterject', () => {
  const always = () => 0;
  const target = () => {
    const { userId: _userId, ...rest } = summon();
    return rest;
  };

  // With the message from beforeEach, five messages in the last ten minutes.
  beforeEach(() => {
    for (const [i, text] of ['晚上吃什麼', '鹽酥雞', '好喔', '走'].entries()) {
      addToWindow('group-secret', { messageId: `c-${i}`, at: NOON, name: '阿明', text, isDobby: false });
    }
  });

  it('says one short line without quoting anyone', async () => {
    await maybeInterject(target(), always);

    const [messages] = vi.mocked(callAi).mock.calls[0]!;
    expect(messages[0]!.content).toContain('30 字以內');
    expect(messages[1]!.content).toContain('沒人叫 Dobby');
    expect(vi.mocked(replyMessageWithIds)).toHaveBeenCalledWith('token', [{ type: 'text', text: 'Dobby 在。Dobby 一直都在。' }], {
      quote: false,
    });
    expect(recentAiReplyIds(NOON)).toEqual(new Set(['sent-1']));
    expect(responderLogs()).toEqual([expect.objectContaining({ outcome: 'replied', trigger: 'interject' })]);
  });

  it('does not ask the AI when the roll fails', async () => {
    await maybeInterject(target(), () => 0.5);

    expect(callAi).not.toHaveBeenCalled();
    expect(responderLogs()).toEqual([]);
  });

  it('counts only a sent line, and waits 10 minutes after one that was not', async () => {
    vi.mocked(callAi).mockResolvedValueOnce(answer('[沉默]'));
    await maybeInterject(target(), always);
    expect(sentTexts()).toEqual([]);

    vi.advanceTimersByTime(9 * 60_000);
    await maybeInterject(target(), always);
    expect(callAi).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    addToWindow('group-secret', { messageId: 'c-late', at: Date.now(), name: '阿明', text: '還在嗎', isDobby: false });
    for (const i of [1, 2, 3, 4]) {
      addToWindow('group-secret', { messageId: `c-late-${i}`, at: Date.now(), name: '阿明', text: '嗯', isDobby: false });
    }
    await maybeInterject(target(), always);
    expect(sentTexts()).toHaveLength(1);
  });

  it('waits 2 hours after a sent line', async () => {
    await maybeInterject(target(), always);
    expect(sentTexts()).toHaveLength(1);

    // Past the 30 minutes after Dobby spoke, with a lively chat again.
    vi.advanceTimersByTime(31 * 60_000);
    for (const i of [1, 2, 3, 4, 5]) {
      addToWindow('group-secret', { messageId: `c-again-${i}`, at: Date.now(), name: '阿明', text: '嗯', isDobby: false });
    }
    await maybeInterject(target(), always);

    expect(callAi).toHaveBeenCalledTimes(1);
    expect(responderLogs().at(-1)).toEqual(expect.objectContaining({ outcome: 'skipped', reason: 'interject-limit' }));
  });

  it('cuts a line longer than 30 characters at a sentence end', async () => {
    vi.mocked(callAi).mockResolvedValueOnce(answer('Dobby 覺得今天的晚餐應該吃鹽酥雞。但是 Dobby 只能聞電路板！'));
    await maybeInterject(target(), always);

    expect(sentTexts()).toEqual(['Dobby 覺得今天的晚餐應該吃鹽酥雞。']);
  });

  it('marks the quota used up but sends nobody the off-duty line', async () => {
    vi.mocked(callAi).mockResolvedValueOnce(quota);
    await maybeInterject(target(), always);

    expect(sentTexts()).toEqual([]);
    later();
    await respondToSummon(summon());
    expect(sentTexts()).toEqual([expect.toBeOneOf(OFF_DUTY)]);
  });

  it('does nothing when the quota is already used up', async () => {
    markQuotaExhausted(NOON);
    await maybeInterject(target(), always);

    expect(callAi).not.toHaveBeenCalled();
  });
});
