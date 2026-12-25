import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestBot, replyText } from '../../test-utils/index.js';
import { env } from '../../config/env.js';
import { getWindow, resetWindows } from '../../services/ai/conversation-window.js';
import { resetLimits } from '../../services/ai/limits.js';
import { callAi, type AiResult } from '../../services/ai/workers-ai-client.js';
import * as notionFetch from '../../services/notion/notion-fetch.js';

vi.mock('../../services/notion/notion-fetch.js');
vi.mock('../../config/line.js');
vi.mock('../../services/mutex.js');
vi.mock('../../services/ai/workers-ai-client.js');

const GROUP = 'group-ai';
const inGroup = { userId: 'user-alice', groupId: GROUP };
const selfMention = { type: 'user' as const, index: 3, length: 4, isSelf: true };

function answer(text: string): AiResult {
  return {
    ok: true,
    text,
    model: 'qwen',
    usedFallback: false,
    latencyMs: 900,
    promptTokens: 700,
    completionTokens: 20,
    neurons: 34.4,
  };
}

const AI_REPLY = 'Dobby 在。Dobby 一直都在。';

function users({ isAdmin = false } = {}) {
  return {
    results: [
      {
        id: 'user-page-1',
        object: 'page',
        properties: {
          user_id: { type: 'title', title: [{ plain_text: 'user-alice' }] },
          'Custom Name': { type: 'rich_text', rich_text: [{ plain_text: '阿明' }] },
          'Registered name': { type: 'relation', relation: [{ id: 'person-1' }], has_more: false },
          is_admin: { type: 'checkbox', checkbox: isAdmin },
          message_counts: { type: 'number', number: 0 },
          groups: { type: 'multi_select', multi_select: [] },
          'multi-chat': { type: 'multi_select', multi_select: [] },
        },
      },
    ],
  };
}

/** The last thing the AI was shown. */
const lastUserPrompt = () => vi.mocked(callAi).mock.calls.at(-1)![0][1]!.content;
const texts = (messages: Parameters<typeof replyText>[0][]) => messages.map(replyText);

