// 把 Notion 的資料匯進 DATABASE_URL 指的本機 Postgres（清空後重灌，可以一直重跑）。用法見 README.md。

import { parseArgs } from 'node:util';
import { readGuestMap, readNotion, runIfMain, taipeiToday, type Deps } from './cli.js';
import { databaseClient, writeDataset } from './db.js';
import { formatReport, transform } from './transform.js';

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  // strict：打錯的旗標（例如 --dryrun）要報錯，不能當成正式匯入
  const { values } = parseArgs({
    args: argv,
    options: { 'dry-run': { type: 'boolean' }, 'guest-map': { type: 'string' } },
  });
  const guestMap = await readGuestMap(values['guest-map']);
  // 先連資料庫再讀 Notion：目標不對或資料庫沒起來時馬上失敗
  const database = values['dry-run'] ? null : databaseClient(env.DATABASE_URL);
  await database?.connect();
  try {
    const { snapshot, timing } = await readNotion(env, deps);
    const result = transform(snapshot, guestMap, deps.today ?? taipeiToday());
    log(formatReport(result));
    log(`\n${timing}`);

    const blocked = result.issues.some((i) => i.blocking);
    if (database && blocked) log('有阻擋問題，沒有寫入資料庫');
    if (database && !blocked) {
      const startedAt = Date.now();
      await writeDataset(database, result.data);
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      log(`已寫入 ${database.host}:${database.port}/${database.database}（${seconds} 秒）`);
    }
    return blocked ? 1 : 0;
  } finally {
    await database?.end();
  }
}

await runIfMain(import.meta.url, main);
