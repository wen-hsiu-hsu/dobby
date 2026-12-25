import { describe, it, expect, vi, beforeEach } from 'vitest';
import { replyMessageWithIds } from '../reply-service.js';
import { lineClient } from '../../../config/line.js';
import { logger } from '../../../utils/logger.js';

vi.mock('../../../config/line.js', () => ({
  lineClient: { replyMessage: vi.fn() },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const mockReplyMessage = vi.mocked(lineClient.replyMessage);
const send = () => replyMessageWithIds('token', [{ type: 'text', text: 'hi' }]);

beforeEach(() => {
  vi.resetAllMocks();
});

describe('replyMessageWithIds', () => {
  it('returns the IDs from sentMessages', async () => {
    mockReplyMessage.mockResolvedValue({ sentMessages: [{ id: 'a' }, { id: 'b' }] });
    expect(await send()).toEqual(['a', 'b']);
  });

  it('returns [] when the response has no sentMessages', async () => {
    mockReplyMessage.mockResolvedValue({} as never);
    expect(await send()).toEqual([]);
  });

  it('returns [] when the SDK returns null for an empty body', async () => {
    mockReplyMessage.mockResolvedValue(null as never);
    expect(await send()).toEqual([]);
  });

  it('returns [] when the reply fails', async () => {
    mockReplyMessage.mockRejectedValue(new Error('boom'));
    expect(await send()).toEqual([]);
  });

  it('logs sentCount without the IDs', async () => {
    mockReplyMessage.mockResolvedValue({ sentMessages: [{ id: 'a' }, { id: 'b' }] });
    await send();
    const fields = vi.mocked(logger.info).mock.calls.find(([, msg]) => msg === 'LINE reply sent')?.[0];
    expect(fields).toMatchObject({ sentCount: 2 });
    expect(JSON.stringify(fields)).not.toContain('"a"');
  });
});
