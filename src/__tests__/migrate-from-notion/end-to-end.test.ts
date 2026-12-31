// 合成的 Notion 快照匯進真的 Postgres，再跑對帳。需要 TEST_DATABASE_URL（本機的 Postgres，
// 帳號要能建資料庫）；沒設就略過。測試自己建一個拋棄式資料庫，用 db/schema.sql 建表。

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseClient } from '../../../scripts/migrate-from-notion/db.js';
import { main as importMain } from '../../../scripts/migrate-from-notion/import.js';
import { main as reconcileMain } from '../../../scripts/migrate-from-notion/reconcile.js';
import { block, day, ENV, fakeNotion, lineId, noSleep, person, season, table, transaction, user, type FakeData } from './fake-notion.js';

const adminUrl = process.env['TEST_DATABASE_URL'];

const fillers = Array.from({ length: 28 }, (_, i) => `filler-${String(i + 1).padStart(2, '0')}`);

function snapshot(): FakeData {
  return {
    people: [
      person('p-a', '測甲'),
      person('p-b', '測乙'),
      person('p-c', '測丙', false),
      person('p-d', '測丁'),
      ...fillers.map((id) => person(id, `球友${id.slice(-2)}`, false)),
    ],
    users: [
      user('u-a', { userId: lineId('a'), name: '甲暱稱', person: 'p-a', admin: true, groups: ['Gtest'], messages: 12 }),
      user('u-b', { userId: lineId('b'), name: '乙暱稱', person: 'p-b', messages: 3 }),
      user('u-e', { userId: lineId('e'), name: '戊暱稱', groups: ['Gtest'] }),
    ],
    seasons: [
      season('s-q1', '2026-Q1', ['p-c', 'p-a', ...fillers], { courts: 3, rentals: 12, price: 2000 }),
      season('s-q2', '2026-Q2', ['p-b', 'p-a']),
    ],
    calendar: [
      day('d-0103', '2026-01-03', {
        name: '2026/1/3',
        season: 's-q1',
        absentees: ['p-c', 'p-a'],
        guests: ['測甲的朋友', '測甲的朋友 (2)', '測丁', '戊暱稱'],
      }),
      day('d-0110', '2026-01-10', { name: '過年停打', type: '打球暫停', season: 's-q1' }),
      day('d-0110-pay', '2026-01-10', { name: '繳費截止', type: '繳費' }),
      day('d-0117', '2026-01-17T19:00:00.000+08:00', {
        season: 's-q1',
        courts: 2,
        guests: [`${lineId('e')} (2)`, '老王', '神秘客', '測丁的朋友'],
      }),
      day('d-0502', '2026-05-02', { season: 's-q2', guests: ['測乙的朋友'], absentees: ['p-b'] }),
    ],
    transactions: [
      transaction('t-1', { date: '2026-01-05', category: '季租繳費', income: 2000, payer: 'p-a', season: 's-q1' }),
      transaction('t-2', { date: '2026-04-02', category: '季租繳費', income: 2100, payer: 'p-a', season: 's-q2' }),
      transaction('t-3', { date: '2026-04-03', category: '季租繳費', income: 2100, payer: 'p-b', season: 's-q2' }),
      transaction('t-4', { date: '2026-01-06', category: '場地費', expense: 10800, payerText: '球館' }),
      transaction('t-5', { date: '2026-01-06', category: '場地費', expense: 10800, payerText: '球館' }),
      transaction('t-empty', {}),
    ],
    announcements: [
      { name: 'NEWS_TEMPLATE', blocks: [block('heading_2', '{SEASON}'), block('bulleted_list_item', '{LOCATION}')] },
      { name: 'WELCOME_MESSAGE', blocks: [block('paragraph', '歡迎 {NEW_FRIEND}')] },
      { name: 'INTRODUCE', blocks: [block('toggle', '自我介紹', {}, [block('paragraph', '找 {MANAGER}')])] },
      { name: 'NEW_SEASON', blocks: [block('paragraph', '————————'), table([['標題', '內容', 'column'], ['人數', '{TOTAL_PEOPLE}', 'wide']])] },
      { name: 'PAYMENT_V2', blocks: [table([['名稱', '帳號'], ['測試銀行', '000-123']])] },
      { name: 'PAYMENT', blocks: [block('paragraph', '舊付款頁')] },
    ],
  };
}

