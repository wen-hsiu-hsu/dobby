import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const NOON = Date.parse('2026-12-25T12:00:00Z');
const HOUR = 60 * 60 * 1000;

let dir: string;
let path: string;

/** A fresh process: new module state, loaded from the file the way index.ts does it. */
async function boot(statePath: string | undefined = path) {
  vi.resetModules();
  const store = await import('../state-store.js');
  const limits = await import('../limits.js');
  const window = await import('../conversation-window.js');
  const { logger } = await import('../../../utils/logger.js');
  vi.mocked(logger.warn).mockClear();
  if (statePath) store.loadAiState(statePath);
  return { store, limits, window, logger };
}

const message = (messageId: string, text = '晚上打球嗎') => ({
  messageId,
  at: Date.now(),
  name: '阿明',
  text,
  isDobby: false,
});

const onDisk = () => JSON.parse(readFileSync(path, 'utf8'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  dir = mkdtempSync(join(tmpdir(), 'dobby-state-'));
  path = join(dir, 'data', 'state.json');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.mocked(renameSync).mockClear();
  rmSync(dir, { recursive: true, force: true });
});

describe('AI state across a restart', () => {
  it('keeps the chat, the cooldowns, the reply IDs and the exhausted quota', async () => {
    const before = await boot();
    before.window.addToWindow('g1', message('m1'));
    before.limits.claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: NOON });
    before.limits.rememberAiReplyId('sent-1', NOON);
    vi.advanceTimersByTime(2000);

    const after = await boot();

    expect(after.window.getWindow('g1')).toEqual([{ ...message('m1'), at: NOON }]);
    expect(after.limits.recentAiReplyIds(NOON)).toEqual(new Set(['sent-1']));
    const claim = (groupId: string, userId: string, now: number) =>
      after.limits.claimSummon({ groupId, userId, isRedelivery: false, now });
    expect(claim('g1', 'u2', NOON + 19_999)).toEqual({ action: 'skip', reason: 'cooldown-group' });
    expect(claim('g2', 'u1', NOON + 59_999)).toEqual({ action: 'skip', reason: 'cooldown-user' });
    // g1 was still waiting for its answer when the process stopped: that call is gone.
    expect(claim('g1', 'u2', NOON + 20_000)).toEqual({ action: 'call' });
  });

  it('keeps the day’s summon count', async () => {
    const before = await boot();
    for (let i = 0; i < 30; i++) {
      before.limits.claimSummon({ groupId: 'g1', userId: `u${i}`, isRedelivery: false, now: NOON + i * 60_000 });
      before.limits.releaseSummon('g1');
    }
    before.store.flushAiState();

    const after = await boot();

    const next = { groupId: 'g1', userId: 'u30', isRedelivery: false, now: NOON + HOUR };
    expect(after.limits.claimSummon(next)).toEqual({ action: 'skip', reason: 'daily-cap' });
  });

  it('does not send the off-duty line a second time', async () => {
    const before = await boot();
    before.limits.markQuotaExhausted(NOON);
    before.limits.takeOffDutyNotice(NOON);
    before.store.flushAiState();

    const after = await boot();

    expect(after.limits.claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: NOON })).toEqual({
      action: 'skip',
      reason: 'quota-exhausted',
    });
  });

  it('still owes the off-duty line when its send failed before the restart', async () => {
    const before = await boot();
    before.limits.markQuotaExhausted(NOON);
    before.limits.takeOffDutyNotice(NOON);
    vi.advanceTimersByTime(2000);
    before.limits.returnOffDutyNotice();
    vi.advanceTimersByTime(2000);

    const after = await boot();

    expect(after.limits.takeOffDutyNotice(NOON)).toBe(true);
  });
});

