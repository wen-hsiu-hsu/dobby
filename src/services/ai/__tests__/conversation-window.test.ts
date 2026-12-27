import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { addToWindow, getWindow, resetWindows, type Entry } from '../conversation-window.js';
import { aiState } from '../state-store.js';

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function entry(overrides: Partial<Entry> = {}): Entry {
  return { messageId: 'msg', at: Date.now(), name: '阿明', text: '哈囉', isDobby: false, ...overrides };
}

const ids = (groupId: string) => getWindow(groupId).map((e) => e.messageId);

beforeEach(() => {
  resetWindows();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-09T12:00:00+08:00'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('conversation window', () => {
  it('keeps the newest 200 entries of a group, oldest first', () => {
    for (let i = 1; i <= 201; i++) addToWindow('g1', entry({ messageId: `m${i}` }));

    expect(ids('g1')).toEqual(Array.from({ length: 200 }, (_, i) => `m${i + 2}`));
  });

  it('drops entries older than 90 days', () => {
    addToWindow('g1', entry({ messageId: 'old' }));

    vi.advanceTimersByTime(NINETY_DAYS_MS);
    expect(ids('g1')).toEqual(['old']);

    vi.advanceTimersByTime(1);
    expect(ids('g1')).toEqual([]);

    addToWindow('g1', entry({ messageId: 'new' }));
    expect(ids('g1')).toEqual(['new']);
    // Gone from what gets written to the file, not only from what is read.
    expect(aiState().conversations['g1']!.map((e) => e.messageId)).toEqual(['new']);
  });

  it('keeps groups apart', () => {
    addToWindow('g1', entry({ messageId: 'a' }));
    addToWindow('g2', entry({ messageId: 'b' }));

    expect(ids('g1')).toEqual(['a']);
    expect(ids('g2')).toEqual(['b']);
    expect(ids('g3')).toEqual([]);
  });

  it.each([
    ['', '某人'],
    [`U${'0123456789abcdef'.repeat(2)}`, '某人'],
    ['阿明', '阿明'],
    ['Uncle Bob', 'Uncle Bob'],
  ])('stores the name %j as %s', (name, expected) => {
    addToWindow('g1', entry({ name }));

    expect(getWindow('g1')[0]!.name).toBe(expected);
  });

  it('stores the text already scrubbed', () => {
    addToWindow('g1', entry({ text: '我的電話 0912-345-678' }));

    expect(getWindow('g1')[0]!.text).toBe('我的電話 [電話]');
  });

  it('ignores a message already in the window, as on a LINE redelivery', () => {
    addToWindow('g1', entry({ messageId: 'm1', text: 'first' }));
    addToWindow('g1', entry({ messageId: 'm1', text: 'first' }));

    expect(getWindow('g1')).toHaveLength(1);
  });

  it('adds and scrubs in under 0.1 ms per entry', () => {
    vi.useRealTimers();
    const text = '明天打球 https://example.com/a?b=1 a@example.com 0912-345-678 帳號 123456789012';
    const count = 10_000;

    const startedAt = performance.now();
    for (let i = 0; i < count; i++) addToWindow('g1', entry({ messageId: `m${i}`, text }));
    const meanMs = (performance.now() - startedAt) / count;

    console.log(`conversation window: mean ${meanMs.toFixed(5)} ms per entry over ${count} entries`);
    expect(meanMs, `mean ${meanMs.toFixed(5)} ms per entry`).toBeLessThan(0.1);
  });
});
