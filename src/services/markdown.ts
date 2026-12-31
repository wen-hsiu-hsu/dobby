/**
 * 公告內文（`announcements.body_markdown`）的解析。不是完整的 Markdown：原文的一行就是 LINE 訊息
 * 的一行，空行就是空行，下面沒列到的寫法照字面送出。給管理員的說明在 docs/notion/databases.md。
 *
 * - 行首 `# `、`## `、`### `：公告卡的段落小標。標題行裡的 `<br>` 是換行。
 * - 行首 `---`：段落分界，純文字裡是「—」。
 * - `- 項目` 是「• 項目」；`- [ ]`、`- [x]` 是 ☐、☑。
 * - GFM 表格。標題列全空代表沒有標題列；相鄰兩個表格中間空一行。
 * - 行首（縮排後）的 `\`：拿掉一個，後面照字面。
 */
export type MarkdownBlock =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'divider' }
  | TableBlock;

export interface TableBlock {
  kind: 'table';
  header: string[] | null;
  rows: string[][];
}

export interface TextSection {
  /** 標題的文字；第一個標題之前、或緊接在分隔線後面的內容是 ''。 */
  heading: string;
  /** 段落內文（同 blocksToText）；標題底下沒東西時是 ''。 */
  body: string;
}

// 跟模板裡手打的「—」分隔一致。不是 season-announcement.ts 用來切訊息的「————————」
const DIVIDER_LINE = '—';

const DIVIDER = /^-{3,}\s*$/;
const HEADING = /^#{1,3}(?: ([\s\S]*))?$/;
const LIST_ITEM = /^(\s*)- (?:\[([ x])\] )?([\s\S]*)$/;
const ESCAPE = /^(\s*)\\/;
// 編號照字面，但項目文字開頭是 `\` 或 `[ ]` 時，匯入的內容會在編號後面多一個 `\`
const NUMBERED_ESCAPE = /^(\s*(?:\d+|[a-z]+)\. )\\(?=\\|\[[ x]\] )/;
const TABLE_ROW = /^\s*\|/;
const TABLE_DELIMITER = /^\s*\|[\s:|-]*-[\s:|-]*$/;
// 一格：直線後面的一串「跳脫過的字元，或直線和反斜線以外的字元」
const TABLE_CELL = /\|((?:\\[\s\S]|[^\\|])*)/g;

function textLine(line: string): string {
  const item = LIST_ITEM.exec(line);
  if (!item) return line.replace(NUMBERED_ESCAPE, '$1').replace(ESCAPE, '$1');
  const [, indent, check, text] = item;
  const marker = check === undefined ? '•' : check === 'x' ? '☑' : '☐';
  return `${indent}${marker} ${text!.replace(/^\\/, '')}`;
}

function tableCells(row: string): string[] {
  const cells = [...row.trim().matchAll(TABLE_CELL)].map((match) => match[1]!);
  // 收尾的直線後面沒有東西，不算一格
  if (cells.at(-1) === '') cells.pop();
  return cells.map((cell) => cell.trim().replace(/<br>/g, '\n').replace(/\\([\\|])/g, '$1'));
}

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const startsTable = (i: number) => TABLE_ROW.test(lines[i] ?? '') && TABLE_DELIMITER.test(lines[i + 1] ?? '');
  const blocks: MarkdownBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (startsTable(i)) {
      // 列的縮排要跟標題列一樣，縮排不同的是另一個表格
      const rowStart = line.slice(0, line.indexOf('|') + 1);
      let end = i + 2;
      while (lines[end]?.startsWith(rowStart)) end++;
      // 縮排的表格是別的項目底下的內容，不顯示
      if (line.startsWith('|')) {
        const header = tableCells(line);
        const rows = lines.slice(i + 2, end).map(tableCells);
        blocks.push({ kind: 'table', header: header.some(Boolean) ? header : null, rows });
      }
      // 相鄰兩個表格中間的空行只是用來分開它們
      if (lines[end] === '' && lines[end + 1]?.startsWith(rowStart) && startsTable(end + 1)) end++;
      i = end - 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (DIVIDER.test(line)) blocks.push({ kind: 'divider' });
    else if (heading) blocks.push({ kind: 'heading', text: (heading[1] ?? '').replace(/<br>/g, '\n') });
    else blocks.push({ kind: 'text', text: textLine(line) });
  }
  return blocks;
}

/** 轉成 LINE 純文字。表格不輸出（由呼叫端另外畫）；頭尾的空行拿掉，第一行的縮排保留。 */
export function blocksToText(blocks: MarkdownBlock[]): string {
  const lines = blocks.flatMap((block) => {
    if (block.kind === 'table') return [];
    if (block.kind === 'divider') return [DIVIDER_LINE];
    if (block.kind === 'heading') return block.text ? [block.text] : [];
    return [block.text];
  });
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === '') start++;
  while (end > start && lines[end - 1] === '') end--;
  return lines.slice(start, end).join('\n');
}

/**
 * 公告 Flex 卡的段落：每個標題開一段，分隔線結束一段（分隔線本身不輸出，卡片自己畫線）。
 * 緊接在標題下的縮排行是那個標題收合起來的內容，少縮一層。標題和內文都沒有的段落丟掉。
 */
export function blocksToSections(blocks: MarkdownBlock[]): TextSection[] {
  const sections: TextSection[] = [];
  let heading = '';
  let underHeading = false;
  let children: MarkdownBlock[] = [];
  let run: MarkdownBlock[] = [];
  const flush = () => {
    const body = [blocksToText(children), blocksToText(run)].filter(Boolean).join('\n');
    if (heading || body) sections.push({ heading, body });
    heading = '';
    children = [];
    run = [];
  };
  for (const block of blocks) {
    if (block.kind === 'divider' || block.kind === 'heading') {
      flush();
      underHeading = block.kind === 'heading';
      if (block.kind === 'heading') heading = block.text;
    } else if (underHeading && block.kind === 'text' && (block.text === '' || block.text.startsWith('  '))) {
      children.push({ kind: 'text', text: block.text.slice(2) });
    } else {
      underHeading = false;
      run.push(block);
    }
  }
  flush();
  return sections;
}

/** 有標題列的表格，一列一筆、用標題文字當 key（不看欄位順序）；缺的格子是 ''。沒有標題列回 null。 */
export function readHeaderTable({ header, rows }: TableBlock): Record<string, string>[] | null {
  if (!header) return null;
  return rows.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
}

/** 認不得的表格退回純文字：一列一行，非空的儲存格用空白串起來；標題列不輸出。 */
export function tableToText({ rows }: TableBlock): string {
  return rows.map((cells) => cells.filter(Boolean).join(' ')).filter(Boolean).join('\n');
}
