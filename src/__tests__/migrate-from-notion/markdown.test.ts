import { describe, expect, it } from 'vitest';
import { blocksToMarkdown } from '../../../scripts/migrate-from-notion/markdown.js';
import { block, table } from './fake-notion.js';

describe('blocksToMarkdown', () => {
  it('標題、清單、待辦、分隔線、空行、巢狀縮排', () => {
    const markdown = blocksToMarkdown([
      block('paragraph', ''),
      block('heading_2', '時間'),
      block('paragraph', '每週六'),
      block('paragraph', ''),
      block('bulleted_list_item', '帶球拍', {}, [block('numbered_list_item', '甲'), block('numbered_list_item', '乙')]),
      block('numbered_list_item', '先報名', {}, [block('numbered_list_item', '再付款')]),
      block('numbered_list_item', '最後打球'),
      block('to_do', '付款', { checked: true }),
      block('divider'),
      block('toggle', '更多', {}, [block('heading_3', '不切段'), block('divider')]),
      block('paragraph', ''),
    ]);
    expect(markdown).toBe(
      [
        '## 時間',
        '每週六',
        '',
        '- 帶球拍',
        '  1. 甲',
        '  2. 乙',
        '1. 先報名',
        '  a. 再付款',
        '2. 最後打球',
        '- [x] 付款',
        '---',
        '更多',
        '  不切段',
        '  —',
      ].join('\n'),
    );
  });

  it('原文開頭長得像 Markdown 記號時加反斜線', () => {
    expect(
      blocksToMarkdown([
        block('paragraph', '- 不是清單\n# 不是標題'),
        block('paragraph', '| 不是表格'),
        block('paragraph', '---'),
        block('paragraph', '————————'),
        block('bulleted_list_item', '[ ] 不是待辦'),
      ]),
    ).toBe(['\\- 不是清單', '\\# 不是標題', '\\| 不是表格', '\\---', '————————', '- \\[ ] 不是待辦'].join('\n'));
  });

  it('表格轉 GFM；沒有標題列時標題是空的；相鄰兩個表格隔一行', () => {
    expect(
      blocksToMarkdown([table([['標題', '內容'], ['場地', 'A|B\nC']]), table([['只有', '資料']], false)]),
    ).toBe(['| 標題 | 內容 |', '| --- | --- |', '| 場地 | A\\|B<br>C |', '', '|  |  |', '| --- | --- |', '| 只有 | 資料 |'].join('\n'));
  });
});