describe.skipIf(!adminUrl)('匯入 → 對帳（真的 Postgres）', () => {
  const name = `migrate_test_${process.pid}_${Date.now()}`;
  let admin: pg.Client;
  let database: pg.Client;
  let env: NodeJS.ProcessEnv;
  let directory: string;
  let guestMap: string;

  beforeAll(async () => {
    admin = databaseClient(adminUrl);
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${name}`;
    env = { ...ENV, DATABASE_URL: url.toString() };
    database = databaseClient(url.toString());
    await database.connect();
    await database.query(await readFile('db/schema.sql', 'utf8'));
    await database.query("INSERT INTO users (name, email, password) VALUES ('admin', 'admin@example.com', 'x')");
    directory = await mkdtemp(join(tmpdir(), 'guest-map-'));
    guestMap = join(directory, 'guest-map.json');
    await writeFile(guestMap, JSON.stringify({ 老王: '測丁' }));
  });

  afterAll(async () => {
    await database?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin?.end();
    if (directory) await rm(directory, { recursive: true });
  });

  async function cli(main: typeof importMain, flags: string[] = [], data = snapshot()) {
    const output: string[] = [];
    const code = await main(['--guest-map', guestMap, ...flags], env, {
      fetch: fakeNotion(data),
      sleep: noSleep,
      log: (text) => output.push(text),
      today: '2026-04-15',
    });
    return { code, output: output.join('\n') };
  }
  const runImport = (flags?: string[], data?: FakeData) => cli(importMain, flags, data);
  const runReconcile = (flags: string[] = ['--allow-past-display-diff'], data?: FakeData) => cli(reconcileMain, flags, data);
  const rows = async (sql: string) => (await database.query({ text: sql, rowMode: 'array' })).rows;

  it('dry-run 只印報告，不寫入', async () => {
    const { code, output } = await runImport(['--dry-run']);
    expect(code).toBe(0);
    expect(output).toContain('-「神秘客」 2026-01-17');
    expect(output).toContain('「過年停打」');
    expect(await rows('SELECT count(*)::int FROM members')).toEqual([[0]]);
  });

  it('匯入後的資料列', async () => {
    expect((await runImport()).code).toBe(0);

    expect(await rows('SELECT count(*)::int FROM members')).toEqual([[33]]);
    expect(
      await rows(`SELECT m.name FROM season_members sm JOIN seasons s ON s.id = sm.season_id
        JOIN members m ON m.id = sm.member_id WHERE s.name = '2026-Q1' ORDER BY sm.id LIMIT 3`),
    ).toEqual([['測丙'], ['測甲'], ['球友01']]);
    expect(
      await rows(`SELECT a.date::text, COALESCE(m.name, m.line_display_name), g.seq FROM guests g
        JOIN activities a ON a.id = g.activity_id JOIN members m ON m.id = g.member_id ORDER BY g.id`),
    ).toEqual([
      ['2026-01-03', '測甲', 1],
      ['2026-01-03', '測甲', 2],
      ['2026-01-03', '測丁', 1],
      ['2026-01-03', '戊暱稱', 1],
      ['2026-01-17', '戊暱稱', 2],
      ['2026-01-17', '測丁', 2],
      ['2026-01-17', '測丁', 1],
      ['2026-05-02', '測乙', 1],
    ]);
    expect(await rows("SELECT type, start_time::text, note FROM activities WHERE date IN ('2026-01-10', '2026-01-17') ORDER BY date")).toEqual([
      ['打球暫停', '20:00:00', '過年停打\n繳費截止'],
      ['打球', '19:00:00', null],
    ]);
    expect(await rows('SELECT category, amount FROM transactions ORDER BY id')).toEqual([
      ['季租繳費', 2000],
      ['季租繳費', 2100],
      ['季租繳費', 2100],
      ['場地費', -10800],
      ['場地費', -10800],
    ]);
    // 後台登入帳號不能被清掉
    expect(await rows('SELECT count(*)::int FROM users')).toEqual([[1]]);
  });

  it('重跑一次結果一樣', async () => {
    const dump = async () => [await rows('SELECT * FROM guests ORDER BY id'), await rows('SELECT * FROM season_members ORDER BY id')];
    const [guests, members] = await dump();
    await runImport();
    const [guestsAgain, membersAgain] = await dump();
    expect(membersAgain).toEqual(members);
    expect(guestsAgain.map((r) => r.slice(0, 4))).toEqual(guests.map((r) => r.slice(0, 4)));
  });

  it('對帳通過，列出沒匯入的零打和預期中的差異', async () => {
    const { code, output } = await runReconcile();
    expect(output).toContain('對帳通過');
    expect(output).toContain('2026-01-17「神秘客」');
    expect(output).toContain('「老王」顯示成「測丁 (2)」（guest-map 指定）');
    expect(code).toBe(0);
  });

  it('沒加 --allow-past-display-diff 時，過去活動的顯示名差異也算失敗', async () => {
    const { code, output } = await runReconcile([]);
    expect(output).toContain('2026-01-17：「測丁的朋友」顯示成「測丁」');
    expect(code).toBe(1);
  });

  it('還沒到的活動顯示名不同時，加了旗標也失敗', async () => {
    const data = snapshot();
    data.calendar.at(-1)!.properties = day('x', '2026-05-02', { season: 's-q2', guests: ['測乙'], absentees: ['p-b'] }).properties;
    await runImport([], data);
    const { code, output } = await runReconcile(['--allow-past-display-diff'], data);
    expect(output).toContain('2026-05-02：「測乙」顯示成「測乙的朋友」');
    expect(code).toBe(1);
    await runImport();
  });

  it.each([
    ['改掉一筆零打序號', 'UPDATE guests SET seq = 9 WHERE id = 2', '不符 每個活動的零打顯示名'],
    ['刪掉一位報名人', 'DELETE FROM season_members WHERE id = 1', '不符 每季的報名人'],
    ['刪掉一筆請假', 'DELETE FROM leaves WHERE id = 1', '不符 每個活動的請假人'],
    ['刪掉一筆繳費', "DELETE FROM transactions WHERE member_id = 1 AND category = '季租繳費'", '不符 欠費名單'],
    ['改掉一個金額', 'UPDATE transactions SET amount = 1 WHERE id = (SELECT max(id) FROM transactions)', '不符 每張表的欄位內容和順序'],
    ['改掉公告內容', "UPDATE announcements SET body_markdown = 'x' WHERE key = 'INTRODUCE'", '不符 每張表的欄位內容和順序'],
    ['發言次數變多', 'UPDATE members SET message_count = 99 WHERE id = 1', '不符 發言次數'],
  ])('%s → 對帳失敗', async (_name, corrupt, expected) => {
    await runImport();
    await database.query(corrupt);
    const { code, output } = await runReconcile();
    expect(output).toContain(expected);
    expect(output).toContain('對帳失敗');
    expect(code).toBe(1);
  });

  it('匯入後有人又發言，只提醒不算失敗', async () => {
    await runImport();
    await database.query(`UPDATE members SET message_count = 11 WHERE line_user_id = '${lineId('a')}'`);
    const { code, output } = await runReconcile();
    expect(output).toContain('1 人在匯入後又有發言');
    expect(code).toBe(0);
  });

  it('有阻擋問題時不寫入，原本的資料留著', async () => {
    await runImport();
    const data = snapshot();
    data.people.push(person('p-dup', '測甲'));
    const { code, output } = await runImport([], data);
    expect(output).toContain('沒有寫入資料庫');
    expect(code).toBe(1);
    expect(await rows('SELECT count(*)::int FROM members')).toEqual([[33]]);
  });

  it('寫到一半失敗時整批 rollback', async () => {
    await runImport();
    await database.query("ALTER TABLE guests ADD CONSTRAINT test_reject CHECK (seq < 2) NOT VALID");
    await expect(runImport()).rejects.toThrow(/test_reject/);
    await database.query('ALTER TABLE guests DROP CONSTRAINT test_reject');
    expect(await rows('SELECT count(*)::int FROM guests')).toEqual([[8]]);
    expect((await runReconcile()).code).toBe(0);
  });
});