/** Past both cooldowns. */
const later = () => vi.advanceTimersByTime(60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-25T12:00:00Z'));
  vi.clearAllMocks();
  resetWindows();
  resetLimits();
  env.AI_ENABLED = true;
  env.AI_GROUP_IDS = [GROUP];
  vi.mocked(callAi).mockResolvedValue(answer(AI_REPLY));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('summoning Dobby in an AI group', () => {
  it('answers an unrecognised @Dobby text, with the prefix stripped from the window', async () => {
    const bot = createTestBot({ users: users() });

    const replies = await bot.run('@Dobby 你好', { ...inGroup, messageId: 'm-1' });

    expect(texts(replies)).toEqual([AI_REPLY]);
    expect(getWindow(GROUP).map(({ messageId, name, text, isDobby }) => ({ messageId, name, text, isDobby }))).toEqual([
      { messageId: 'm-1', name: '阿明', text: '你好', isDobby: false },
      { messageId: 'sent-1', name: 'Dobby', text: AI_REPLY, isDobby: true },
    ]);
    expect(lastUserPrompt()).toContain('20:00 阿明：你好\n\n只輸出');
  });

  it('answers a mention of the bot in the middle of a sentence', async () => {
    const replies = await createTestBot().run('欸欸 @小精靈 在嗎', { ...inGroup, mention: { mentionees: [selfMention] } });

    expect(texts(replies)).toEqual([AI_REPLY]);
  });

  it('answers Dobby by name ahead of the auto-reply', async () => {
    const replies = await createTestBot().run('Dobby 謝謝你', inGroup);

    expect(texts(replies)).toEqual([AI_REPLY]);
  });

  it.each([
    ['AI off', () => (env.AI_ENABLED = false), inGroup],
    ['a group that is not listed', () => (env.AI_GROUP_IDS = []), inGroup],
    ['a private chat', () => {}, { userId: 'user-alice' }],
  ])('leaves the same text to the auto-reply with %s', async (_label, arrange, user) => {
    arrange();

    const replies = await createTestBot().run('Dobby 謝謝你', user);

    expect(texts(replies)).toEqual(['Dobby is honored to help Harry Potter!']);
    expect(callAi).not.toHaveBeenCalled();
  });

  it('keeps ignoring unrecognised @Dobby text with AI off', async () => {
    env.AI_ENABLED = false;

    const replies = await createTestBot().run('@Dobby 你好', inGroup);

    expect(replies).toEqual([]);
    expect(callAi).not.toHaveBeenCalled();
  });

  it.each(['@Dobby', '@Dobby 指令', '@Dobby 報名人'])('still runs the command %s', async (text) => {
    const replies = await createTestBot().run(text, inGroup);

    expect(replies).toHaveLength(1);
    expect(callAi).not.toHaveBeenCalled();
  });

  it("answers an admin too, and still gives the admin no auto-reply", async () => {
    const bot = createTestBot({ users: users({ isAdmin: true }) });

    expect(await bot.run('今天好累', { ...inGroup, messageId: 'm-1' })).toEqual([]);
    expect(texts(await bot.run('Dobby 謝謝你', { ...inGroup, messageId: 'm-2' }))).toEqual([AI_REPLY]);
  });

  it('takes a quote of its own AI reply as a summon', async () => {
    const bot = createTestBot();
    await bot.run('@Dobby 你好', { ...inGroup, messageId: 'm-1' });
    later();
    vi.mocked(callAi).mockResolvedValue(answer('Dobby 想下班。'));

    const replies = await bot.run('笑死', { ...inGroup, messageId: 'm-2', quotedMessageId: 'sent-1' });

    expect(texts(replies)).toEqual(['Dobby 想下班。']);
  });

  it.each([
    ['a command card', '@Dobby 指令'],
    ['an auto-reply', '自由'],
  ])('does not take a quote of %s as a summon', async (_label, first) => {
    const bot = createTestBot();
    expect(await bot.run(first, { ...inGroup, messageId: 'm-1' })).toHaveLength(1);

    const replies = await bot.run('笑死', { ...inGroup, messageId: 'm-2', quotedMessageId: 'sent-1' });

    expect(texts(replies)).toEqual(['哈哈哈哈哈']);
    expect(callAi).not.toHaveBeenCalled();
  });

  it('says nothing to a second summon within the cooldown, not even the auto-reply', async () => {
    const bot = createTestBot();
    await bot.run('@Dobby 你好', { ...inGroup, messageId: 'm-1' });

    const replies = await bot.run('Dobby 謝謝你', { ...inGroup, messageId: 'm-2' });

    expect(replies).toEqual([]);
    expect(callAi).toHaveBeenCalledTimes(1);
  });

  it('says nothing to a redelivered summon', async () => {
    const replies = await createTestBot().run('Dobby 謝謝你', { ...inGroup, isRedelivery: true });

    expect(replies).toEqual([]);
    expect(callAi).not.toHaveBeenCalled();
  });

  it('sends Notion nothing new between asking the AI and replying', async () => {
    let postsWhenAsked = -1;
    vi.mocked(callAi).mockImplementation(async () => {
      postsWhenAsked = vi.mocked(notionFetch.notionPost).mock.calls.length;
      return answer(AI_REPLY);
    });

    await createTestBot().run('@Dobby 你好', inGroup);

    expect(notionFetch.notionPost).toHaveBeenCalledTimes(postsWhenAsked);
  });

  it('does not wait for the USERS record of a first-time sender to be created', async () => {
    const bot = createTestBot();
    // The sender lookup answers "nobody"; anything Notion is asked after that never comes back.
    vi.mocked(notionFetch.notionPost)
      .mockReset()
      .mockResolvedValueOnce({ results: [], has_more: false })
      .mockReturnValue(new Promise(() => {}));

    const replies = await bot.run('@Dobby 你好', { userId: 'user-new', groupId: GROUP });

    expect(texts(replies)).toEqual([AI_REPLY]);
  });
});
