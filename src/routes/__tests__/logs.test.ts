import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import vm from 'node:vm';

const { getR2SyncStatusMock } = vi.hoisted(() => ({
  getR2SyncStatusMock: vi.fn().mockReturnValue({ enabled: false }),
}));

vi.mock('../../utils/log-upload.js', () => ({
  getR2SyncStatus: getR2SyncStatusMock,
}));

vi.mock('../../schedulers/read-cache-refresh.js', () => ({
  clearAndReloadReadCaches: vi.fn().mockResolvedValue({ users: 33, people: 41 }),
}));

vi.mock('../../utils/log-reader.js', () => ({
  MAX_WINDOW_DAYS: 7,
  readRecentLogs: vi.fn().mockResolvedValue([
    {
      level: 30,
      // 2024-01-01T00:00:00Z -> Asia/Taipei is UTC+8, no DST
      time: Date.UTC(2024, 0, 1, 0, 0, 0),
      msg: 'hello world',
      reqId: 'req-1',
    },
    {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 1),
      msg: 'Notion API request',
      method: 'GET',
      path: '/pages/abc',
      db: 'people',
      purpose: '查詢成員姓名與繳費狀態',
      reqId: 'req-2',
    },
    {
      level: 20,
      time: Date.UTC(2024, 0, 1, 0, 0, 2),
      msg: 'Notion API request payload',
      method: 'GET',
      path: '/pages/abc',
      db: 'people',
      reqId: 'req-2',
    },
    // A fully paired LINE reply (start + debug payload + sent), simulating
    // LOG_LEVEL=debug capturing everything.
    {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 3),
      msg: 'LINE reply',
      method: 'POST',
      path: '/v2/bot/message/reply',
      sendId: 's-a',
      reqId: 'req-5',
    },
    {
      level: 20,
      time: Date.UTC(2024, 0, 1, 0, 0, 4),
      msg: 'LINE reply payload',
      sendId: 's-a',
      messages: ['測試訊息內容A'],
      reqId: 'req-5',
    },
    {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 5),
      msg: 'LINE reply sent',
      sendId: 's-a',
      reqId: 'req-5',
    },
    // A LINE reply with no debug payload line, simulating the default
    // LOG_LEVEL=info where the payload line was never captured.
    {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 6),
      msg: 'LINE reply',
      method: 'POST',
      path: '/v2/bot/message/reply',
      sendId: 's-b',
      reqId: 'req-6',
    },
    {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 7),
      msg: 'LINE reply sent',
      sendId: 's-b',
      reqId: 'req-6',
    },
  ]),
}));

import { readRecentLogs } from '../../utils/log-reader.js';
import { clearAndReloadReadCaches } from '../../schedulers/read-cache-refresh.js';
import { createLogsRouter } from '../logs.js';

async function getLogsHtml(): Promise<string> {
  const app = express();
  app.use('/logs', createLogsRouter('/unused/because/reader/is/mocked'));
  const res = await request(app).get('/logs').query({ token: process.env['LOGS_ACCESS_TOKEN'] });
  expect(res.status).toBe(200);
  return res.text;
}

// 頁面載入時只有第一筆（最新一筆）事件內嵌完整明細，其餘事件的明細要靠
// `?detail=<key>` 現組現拿（見 `routes/logs.ts` 的 `lazyDetailPlaceholderHtml`
// 說明）——測試某個特定 reqId/系統事件的詳情頁內容時，用這個而不是
// `getLogsHtml()`，否則除了最新那一筆以外都只會拿到空殼。呼叫這個函式會讓
// `readRecentLogs` 被再呼叫一次；測試如果用 `mockResolvedValueOnce` 模擬固
// 定資料，且同一個測試需要查好幾個不同事件的詳情，要把 `mockResolvedValueOnce`
// 疊加對應次數（一次 `getLogsHtml()`/`getEventDetailHtml()` 各算一次呼叫）。
async function getEventDetailHtml(key: string, extraQuery: Record<string, string> = {}): Promise<string> {
  const app = express();
  app.use('/logs', createLogsRouter('/unused/because/reader/is/mocked'));
  const res = await request(app)
    .get('/logs')
    .query({ token: process.env['LOGS_ACCESS_TOKEN'], detail: key, ...extraQuery });
  expect(res.status).toBe(200);
  return res.text;
}

async function getLogsText(extraQuery: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const app = express();
  app.use('/logs', createLogsRouter('/unused/because/reader/is/mocked'));
  const res = await request(app)
    .get('/logs')
    .query({ token: process.env['LOGS_ACCESS_TOKEN'], format: 'text', ...extraQuery });
  return { status: res.status, text: res.text };
}

