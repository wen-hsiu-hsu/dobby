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

// 匯入寫出的 markdown 跟原本的 Notion 區塊不是一對一，這些情況解析端只能擇一。
// 跟讀 Notion 時不一樣的地方寫在每個測試裡。
describe('blocksToSections on imported markdown that is ambiguous', () => {
  it('keeps the indent of a line that follows a soft break inside a toggle heading', () => {
    // 兩種區塊樹寫出同一段：toggle 標題底下的第二個子段落（原本不縮排），或同層手打縮排的段落（原本有縮排）
    expect(sections('## H', '  第一行', '第二行', '  第三段')).toEqual([{ heading: 'H', body: '第一行\n第二行\n  第三段' }]);
  });

  it('dedents anything indented right after a heading, even when it was not the heading\'s own content', () => {
    // 原本：同步區塊、分欄、手打的行首空白都保留縮排
    expect(sections('## H', '  同步內容')).toEqual([{ heading: 'H', body: '同步內容' }]);
    expect(sections('## H', '    左欄', '    右欄')).toEqual([{ heading: 'H', body: '  左欄\n  右欄' }]);
    expect(sections('## H', '  手打縮排')).toEqual([{ heading: 'H', body: '手打縮排' }]);
  });

  it('drops a blank line between two tables, whether the import added it or the admin typed it', () => {
    // 原本：手打的空段落會在「前」「後」之間留一行空白
    expect(sections('前', '| a |', '| --- |', '| 1 |', '', '| b |', '| --- |', '| 2 |', '後')).toEqual([
      { heading: '', body: '前\n後' },
    ]);
  });

  it('reads two tables with no blank line between them as one', () => {
    // 匯入在兩個表格中間只隔著不輸出任何行的區塊（空清單項目、圖片）時會寫成這樣
    expect(tables('| a |', '| --- |', '| 1 |', '| b |', '| --- |', '| 2 |')).toEqual([
      { kind: 'table', header: ['a'], rows: [['1'], ['b'], ['---'], ['2']] },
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
