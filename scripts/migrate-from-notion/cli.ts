// import.ts 和 reconcile.ts 共用：guest-map、Notion 讀取、當成指令執行。

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createNotionClient, fetchSnapshot, type NotionClientOptions } from './notion.js';
import { taipeiDateTime, type GuestMap } from './transform.js';

export interface Deps {
  fetch?: NotionClientOptions['fetch'];
  sleep?: NotionClientOptions['sleep'];
  log?: (text: string) => void;
  /** 台北的今天（YYYY-MM-DD）。 */
  today?: string;
}

export const taipeiToday = (): string => taipeiDateTime(new Date().toISOString()).date;

export async function readGuestMap(path: string | undefined): Promise<GuestMap> {
  if (!path) return {};
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  const valid =
    typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.values(value).every((v) => v === null || typeof v === 'string');
  if (!valid) throw new Error('guest-map 要是 { "零打字串或名字": "成員姓名或 LINE userId" | null }');
  return value as GuestMap;
}

export async function readNotion(env: NodeJS.ProcessEnv, deps: Deps) {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`缺少環境變數 ${name}`);
    return value;
  };
  const startedAt = Date.now();
  const client = createNotionClient({ apiKey: required('NOTION_API_KEY'), fetch: deps.fetch, sleep: deps.sleep });
  const snapshot = await fetchSnapshot(client, {
    users: required('NOTION_DB_USERS'),
    people: required('NOTION_DB_PEOPLE'),
    season: required('NOTION_DB_SEASON'),
    calendar: required('NOTION_DB_CALENDAR'),
    announcement: required('NOTION_DB_ANNOUNCEMENT'),
  });
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  return { snapshot, timing: `讀 Notion ${seconds} 秒、${client.requests} 次請求` };
}

/** 直接用 tsx 執行時讀 `.env` 並跑 main；被測試 import 時什麼都不做。 */
export async function runIfMain(
  moduleUrl: string,
  main: (argv: string[], env: NodeJS.ProcessEnv) => Promise<number>,
): Promise<void> {
  // realpath：經過 symlink 執行時路徑要對得上，否則指令會什麼都不做就結束
  if (!process.argv[1] || moduleUrl !== pathToFileURL(realpathSync(process.argv[1])).href) return;
  await import('dotenv/config');
  try {
    process.exitCode = await main(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
