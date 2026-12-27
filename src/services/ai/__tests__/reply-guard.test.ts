import { describe, expect, it } from 'vitest';
import { guardReply } from '../reply-guard.js';

const kept = (text: string) => ({ ok: true, text });
const dropped = (reason: string) => ({ ok: false, reason });

describe('guardReply', () => {
  it('passes an ordinary reply through', () => {
    expect(guardReply('Dobby 在，Dobby 一直都在。', [])).toEqual(kept('Dobby 在，Dobby 一直都在。'));
  });

  it.each([
    '  好啦 Dobby 知道了  ',
    '<think>\n要說什麼\n</think>好啦 Dobby 知道了',
    'Dobby：好啦 Dobby 知道了',
    'Dobby: 好啦 Dobby 知道了',
    '「好啦 Dobby 知道了」',
    '"好啦 Dobby 知道了"',
    '“好啦 Dobby 知道了”',
    'Dobby：「好啦 Dobby 知道了」',
    '「Dobby：好啦 Dobby 知道了」',
  ])('strips the wrapping of %j', (raw) => {
    expect(guardReply(raw, [])).toEqual(kept('好啦 Dobby 知道了'));
  });

  it('keeps quotes that do not wrap the whole reply', () => {
    expect(guardReply('「加班」跟「打球」Dobby 選睡覺', [])).toEqual(kept('「加班」跟「打球」Dobby 選睡覺'));
  });

  it.each(['[沉默]', '[Dobby 沉默]', '【沉默】', '［沉默］', '「[沉默]」', 'Dobby：[沉默]', '[沉默]。', '', '   ', '<think>嗯</think>', '<think>沒講完', '😂🎉'])(
    'stays quiet for %j',
    (raw) => {
      expect(guardReply(raw, [])).toEqual(dropped('ai-silent'));
    },
  );

  it('joins lines and removes emoji', () => {
    expect(guardReply('Dobby 累了 😮‍💨\n\n想下班 🏸👍🏻🇹🇼❤️', [])).toEqual(kept('Dobby 累了 想下班'));
  });

  it('leaves 40 characters alone', () => {
    const text = 'Dobby'.padEnd(40, '累');

    expect(guardReply(text, [])).toEqual(kept(text));
  });

  it('cuts a long reply at the last sentence end within 40 characters', () => {
    const raw = `Dobby 不想上班。Dobby 也不想打球！${'Dobby 只想睡覺'.repeat(5)}。`;

    expect(guardReply(raw, [])).toEqual(kept('Dobby 不想上班。Dobby 也不想打球！'));
  });

  it.each([
    ['there is no sentence end', '累'.repeat(41)],
    ['fewer than 6 characters would be left', `好累喔。${'累'.repeat(40)}`],
  ])('stays quiet when a long reply cannot be cut: %s', (_label, raw) => {
    expect(guardReply(raw, [])).toEqual(dropped('guard-too-long'));
  });

  it.each(['Dobby 这样就下班', 'Dobby 看了那个視頻'])('stays quiet for two Simplified or Mainland hits: %s', (raw) => {
    expect(guardReply(raw, [])).toEqual(dropped('guard-simplified'));
  });

  it('lets a single hit through', () => {
    // 迎 is in the copied table although Traditional Chinese uses it too.
    expect(guardReply('Dobby 歡迎你來打球', [])).toEqual(kept('Dobby 歡迎你來打球'));
  });

  it('stays quiet for something close to what Dobby said before', () => {
    expect(guardReply('Dobby 今天也不想上班。', ['Dobby 今天也不想上班！'])).toEqual(dropped('guard-similar'));
    expect(guardReply('嗯', ['嗯'])).toEqual(dropped('guard-similar'));
    expect(guardReply('Dobby 今天想吃鹽酥雞。', ['Dobby 今天也不想上班！'])).toEqual(kept('Dobby 今天想吃鹽酥雞。'));
  });

  it('compares with the last 20 things Dobby said, not with everything it remembers', () => {
    const said = 'Dobby 今天也不想上班。';
    const since = (count: number) => Array.from({ length: count }, (_, i) => `球${i}`);

    expect(guardReply(said, [said, ...since(19)])).toEqual(dropped('guard-similar'));
    expect(guardReply(said, [said, ...since(20)])).toEqual(kept(said));
  });
});
