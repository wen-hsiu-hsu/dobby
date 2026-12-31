// Vitest setup file — runs before each test file, before any module is evaluated.
// Sets test environment variables so env.ts validation passes on first load.

import { randomBytes } from 'node:crypto';
import { databaseUrl } from './db-server.js';

process.env['NODE_ENV'] = 'test';
process.env['LINE_CHANNEL_SECRET'] = 'test-secret-dobby';
process.env['LINE_CHANNEL_ACCESS_TOKEN'] = 'test-token-dobby';
process.env['NOTION_API_KEY'] = 'test-notion-key';
process.env['NOTION_DB_CALENDAR'] = 'test-db-calendar';
process.env['NOTION_DB_PEOPLE'] = 'test-db-people';
process.env['NOTION_DB_SEASON'] = 'test-db-season';
process.env['LOGS_ACCESS_TOKEN'] = 'test-logs-token';
process.env['PORT'] = '3000';
// 每個測試檔一個名字；資料庫本身由 useTestDatabase() 建立，沒呼叫的檔案連不到任何資料庫
process.env['DATABASE_URL'] = databaseUrl(`dobby_test_${randomBytes(6).toString('hex')}`);
