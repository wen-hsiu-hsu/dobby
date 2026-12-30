// Vitest globalSetup：整套測試開始前備好 Postgres 和「載入 db/schema.sql 的範本資料庫」。
// 沒設 TEST_DATABASE_URL（本機）時用 docker 起一個資料放在記憶體的 dobby-test-db，跑完留著給下次用。
import { execFileSync } from 'node:child_process';
import { LOCAL_CONTAINER, LOCAL_PORT, runSql, schemaSql, serverUrl, templateName } from './db-server.js';

const maintenanceDb = () => new URL(serverUrl()).pathname.slice(1);

async function isUp(): Promise<boolean> {
  return runSql(maintenanceDb(), 'SELECT 1').then(() => true, () => false);
}

function startLocalContainer(): void {
  const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' });
  try {
    docker('start', LOCAL_CONTAINER);
  } catch {
    docker(
      'run', '-d', '--name', LOCAL_CONTAINER, '-p', `127.0.0.1:${LOCAL_PORT}:5432`,
      '-e', 'POSTGRES_USER=dobby', '-e', 'POSTGRES_PASSWORD=dobby',
      '--tmpfs', '/var/lib/postgresql/data',
      // 跟 docker-compose.dev.yml、CI 同一版
      'postgres:17.12-alpine', '-c', 'fsync=off',
    );
  }
}

async function createTemplate(): Promise<void> {
  const template = templateName();
  const found = await runSql(maintenanceDb(), `SELECT 1 FROM pg_database WHERE datname = '${template}'`);
  if (found[0]!.rowCount) return;

  // 先建在暫時的名字再改名：同時跑的另一套測試不會拿到載到一半的範本
  const staging = `${template}_${process.pid}`;
  await runSql(maintenanceDb(), `DROP DATABASE IF EXISTS ${staging}`, `CREATE DATABASE ${staging}`);
  await runSql(staging, schemaSql());
  try {
    await runSql(maintenanceDb(), `ALTER DATABASE ${staging} RENAME TO ${template}`);
  } catch {
    await runSql(maintenanceDb(), `DROP DATABASE ${staging}`);
  }
}

export default async function setup(): Promise<void> {
  try {
    if (!(await isUp())) {
      if (!process.env['TEST_DATABASE_URL']) startLocalContainer();
      const deadline = Date.now() + 30_000;
      while (!(await isUp())) {
        if (Date.now() > deadline) throw new Error(`no answer from ${serverUrl()}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    await createTemplate();
  } catch (err) {
    // 不丟出去：不碰資料庫的測試照跑，要用的測試會自己失敗
    console.warn(`測試資料庫起不來（要有 docker，或把 TEST_DATABASE_URL 指到可用的 Postgres）：${err instanceof Error ? err.message : String(err)}`);
  }
}
