import { describe, it, expect } from 'vitest';
import { groupPairedEntries, buildFlowGroups, type BackendCallRow, type LineSendRow } from '../log-grouping.js';
import type { LogEntry } from '../../utils/log-reader.js';

let t = 0;
function entry(partial: Partial<LogEntry> & { msg: string }): LogEntry {
  t += 1;
  return { level: 30, time: t, ...partial } as LogEntry;
}

describe('groupPairedEntries', () => {
  it('merges a single successful Notion call into one backend-call row', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', db: 'people', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API request payload', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', db: 'people', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API response payload', method: 'GET', path: '/pages/abc', result: { ok: true }, reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows).toHaveLength(1);
    const row = rows[0] as BackendCallRow;
    expect(row.kind).toBe('backend-call');
    expect(row.attempts).toBe(1);
    expect(row.requestPayload).toBeDefined();
    expect(row.response).toBeDefined();
    expect(row.responsePayload).toBeDefined();
  });

  it('pairs two overlapping database queries by callId, keeping each one\'s SQL, params and rows', () => {
    const entries = [
      entry({ msg: 'DB query', sql: 'SELECT a', callId: 'a', reqId: 'r1', purpose: '查詢付款方式' }),
      entry({ msg: 'DB query', sql: 'SELECT b', callId: 'b', reqId: 'r1' }),
      entry({ level: 20, msg: 'DB query payload', params: ['B'], callId: 'b', reqId: 'r1' }),
      entry({ msg: 'DB query done', callId: 'b', reqId: 'r1', durationMs: 2 }),
      entry({ level: 20, msg: 'DB query rows', rows: [{ n: 2 }], callId: 'b', reqId: 'r1' }),
      entry({ level: 50, msg: 'DB query failed', sql: 'SELECT a', callId: 'a', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries) as BackendCallRow[];

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: 'backend-call', source: 'db', path: 'SELECT a', purpose: '查詢付款方式', attempts: 1 });
    expect(rows[0]!.error).toBeDefined();
    expect(rows[0]!.response).toBeUndefined();
    expect(rows[1]).toMatchObject({ source: 'db', path: 'SELECT b' });
    expect(rows[1]!.requestPayload!['params']).toEqual(['B']);
    expect(rows[1]!.responsePayload!['rows']).toEqual([{ n: 2 }]);
    expect(rows[1]!.error).toBeUndefined();
  });

  it('collapses a 429-retried call that eventually succeeds into one row with attempts === 3', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API rate limited, retrying', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API rate limited, retrying', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(1);
    expect(notionRows[0]!.attempts).toBe(3);
    expect(notionRows[0]!.response).toBeDefined();
    // the two 'rate limited, retrying' warnings stay as independent single rows
    expect(rows.filter((r) => r.kind === 'single')).toHaveLength(2);
  });

  it('collapses a 429-retried call that exhausts retries into one row with an error and no response', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API rate limited, retrying', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ level: 50, msg: 'Notion API error', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(1);
    expect(notionRows[0]!.attempts).toBe(2);
    expect(notionRows[0]!.error).toBeDefined();
    expect(notionRows[0]!.response).toBeUndefined();
  });

  it('does not cross-pair two different reqIds that happen to call the same method+path', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r2' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', reqId: 'r2' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(2);
    for (const row of notionRows) {
      expect(row.request.reqId).toBe(row.response?.reqId);
    }
  });

  it('splits two overlapping same-method+path calls in one reqId by callId instead of counting a retry', () => {
    // 例：同一則訊息裡 trackUser 跟 resolveTarget 同時查 USERS，路徑都是
    // POST /databases/{id}/query。
    const path = '/databases/users-db/query';
    const entries = [
      entry({ msg: 'Notion API request', method: 'POST', path, callId: 'c1', purpose: 'A', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API request payload', method: 'POST', path, callId: 'c1', body: { a: 1 }, reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'POST', path, callId: 'c2', purpose: 'B', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API request payload', method: 'POST', path, callId: 'c2', body: { b: 2 }, reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'POST', path, callId: 'c2', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API response payload', method: 'POST', path, callId: 'c2', result: 'B', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'POST', path, callId: 'c1', reqId: 'r1' }),
      entry({ level: 20, msg: 'Notion API response payload', method: 'POST', path, callId: 'c1', result: 'A', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows.filter((r) => r.kind === 'single')).toHaveLength(0);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(2);
    const a = notionRows.find((r) => r.purpose === 'A')!;
    const b = notionRows.find((r) => r.purpose === 'B')!;
    expect(a.attempts).toBe(1);
    expect(b.attempts).toBe(1);
    expect(a.requestPayload?.['body']).toEqual({ a: 1 });
    expect(b.requestPayload?.['body']).toEqual({ b: 2 });
    expect(a.responsePayload?.['result']).toBe('A');
    expect(b.responsePayload?.['result']).toBe('B');
  });

  it('still counts repeated requests with the same callId (429 retry) as one call with retries', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', callId: 'c1', reqId: 'r1' }),
      entry({ msg: 'Notion API rate limited, retrying', method: 'GET', path: '/pages/abc', callId: 'c1', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', callId: 'c1', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', callId: 'c2', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', callId: 'c1', reqId: 'r1' }),
      entry({ level: 50, msg: 'Notion API error', method: 'GET', path: '/pages/abc', callId: 'c2', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(2);
    const c1 = notionRows.find((r) => r.request['callId'] === 'c1')!;
    const c2 = notionRows.find((r) => r.request['callId'] === 'c2')!;
    expect(c1.attempts).toBe(2);
    expect(c1.response).toBeDefined();
    expect(c1.error).toBeUndefined();
    expect(c2.attempts).toBe(1);
    expect(c2.error).toBeDefined();
    expect(c2.response).toBeUndefined();
  });

  it('keeps the method+path fallback for old callId-less logs (overlapping same-path calls still look like a retry)', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'POST', path: '/databases/x/query', reqId: 'r1' }),
      entry({ msg: 'Notion API request', method: 'POST', path: '/databases/x/query', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'POST', path: '/databases/x/query', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'POST', path: '/databases/x/query', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const notionRows = rows.filter((r): r is BackendCallRow => r.kind === 'backend-call');
    expect(notionRows).toHaveLength(1);
    expect(notionRows[0]!.attempts).toBe(2);
    expect(rows.filter((r) => r.kind === 'single')).toHaveLength(1);
  });

  it('pairs a successful LINE reply', () => {
    const entries = [
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1', reqId: 'r1' }),
      entry({ level: 20, msg: 'LINE reply payload', sendId: 's1', messages: ['ok'], reqId: 'r1' }),
      entry({ msg: 'LINE reply sent', sendId: 's1', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows).toHaveLength(1);
    const row = rows[0] as LineSendRow;
    expect(row.kind).toBe('line-reply');
    expect(row.payload).toBeDefined();
    expect(row.sent).toBeDefined();
    expect(row.failure).toBeUndefined();
  });

  it('pairs a failed LINE reply (warn, no "sent" line)', () => {
    const entries = [
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1', reqId: 'r1' }),
      entry({ level: 20, msg: 'LINE reply payload', sendId: 's1', messages: ['ok'], reqId: 'r1' }),
      entry({ level: 40, msg: 'Reply failed', sendId: 's1', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows).toHaveLength(1);
    const row = rows[0] as LineSendRow;
    expect(row.kind).toBe('line-reply');
    expect(row.failure).toBeDefined();
    expect(row.sent).toBeUndefined();
  });

  // 舊 log 檔（本機保留 7 天、R2 備份）還是改名前的字串，要照樣配對成失敗。
  it('still pairs the legacy "Reply failed, no fallback available (no groupId for push)" line as a reply failure', () => {
    const entries = [
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1', reqId: 'r1' }),
      entry({ level: 40, msg: 'Reply failed, no fallback available (no groupId for push)', sendId: 's1', reqId: 'r1' }),
      entry({ level: 20, msg: 'Reply failed payload', sendId: 's1', messages: ['ok'], reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows).toHaveLength(1);
    const row = rows[0] as LineSendRow;
    expect(row.kind).toBe('line-reply');
    expect(row.failure?.msg).toBe('Reply failed, no fallback available (no groupId for push)');
    expect(row.failurePayload?.['messages']).toEqual(['ok']);
  });

  it('pairs LINE push by sendId, not content, without cross-matching two pushes with identical to/messages', () => {
    const entries = [
      entry({ msg: 'LINE push', method: 'POST', path: '/v2/bot/message/push', sendId: 's1' }),
      entry({ msg: 'LINE push', method: 'POST', path: '/v2/bot/message/push', sendId: 's2' }),
      entry({ level: 20, msg: 'LINE push payload', sendId: 's2', to: 'group-1', messages: ['a'] }),
      entry({ level: 20, msg: 'LINE push sent', sendId: 's2' }),
      entry({ level: 20, msg: 'LINE push payload', sendId: 's1', to: 'group-1', messages: ['a'] }),
      entry({ level: 50, msg: 'Push message failed', sendId: 's1' }),
    ];

    const rows = groupPairedEntries(entries);
    const pushRows = rows.filter((r): r is LineSendRow => r.kind === 'line-push');
    expect(pushRows).toHaveLength(2);

    const row1 = pushRows.find((r) => r.start['sendId'] === 's1')!;
    const row2 = pushRows.find((r) => r.start['sendId'] === 's2')!;
    expect(row1.failure).toBeDefined();
    expect(row1.sent).toBeUndefined();
    expect(row2.sent).toBeDefined();
    expect(row2.failure).toBeUndefined();
  });

  it('pairs a "Push message failed payload" debug line to the failurePayload of the already-resolved failed row', () => {
    const entries = [
      entry({ msg: 'LINE push', method: 'POST', path: '/v2/bot/message/push', sendId: 's1' }),
      entry({ level: 20, msg: 'LINE push payload', sendId: 's1', to: 'group-1', messages: ['a'] }),
      entry({ level: 50, msg: 'Push message failed', sendId: 's1' }),
      entry({ level: 20, msg: 'Push message failed payload', sendId: 's1', to: 'group-1', messages: ['a'] }),
    ];

    const rows = groupPairedEntries(entries);
    const pushRows = rows.filter((r): r is LineSendRow => r.kind === 'line-push');
    expect(pushRows).toHaveLength(1);
    expect(pushRows[0]!.failurePayload).toBeDefined();
    expect(pushRows[0]!.failurePayload?.['messages']).toEqual(['a']);
  });

  it('pairs a "Reply failed payload" debug line to the failurePayload of the already-resolved failed row', () => {
    const entries = [
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1', reqId: 'r1' }),
      entry({ level: 20, msg: 'LINE reply payload', sendId: 's1', messages: ['ok'], reqId: 'r1' }),
      entry({ level: 40, msg: 'Reply failed', sendId: 's1', reqId: 'r1' }),
      entry({ level: 20, msg: 'Reply failed payload', sendId: 's1', messages: ['ok'], reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    const replyRows = rows.filter((r): r is LineSendRow => r.kind === 'line-reply');
    expect(replyRows).toHaveLength(1);
    expect(replyRows[0]!.failurePayload).toBeDefined();
    expect(replyRows[0]!.failurePayload?.['messages']).toEqual(['ok']);
  });

  it('passes through unmatched entries as kind: single instead of dropping them', () => {
    const entries = [
      entry({ msg: 'hello world', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/never-requested', reqId: 'r1' }),
      entry({ msg: 'LINE reply sent', reqId: 'r1' }),
    ];

    const rows = groupPairedEntries(entries);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.kind === 'single')).toBe(true);
  });

  it('returns rows sorted ascending by representative time regardless of input order', () => {
    const a = entry({ msg: 'hello a', reqId: 'r1' });
    const b = entry({ msg: 'hello b', reqId: 'r1' });
    const rows = groupPairedEntries([b, a]);
    expect(rows.map((r) => (r.kind === 'single' ? r.entry.msg : ''))).toEqual(['hello a', 'hello b']);
  });

  // 同毫秒排序的依據：seq 是輸入陣列（readRecentLogs 的輸出，依 time 由新到舊、
  // 同毫秒維持檔案順序）裡的全域位置，不是 reqId bucket 內的位置；合併後的
  // Notion 呼叫／LINE 收發取 request／「準備送出」那一行的位置。
  it('tags each row with the global input position of its representative line and breaks same-time ties by it', () => {
    const now = 1_000;
    const input: LogEntry[] = [
      { level: 30, time: now + 1, msg: 'Notion API response', method: 'POST', path: '/q', callId: 'c1', reqId: 'r1' },
      { level: 30, time: now, msg: 'other bucket', reqId: 'r2' },
      { level: 30, time: now, msg: 'Message classified', reqId: 'r1' },
      { level: 30, time: now, msg: 'Notion API request', method: 'POST', path: '/q', callId: 'c1', reqId: 'r1' },
    ];

    const rows = groupPairedEntries(input);

    expect(rows.map((r) => (r.kind === 'single' ? r.entry.msg : r.kind))).toEqual(['other bucket', 'Message classified', 'backend-call']);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
  });
});

describe('buildFlowGroups', () => {
  it('splits two different reqIds into two independent FlowGroups, newest firstTime first', () => {
    const entries = [
      entry({ msg: 'hello a', reqId: 'r1' }), // earlier time
      entry({ msg: 'hello b', reqId: 'r2' }), // later time
    ];
    const rows = groupPairedEntries(entries);
    const groups = buildFlowGroups(rows);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.reqId).toBe('r2');
    expect(groups[1]!.reqId).toBe('r1');
  });

  it('splits a Processing event / Processing event detail pair into start/startDetail, not misc', () => {
    const entries = [
      entry({ msg: 'Processing event', type: 'message', sourceType: 'group', reqId: 'r1' }),
      entry({ level: 20, msg: 'Processing event detail', source: { type: 'group' }, message: { type: 'text', text: 'hi' }, reqId: 'r1' }),
    ];
    const rows = groupPairedEntries(entries);
    const [group] = buildFlowGroups(rows);
    expect(group!.start?.msg).toBe('Processing event');
    expect(group!.startDetail?.msg).toBe('Processing event detail');
    expect(group!.misc).toHaveLength(0);
  });

  it('puts a backend-call row into steps and a line-reply row into end', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1', reqId: 'r1' }),
      entry({ msg: 'LINE reply sent', sendId: 's1', reqId: 'r1' }),
    ];
    const rows = groupPairedEntries(entries);
    const [group] = buildFlowGroups(rows);
    expect(group!.steps).toHaveLength(1);
    expect(group!.steps[0]!.kind).toBe('backend-call');
    expect(group!.end?.kind).toBe('line-reply');
  });

  // 報名／請假 mutex 逾時：先成功回覆逾時訊息，背景任務完成後再用同一個
  // replyToken 回覆一次、被 LINE 拒絕。之前第二次回覆直接覆蓋 end，第一次
  // （使用者實際收到的那則）既不在 end 也不在 misc，整列消失。
  it('keeps every LINE reply when an event replies twice: the last one is end, earlier ones stay in misc in time order', () => {
    const entries = [
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 'a', reqId: 'r1' }),
      entry({ msg: 'LINE reply sent', sendId: 'a', reqId: 'r1' }),
      entry({ msg: 'between replies', reqId: 'r1' }),
      entry({ msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 'b', reqId: 'r1' }),
      entry({ level: 40, msg: 'Reply failed', sendId: 'b', reqId: 'r1' }),
    ];
    const rows = groupPairedEntries(entries);
    const [group] = buildFlowGroups(rows);
    expect(group!.end?.start['sendId']).toBe('b');
    expect(group!.end?.failure).toBeDefined();
    expect(group!.misc.map((r) => (r.kind === 'line-reply' ? `reply:${String(r.start['sendId'])}` : r.kind === 'single' ? r.entry.msg : r.kind))).toEqual([
      'reply:a',
      'between replies',
    ]);
    const first = group!.misc[0] as LineSendRow;
    expect(first.sent).toBeDefined();
  });

  it('keeps an unmatched single row (e.g. handleMessage) in misc, preserving original ascending time order', () => {
    const entries = [
      entry({ msg: 'Notion API request', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'handleMessage', userId: 'u1', text: '@Dobby +1', reqId: 'r1' }),
      entry({ msg: 'Notion API response', method: 'GET', path: '/pages/abc', reqId: 'r1' }),
      entry({ msg: 'another misc line', reqId: 'r1' }),
    ];
    const rows = groupPairedEntries(entries);
    const [group] = buildFlowGroups(rows);
    expect(group!.misc).toHaveLength(2);
    expect(group!.misc.map((r) => (r.kind === 'single' ? r.entry.msg : ''))).toEqual(['handleMessage', 'another misc line']);
  });

  it('puts a reqId-less line-push into misc, never into end (only line-reply counts as a flow-table end)', () => {
    const entries = [
      entry({ msg: 'LINE push', method: 'POST', path: '/v2/bot/message/push', sendId: 's1' }),
      entry({ msg: 'LINE push sent', sendId: 's1' }),
    ];
    const rows = groupPairedEntries(entries);
    const [group] = buildFlowGroups(rows);
    expect(group!.reqId).toBe('');
    expect(group!.end).toBeUndefined();
    expect(group!.misc).toHaveLength(1);
    expect(group!.misc[0]!.kind).toBe('line-push');
  });
});
