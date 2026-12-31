import { describe, expect, it, vi } from 'vitest';
import { databaseClient } from '../../../scripts/migrate-from-notion/db.js';
import { main as importMain } from '../../../scripts/migrate-from-notion/import.js';
import { createNotionClient, fetchSnapshot } from '../../../scripts/migrate-from-notion/notion.js';
import { DB, emptyData, ENV, fakeNotion, noSleep, person } from './fake-notion.js';

describe('只寫本機的資料庫', () => {
  it.each(['localhost', '127.0.0.1', '[::1]', 'db'])('放行 %s', (host) => {
    expect(() => databaseClient(`postgres://u:p@${host}:5432/dobby`)).not.toThrow();
  });

  it.each([
    'postgres://u:p@db.example.com:5432/dobby',
    'postgres://u:p@10.0.0.5/dobby',
    'postgres://u:p@pi/dobby',
    // 網址寫本機，但 pg 會照 ?host= 連到別台
    'postgres://u:p@localhost/dobby?host=db.example.com',
  ])('拒絕 %s', (url) => {
    expect(() => databaseClient(url)).toThrow(/只允許/);
  });

  it('網址沒寫主機而 PGHOST 指到別台時拒絕', () => {
    vi.stubEnv('PGHOST', 'db.example.com');
    expect(() => databaseClient('postgres:///dobby')).toThrow(/只允許/);
    vi.unstubAllEnvs();
  });

  it('目標不是本機時不讀 Notion 就失敗', async () => {
    const fetch = vi.fn();
    await expect(
      importMain([], { ...ENV, DATABASE_URL: 'postgres://u:p@db.example.com/dobby' }, { fetch }),
    ).rejects.toThrow(/只允許/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('指令', () => {
  it('打錯的旗標直接報錯，不會變成正式匯入', async () => {
    await expect(importMain(['--dryrun'], ENV, {})).rejects.toThrow(/dryrun/);
  });

  it('--dry-run 不需要 DATABASE_URL，印出各表筆數', async () => {
    const log = vi.fn();
    const code = await importMain(['--dry-run'], ENV, {
      fetch: fakeNotion({ ...emptyData(), people: [person('p', '甲')] }),
      sleep: noSleep,
      log,
    });
    expect(code).toBe(0);
    expect(log.mock.calls.flat().join('\n')).toContain('members: 1');
  });
});

describe('Notion 讀取', () => {
  const data = { ...emptyData(), people: [person('p', '甲')] };

  it('請求之間間隔 400ms', async () => {
    vi.useFakeTimers();
    const startedAt: number[] = [];
    const api = fakeNotion(data);
    const client = createNotionClient({
      apiKey: 'fake',
      fetch: (input, init) => {
        startedAt.push(Date.now());
        return api(input, init);
      },
    });
    const done = fetchSnapshot(client, DB);
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
    const gaps = startedAt.slice(1).map((t, i) => t - startedAt[i]!);
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(400);
  });

  it('429 照 Retry-After 等完再打', async () => {
    const api = fakeNotion(data);
    const sleep = vi.fn(noSleep);
    let limited = false;
    const client = createNotionClient({
      apiKey: 'fake',
      sleep,
      fetch: async (input, init) => {
        if (limited) return api(input, init);
        limited = true;
        return new Response('slow down', { status: 429, headers: { 'Retry-After': '7' } });
      },
    });
    expect((await fetchSnapshot(client, DB)).people).toHaveLength(1);
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it('欄位改名時報錯，不默默讀成空值', async () => {
    const renamed = person('p', '甲');
    renamed.properties = { 姓名: renamed.properties['Name']! } as typeof renamed.properties;
    const client = createNotionClient({ apiKey: 'fake', sleep: noSleep, fetch: fakeNotion({ ...emptyData(), people: [renamed] }) });
    await expect(fetchSnapshot(client, DB)).rejects.toThrow(/欄位「結清」不存在/);
  });
});