describe('writing the state file', () => {
  it('writes once, two seconds after the first change, however many follow', async () => {
    const { window } = await boot();

    window.addToWindow('g1', message('m1'));
    vi.advanceTimersByTime(1500);
    window.addToWindow('g1', message('m2'));
    vi.advanceTimersByTime(499);
    expect(renameSync).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(renameSync).toHaveBeenCalledTimes(1);
    expect(onDisk().conversations.g1).toHaveLength(2);

    vi.advanceTimersByTime(60_000);
    expect(renameSync).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (app: Awaited<ReturnType<typeof boot>>) => unknown]>([
    ['a chat message', ({ window }) => window.addToWindow('g1', message('m1'))],
    ['a summon', ({ limits }) => limits.claimSummon({ groupId: 'g1', userId: 'u1', isRedelivery: false, now: NOON })],
    ['the exhausted quota', ({ limits }) => limits.markQuotaExhausted(NOON)],
    ['the off-duty line taken', ({ limits }) => limits.takeOffDutyNotice(NOON)],
    ['the off-duty line given back', ({ limits }) => limits.returnOffDutyNotice()],
    ['a reply ID', ({ limits }) => limits.rememberAiReplyId('sent-1', NOON)],
  ])('saves %s on its own', async (_label, change) => {
    change(await boot());

    vi.advanceTimersByTime(2000);

    expect(renameSync).toHaveBeenCalledTimes(1);
  });

  it('writes a later change too', async () => {
    const { window } = await boot();
    window.addToWindow('g1', message('m1'));
    vi.advanceTimersByTime(2000);

    window.addToWindow('g1', message('m2'));
    vi.advanceTimersByTime(2000);

    expect(onDisk().conversations.g1).toHaveLength(2);
  });

  it('writes at once when flushed, and leaves no temporary file', async () => {
    const { store, window } = await boot();
    window.addToWindow('g1', message('m1'));

    store.flushAiState();

    expect(onDisk()).toMatchObject({ version: 1, conversations: { g1: [{ messageId: 'm1' }] } });
    expect(readdirSync(join(dir, 'data'))).toEqual(['state.json']);
  });

  it('never writes unless it was loaded, as with AI off', async () => {
    const { store, window, limits, logger } = await boot('');

    window.addToWindow('g1', message('m1'));
    limits.rememberAiReplyId('sent-1', NOON);
    vi.advanceTimersByTime(60_000);
    store.flushAiState();

    expect(renameSync).not.toHaveBeenCalled();
    // An attempt that failed, say on a directory that cannot be made, would warn.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns instead of throwing when the file cannot be written', async () => {
    writeFileSync(join(dir, 'data'), 'a file where the directory should be');
    const { window, logger } = await boot();
    vi.mocked(logger.warn).mockClear();

    window.addToWindow('g1', message('m1'));

    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'AI state write failed');
  });
});

describe('group memory in the state file', () => {
  it('survives a restart, ids included', async () => {
    const before = await boot();
    const memory = await import('../memory.js');
    memory.addMemory('g1', '尾牙去吃熱炒', 'admin', NOON);
    memory.addMemory('g1', '阿凱要買新拍', 'ai', NOON);
    memory.forgetMemory('g1', 2);
    before.store.flushAiState();

    await boot();
    const after = await import('../memory.js');

    expect(after.listMemories('g1')).toEqual([{ id: 1, text: '尾牙去吃熱炒', at: NOON, source: 'admin' }]);
    expect(after.addMemory('g1', '新的一條', 'admin', NOON)).toMatchObject({ ok: true, memory: { id: 3 } });
  });

  it('loads a file written before group memory without losing its chat', async () => {
    const chat = { messageId: 'm1', at: NOON, name: '阿明', text: '晚上打球嗎', isDobby: false };
    const old = { version: 1, limits: { groups: {}, users: {}, replyIds: [] }, conversations: { g1: [chat] } };
    writeFileSync(join(dir, 'state.json'), JSON.stringify(old));

    const { store, window, logger } = await boot(join(dir, 'state.json'));

    expect(window.getWindow('g1')).toEqual([chat]);
    expect(store.aiState().memories).toEqual({});
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('loading a bad state file', () => {
  const valid = { version: 1, limits: { groups: {}, users: {}, replyIds: [], interjections: {} }, conversations: {}, memories: {} };
  const chat = { messageId: 'm1', at: NOON, name: '阿明', text: '祕密訊息', isDobby: false };

  it.each([
    ['cut off mid-write', JSON.stringify({ ...valid, conversations: { 'group-secret': [chat] } }).slice(0, -5)],
    ['not JSON at all', '祕密訊息'],
    ['from another version', JSON.stringify({ ...valid, version: 2, conversations: { 'group-secret': [chat] } })],
    ['of the wrong shape', JSON.stringify({ ...valid, conversations: { 'group-secret': [{ ...chat, at: '祕密' }] } })],
  ])('starts empty and warns without quoting it when it is %s', async (_label, content) => {
    writeFileSync(join(dir, 'state.json'), content);

    const { store, window, logger } = await boot(join(dir, 'state.json'));

    expect(store.aiState()).toEqual(valid);
    expect(window.getWindow('group-secret')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    expect(logged).not.toContain('祕密');
    expect(logged).not.toContain('group-secret');
  });

  it('warns and starts empty when it cannot be read', async () => {
    const { store, logger } = await boot(dir);

    expect(store.aiState()).toEqual(valid);
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'AI state unreadable, starting empty');
  });

  it('starts empty without a warning on the first run', async () => {
    const { store, logger } = await boot();

    expect(store.aiState()).toEqual(valid);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
