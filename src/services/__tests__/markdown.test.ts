import { describe, expect, it } from 'vitest';
import { blocksToSections, blocksToText, parseMarkdown, readHeaderTable, tableToText, type TableBlock } from '../markdown.js';

const text = (...lines: string[]) => blocksToText(parseMarkdown(lines.join('\n')));
const sections = (...lines: string[]) => blocksToSections(parseMarkdown(lines.join('\n')));
const tables = (...lines: string[]) => parseMarkdown(lines.join('\n')).filter((b): b is TableBlock => b.kind === 'table');

describe('blocksToText', () => {
  it('keeps one line per line, blank lines included, and drops them only at both ends', () => {
    expect(text('', '上段', '', '', '下段', '')).toBe('上段\n\n\n下段');
    expect(text('', '  • 子項')).toBe('  • 子項');
    expect(text('', '')).toBe('');
  });

  it('turns list and to-do markers into the symbols LINE shows, keeping the indent', () => {
    expect(text('- 帶球拍', '  - 內層', '- [ ] 帶球', '- [x] 繳費')).toBe('• 帶球拍\n  • 內層\n☐ 帶球\n☑ 繳費');
  });

  it('sends numbered lines and every other marker as typed', () => {
    const lines = ['1. 報名', '  a. 付款', '    i. 打球', '* 星號', '+ 加號', '***', '#### 四級', '#標籤', '-3 度', '| 不是表格', '行尾\\'];
    expect(text(...lines)).toBe(lines.join('\n'));
  });

  it('removes one leading backslash, after the indent, and keeps the rest literal', () => {
    expect(text('\\- 不是清單', '  \\# 不是標題', '\\---', '\\\\反斜線')).toBe('- 不是清單\n  # 不是標題\n---\n\\反斜線');
    expect(text('- \\[ ] 不是待辦', '1. \\[x] 不是待辦', '- [ ] \\[x] y')).toBe('• [ ] 不是待辦\n1. [x] 不是待辦\n☐ [x] y');
  });

  it('turns --- into the — the templates use, and a heading into its words', () => {
    expect(text('## 時間<br>地點', '上段', '---', '#', '下段')).toBe('時間\n地點\n上段\n—\n下段');
  });

  it('leaves tables out', () => {
    expect(text('前', '| a |', '| --- |', '| 1 |', '後')).toBe('前\n後');
  });

  it('reads Windows line endings', () => {
    expect(blocksToText(parseMarkdown('a\r\n\r\nb'))).toBe('a\n\nb');
  });
});

describe('blocksToSections', () => {
  it('starts a section at every heading and keeps the text before the first one untitled', () => {
    expect(sections('{SEASON}', '# 一', 'a', '## 二', '- b', '### 三', 'c')).toEqual([
      { heading: '', body: '{SEASON}' },
      { heading: '一', body: 'a' },
      { heading: '二', body: '• b' },
      { heading: '三', body: 'c' },
    ]);
  });

  it('keeps paragraphs without any heading as one section per divider', () => {
    expect(sections('a', '', 'b', '---', '---', 'c')).toEqual([
      { heading: '', body: 'a\n\nb' },
      { heading: '', body: 'c' },
    ]);
  });

  it('keeps a heading with nothing under it, and trims blank lines around a body', () => {
    expect(sections('## 只有標題', '---', '## 規則', '', '1. 第一', '')).toEqual([
      { heading: '只有標題', body: '' },
      { heading: '規則', body: '1. 第一' },
    ]);
  });

  it('removes one level of indent from the lines a toggle heading holds, then keeps what follows', () => {
    expect(sections('## 零打', '  • 可收合', '', '    更裡面', '外面', '  手打縮排')).toEqual([
      { heading: '零打', body: '• 可收合\n\n  更裡面\n外面\n  手打縮排' },
    ]);
  });
});

describe('tables', () => {
  it('reads rows by header name, with escaped pipes, backslashes and line breaks in cells', () => {
    const [table] = tables('| 名稱 | 帳號 | 備註 |', '| --- | --- | --- |', '| A\\|B | C\\\\D | 一<br>二 |', '| 只有名稱 |');
    expect(readHeaderTable(table!)).toEqual([
      { 名稱: 'A|B', 帳號: 'C\\D', 備註: '一\n二' },
      { 名稱: '只有名稱', 帳號: '', 備註: '' },
    ]);
  });

  it('treats an all-blank header row as no header', () => {
    const [table] = tables('|  |  |', '| --- | --- |', '| 現金 |  |');
    expect(readHeaderTable(table!)).toBeNull();
    expect(tableToText(table!)).toBe('現金');
  });

  it('separates two tables at the blank line between them, which is not content', () => {
    const lines = ['| a |', '| --- |', '| 1 |', '', '| b |', '| --- |', '| 2 |'];
    expect(tables(...lines).map((t) => t.header)).toEqual([['a'], ['b']]);
    expect(text('前', ...lines, '後')).toBe('前\n後');
  });

  it('hides an indented table without taking its rows into the one above', () => {
    const found = tables('| a |', '| --- |', '| 1 |', '  | 裡面 |', '  | --- |', '  | 2 |');
    expect(found).toEqual([{ kind: 'table', header: ['a'], rows: [['1']] }]);
  });
});