describe('createLogsRouter', () => {
  it('renders each reqId as its own event card, in Asia/Taipei time', async () => {
    const html = await getLogsHtml();

    // 4 個不同的 reqId（req-1/req-2/req-5/req-6）應該各自變成獨立的事件卡片。
    const itemCount = (html.match(/class="ev-item"/g) ?? []).length;
    expect(itemCount).toBe(4);

    // 2024-01-01T00:00:00Z + 8h = 2024-01-01 08:00:00 Taipei time
    const detail = await getEventDetailHtml('req-1');
    expect(detail).toContain('2024-01-01 08:00:00');
  });

  it('uses the Notion call purpose as the timeline step title and shows the endpoint path', async () => {
    const html = await getEventDetailHtml('req-2');

    expect(html).toContain('查詢成員姓名與繳費狀態');
    // GET /pages/{id} calls carry no database ID in their path, so path is
    // the only thing that identifies the actual endpoint hit.
    expect(html).toContain('<span class="tl-path">GET /pages/abc</span>');
  });

  it('shows a database query as a 資料庫呼叫 step with its purpose, SQL, params and rows', async () => {
    const events = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-db', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-db', msg: 'DB query', sql: 'SELECT body_markdown FROM announcements WHERE key = $1', callId: 'd1', purpose: '查詢公告' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-db', msg: 'DB query payload', params: ['INTRODUCE'], callId: 'd1' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-db', msg: 'DB query done', callId: 'd1', durationMs: 3 },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 4), reqId: 'req-db', msg: 'DB query rows', rows: [{ body_markdown: '自我介紹內文' }], callId: 'd1' },
    ];
    vi.mocked(readRecentLogs).mockResolvedValueOnce(events).mockResolvedValueOnce(events);

    const html = await getLogsHtml();
    expect(html).toContain('<span class="tl-path">SELECT body_markdown FROM announcements WHERE key = $1</span>');
    expect(html).toContain('查詢公告');
    expect(html).toContain('參數: [&quot;INTRODUCE&quot;]');
    expect(html).toContain('自我介紹內文');
    expect(html).not.toContain('Notion API 呼叫');

    const { text } = await getLogsText({ reqId: 'req-db' });
    expect(text).toContain('參數: ["INTRODUCE"]');
  });

  it('marks a failed database query as 資料庫呼叫失敗', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-dberr', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-dberr', msg: 'DB query', sql: 'SELECT 1', callId: 'd2' },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-dberr', msg: 'DB query failed', sql: 'SELECT 1', callId: 'd2', durationMs: 5, err: { message: 'connect ECONNREFUSED' } },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-dberr" data-status="error"');
    expect(html).toContain('資料庫呼叫失敗');
    expect(html).not.toContain('Notion API 失敗');
  });

  it('shows a "尚無回應記錄" note for a Notion call with no captured response', async () => {
    const html = await getEventDetailHtml('req-2');
    expect(html).toContain('尚無回應記錄');
  });

  it('shows the LINE reply message content for a fully paired reply', async () => {
    const html = await getEventDetailHtml('req-5');

    expect(html).toContain('POST /v2/bot/message/reply');
    expect(html).toContain('測試訊息內容A');
    expect(html).toContain('Dobby 送給使用者的訊息');
  });

  it('shows the LOG_LEVEL=debug hint instead of message content for a LINE reply with no captured payload', async () => {
    const html = await getLogsHtml();
    expect(html).toContain('開 LOG_LEVEL=debug 才能看到訊息內容');
  });

  it('lets a timeline step with detail be expanded via a click handler', async () => {
    const html = await getLogsHtml();
    expect(html).toContain('tl-expandable');
    expect(html).toContain("this.classList.toggle('expanded')");
    expect(html).toContain('class="tl-detail"');
  });

  // 決定 1（沿用）：通用渲染器——不認識的 log 訊息不需要程式碼另外處理，
  // 額外欄位還是會顯示出來，不用點開任何東西。
  it('shows non-meta fields on an unrecognized log line without needing to expand it (generic renderer)', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        msg: 'handleMessage',
        reqId: 'req-1',
        userId: 'u1',
        text: '@Dobby +1',
        isAdmin: false,
        sourceType: 'group',
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('handleMessage');
    expect(html).toContain('text: @Dobby +1');
  });

  it('does not render meta fields (level/time/msg/reqId/pid/hostname) in the generic note', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        msg: 'plain event with no extra fields',
        reqId: 'req-1',
        pid: 123,
        hostname: 'host-a',
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('plain event with no extra fields');
    expect(html).not.toContain('pid:');
    expect(html).not.toContain('hostname:');
  });

  it('formats an array extra-field value as "a / b" and an object value as its JSON string', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        msg: 'multi-value event',
        reqId: 'req-1',
        tags: ['a', 'b'],
        meta: { x: 1 },
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('tags: a / b');
    expect(html).toContain(JSON.stringify({ x: 1 }).replace(/"/g, '&quot;'));
  });

  it('skips null/undefined extra-field values entirely instead of rendering a "null" note', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        msg: 'nullable-fields event',
        reqId: 'req-1',
        maybeNull: null,
        maybeUndefined: undefined,
        present: 'yes',
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('present: yes');
    // maybeNull/maybeUndefined 完全不會出現在通用渲染器的 note 裡（格式是
    // "key: value"）——雖然「看原始 log」的完整 JSON 傾印仍然會保留
    // maybeNull（值是 null），所以驗證的是沒有以它為 key 的 note，而不是
    // 裸字串完全不出現。
    expect(html).not.toContain('maybeNull:');
    expect(html).not.toContain('maybeUndefined:');
  });

  // 決定 3（沿用）：時間軸每一步的等級色標，來源同一份 LEVEL_COLORS。
  it('gives timeline dots different colors based on level', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'boom', reqId: 'req-err' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'ok', reqId: 'req-info' },
    ]);

    const html = await getLogsHtml();

    // error 跟 info 兩種等級的色碼不一樣，避免退化成「加了 style 屬性但值都一樣」的假通過
    expect(html).toContain('background:#e0807f'); // error
    expect(html).toContain('background:#34d399'); // info

    // 兩個獨立 reqId 應該各自的狀態圓點顏色也對應到同一組 STATUS_COLORS
    expect(html).toContain('data-status="error"');
    expect(html).toContain('data-status="ok"');
  });

  // 'Reply failed, no fallback available (no groupId for push)' 是改名前的
  // 字串，舊 log 檔（本機 7 天、R2 備份）裡還有，要照樣判成失敗。
  it.each([
    ['current', 'Reply failed'],
    ['legacy', 'Reply failed, no fallback available (no groupId for push)'],
  ])('treats a failed LINE reply (%s message) as an "error" status event even though the underlying log level is warn', async (_label, failureMsg) => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-fail', msg: 'Processing event' },
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        msg: 'LINE reply',
        method: 'POST',
        path: '/v2/bot/message/reply',
        sendId: 's-fail',
        reqId: 'req-fail',
      },
      {
        level: 40, // logged at warn, not error
        time: Date.UTC(2024, 0, 1, 0, 0, 2),
        msg: failureMsg,
        err: { message: 'Invalid reply token' },
        sendId: 's-fail',
        reqId: 'req-fail',
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-status="error"');
    expect(html).toContain('LINE 回覆失敗');
    expect(html).toContain('Invalid reply token');
  });

  it('marks an event with no "Processing event" start as scheduled (排程), and keeps distinct reqIds as separate events', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), msg: 'Starting display name batch update', reqId: 'sched-1' },
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 5), msg: 'Display name update complete', updated: 2, reqId: 'sched-1' },
      { level: 30, time: Date.UTC(2024, 1, 1, 4, 0, 0), msg: 'Starting display name batch update', reqId: 'sched-2' },
    ]);

    const html = await getLogsHtml();

    expect((html.match(/data-bucket="cron"/g) ?? []).length).toBe(2);
    expect(html).toContain('Display name update complete');
    expect(html).toContain('updated: 2');
  });

  it('renders a mask toggle that swaps the raw userId for a masked version (both rendered, CSS-toggled)', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'user', reqId: 'req-u', msg: 'Processing event' },
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        msg: 'handleMessage',
        userId: 'U1234567890abcdef1234567890abcdef',
        reqId: 'req-u',
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('class="masked"'); // body starts masked
    expect(html).toContain('U1234●●●●●●def'); // masked span
    expect(html).toContain('U1234567890abcdef1234567890abcdef'); // plain span (still present, CSS-hidden)
    expect(html).toContain('toggleMask()');
  });

  describe('使用者／對象欄位', () => {
    const ADMIN = 'Uadmin0000000000000000000000000001';
    // 管理員代報 `+1 @小華`：userId 來自 handleMessage（管理員本人），
    // targetDisplayName 來自 Registration handler outcome（被報名的小華）。
    // Registration handler outcome 故意排在 profile detail 前面——舊做法抓「第一筆
    // 有 targetDisplayName ?? displayName 的 log」，會把小華的名字接在管理員
    // 的 userId 後面。
    const proxyRegistration = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-proxy', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-proxy', msg: 'Processing event detail', source: { type: 'group', groupId: 'C1', userId: ADMIN }, message: { type: 'text', text: '@Dobby +1 @小華' } },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-proxy', msg: 'handleMessage', userId: ADMIN, text: '@Dobby +1 @小華', isAdmin: true },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-proxy', msg: 'Registration handler outcome', outcome: 'added', date: '2024-01-06', requestedDelta: 1, targetDisplayName: '小華' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 4), reqId: 'req-proxy', msg: 'LINE get profile detail', userId: ADMIN, groupId: 'C1', displayName: '管理員阿明' },
    ];

    it('takes the 使用者 name and userId from the same person, and shows a proxy target separately as 對象', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(proxyRegistration);
      const { text } = await getLogsText({ reqId: 'req-proxy' });

      expect(text).toContain(`使用者: 管理員阿明 (${ADMIN})`);
      expect(text).toContain('對象: 小華');
      expect(text).not.toContain('使用者: 小華');
    });

    it('renders 對象 on the card and detail page, keeps the userId masked, and makes the target name searchable', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(proxyRegistration);
      const html = await getLogsHtml();

      expect(html).toContain('<span class="ev-name">管理員阿明</span>');
      expect(html).toContain('<span class="ev-target">對象 小華</span>');
      expect(html).toContain('<span class="detail-field-label">對象</span>');
      expect(html).toContain('<span class="id-masked">Uadmi●●●●●●001</span>');
      const card = html.match(/<div class="ev-item" data-key="req-proxy"[^>]*>/)?.[0] ?? '';
      expect(card).toContain('小華');
      expect(card).toContain('管理員阿明');
      expect(card).toContain(ADMIN.toLowerCase());
    });

    it('shows only the userId when no log carries that same user\'s display name, instead of borrowing someone else\'s', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-noname', msg: 'Processing event' },
        { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-noname', msg: 'LINE get profile detail', userId: 'Uother', displayName: '別人' },
        { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-noname', msg: 'handleMessage', userId: ADMIN, text: 'hi' },
      ]);
      const { text } = await getLogsText({ reqId: 'req-noname' });

      expect(text).toContain(`使用者: (${ADMIN})`);
      expect(text).not.toContain('使用者: 別人');
    });

    it('does not show a 使用者 field for a display-name batch run, even though its logs carry several users\' userId/displayName', async () => {
      const batch = [
        { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), msg: 'Starting display name batch update', reqId: 'sched-dn' },
        { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 1), msg: 'Skipping display name update: user has no known groups', userId: 'Uaaaa', reqId: 'sched-dn' },
        { level: 20, time: Date.UTC(2024, 0, 1, 4, 0, 2), msg: 'LINE get profile detail', userId: 'Ubbbb', groupId: 'C1', displayName: 'B 的名字', reqId: 'sched-dn' },
        { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 3), msg: 'Display name update complete', updated: 1, skipped: 1, failed: 0, total: 2, reqId: 'sched-dn' },
      ];
      vi.mocked(readRecentLogs).mockResolvedValueOnce(batch);
      const html = await getLogsHtml();
      vi.mocked(readRecentLogs).mockResolvedValueOnce(batch);
      const { text } = await getLogsText({ reqId: 'sched-dn' });

      expect(html).not.toContain('class="ev-item-meta"');
      expect(html).not.toContain('<span class="detail-field-label">使用者</span>');
      expect(text).not.toContain('使用者:');
    });
  });

  // 決定：groupId 跟 userId 一樣是 PII，套用同一套遮蔽機制（id-masked/
  // id-plain 由全域 toggleMask() 控制），不因為設計稿 mockup 明碼顯示就
  // 跳過遮蔽。
  it('shows a masked/plain 群組 ID field when "Processing event detail" carries source.groupId', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-group', msg: 'Processing event' },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        reqId: 'req-group',
        msg: 'Processing event detail',
        source: { type: 'group', groupId: 'C1234567890abcdef1234567890abcdef' },
        message: { type: 'text', text: '報名' },
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('群組 ID');
    // 遮蔽規則跟 userId 一樣：開頭 5 碼 + 6 個● + 結尾 3 碼
    expect(html).toContain('<span class="id-masked">C1234●●●●●●def</span>');
    expect(html).toContain('<span class="id-plain">C1234567890abcdef1234567890abcdef</span>');
  });

  it('does not render a 群組 ID field at all when there is no groupId info (LOG_LEVEL=info, no detail line)', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-nogroup', msg: 'Processing event' },
    ]);

    const html = await getLogsHtml();

    expect(html).not.toContain('群組 ID');
  });

  it('renders a footer with real "raw log" / "copy JSON" actions wired to that event\'s own raw entries', async () => {
    const html = await getEventDetailHtml('req-5');

    expect(html).toContain('看這筆的原始 log');
    expect(html).toContain('複製 JSON');
    expect(html).toContain('copyRawJson(');
    expect(html).toContain('class="raw-json hidden" id="raw-req-5"');
    expect(html).toContain('測試訊息內容A'); // raw JSON for req-5 includes its own payload
  });

  it('renders search input and the five tabs (全部/需要注意/訊息/排程/系統)', async () => {
    const html = await getLogsHtml();

    expect(html).toContain('id="search"');
    expect(html).toContain('全部');
    expect(html).toContain('需要注意');
    expect(html).toContain('訊息');
    expect(html).toContain('排程');
    expect(html).toContain('系統');
  });

  it('shows each tab\'s own event count as a badge (全部/需要注意 plus per-bucket 訊息/排程/系統), not a separate "共 N 筆" line', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      // 訊息 bucket ×2（各自獨立 reqId，各算一筆事件；要有 `Processing event`
      // 開頭才會被歸類成訊息而不是排程，見下面「classifies a command-shaped
      // message」測試同樣的寫法）
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-a', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), type: 'message', sourceType: 'group', reqId: 'req-b', msg: 'Processing event' },
      // 排程 bucket ×1
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), msg: 'Starting display name batch update', reqId: 'sched-1' },
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 5), msg: 'Display name update complete', updated: 2, reqId: 'sched-1' },
      // 系統 bucket ×2（一筆正常、一筆 error，用來驗證「需要注意」跟著算對）
      { level: 30, time: Date.UTC(2024, 0, 1, 5, 0, 0), msg: 'Some background job finished' },
      { level: 50, time: Date.UTC(2024, 0, 1, 5, 0, 1), msg: 'Some background job failed', err: 'boom' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('全部<span class="tab-count">5</span>');
    expect(html).toContain('需要注意<span class="tab-count">1</span>');
    expect(html).toContain('訊息<span class="tab-count">2</span>');
    expect(html).toContain('排程<span class="tab-count">1</span>');
    expect(html).toContain('系統<span class="tab-count">2</span>');
    expect(html).not.toContain('共 5 筆');
    expect(html).not.toContain('1 筆需要注意');
  });

  it('classifies a command-shaped message (Routing command) as kind=command, and a non-command message as kind=chat', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-cmd', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-cmd', msg: 'Routing command', command: { type: 'registration' }, isAdmin: false },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), type: 'message', sourceType: 'group', reqId: 'req-chat', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-chat', msg: 'Auto-reply lookup', text: 'hi', matched: false, reply: null },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-cmd"');
    expect(html).toMatch(/data-key="req-cmd"[^>]*>[\s\S]*?指令/);
    expect(html).toContain('data-key="req-chat"');
    expect(html).toMatch(/data-key="req-chat"[^>]*>[\s\S]*?對話/);
  });

  // LOG_LEVEL=info 時沒有 debug 層的 `Routing command`／`Auto-reply lookup`。
  // 閒聊一樣會查 USERS（有 Notion 呼叫），舊的 fallback 會把它判成指令、沒回
  // 覆再被標成警告；`message-handler.ts` 的 info 摘要 `Message classified`
  // 要優先於那個 fallback。
  describe('info-level message classification (Message classified summary)', () => {
    function usersLookup(reqId: string, second: number) {
      return [
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, second), reqId, msg: 'Notion API request', method: 'POST', path: '/databases/users-db/query', db: 'users', purpose: '查詢使用者' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, second + 1), reqId, msg: 'Notion API response', method: 'POST', path: '/databases/users-db/query', db: 'users', durationMs: 120 },
      ];
    }

    it('treats chat with a USERS lookup but no reply as 對話/完成, not 指令/警告', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-info-chat', msg: 'Processing event' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-info-chat', msg: 'Message classified', isCommand: false },
        ...usersLookup('req-info-chat', 2),
      ]);

      const { text } = await getLogsText({ reqId: 'req-info-chat' });

      expect(text).toContain('狀態: 完成');
      expect(text).toContain('類型: 對話');
      expect(text).toContain('來自: 對話（非指令）');
    });

    it('treats a command as 指令 and shows its commandType in 來自 without the debug Routing command line', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-info-cmd', msg: 'Processing event' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-info-cmd', msg: 'Message classified', isCommand: true, parsed: true, commandType: 'registration' },
        ...usersLookup('req-info-cmd', 2),
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 4), reqId: 'req-info-cmd', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-ic' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 5), reqId: 'req-info-cmd', msg: 'LINE reply sent', sendId: 's-ic' },
      ]);

      const { text } = await getLogsText({ reqId: 'req-info-cmd' });

      expect(text).toContain('類型: 指令');
      expect(text).toContain('狀態: 完成');
      expect(text).toContain('來自: registration');
    });

    it('keeps the old Notion-call fallback for log files written before the summary line existed', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-old-info', msg: 'Processing event' },
        ...usersLookup('req-old-info', 1),
      ]);

      const { text } = await getLogsText({ reqId: 'req-old-info' });

      expect(text).toContain('類型: 指令');
      expect(text).toContain('狀態: 警告');
      expect(text).toContain('來自: （未知，需要 LOG_LEVEL=debug）');
    });

    it('treats messages ignored by message-handler (no userId / not text) as 對話/完成', async () => {
      const entries = [
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-no-uid', msg: 'Processing event' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-no-uid', msg: 'Message ignored: no userId', sourceType: 'group' },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), type: 'message', sourceType: 'group', reqId: 'req-sticker', msg: 'Processing event' },
        { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-sticker', msg: 'Message ignored: not text', messageType: 'sticker' },
      ];
      vi.mocked(readRecentLogs).mockResolvedValueOnce(entries).mockResolvedValueOnce(entries);

      const noUid = (await getLogsText({ reqId: 'req-no-uid' })).text;
      const sticker = (await getLogsText({ reqId: 'req-sticker' })).text;

      for (const text of [noUid, sticker]) {
        expect(text).toContain('類型: 對話');
        expect(text).toContain('狀態: 完成');
      }
    });
  });

  it('treats a command-shaped message that never sent a reply as "warn" (沒看懂)', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-parsefail', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-parsefail', msg: 'Message looks like command but failed to parse', text: '@Dobby 報名下禮拜三' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-parsefail" data-status="warn"');
  });

  it('downgrades a known non-fatal fallback (profile lookup failure) to "degraded" instead of "error", with an explanation banner', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'memberJoined', sourceType: 'group', reqId: 'req-degraded', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-degraded', msg: 'Could not get user profile', method: 'GET', path: '/v2/bot/group/{groupId}/member/{userId}' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-degraded', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-d' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-degraded', msg: 'LINE reply sent', sendId: 's-d' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-degraded" data-status="degraded"');
    expect(html).toContain('完成（有降級）');
    expect(html).toContain('degraded-banner');
    expect(html).toContain('Could not get user profile —');
  });

  it('marks a non-blocking path whose Notion call hit a network error (no HTTP status) as "error", not "degraded"', async () => {
    // notion-fetch.ts 在 fetch 本身丟錯時（DNS 失敗、連線中斷）也會記
    // 'Notion API error'，只是沒有 status。這一步要被標成失敗，事件狀態走
    // groupStatus() 規則 1，不能落到 'User tracking failed (non-blocking)'
    // 的降級判斷。
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-neterr', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-neterr', msg: 'Notion API request', method: 'POST', path: '/databases/users/query', db: 'users' },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-neterr', msg: 'Notion API error', method: 'POST', path: '/databases/users/query', db: 'users', durationMs: 12, err: { type: 'TypeError', message: 'fetch failed; getaddrinfo ENOTFOUND api.notion.com' } },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-neterr', msg: 'User tracking failed (non-blocking)', err: { message: 'fetch failed' } },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 4), reqId: 'req-neterr', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-net' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 5), reqId: 'req-neterr', msg: 'LINE reply sent', sendId: 's-net' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-neterr" data-status="error"');
    expect(html).toContain('Notion API 失敗');
    expect(html).toContain('Notion API 呼叫失敗');
    expect(html).not.toContain('Notion API 呼叫失敗 · HTTP');
    expect(html).not.toContain('尚無回應記錄');
  });

  // 降級訊息的 log level 不代表嚴重程度：buildMemberJoinedWelcome 那筆是
  // logger.error，但歡迎訊息有正常送出，要維持「完成（有降級）」而不是
  // 「失敗」。上面那個測試用的是 info 等級的降級訊息，抓不到「error 判斷
  // 被搬到降級判斷之前、卻忘了排除降級訊息」這種回歸。
  // trackUser 是 fire-and-forget，它的 mutex 摘要（key 帶 userId）會在
  // `Event processed` 之後才寫出；不能讓它變成卡片預覽，否則列表上會明文露出
  // 本該遮蔽的 userId。
  it('does not use the trailing Mutex task finished line (userId in key) as the card preview', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-chat', msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-chat', msg: 'Message classified', isCommand: false },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-chat', msg: 'Event processed', type: 'message', durationMs: 5 },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-chat', msg: 'Notion API request', method: 'PATCH', path: '/pages/p1', db: 'users', callId: 'c1' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 4), reqId: 'req-chat', msg: 'Notion API response', method: 'PATCH', path: '/pages/p1', db: 'users', callId: 'c1', durationMs: 300 },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 5), reqId: 'req-chat', msg: 'Mutex task finished', key: 'user-track-Uabcdef1234567890', queuedAhead: 0, waitMs: 0, heldMs: 900, callerTimedOut: false, fnFailed: false },
    ]);

    const html = await getLogsHtml();

    const preview = html.match(/<div class="ev-preview[^"]*">([^<]*)<\/div>/)?.[1] ?? '';
    expect(preview).toContain('Event processed');
    expect(preview).not.toContain('Uabcdef1234567890');
  });

  it('keeps an error-level degradation message (buildMemberJoinedWelcome fallback) as "degraded", not "error"', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'memberJoined', sourceType: 'group', reqId: 'req-welcome', msg: 'Processing event' },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-welcome', msg: 'buildMemberJoinedWelcome error, using fallback', err: { message: 'boom' } },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-welcome', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-w' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-welcome', msg: 'LINE reply sent', sendId: 's-w' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-welcome" data-status="degraded"');
  });

  // 指令處理中途丟出、沒被 handler 自己接住的例外：event-router.ts 記一行
  // error 等級的 `Error handling event`，而且因為沒有回覆，以前會先被「指令
  // 沒回覆 → 警告」攔下，在「需要注意」裡看起來跟打錯字一樣。
  it('treats a command that never replied but logged a non-degradation error as "error", not "warn"', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-crash', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-crash', msg: 'Routing command', command: { type: 'registration' }, isAdmin: false },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-crash', msg: 'Error handling event', err: { message: 'fetch failed' }, eventType: 'message' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-crash" data-status="error"');
  });

  // 降級訊息要「逐行」排除，不能「事件裡有降級訊息就跳過整個 error 檢查」：
  // 同時有 `User tracking failed (non-blocking)` 跟 `Error handling event`
  // 的指令事件，真正的錯誤是後者，要判成失敗。
  it('treats an event with both a degradation message and a separate real error as "error"', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-mixed', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), reqId: 'req-mixed', msg: 'Routing command', command: { type: 'leave' }, isAdmin: false },
      { level: 40, time: Date.UTC(2024, 0, 1, 0, 0, 2), reqId: 'req-mixed', msg: 'User tracking failed (non-blocking)', err: { message: 'timeout' } },
      { level: 50, time: Date.UTC(2024, 0, 1, 0, 0, 3), reqId: 'req-mixed', msg: 'Error handling event', err: { message: 'fetch failed' }, eventType: 'message' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('data-key="req-mixed" data-status="error"');
  });

  it('renders a proportional batch-result chart for a scheduled job summary with 2+ numeric fields, excluding "total"', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), reqId: 'sched-batch', msg: 'Starting display name batch update' },
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 5), reqId: 'sched-batch', msg: 'Display name update complete', updated: 24, skipped: 3, failed: 2, total: 29 },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('class="batch-section"');
    expect(html).toContain('batch-stat-label">updated<');
    expect(html).toContain('24 / 29');
    // total 本身不是一根獨立的比例條
    expect(html).not.toContain('batch-stat-label">total<');
  });

  it('draws display-name "unchanged"/"noUserId" counts as their own gray bars, so a run that updated 1 of 30 is not shown as 100%', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), reqId: 'sched-batch2', msg: 'Starting display name batch update' },
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 4, 0, 5),
        reqId: 'sched-batch2',
        msg: 'Display name update complete',
        updated: 1,
        unchanged: 26,
        skipped: 2,
        failed: 0,
        noUserId: 1,
        total: 30,
      },
    ]);

    const html = await getLogsHtml();

    // 分母是各欄位加總（= total），不是只有 updated 自己
    expect(html).toContain('batch-stat-label">updated</span><span class="batch-stat-value">1 / 30<');
    // 名稱不含 fail/success 關鍵字的欄位畫灰色
    expect(html).toContain('background:#595d6c"></span><span class="batch-stat-label">unchanged<');
    expect(html).toContain('background:#595d6c"></span><span class="batch-stat-label">noUserId<');
  });

  it('does not render a batch chart when the summary log only has one numeric field', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), reqId: 'sched-single', msg: 'Weekly push aborted: DOBBY_GROUP_IDS is not set' },
    ]);

    const html = await getLogsHtml();

    expect(html).not.toContain('class="batch-section"');
  });

  // 週報中止的訊息把原因接在冒號後面，「來自」要用前綴比對才認得出是 weekly-push；
  // getEventOccupancy 在摘要行之前記的 info 也不能搶走標題。
  it('titles an aborted weekly push by its own summary line and attributes it to weekly-push', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 0), reqId: 'sched-abort', msg: 'Event occupancy unavailable: no event or season for date', date: '2024-01-06', hasEvent: false, hasSeason: true },
      { level: 50, time: Date.UTC(2024, 0, 1, 4, 0, 1), reqId: 'sched-abort', msg: 'Weekly push aborted: no calendar/season data for date', nextSaturday: '2024-01-06' },
    ]);

    const { text } = await getLogsText({ reqId: 'sched-abort' });

    expect(text).toContain('# Weekly push aborted: no calendar/season data for date');
    expect(text).not.toContain('# Event occupancy unavailable');
    expect(text).toContain('來自: weekly-push');
  });

  it('classifies a reqId-less HTTP-layer failure (e.g. webhook signature validation) as its own "system" event, separate from server lifecycle logs', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Server started', port: 3000 },
      { level: 40, time: Date.UTC(2024, 0, 1, 1, 0, 0), msg: 'LINE signature validation failed', err: { message: 'bad signature' }, path: '/webhook', method: 'POST' },
      { level: 40, time: Date.UTC(2024, 0, 1, 2, 0, 0), msg: 'LINE signature validation failed', err: { message: 'bad signature' }, path: '/webhook', method: 'POST' },
    ]);

    const html = await getLogsHtml();

    // 兩筆各自獨立成一個系統事件，不會因為都沒有 reqId 而被合併成一筆
    expect((html.match(/data-bucket="sys"/g) ?? []).length).toBe(2);
    // 伺服器啟動訊息不會被當成獨立事件列出（會變成分隔線，不是 ev-item）
    expect(html).not.toContain('Server started<');
    // 簽章驗證失敗確實發生在 HTTP 層，「來源」維持 POST /webhook
    expect(html).toContain('HTTP · POST /webhook');
  });

  it('gives each known "system" message its own accurate 來自/stepsHeading instead of a shared "index.ts 錯誤處理" label for everything', async () => {
    const entries = [
      { level: 40, time: Date.UTC(2024, 0, 1, 1, 0, 0), msg: 'LINE signature validation failed', err: { message: 'bad signature' }, path: '/webhook', method: 'POST' },
      { level: 30, time: Date.UTC(2024, 0, 1, 2, 0, 0), msg: 'Webhook received multiple events', eventCount: 2 },
      { level: 30, time: Date.UTC(2024, 0, 1, 3, 0, 0), msg: 'Some future system-level message nobody wrote a rule for yet' },
    ];
    // 「來自」欄位只在詳情頁顯示，不在清單卡片上——這裡要各自查三筆系統
    // 事件的詳情，每查一筆都會讓 readRecentLogs 被呼叫一次，所以要疊三次
    // mockResolvedValueOnce。系統事件的 key 是 `sys-<time>`（不是陣列位置，
    // 見 buildSystemEventView 的說明），直接從 entries 的 time 算出來，不
    // 要手動猜索引。
    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries).mockResolvedValueOnce(entries).mockResolvedValueOnce(entries);

    const html = (
      await Promise.all(entries.map((e) => getEventDetailHtml(`sys-${e.time}`)))
    ).join('');

    // 簽章驗證失敗維持原本的「index.ts 錯誤處理」文案
    expect(html).toContain('index.ts 錯誤處理');
    // 一次收到多筆事件是正常情況，不該被貼上「錯誤處理」標籤
    expect(html).toContain('webhook.ts');
    expect(html).not.toMatch(/webhook\.ts[^<]*錯誤處理/);
    // 完全沒對到規則的訊息，退回通用 fallback，不是憑空掉進某個已知文案
    expect(html).toContain('（未知系統來源）');
  });

  it('shows the one-time "R2 not configured" startup hint as a system event with the log-upload.ts origin', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 20, time: Date.UTC(2024, 0, 1, 1, 0, 0), msg: 'R2 not configured, log sync disabled' },
    ]);

    const html = await getLogsHtml();

    expect((html.match(/data-bucket="sys"/g) ?? []).length).toBe(1);
    expect(html).toContain('log-upload.ts（R2 未設定，啟動時提示一次，非錯誤）');
    expect(html).not.toContain('（未知系統來源）');
    // 「來源」要跟「來自：log-upload.ts」一致，是啟動時記的，不是 webhook 進來的
    expect(html).toContain('啟動 · log-upload.ts');
    expect(html).not.toContain('POST /webhook');
  });

  // 正式環境每次重啟都會記這兩行（啟動時、runWithContext 外面，沒有
  // reqId）；沒排除的話會變成兩張「來源：POST /webhook」的系統卡片，看起來
  // 像 webhook 出事。
  it('treats the two "... scheduler started" startup lines as lifecycle messages: no event cards, not counted, and the restart boundary still renders', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Received shutdown signal, closing server', signal: 'SIGTERM' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'Server closed, exiting' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 3), msg: 'Weekly push scheduler started' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 4), msg: 'Display name update scheduler started' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 5), msg: 'Server started', port: 3000 },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 6), msg: 'Weekly push scheduler started' },
    ]);

    const html = await getLogsHtml();

    expect(html).not.toContain('class="ev-item"');
    expect(html).not.toContain('data-bucket="sys"');
    expect(html).not.toContain('scheduler started');
    // 「共 N 筆」已經搬進「全部」標籤上的徽章（tab-count），不再是獨立文字
    expect(html).toContain('全部<span class="tab-count">0</span>');
    // 分隔線照常只有一條，而且 scheduler started 夾在關閉訊號跟 Server
    // started 之間，不會打斷兩者的配對
    expect((html.match(/class="ev-boundary"/g) ?? []).length).toBe(1);
    expect(html).toContain('SIGTERM · port 3000');
  });

  it('shows a neutral 來源 for an unknown reqId-less message instead of guessing POST /webhook, while known webhook system events keep HTTP · POST /webhook', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 1, 0, 0), msg: 'Deleted old log file', file: 'app.2023-12-01.1.log' },
    ]);

    const unknownHtml = await getLogsHtml();

    expect((unknownHtml.match(/data-bucket="sys"/g) ?? []).length).toBe(1);
    expect(unknownHtml).toContain('（未知系統來源）');
    expect(unknownHtml).toContain('<span class="ev-source">未知</span>');
    expect(unknownHtml).not.toContain('POST /webhook');

    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 40, time: Date.UTC(2024, 0, 1, 1, 0, 0), msg: 'LINE signature validation failed', err: { message: 'bad signature' }, path: '/webhook', method: 'POST' },
      { level: 30, time: Date.UTC(2024, 0, 1, 2, 0, 0), msg: 'Webhook received multiple events', eventCount: 2 },
    ]);

    const webhookHtml = await getLogsHtml();

    expect((webhookHtml.match(/<span class="ev-source">HTTP · POST \/webhook<\/span>/g) ?? []).length).toBe(2);
    expect(webhookHtml).not.toContain('<span class="ev-source">未知</span>');
  });

  // 之前只驗證過 event-router.ts 有沒有把 webhookEventId/isRedelivery 記
  // 進 log（見 event-router.test.ts），沒有驗證 /logs 頁面實際渲染出來的
  // HTML 裡看不看得到——這裡才是這兩個欄位真正「顯示給人看」的地方。
  it('shows webhookEventId on the 起點 step, and only shows the isRedelivery marker when it is actually true', async () => {
    const entries = [
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        type: 'message',
        sourceType: 'group',
        reqId: 'req-redelivered',
        webhookEventId: '01M31BEND6EPJ7FSWMDHC7BGRQ',
        isRedelivery: true,
        msg: 'Processing event',
      },
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 1, 0, 0),
        type: 'message',
        sourceType: 'group',
        reqId: 'req-normal',
        webhookEventId: '01M31XXXXXXXXXXXXXXXXXXXXX',
        isRedelivery: false,
        msg: 'Processing event',
      },
    ];
    // 兩筆各自要查一次詳情頁，各查一次都會讓 readRecentLogs 被呼叫一次。
    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries).mockResolvedValueOnce(entries);

    const html = (await getEventDetailHtml('req-redelivered')) + (await getEventDetailHtml('req-normal'));

    expect(html).toContain('webhookEventId: 01M31BEND6EPJ7FSWMDHC7BGRQ');
    expect(html).toContain('webhookEventId: 01M31XXXXXXXXXXXXXXXXXXXXX');
    // 只有真的被重送的那一筆才看得到重送標記，且用跟其他「值得注意」欄位
    // 一致的 warn 色塊，不是每一筆都印一次「isRedelivery: false」的雜訊
    expect(html).toContain('LINE 重送這筆事件');
    expect((html.match(/LINE 重送這筆事件/g) ?? []).length).toBe(1);
    expect(html).not.toContain('isRedelivery: false');
    expect(html).toContain('tl-note-warn');
  });

  // 回歸測試：startStepTimeline() 組的 note 曾經漏了 escapeHtml()，讓使用
  // 者傳的訊息內容跟 webhookEventId 原封不動塞進 HTML（XSS）。這裡故意用
  // 含有 <script>/雙引號 的字串驗證輸出裡看到的是跳脫過的實體，不是原始
  // 字元，以後這裡再退步會被這個測試抓到。
  it('escapes HTML-special characters in the 起點 step\'s note (message content and webhookEventId), not just other steps', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-xss', webhookEventId: '<img src=x onerror=alert(1)>', msg: 'Processing event' },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        reqId: 'req-xss',
        msg: 'Processing event detail',
        source: { type: 'group' },
        message: { type: 'text', text: '<script>alert("xss")</script>' },
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('webhookEventId: &lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    // 起點 step 的展開內容（tl-detail）現在也帶了 group.startDetail 的完整
    // source/message 物件，同一組 XSS payload 也要在那裡被跳脫過，不是只
    // 有 note 欄位被顧到。JSON 內容現在是可收合的 json-tree，字串葉節點是
    // 直接對原始值呼叫 escapeHtml()（不再先 JSON.stringify），所以跟 note
    // 欄位的跳脫結果一致，沒有反斜線。
    expect(html).toContain('tl-expandable');
    expect(html).toContain('<span class="json-string">"&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"</span>');
  });

  // 起點 step 的「收到訊息」以前完全不能展開（detailText 固定是空字串），
  // 看不到 webhook event 的完整原始內容。這裡驗證補上的展開內容：有
  // Processing event detail（debug 等級）時能看到完整 source/message；只有
  // Processing event（模擬 LOG_LEVEL=info）時退回提示文字，不是顯示空白或
  // 讓整個 step 變成不能點開。
  it('makes the 起點 step expandable with the full source/message when "Processing event detail" (debug) is present', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        type: 'message',
        sourceType: 'user',
        reqId: 'req-detail',
        webhookEventId: '01M31DETAILDETAILDETAILDET',
        msg: 'Processing event',
      },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        reqId: 'req-detail',
        msg: 'Processing event detail',
        source: { type: 'user', userId: 'Uabc123' },
        message: { type: 'text', text: '報名' },
      },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('tl-expandable');
    expect(html).toContain('Processing event detail（來源與訊息內容）');
    expect(html).toContain('<span class="json-string">"Uabc123"</span>');
    expect(html).toContain('<span class="json-string">"報名"</span>');
    // JSON 內容現在是可收合的 json-tree，不再是一整段 pretty-printed 純文字。
    expect(html).toContain('class="json-node"');
  });

  it('falls back to a LOG_LEVEL=debug hint in the 起點 step detail when only "Processing event" (no detail) exists', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        type: 'message',
        sourceType: 'user',
        reqId: 'req-no-detail',
        webhookEventId: '01M31NODETAILNODETAILNODET',
        msg: 'Processing event',
      },
    ]);

    const html = await getLogsHtml();

    // 沒有 Processing event detail 也還是能點開（group.start 一定存在），
    // 只是展開內容裡看到的是提示文字，不是完整 source/message。
    expect(html).toContain('tl-expandable');
    expect(html).toContain('開 LOG_LEVEL=debug 才能看到完整 webhook event 內容');
    expect(html).not.toContain('Processing event detail');
  });

  // 舊格式的 Processing event（這次改動之前寫的）沒有這兩個欄位——確認
  // 不會因為缺欄位而顯示空白或壞掉，單純不顯示這兩項。
  it('renders the 起點 step normally for an old-format "Processing event" line missing webhookEventId/isRedelivery', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-old', msg: 'Processing event' },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('收到訊息');
    expect(html).not.toContain('webhookEventId:');
    expect(html).not.toContain('LINE 重送這筆事件');
    expect(html).not.toContain('延遲');
  });

  // lagMs 以前只記進 log、要點開「起點」看原始 JSON 才看得到。負值是 Pi／
  // 容器時鐘偏差造成的正常現象，照實顯示，不能因此把整行標成 warn。
  it('shows lagMs in the 起點 step note (HTML and ?format=text), including negative values without a warn tone', async () => {
    const entries = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-lag', webhookEventId: 'wh-lag', isRedelivery: false, lagMs: 246, msg: 'Processing event' },
      { level: 30, time: Date.UTC(2024, 0, 1, 1, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-neg-lag', webhookEventId: 'wh-neg', isRedelivery: false, lagMs: -302, msg: 'Processing event' },
    ];
    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries).mockResolvedValueOnce(entries);

    const html = (await getEventDetailHtml('req-lag')) + (await getEventDetailHtml('req-neg-lag'));
    expect(html).toContain('webhookEventId: wh-lag · 延遲 246ms');
    expect(html).toContain('延遲 -302ms');
    expect(html).not.toContain('tl-note-warn');

    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries);
    const { text } = await getLogsText({ reqId: 'req-lag' });
    expect(text).toContain('延遲 246ms');
  });

  it('renders a service-restart boundary marker from shutdown+startup lifecycle logs, positioned by time, not as a selectable event', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Received shutdown signal, closing server', signal: 'SIGTERM' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'Server closed, exiting' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 5), msg: 'Server started', port: 3000 },
    ]);

    const html = await getLogsHtml();

    expect(html).toContain('class="ev-boundary"');
    expect(html).toContain('服務重新啟動');
    expect(html).toContain('SIGTERM');
    expect(html).toContain('port 3000');
    expect(html).not.toContain('class="ev-item"'); // 沒有其他真正的事件，只有分隔線
  });

  it('shows the effective LOG_LEVEL as a badge, with the LOG_LEVEL label only in the title attribute', async () => {
    const html = await getLogsHtml();

    // NODE_ENV 在測試環境不是 'production'，logger.ts 的 isDev 為 true，建構
    // pino 時傳的是寫死的 'debug'，跟 env.LOG_LEVEL 設定值無關——所以這裡斷
    // 言的是「實際生效」的等級。徽章文字本身只顯示等級值，完整的
    // `LOG_LEVEL` 標籤收在 title attribute，滑鼠 hover 才看得到。
    expect(html).toContain('title="LOG_LEVEL"');
    expect(html).toContain('level-badge');
    // 徽章本身只顯示等級值，不再帶 `LOG_LEVEL=` 前綴（其他跟除錯提示相關
    // 的文字，例如「開 LOG_LEVEL=debug 才能看到訊息內容」，不在此限）。
    expect(html).not.toContain('>LOG_LEVEL=debug</span>');
  });

  it('renders JSON request/response payload content as a collapsible json-tree instead of one pretty-printed block', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 0),
        msg: 'Notion API request',
        method: 'PATCH',
        path: '/pages/xyz',
        purpose: '更新繳費狀態',
        reqId: 'req-json',
      },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        msg: 'Notion API request payload',
        method: 'PATCH',
        path: '/pages/xyz',
        body: { properties: { Paid: { checkbox: true } } },
        reqId: 'req-json',
      },
      {
        level: 30,
        time: Date.UTC(2024, 0, 1, 0, 0, 2),
        msg: 'Notion API response',
        method: 'PATCH',
        path: '/pages/xyz',
        durationMs: 120,
        reqId: 'req-json',
      },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 3),
        msg: 'Notion API response payload',
        method: 'PATCH',
        path: '/pages/xyz',
        result: { id: 'page-xyz', archived: false },
        reqId: 'req-json',
      },
    ]);

    const html = await getLogsHtml();

    // 收合樹的容器/節點 class 存在，取代舊的一整段 pretty JSON 純文字。
    expect(html).toContain('class="json-tree"');
    expect(html).toContain('class="json-node"');
    // 個別欄位值仍然看得到，只是被拆成一堆 span。
    expect(html).toContain('<span class="json-key">"checkbox"</span>');
    expect(html).toContain('<span class="json-boolean">true</span>');
    expect(html).toContain('<span class="json-string">"page-xyz"</span>');
  });

  // 回歸測試：成功的 Notion 呼叫本來完全不顯示 note（只有失敗/無回應才
  // 有），逼著人一定要點開才看得到「這次到底寫了什麼」。`?format=text`
  // 精簡匯出又刻意省略展開內容，兩者疊起來會讓精簡匯出對「寫進 Notion 的
  // 到底是哪幾筆」這類 bug完全沒用——這裡驗證成功呼叫現在也會顯示一段截斷
  // 過的請求內容摘要，HTML 版跟 text 版都要看得到。
  it('shows a short request-body summary in the note for a successful Notion call, in both the HTML page and the ?format=text export', async () => {
    const entries = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Notion API request', method: 'PATCH', path: '/pages/xyz', purpose: '更新繳費狀態', reqId: 'req-body' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'Notion API request payload', method: 'PATCH', path: '/pages/xyz', body: { properties: { Paid: { checkbox: true } } }, reqId: 'req-body' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), msg: 'Notion API response', method: 'PATCH', path: '/pages/xyz', durationMs: 120, reqId: 'req-body' },
    ];
    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries);
    const html = await getLogsHtml();
    expect(html).toContain('請求內容: {&quot;properties&quot;:{&quot;Paid&quot;:{&quot;checkbox&quot;:true}}}');

    vi.mocked(readRecentLogs).mockResolvedValueOnce(entries);
    const { text } = await getLogsText({ reqId: 'req-body' });
    expect(text).toContain('請求內容: {"properties":{"Paid":{"checkbox":true}}}');
  });

  it('does not add a request-body note when no request payload was captured (LOG_LEVEL=info, matching existing behavior)', async () => {
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Notion API request', method: 'PATCH', path: '/pages/xyz', purpose: '更新繳費狀態', reqId: 'req-nobody' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'Notion API response', method: 'PATCH', path: '/pages/xyz', durationMs: 120, reqId: 'req-nobody' },
    ]);

    const html = await getLogsHtml();
    expect(html).not.toContain('請求內容:');
  });

  it('truncates a long request-body summary instead of dumping the full content into the note', async () => {
    const longArray = Array.from({ length: 40 }, (_, i) => `Guest${i}`);
    vi.mocked(readRecentLogs).mockResolvedValueOnce([
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Notion API request', method: 'PATCH', path: '/pages/xyz', purpose: '寫入活動的零打(guest)名單', reqId: 'req-long' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 0, 1), msg: 'Notion API request payload', method: 'PATCH', path: '/pages/xyz', body: { properties: { 零打: { multi_select: longArray.map((name) => ({ name })) } } }, reqId: 'req-long' },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), msg: 'Notion API response', method: 'PATCH', path: '/pages/xyz', durationMs: 120, reqId: 'req-long' },
    ]);

    const { text } = await getLogsText({ reqId: 'req-long' });
    expect(text).toContain('請求內容:');
    expect(text).toContain('…');
    // 40 個 "GuestN" 的完整 JSON 遠超過截斷長度，Guest39 不該完整出現在輸出裡
    expect(text).not.toContain('Guest39');
  });

  it('keeps a hidden raw-json-copy-source <pre> with the full pretty-printed rawEntries JSON, unaffected by json-tree collapsing', async () => {
    const rawEntry = {
      level: 30,
      time: Date.UTC(2024, 0, 1, 0, 0, 0),
      msg: 'copy source check',
      reqId: 'req-copy',
      extra: { nested: { deep: 'value' } },
    };
    vi.mocked(readRecentLogs).mockResolvedValueOnce([rawEntry]);

    const html = await getLogsHtml();

    // 收合節點的「… N 個欄位」提示文字只是用 CSS 藏起來，不是真的從 DOM
    // 移除——複製功能改讀這個永遠隱藏、內容不受收合影響的 <pre>，這裡驗證
    // 它的內容仍然是完整、跟原本行為一致的 JSON.stringify(rawEntries, null, 2)。
    const expectedJson = JSON.stringify([rawEntry], null, 2)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    expect(html).toContain(`<pre class="raw-json-copy-source" style="display:none">${expectedJson}</pre>`);
  });

  describe('R2 sync status badge', () => {
    it('shows a neutral "未啟用" badge when R2 is not configured', async () => {
      getR2SyncStatusMock.mockReturnValueOnce({ enabled: false });

      const html = await getLogsHtml();

      expect(html).toContain('R2 備份：未啟用');
      expect(html).toContain('color:#8b8fa3');
    });

    it('shows a neutral "尚未同步" badge when enabled but never run', async () => {
      getR2SyncStatusMock.mockReturnValueOnce({
        enabled: true,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastFailureMessage: null,
      });

      const html = await getLogsHtml();

      expect(html).toContain('R2 備份：尚未同步');
      expect(html).toContain('color:#8b8fa3');
    });

    it('shows a green "成功" badge with Taipei time when the last run succeeded', async () => {
      getR2SyncStatusMock.mockReturnValueOnce({
        enabled: true,
        // 2024-01-01T00:00:00Z -> Asia/Taipei is UTC+8
        lastSuccessAt: Date.UTC(2024, 0, 1, 0, 0, 0),
        lastFailureAt: null,
        lastFailureMessage: null,
      });

      const html = await getLogsHtml();

      expect(html).toContain('R2 備份 · 08:00:00 成功');
      expect(html).toContain('color:#7fb894'); // STATUS_COLORS.ok
    });

    it('shows an amber "失敗，等待下次重試" badge with the failure message in title when the last run failed', async () => {
      getR2SyncStatusMock.mockReturnValueOnce({
        enabled: true,
        lastSuccessAt: Date.UTC(2024, 0, 1, 0, 0, 0),
        lastFailureAt: Date.UTC(2024, 0, 1, 1, 0, 0), // later than lastSuccessAt
        lastFailureMessage: '2/3 個檔案上傳失敗',
      });

      const html = await getLogsHtml();

      expect(html).toContain('R2 備份 · 09:00:00 失敗，等待下次重試');
      expect(html).toContain('color:#d3a35c'); // STATUS_COLORS.warn
      expect(html).toContain('title="2/3 個檔案上傳失敗"');
    });
  });

  // ?format=text：讓一份太長貼不進聊天視窗的 log 匯出成精簡純文字，兩段式
  // 查詢（先列 reqId 索引，再用 reqId 換單筆詳情），而不是像原本的做法那樣
  // 得把整個 log 目錄的內容手動複製貼上。
  describe('?format=text', () => {
    it('lists one line per reqId (index view) when no reqId is given, newest first, without any Notion payload content', async () => {
      const { status, text } = await getLogsText();

      expect(status).toBe(200);
      const lines = text.trim().split('\n');
      // req-1/req-2/req-5/req-6 一共 4 個事件，跟 HTML 版一致
      expect(lines).toHaveLength(4);
      // 由新到舊：最後一筆（req-6, 00:00:06/07）排最前面
      expect(lines[0]).toContain('req-6');
      expect(lines.at(-1)).toContain('req-1');
      // 索引視圖不含任何完整的 Notion request/response payload 內容
      expect(text).not.toContain('查詢成員姓名與繳費狀態');
    });

    it('returns a plain-text detail for a matching reqId, including the step note/body but not the full JSON payload', async () => {
      const { status, text } = await getLogsText({ reqId: 'req-5' });

      expect(status).toBe(200);
      expect(text).toContain('reqId: req-5');
      expect(text).toContain('測試訊息內容A');
      expect(text).toContain('Dobby 送給使用者的訊息');
      // 精簡輸出刻意不含每個 step 展開後的完整 request/response JSON
      expect(text).not.toContain('json-tree');
      expect(text).not.toContain('<div');
    });

    it('un-escapes HTML entities in the compact detail output (TimelineStep fields are pre-escaped for HTML)', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), type: 'message', sourceType: 'group', reqId: 'req-esc', webhookEventId: 'wh-1', msg: 'Processing event' },
        {
          level: 20,
          time: Date.UTC(2024, 0, 1, 0, 0, 1),
          reqId: 'req-esc',
          msg: 'Processing event detail',
          source: { type: 'group' },
          message: { type: 'text', text: 'A & B <報名>' },
        },
      ]);

      const { text } = await getLogsText({ reqId: 'req-esc' });

      expect(text).toContain('A & B <報名>');
      expect(text).not.toContain('&amp;');
      expect(text).not.toContain('&lt;');
    });

    it('returns 404 with a plain-text message for an unknown reqId', async () => {
      const { status, text } = await getLogsText({ reqId: 'no-such-reqid' });

      expect(status).toBe(404);
      expect(text).toContain('no-such-reqid');
    });
  });

  // 回歸測試：一次 LINE reply 可能包含好幾則獨立訊息（例如 `season` 指令一次
  // 最多回 3 則）。之前 lineMessagesOf() 取出的陣列直接 join('\n')，跟「一則
  // 有很多行的長訊息」在畫面上完全無法分辨——這裡驗證卡片預覽、展開後時間軸
  // 明細、`?format=text` 匯出三處都能看出「這是 N 則獨立訊息」，不只是一則
  // 長訊息。見 TODO.md 移除前的「/logs 頁面看不出一次 LINE 回覆其實是好幾則
  // 獨立訊息」項目。
  describe('multi-message LINE reply (e.g. season 指令一次回 3 則)', () => {
    const multiMessageEntries = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-multi', reqId: 'req-multi' },
      {
        level: 20,
        time: Date.UTC(2024, 0, 1, 0, 0, 1),
        msg: 'LINE reply payload',
        sendId: 's-multi',
        messages: ['第一則訊息', '第二則訊息', '第三則訊息'],
        reqId: 'req-multi',
      },
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), msg: 'LINE reply sent', sendId: 's-multi', reqId: 'req-multi' },
    ];

    it('marks each message with an [i/N] ordinal and a "共 N 則" count in the timeline body/label, in the expanded HTML timeline', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(multiMessageEntries);

      const html = await getEventDetailHtml('req-multi');

      expect(html).toContain('Dobby 送給使用者的訊息（共 3 則）');
      expect(html).toContain('[1/3] 第一則訊息');
      expect(html).toContain('[2/3] 第二則訊息');
      expect(html).toContain('[3/3] 第三則訊息');
    });

    it('shows a "（共 N 則訊息）" marker in the card preview line so it is not mistaken for one long message', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(multiMessageEntries);

      const html = await getLogsHtml();

      // 卡片預覽會把 preview 字串用 '\n' 切開再用 ' · ' 接回一行，所以標示
      // 跟三則訊息會一起出現在同一行 ev-preview 裡。
      expect(html).toMatch(/ev-preview[^>]*>[^<]*（共 3 則訊息）[^<]*·[^<]*\[1\/3\] 第一則訊息/);
    });

    it('keeps the [i/N] ordinals and count marker in the ?format=text export (shares the same TimelineStep as the HTML timeline)', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(multiMessageEntries);

      const { text } = await getLogsText({ reqId: 'req-multi' });

      expect(text).toContain('Dobby 送給使用者的訊息（共 3 則）');
      expect(text).toContain('[1/3] 第一則訊息');
      expect(text).toContain('[2/3] 第二則訊息');
      expect(text).toContain('[3/3] 第三則訊息');
    });

    it('does not add any [i/N] ordinal or count marker for a single-message reply (req-5, existing fixture)', async () => {
      const html = await getEventDetailHtml('req-5');

      expect(html).toContain('Dobby 送給使用者的訊息');
      expect(html).not.toContain('Dobby 送給使用者的訊息（共');
      expect(html).not.toContain('[1/1]');
    });
  });

  // LOG_LEVEL=debug 下 R2 同步每 15 分鐘記一行 `R2 log sync complete`，每輪都
  // 是一張排程卡片。前端會把連續成功的同步折疊成一列（regroupMerges()），
  // 伺服器端負責：標記哪些卡片可折疊、預設選中跳過它們、輪詢提示忽略它們。
  describe('R2 sync folding', () => {
    const r2Sync = (reqId: string, minute: number) => ({
      level: 20,
      time: Date.UTC(2024, 0, 1, 0, minute, 0),
      msg: 'R2 log sync complete',
      succeeded: 1,
      skipped: 3,
      failed: 0,
      total: 4,
      reqId,
    });
    const command = [
      { level: 30, time: Date.UTC(2024, 0, 1, 0, 20, 0), type: 'message', sourceType: 'group', reqId: 'req-cmd', msg: 'Processing event' },
      { level: 20, time: Date.UTC(2024, 0, 1, 0, 20, 1), msg: 'Routing command', command: { type: 'register' }, reqId: 'req-cmd' },
    ];

    it('marks a successful R2 sync as mergeable and recognizes it as log-upload', async () => {
      vi.mocked(readRecentLogs)
        .mockResolvedValueOnce([r2Sync('r2-a', 0)])
        .mockResolvedValueOnce([r2Sync('r2-a', 0)]);

      const html = await getLogsHtml();
      expect(html).toMatch(/data-key="r2-a"[^>]*data-merge="r2-sync"/);

      const detail = await getEventDetailHtml('r2-a');
      expect(detail).toContain('<span class="detail-field-value">log-upload</span>');
    });

    it('marks a successful read cache refresh as mergeable, but not a partially failed one', async () => {
      // 真實的重載卡片前面有 Notion 呼叫的 log；標題要取排程自己的摘要行，「有新 log」輪詢的後綴比對才對得上。
      const refresh = (reqId: string, minute: number) => [
        { level: 30, time: Date.UTC(2024, 0, 1, 0, minute, 0), msg: 'Notion API request', method: 'POST', path: '/databases/test-db-users/query', callId: `${reqId}-1`, reqId },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, minute, 1), msg: 'Notion API response', method: 'POST', path: '/databases/test-db-users/query', callId: `${reqId}-1`, durationMs: 400, reqId },
        { level: 30, time: Date.UTC(2024, 0, 1, 0, minute, 2), msg: 'Read cache refresh complete', entries: { users: 40, people: 60 }, reqId },
      ];
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        ...refresh('cache-ok', 0),
        { level: 40, time: Date.UTC(2024, 0, 1, 0, 15, 0), msg: 'Read cache refresh failed: people', reqId: 'cache-bad' },
      ]);

      const html = await getLogsHtml();
      expect(html).toMatch(/data-key="cache-ok"[^>]*data-merge="read-cache-refresh"/);
      expect(html).toContain('data-key="cache-bad"');
      expect(html).not.toMatch(/data-key="cache-bad"[^>]*data-merge=/);

      vi.mocked(readRecentLogs).mockResolvedValueOnce(refresh('cache-ok', 0));
      const { text } = await getLogsText();
      expect(text.trim().split('\n')[0]!.endsWith('\t[排程/完成]\tRead cache refresh complete')).toBe(true);
    });

    it('folds AI group status refreshes into the read cache run, but not holiday refreshes or failures', async () => {
      const at = (minute: number) => Date.UTC(2024, 0, 1, 0, minute, 0);
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: at(0), msg: 'AI group status refresh complete', status: '這週六場地暫停，不打球。', reqId: 'status-ok' },
        { level: 40, time: at(10), msg: 'AI group status refresh failed', reqId: 'status-bad' },
        { level: 30, time: at(20), msg: 'AI holiday refresh complete', count: 45, reqId: 'holiday-ok' },
      ]);

      const html = await getLogsHtml();

      expect(html).toMatch(/data-key="status-ok"[^>]*data-merge="read-cache-refresh"/);
      expect(html).not.toMatch(/data-key="status-bad"[^>]*data-merge=/);
      expect(html).not.toMatch(/data-key="holiday-ok"[^>]*data-merge=/);
    });

    it('keeps a manual cache clear visible on its own, even though its reload logs the same completion line', async () => {
      vi.mocked(readRecentLogs)
        .mockResolvedValueOnce([
          { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Read cache cleared from /logs', reqId: 'cache-clear' },
          { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), msg: 'Read cache refresh complete', entries: { users: 40, people: 60 }, reqId: 'cache-clear' },
        ])
        .mockResolvedValueOnce([
          { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Read cache cleared from /logs', reqId: 'cache-clear' },
          { level: 30, time: Date.UTC(2024, 0, 1, 0, 0, 2), msg: 'Read cache refresh complete', entries: { users: 40, people: 60 }, reqId: 'cache-clear' },
        ]);

      const html = await getLogsHtml();
      expect(html).toContain('data-key="cache-clear"');
      expect(html).not.toMatch(/data-key="cache-clear"[^>]*data-merge=/);

      const detail = await getEventDetailHtml('cache-clear');
      expect(detail).toContain('<span class="detail-field-value">read-cache-clear</span>');
    });

    it('does not mark an R2 sync with a failed upload as mergeable (it must stay visible on its own)', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 40, time: Date.UTC(2024, 0, 1, 0, 0, 0), msg: 'Failed to upload log file to R2, skipping', file: 'app.log', reqId: 'r2-bad' },
        { ...r2Sync('r2-bad', 0), time: Date.UTC(2024, 0, 1, 0, 0, 1), succeeded: 0, failed: 1 },
      ]);

      const html = await getLogsHtml();
      expect(html).toContain('data-key="r2-bad"');
      expect(html).not.toContain('data-merge=');
    });

    it('does not mark other scheduled jobs as mergeable', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: Date.UTC(2024, 0, 1, 4, 0, 5), msg: 'Display name update complete', updated: 2, reqId: 'sched-1' },
      ]);

      const html = await getLogsHtml();
      expect(html).toContain('data-key="sched-1"');
      expect(html).not.toContain('data-merge=');
    });

    it('pre-selects and embeds the newest non-mergeable event instead of the newest R2 sync', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([r2Sync('r2-old', 0), ...command, r2Sync('r2-new', 40)]);

      const html = await getLogsHtml();

      expect(html).toContain('const INITIAL_EVENT_KEY = "req-cmd";');
      expect(html).toMatch(/<div class="ev-detail active" id="detail-req-cmd">/);
      // 最新那筆 R2 同步只送空殼，點開才 lazy 載入。
      expect(html).toContain('<div class="ev-detail" id="detail-r2-new"></div>');
    });

    it('falls back to the newest event when every event is mergeable', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([r2Sync('r2-old', 0), r2Sync('r2-new', 15)]);

      const html = await getLogsHtml();

      expect(html).toContain('const INITIAL_EVENT_KEY = "r2-new";');
      expect(html).toMatch(/<div class="ev-detail active" id="detail-r2-new">/);
    });

    it('keeps listing every R2 sync individually in ?format=text, with the line shape the new-log poll skips', async () => {
      vi.mocked(readRecentLogs)
        .mockResolvedValueOnce([r2Sync('r2-old', 0), ...command, r2Sync('r2-new', 40)])
        .mockResolvedValueOnce([r2Sync('r2-old', 0), ...command, r2Sync('r2-new', 40)]);

      const { text } = await getLogsText();
      const lines = text.trim().split('\n');
      expect(lines).toHaveLength(3);

      // 前端輪詢靠這個後綴認出「成功的 R2 同步」行並略過，行格式改了這裡要一起壞。
      const suffix = '\t[排程/完成]\tR2 log sync complete';
      expect(lines[0]!.startsWith('r2-new\t')).toBe(true);
      expect(lines[0]!.endsWith(suffix)).toBe(true);
      expect(lines[1]!.endsWith(suffix)).toBe(false);

      const html = await getLogsHtml();
      const ignored = [suffix, '\t[排程/完成]\tRead cache refresh complete', '\t[排程/完成]\tAI group status refresh complete'];
      expect(html).toContain(`const POLL_IGNORED_LINE_SUFFIXES = [${ignored.map((s) => JSON.stringify(s)).join(', ')}];`);
    });
  });

  // 報名／請假 mutex 逾時（`with-fresh-calendar-event.ts`）：先成功回覆逾時訊
  // 息，背景任務跑完後再用同一個 replyToken 回覆一次、被 LINE 拒絕。之前
  // buildFlowGroups() 讓第二次回覆覆蓋第一次，使用者實際收到的逾時訊息從時間
  // 軸消失，卡片預覽也只剩「回覆失敗」。狀態仍要是「失敗」（docs/logging.md
  // 狀態判定規則 1 與 mutex 逾時那段）。
  describe('event with two LINE replies (mutex timeout: first reply delivered, second rejected)', () => {
    const TIMEOUT_TEXT = '處理時間較長，這次操作可能已經完成，請勿重複操作。如需確認，請洽管理員。';
    const at = (s: number) => Date.UTC(2024, 0, 1, 0, 0, s);
    const timeoutEntries = [
      { level: 30, time: at(0), type: 'message', sourceType: 'group', reqId: 'req-timeout', msg: 'Processing event' },
      { level: 30, time: at(1), reqId: 'req-timeout', msg: 'Message classified', isCommand: true, parsed: true, commandType: 'registration' },
      { level: 40, time: at(11), reqId: 'req-timeout', msg: 'Registration timed out; result unknown to the user', err: { message: 'Mutex timeout' } },
      { level: 30, time: at(12), reqId: 'req-timeout', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-t1' },
      { level: 20, time: at(12), reqId: 'req-timeout', msg: 'LINE reply payload', sendId: 's-t1', messages: [TIMEOUT_TEXT] },
      { level: 30, time: at(13), reqId: 'req-timeout', msg: 'LINE reply sent', sendId: 's-t1' },
      { level: 30, time: at(20), reqId: 'req-timeout', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-t2' },
      { level: 20, time: at(20), reqId: 'req-timeout', msg: 'LINE reply payload', sendId: 's-t2', messages: ['已報名 5/9'] },
      { level: 40, time: at(21), reqId: 'req-timeout', msg: 'Reply failed', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-t2', err: { message: 'Invalid reply token' } },
    ];

    it('keeps the status at 失敗 and the LINE 回覆失敗 flag, but previews the timeout message the user actually received', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(timeoutEntries);

      const html = await getLogsHtml();

      expect(html).toContain('data-key="req-timeout" data-status="error"');
      expect(html).toContain('LINE 回覆失敗');
      const preview = html.match(/<div class="ev-preview[^"]*">([^<]*)<\/div>/)?.[1] ?? '';
      expect(preview).toContain('處理時間較長');
      expect(preview).not.toContain('回覆失敗');
    });

    it('shows both replies in the ?format=text detail: the delivered timeout message and the rejected second reply', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(timeoutEntries);

      const { text } = await getLogsText({ reqId: 'req-timeout' });

      expect(text).toContain('狀態: 失敗');
      expect(text).toContain('flag: LINE 回覆失敗');
      expect(text).toMatch(/- \[info\] LINE 回覆已送出  POST \/v2\/bot\/message\/reply/);
      expect(text).toContain(`Dobby 送給使用者的訊息: ${TIMEOUT_TEXT}`);
      expect(text).toMatch(/- \[warn\] 終點  LINE 回覆失敗  POST \/v2\/bot\/message\/reply/);
      expect(text).toContain('這則訊息沒有送出: 已報名 5/9');
      expect(text.indexOf('LINE 回覆已送出')).toBeLessThan(text.indexOf('LINE 回覆失敗  POST'));
    });

    it('shows both replies in the HTML detail timeline', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(timeoutEntries);

      const html = await getEventDetailHtml('req-timeout');

      expect(html).toContain('LINE 回覆已送出');
      expect(html).toContain(TIMEOUT_TEXT);
      expect(html).toContain('LINE 回覆失敗');
      expect(html).toContain('這則訊息沒有送出');
    });

    // 規則 1 是「LINE 回覆失敗就算失敗」，不是「最後一次回覆失敗才算」：先失
    // 敗、後成功的順序也不能因為終點是成功的那次就被判成完成。
    it('still counts an earlier failed reply as 失敗 when a later reply succeeded', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce([
        { level: 30, time: at(0), type: 'message', sourceType: 'group', reqId: 'req-fail-then-ok', msg: 'Processing event' },
        { level: 30, time: at(1), reqId: 'req-fail-then-ok', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-f1' },
        { level: 40, time: at(2), reqId: 'req-fail-then-ok', msg: 'Reply failed', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-f1', err: { message: 'socket hang up' } },
        { level: 30, time: at(3), reqId: 'req-fail-then-ok', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-f2' },
        { level: 20, time: at(3), reqId: 'req-fail-then-ok', msg: 'LINE reply payload', sendId: 's-f2', messages: ['第二次送出的內容'] },
        { level: 30, time: at(4), reqId: 'req-fail-then-ok', msg: 'LINE reply sent', sendId: 's-f2' },
      ]);

      const { text } = await getLogsText({ reqId: 'req-fail-then-ok' });

      expect(text).toContain('狀態: 失敗');
      expect(text).toContain('flag: LINE 回覆失敗');
    });
  });

  // fire-and-forget 的 trackUser（USERS 重查、累加發言數 PATCH、`Mutex task
  // finished`）常在回覆送出之後才完成。之前 buildTimeline() 把終點固定 push 在
  // 最後，畫面上看起來像這些步驟都發生在回覆之前（本機 reqId 78aafa）。
  describe('終點 LINE 回覆 placement in the timeline', () => {
    const at = (s: number) => Date.UTC(2024, 0, 1, 0, 0, s);
    const entries = [
      { level: 30, time: at(0), type: 'message', sourceType: 'group', reqId: 'req-late-track', msg: 'Processing event' },
      { level: 30, time: at(1), reqId: 'req-late-track', msg: 'Message classified', isCommand: true, parsed: true, commandType: 'registration' },
      { level: 30, time: at(2), reqId: 'req-late-track', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-lt' },
      { level: 30, time: at(3), reqId: 'req-late-track', msg: 'LINE reply sent', sendId: 's-lt' },
      { level: 30, time: at(3), reqId: 'req-late-track', msg: 'Event processed', type: 'message', durationMs: 3000 },
      { level: 30, time: at(4), reqId: 'req-late-track', msg: 'Notion API request', method: 'PATCH', path: '/pages/u1', db: 'users', callId: 'c-lt', purpose: '累加使用者發言次數' },
      { level: 30, time: at(5), reqId: 'req-late-track', msg: 'Notion API response', method: 'PATCH', path: '/pages/u1', db: 'users', callId: 'c-lt', durationMs: 400 },
      { level: 20, time: at(6), reqId: 'req-late-track', msg: 'Mutex task finished', key: 'user-track-U1', queuedAhead: 0, waitMs: 0, heldMs: 900, callerTimedOut: false, fnFailed: false },
    ];

    it('places the 終點 reply at its actual time, before trackUser steps that finished later, still labeled 終點', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(entries);

      const { text } = await getLogsText({ reqId: 'req-late-track' });

      const stepTitles = text
        .split('\n')
        .filter((l) => l.startsWith('- ['))
        .map((l) => l.replace(/^- \[\w+\] /, '').split('  ').slice(0, 2).join(' '));
      expect(stepTitles).toEqual([
        '起點 收到訊息',
        'Message classified',
        '終點 LINE 回覆已送出',
        'Event processed',
        '累加使用者發言次數 PATCH /pages/u1',
        'Mutex task finished',
      ]);
      // 終點不在最後一步，不能影響狀態判定（規則 3「指令沒回覆 → 警告」只看有沒有回覆）
      expect(text).toContain('狀態: 完成');
    });

    it('renders the 終點 tag on the reply step in the HTML timeline even when it is not the last step', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(entries);

      const html = await getEventDetailHtml('req-late-track');

      const endTagAt = html.indexOf('<span class="tl-endpoint-tag">終點</span>');
      expect(endTagAt).toBeGreaterThan(-1);
      expect(endTagAt).toBeLessThan(html.indexOf('累加使用者發言次數'));
    });
  });

  // 本機 log 裡 `Message classified` 跟緊接著的 USERS query 常是同一毫秒（例如
  // reqId c25fac）。之前 buildTimeline() 把 [...steps, ...misc] 做穩定排序，同
  // 毫秒一律 Notion 步驟在前，畫面順序跟 log 檔相反。同毫秒要照 log 檔裡的原
  // 始順序，不是單純換成「雜項在前」。
  describe('same-millisecond ordering in the timeline', () => {
    const at = (s: number) => Date.UTC(2024, 0, 1, 0, 0, s);
    // log 檔裡的寫入順序；readRecentLogs 會依 time 由新到舊穩定排序，同毫秒維持檔案順序。
    const fileOrder = [
      { level: 30, time: at(0), type: 'message', sourceType: 'group', reqId: 'req-same-ms', msg: 'Processing event' },
      { level: 30, time: at(1), reqId: 'req-same-ms', msg: 'Message classified', isCommand: true, parsed: true, commandType: 'registration' },
      { level: 30, time: at(1), reqId: 'req-same-ms', msg: 'Notion API request', method: 'POST', path: '/databases/users/query', db: 'users', callId: 'c-u', purpose: '查詢發話者' },
      { level: 30, time: at(2), reqId: 'req-same-ms', msg: 'Notion API response', method: 'POST', path: '/databases/users/query', db: 'users', callId: 'c-u', durationMs: 500 },
      { level: 30, time: at(3), reqId: 'req-same-ms', msg: 'Notion API request', method: 'GET', path: '/pages/m1', db: 'members', callId: 'c-m', purpose: '查詢成員' },
      { level: 30, time: at(3), reqId: 'req-same-ms', msg: 'Registration handler outcome', outcome: 'ok' },
      { level: 30, time: at(4), reqId: 'req-same-ms', msg: 'Notion API response', method: 'GET', path: '/pages/m1', db: 'members', callId: 'c-m', durationMs: 300 },
      { level: 30, time: at(5), reqId: 'req-same-ms', msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's-sm' },
      { level: 30, time: at(6), reqId: 'req-same-ms', msg: 'LINE reply sent', sendId: 's-sm' },
      { level: 30, time: at(5), reqId: 'req-same-ms', msg: 'Mutex task finished', key: '2024-01-06', queuedAhead: 0, waitMs: 0, heldMs: 10, callerTimedOut: false, fnFailed: false },
    ];
    const asReadRecentLogsReturns = () => [...fileOrder].sort((a, b) => b.time - a.time);

    it('keeps the original log-file order for steps logged in the same millisecond (in either direction)', async () => {
      vi.mocked(readRecentLogs).mockResolvedValueOnce(asReadRecentLogsReturns());

      const { text } = await getLogsText({ reqId: 'req-same-ms' });

      const stepTitles = text
        .split('\n')
        .filter((l) => l.startsWith('- ['))
        .map((l) => l.replace(/^- \[\w+\] /, '').split('  ').slice(0, 2).join(' '));
      expect(stepTitles).toEqual([
        '起點 收到訊息',
        'Message classified',
        '查詢發話者 POST /databases/users/query',
        '查詢成員 GET /pages/m1',
        'Registration handler outcome',
        '終點 LINE 回覆已送出',
        'Mutex task finished',
      ]);
    });
  });

  // 頁首「清除快取」按鈕（ADR 0020）
  describe('POST /read-cache/clear', () => {
    const app = () => {
      const a = express();
      a.use('/logs', createLogsRouter('/unused/because/reader/is/mocked'));
      return a;
    };

    it('rejects a request without the logs token and does not clear anything', async () => {
      vi.mocked(clearAndReloadReadCaches).mockClear();

      const res = await request(app()).post('/logs/read-cache/clear');

      expect(res.status).toBe(401);
      expect(clearAndReloadReadCaches).not.toHaveBeenCalled();
    });

    it('clears and reloads the caches, returning the reloaded counts', async () => {
      const res = await request(app()).post('/logs/read-cache/clear').query({ token: process.env['LOGS_ACCESS_TOKEN'] });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ users: 33, people: 41 });
    });

    // 前端 JS 寫在 TS template literal 裡，跳脫寫錯（例如 regex 的 `\/` 被吃成 `/`）整頁的 script 都會
    // 語法錯誤，字串比對測不出來，所以實際解析一次。
    it('renders page scripts that parse', async () => {
      const html = await getLogsHtml();
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

      expect(scripts.length).toBeGreaterThan(0);
      for (const script of scripts) expect(() => new vm.Script(script)).not.toThrow();
    });

    it('puts the button right after #mask-btn', async () => {
      const html = await getLogsHtml();

      expect(html).toMatch(/<button id="mask-btn"[^\n]*\n\s*<button id="cache-btn" onclick="clearReadCache\(\)"/);
    });
  });
});
