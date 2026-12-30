// Notion 區塊轉成 announcements.body_markdown，以及 PAYMENT_V2 表格轉成付款方式。
// 格式寫在 README.md「公告的 Markdown 格式」，P3 照它解析。縮排、清單編號、空行的規則要跟
// src/services/notion/blocks-to-text.ts 一樣，bot 回覆的文字才不會變。

import { plainText, type Block } from './notion.js';

const LIST_FORMATS = ['numbers', 'letters', 'roman'] as const;
type ListFormat = (typeof LIST_FORMATS)[number];

function formatListNumber(n: number, format: ListFormat): string {
  if (format === 'letters') {
    let out = '';
    for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(97 + ((k - 1) % 26)) + out;
    return out;
  }
  if (format === 'roman') {
    const numerals: [number, string][] = [
      [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
      [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
    ];
    let out = '';
    let rest = n;
    for (const [value, numeral] of numerals) {
      while (rest >= value) {
        out += numeral;
        rest -= value;
      }
    }
    return out;
  }
  return String(n);
}

const blockText = (block: Block): string => plainText(block[block.type]?.rich_text);

/** 行首（縮排後）長得像 Markdown 記號的原文，前面加一個反斜線。 */
function escapeLine(line: string): string {
  return line.replace(/^(\s*)(?=\\|#|\||- |-{3,}\s*$)/, '$1\\');
}

const escapeText = (value: string): string => value.split('\n').map(escapeLine).join('\n');

/** 接在 `- ` 或編號後面的文字：第一行只需要擋掉待辦記號，之後的行照一般文字跳脫。 */
function escapeItem(value: string): string {
  const [first = '', ...rest] = value.split('\n');
  return [first.replace(/^(?=\\|\[[ x]\] )/, '\\'), ...rest.map(escapeLine)].join('\n');
}

function blockLine(block: Block, depth: number, marker: string | null): string | null {
  const indent = '  '.repeat(depth);
  if (block.type === 'divider') return depth === 0 ? '---' : `${indent}—`;
  const content = block[block.type];
  if (!content) return null;
  const text = blockText(block);
  const heading = depth === 0 ? /^heading_([123])$/.exec(block.type) : null;
  // 最上層的標題就算沒有字也是段落邊界
  if (heading) return `${'#'.repeat(Number(heading[1]))} ${text.replaceAll('\n', '<br>')}`.trimEnd();
  if (!text) return block.type === 'paragraph' ? '' : null;
  if (block.type === 'bulleted_list_item') return `${indent}- ${escapeItem(text)}`;
  if (block.type === 'numbered_list_item') return `${indent}${marker}. ${escapeItem(text)}`;
  if (block.type === 'to_do') return `${indent}- [${content.checked ? 'x' : ' '}] ${escapeItem(text)}`;
  return `${indent}${escapeText(text)}`;
}

const cellText = (cell: { plain_text?: string }[] | undefined): string => plainText(cell).trim();

const tableRows = (table: Block): string[][] =>
  (table.children ?? []).filter((b) => b.type === 'table_row').map((row) => (row.table_row?.cells ?? []).map(cellText));

/** GFM 表格。沒開標題列的表格用一列空白標題表示。 */
function tableLines(table: Block): string[] {
  const rows = tableRows(table);
  if (rows.length === 0) return [];
  const hasHeader = table.table?.has_column_header === true;
  const width = Math.max(...rows.map((r) => r.length));
  const header = hasHeader ? rows[0]! : [];
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => (cells[i] ?? '').replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\n', '<br>')).join(' | ')} |`;
  return [line(header), `|${' --- |'.repeat(width)}`, ...rows.slice(hasHeader ? 1 : 0).map(line)];
}

function flatten(blocks: Block[], depth: number, listDepth: number): string[] {
  const lines: string[] = [];
  const defaultFormat = LIST_FORMATS[listDepth % LIST_FORMATS.length]!;
  let inRun = false;
  let listNumber = 0;
  let listFormat: ListFormat = defaultFormat;
  let previous = '';
  for (const block of blocks) {
    let marker: string | null = null;
    const isNumbered = block.type === 'numbered_list_item';
    if (!isNumbered) {
      inRun = false;
    } else {
      if (!inRun) {
        inRun = true;
        listNumber = Math.max(block.numbered_list_item.list_start_index ?? 1, 1) - 1;
        listFormat = block.numbered_list_item.list_format ?? defaultFormat;
      }
      if (blockText(block)) marker = formatListNumber(++listNumber, listFormat);
    }
    if (block.type === 'table') {
      // 兩個相鄰的表格中間要空一行，否則會併成一個
      if (previous === 'table') lines.push('');
      lines.push(...tableLines(block).map((l) => '  '.repeat(depth) + l));
    } else {
      const line = blockLine(block, depth, marker);
      if (line !== null) lines.push(line);
      if (block.children?.length) lines.push(...flatten(block.children, depth + 1, isNumbered ? listDepth + 1 : listDepth));
    }
    previous = block.type;
  }
  return lines;
}

export function blocksToMarkdown(blocks: Block[]): string {
  const lines = flatten(blocks, 0, 0);
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === '') start++;
  while (end > start && lines[end - 1] === '') end--;
  return lines.slice(start, end).join('\n');
}

export interface PaymentMethodRow {
  name: string;
  account: string | null;
  note: string | null;
  sortOrder: number;
}

/**
 * 第一個有開標題列的最上層表格，跟 bot 的 parsePaymentTable() 一樣的讀法。
 * 沒有這種表格、沒有「名稱」欄或沒有任何有內容的列時回 null。
 */
export function parsePaymentMethods(blocks: Block[]): PaymentMethodRow[] | null {
  const table = blocks.find((b) => b.type === 'table' && b.table?.has_column_header);
  const [header, ...rows] = table ? tableRows(table) : [];
  if (!header) return null;
  const nameColumn = header.indexOf('名稱');
  if (nameColumn === -1) return null;
  const accountColumn = header.indexOf('帳號');
  const noteColumn = header.indexOf('備註');
  const methods = rows
    .map((cells) => ({
      name: cells[nameColumn] ?? '',
      account: cells[accountColumn] || null,
      note: cells[noteColumn] || null,
    }))
    .filter((m) => m.name || m.account)
    .map((m, i) => ({ ...m, sortOrder: i + 1 }));
  return methods.length > 0 ? methods : null;
}
