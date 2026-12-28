import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loggerMock = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({ logger: loggerMock }));

import { env } from '../../../config/env.js';
import { callAi, type ChatMessage } from '../workers-ai-client.js';

const PRIMARY = '@cf/qwen/qwen3.8-27b';
const FALLBACK = '@cf/google/gemma-4-26b-a4b-it';

// Real 429 body measured on 2026-12-24, with a fake request ID.
const quotaBody = readFileSync(new URL('./fixtures/quota-exhausted.json', import.meta.url), 'utf-8');

const messages: ChatMessage[] = [
  { role: 'system', content: 'system prompt' },
  { role: 'user', content: 'private chat text' },
];

const fetchMock = vi.fn<typeof fetch>();

function reply(content: unknown, usage = { prompt_tokens: 1000, completion_tokens: 100 }): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), { status: 200 });
}

function errorResponse(status: number, code = 1000): Response {
  return new Response(JSON.stringify({ errors: [{ message: 'AiError', code }], success: false }), { status });
}

/** A request that only settles when the client aborts it. */
function hang(_url: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
}

function requestedModels(): string[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string).model);
}

const ask = (budgetMs = 20000) => callAi(messages, Date.now() + budgetMs);

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // Pin every AI variable so a developer's .env cannot change these results.
  Object.assign(env, {
    CF_ACCOUNT_ID: 'test-account',
    CF_AI_API_TOKEN: 'test-cf-token',
    AI_PRIMARY_MODEL: PRIMARY,
    AI_FALLBACK_MODEL: FALLBACK,
    AI_TIMEOUT_MS: 8000,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('callAi: request and response', () => {
  it('posts the chat completion request from the spec', async () => {
    fetchMock.mockResolvedValueOnce(reply('好'));

    await ask();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1/chat/completions');
    expect(init!.method).toBe('POST');
    expect(init!.headers).toEqual({ Authorization: 'Bearer test-cf-token', 'Content-Type': 'application/json' });
    expect(JSON.parse(init!.body as string)).toEqual({
      model: PRIMARY,
      messages,
      temperature: 0.8,
      max_tokens: 200,
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  it('sends a caller\'s token cap and temperature to both models', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(500)).mockResolvedValueOnce(reply('- 一條'));

    await callAi(messages, Date.now() + 20_000, { maxTokens: 600, temperature: 0.3 });

    for (const [, init] of fetchMock.mock.calls) {
      expect(JSON.parse(init!.body as string)).toMatchObject({ max_tokens: 600, temperature: 0.3 });
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts at the caller's timeout instead of AI_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(hang).mockResolvedValueOnce(reply('好'));

    const pending = callAi(messages, Date.now() + 100_000, { timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toMatchObject({ ok: true, usedFallback: true, latencyMs: 30_000 });
  });

  it('returns the reply, token usage and neurons', async () => {
    fetchMock.mockResolvedValueOnce(reply('  Dobby 在。  '));

    const result = await ask();

    expect(result).toMatchObject({
      ok: true,
      text: 'Dobby 在。',
      model: PRIMARY,
      usedFallback: false,
      promptTokens: 1000,
      completionTokens: 100,
      latencyMs: expect.any(Number),
    });
    expect(result.ok && result.neurons).toBeCloseTo((1000 * 40909 + 100 * 290909) / 1_000_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('joins array content', async () => {
    fetchMock.mockResolvedValueOnce(reply([{ type: 'text', text: 'Dobby ' }, { type: 'text', text: '在。' }]));

    expect(await ask()).toMatchObject({ ok: true, text: 'Dobby 在。' });
  });

  it('strips <think> blocks', async () => {
    fetchMock.mockResolvedValueOnce(reply('<think>\n先想一下\n</think>\nDobby 在。'));

    expect(await ask()).toMatchObject({ ok: true, text: 'Dobby 在。' });
  });

  it('reads a response wrapped in result', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { choices: [{ message: { content: '好' } }] } }), { status: 200 })
    );

    expect(await ask()).toMatchObject({
      ok: true,
      text: '好',
      promptTokens: null,
      completionTokens: null,
      neurons: null,
    });
  });

  it('reports no neurons for a model without a known rate', async () => {
    env.AI_PRIMARY_MODEL = '@cf/example/unknown';
    fetchMock.mockResolvedValueOnce(reply('好'));

    expect(await ask()).toMatchObject({ ok: true, promptTokens: 1000, neurons: null });
  });

  it('treats empty content as a valid empty reply', async () => {
    fetchMock.mockResolvedValueOnce(reply(null));

    expect(await ask()).toMatchObject({ ok: true, text: '', usedFallback: false });
  });
});

describe('callAi: no fallback', () => {
  it('reports quota on the measured 429 / 4006 response after one request', async () => {
    fetchMock.mockResolvedValueOnce(new Response(quotaBody, { status: 429 }));

    const result = await ask();

    expect(result).toMatchObject({ ok: false, kind: 'quota', status: 429, model: PRIMARY, usedFallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports quota on 429 with the documented code 3036', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ errors: [{ code: 3036 }], success: false }), { status: 429 }));

    expect(await ask()).toMatchObject({ ok: false, kind: 'quota', usedFallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('reports auth on %i after one request and logs an error', async (status) => {
    fetchMock.mockResolvedValueOnce(errorResponse(status));

    expect(await ask()).toMatchObject({ ok: false, kind: 'auth', status, usedFallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loggerMock.error).toHaveBeenCalledWith(
      { model: PRIMARY, kind: 'auth', status, codes: [1000] },
      'AI call failed'
    );
  });

  it('skips the fallback with less than 2 seconds left', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(500));

    expect(await ask(1500)).toMatchObject({ ok: false, kind: 'server', usedFallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never retries the same model when the fallback equals the primary', async () => {
    env.AI_FALLBACK_MODEL = PRIMARY;
    fetchMock.mockResolvedValueOnce(errorResponse(500));

    expect(await ask()).toMatchObject({ ok: false, kind: 'server', usedFallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('callAi: fallback', () => {
  it.each([
    [429, 3040, 'rate_limited'],
    [500, 3000, 'server'],
    [503, 3000, 'server'],
    [400, 5007, 'bad_request'],
    [422, 5004, 'bad_request'],
    [404, 3042, 'bad_request'],
    [408, 3007, 'timeout'],
  ])('uses the fallback model after HTTP %i (code %i, %s)', async (status, code, kind) => {
    fetchMock.mockResolvedValueOnce(errorResponse(status, code)).mockResolvedValueOnce(reply('好'));

    const result = await ask();

    expect(result).toMatchObject({ ok: true, text: '好', model: FALLBACK, usedFallback: true });
    expect(result.ok && result.neurons).toBeCloseTo((1000 * 9091 + 100 * 27273) / 1_000_000);
    expect(requestedModels()).toEqual([PRIMARY, FALLBACK]);
    expect(loggerMock.warn).toHaveBeenCalledWith({ model: PRIMARY, kind, status, codes: [code] }, 'AI call failed');
  });

  it('uses the fallback model after a network error', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply('好'));

    expect(await ask()).toMatchObject({ ok: true, usedFallback: true });
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({ model: PRIMARY, kind: 'server' }),
      'AI call failed'
    );
  });

  it.each(['<html>oops</html>', '{}', 'null'])('uses the fallback model when the 200 body is %s', async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 })).mockResolvedValueOnce(reply('好'));

    expect(await ask()).toMatchObject({ ok: true, usedFallback: true });
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({ model: PRIMARY, kind: 'parse' }),
      'AI call failed'
    );
  });

  it('aborts after AI_TIMEOUT_MS and uses the fallback model', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(hang).mockResolvedValueOnce(reply('好'));

    const pending = ask();
    await vi.advanceTimersByTimeAsync(7999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toMatchObject({ ok: true, usedFallback: true, latencyMs: 8000 });
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({ model: PRIMARY, kind: 'timeout' }),
      'AI call failed'
    );
  });

  it('aborts a response whose body never arrives', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockImplementationOnce(async (_url, init) => {
        const stalled = new ReadableStream({
          start(controller) {
            init!.signal!.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
          },
        });
        return new Response(stalled, { status: 200 });
      })
      .mockResolvedValueOnce(reply('好'));

    const pending = ask();
    await vi.advanceTimersByTimeAsync(8000);

    expect(await pending).toMatchObject({ ok: true, usedFallback: true });
  });

  it('gives the fallback only the time left before the deadline', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(hang);

    const pending = ask(10000);
    await vi.advanceTimersByTimeAsync(10000);

    expect(await pending).toMatchObject({
      ok: false,
      kind: 'timeout',
      model: FALLBACK,
      usedFallback: true,
      latencyMs: 10000,
    });
    expect(requestedModels()).toEqual([PRIMARY, FALLBACK]);
  });

  it('caps the primary call at the deadline', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(hang);

    const pending = ask(3000);
    await vi.advanceTimersByTimeAsync(3000);

    expect(await pending).toMatchObject({ ok: false, kind: 'timeout', usedFallback: false, latencyMs: 3000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns ok:false with the fallback error when both models fail', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(500)).mockResolvedValueOnce(errorResponse(429, 3040));

    expect(await ask()).toMatchObject({
      ok: false,
      kind: 'rate_limited',
      status: 429,
      model: FALLBACK,
      usedFallback: true,
    });
  });

  it('keeps chat text out of the failure logs', async () => {
    fetchMock.mockImplementation(async () => new Response('private chat text echoed back', { status: 400 }));

    await ask();

    const logged = JSON.stringify([...loggerMock.warn.mock.calls, ...loggerMock.error.mock.calls]);
    expect(logged).toContain('AI call failed');
    expect(logged).not.toContain('private chat text');
  });
});
