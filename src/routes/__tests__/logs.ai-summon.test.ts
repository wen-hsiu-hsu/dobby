import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../../utils/log-upload.js', () => ({ getR2SyncStatus: vi.fn().mockReturnValue({ enabled: false }) }));
vi.mock('../../schedulers/read-cache-refresh.js', () => ({ clearAndReloadReadCaches: vi.fn() }));
vi.mock('../../utils/log-reader.js', () => ({ MAX_WINDOW_DAYS: 7, readRecentLogs: vi.fn() }));

import { readRecentLogs } from '../../utils/log-reader.js';
import { createLogsRouter } from '../logs.js';

const reqId = 'abc123';

function event(classified: object, responder: object | null, replied: boolean) {
  const rows: { msg: string; [field: string]: unknown }[] = [
    { msg: 'Processing event', type: 'message', sourceType: 'group' },
    { msg: 'Message classified', ...classified },
    ...(replied
      ? [
          { msg: 'LINE reply', method: 'POST', path: '/v2/bot/message/reply', sendId: 's1' },
          { msg: 'LINE reply sent', sendId: 's1' },
        ]
      : []),
    ...(responder ? [{ msg: 'AI responder', ...responder }] : []),
    { msg: 'Event processed', type: 'message', durationMs: 900 },
  ];
  return rows.map((row, i) => ({ level: 30, time: Date.UTC(2026, 11, 25, 12, 0, i), reqId, ...row }));
}

async function detailText(entries: ReturnType<typeof event>): Promise<string> {
  vi.mocked(readRecentLogs).mockResolvedValue(entries);
  const app = express();
  app.use('/logs', createLogsRouter('/unused'));
  const res = await request(app)
    .get('/logs')
    .query({ token: process.env['LOGS_ACCESS_TOKEN'], format: 'text', reqId });
  return res.text;
}

const unknownCommand = { isCommand: true, commandType: 'unknown' };

describe('/logs for AI summons', () => {
  it.each([
    ['a chat summon that was answered', { isCommand: false }, { outcome: 'replied' }, true],
    ['an @Dobby summon silenced by a cooldown', unknownCommand, { outcome: 'skipped', reason: 'cooldown-group' }, false],
  ])('shows %s as an AI summon that went as intended', async (_label, classified, responder, replied) => {
    const text = await detailText(event(classified, responder, replied));

    expect(text).toContain('來自: AI 召喚');
    expect(text).toContain('狀態: 完成');
  });

  it('shows an interjection as one, not as a summon', async () => {
    const text = await detailText(event({ isCommand: false }, { outcome: 'replied', trigger: 'interject' }, true));

    expect(text).toContain('來自: AI 插話');
    expect(text).toContain('狀態: 完成');
  });

  it('still warns about an unknown command nobody answered', async () => {
    const text = await detailText(event(unknownCommand, null, false));

    expect(text).toContain('來自: unknown');
    expect(text).toContain('狀態: 警告');
  });
});
