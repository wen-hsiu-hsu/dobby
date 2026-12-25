import { describe, expect, it } from 'vitest';
import { parseCommand } from '../../../commands/command-parser.js';
import { isSummon } from '../trigger.js';

const NO_IDS = new Set<string>();

function summon(text: string, extra: Partial<Parameters<typeof isSummon>[0]> = {}, ids = NO_IDS): boolean {
  return isSummon({ text, command: parseCommand(text), ...extra }, ids);
}

const mentionee = { type: 'user' as const, index: 0, length: 3 };

describe('isSummon', () => {
  it('takes an unrecognised @Dobby text', () => {
    expect(summon('@Dobby 你好')).toBe(true);
  });

  it('takes a mention of the bot itself, whatever its display name', () => {
    expect(summon('@球隊小幫手 在嗎', { mention: { mentionees: [{ ...mentionee, isSelf: true }] } })).toBe(true);
  });

  it.each(['Dobby 謝謝你', '欸 dObBy 在幹嘛', '今天多比有來嗎'])('takes a message naming Dobby: %s', (text) => {
    expect(summon(text)).toBe(true);
  });

  it("takes a quote of one of Dobby's AI replies", () => {
    expect(summon('笑死', { quotedMessageId: 'ai-1' }, new Set(['ai-1']))).toBe(true);
  });

  it('ignores a quote of anything else, such as a command card or an auto-reply', () => {
    expect(summon('笑死', { quotedMessageId: 'card-1' }, new Set(['ai-1']))).toBe(false);
  });

  it('ignores plain chat, and mentions of other people or of everyone', () => {
    expect(summon('今天好熱')).toBe(false);
    expect(summon('@小明 來打球', { mention: { mentionees: [{ ...mentionee, isSelf: false }] } })).toBe(false);
    expect(summon('@All 來打球', { mention: { mentionees: [{ type: 'all', index: 0, length: 4 }] } })).toBe(false);
  });
});
