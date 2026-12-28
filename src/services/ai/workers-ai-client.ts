import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type AiErrorKind = 'quota' | 'rate_limited' | 'timeout' | 'server' | 'bad_request' | 'auth' | 'parse';

type Attempt =
  | {
      ok: true;
      text: string;
      model: string;
      // Null when Cloudflare sends no usage, or the model has no known rate.
      promptTokens: number | null;
      completionTokens: number | null;
      neurons: number | null;
    }
  | { ok: false; kind: AiErrorKind; model: string; status?: number };

/** `latencyMs` covers the whole call, including a fallback attempt. */
export type AiResult = Attempt & { usedFallback: boolean; latencyMs: number };

// Neurons per million tokens, from Cloudflare's pricing page as read on 2026-12-23.
const NEURON_RATES: Record<string, { input: number; output: number }> = {
  '@cf/qwen/qwen3.8-27b': { input: 40909, output: 290909 },
  '@cf/google/gemma-4-26b-a4b-it': { input: 9091, output: 27273 },
};

// 4006 was measured on the /ai/v1 endpoint on 2026-12-24; Cloudflare's error table lists 3036.
const QUOTA_ERROR_CODES = [4006, 3036];
const MIN_FALLBACK_BUDGET_MS = 2000;

interface CfResponse {
  result?: CfResponse;
  choices?: { message?: { content?: string | { text?: string }[] | null } }[];
  response?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  errors?: { code?: number }[];
}

/** Defaults fit a summon: one short line, said with some variety. */
export interface CallOptions {
  maxTokens?: number;
  temperature?: number;
  /** Per model; defaults to AI_TIMEOUT_MS. */
  timeoutMs?: number;
}

export async function callAi(messages: ChatMessage[], deadlineAt: number, options: CallOptions = {}): Promise<AiResult> {
  const startedAt = Date.now();
  const primary = await callModel(env.AI_PRIMARY_MODEL, messages, deadlineAt, options);

  // Another model cannot fix an exhausted quota or a rejected token.
  const skipFallback =
    primary.ok ||
    primary.kind === 'quota' ||
    primary.kind === 'auth' ||
    env.AI_FALLBACK_MODEL === env.AI_PRIMARY_MODEL ||
    deadlineAt - Date.now() < MIN_FALLBACK_BUDGET_MS;

  const last = skipFallback ? primary : await callModel(env.AI_FALLBACK_MODEL, messages, deadlineAt, options);
  return { ...last, usedFallback: !skipFallback, latencyMs: Date.now() - startedAt };
}

async function callModel(
  model: string,
  messages: ChatMessage[],
  deadlineAt: number,
  { maxTokens = 200, temperature = 0.8, timeoutMs = env.AI_TIMEOUT_MS }: CallOptions,
): Promise<Attempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, deadlineAt - Date.now()));
  let res: Response;
  let body: string;
  try {
    res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CF_AI_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: controller.signal,
    });
    // Still under the abort timer: the body can stall after the headers arrive.
    body = await res.text();
  } catch {
    return failure(model, controller.signal.aborted ? 'timeout' : 'server');
  } finally {
    clearTimeout(timer);
  }

  const json = parseJson(body);
  if (!res.ok) {
    const codes = Array.isArray(json?.errors) ? json.errors.map((e) => e?.code) : [];
    return failure(model, classify(res.status, codes), res.status, codes);
  }

  const payload = json?.result ?? json;
  const text = replyText(payload);
  if (text === null) return failure(model, 'parse', res.status);

  const promptTokens = payload?.usage?.prompt_tokens ?? null;
  const completionTokens = payload?.usage?.completion_tokens ?? null;
  const rate = NEURON_RATES[model];
  const neurons =
    rate && promptTokens !== null && completionTokens !== null
      ? (promptTokens * rate.input + completionTokens * rate.output) / 1_000_000
      : null;

  return { ok: true, text, model, promptTokens, completionTokens, neurons };
}

function classify(status: number, codes: (number | undefined)[]): AiErrorKind {
  if (status === 429) return codes.some((c) => c !== undefined && QUOTA_ERROR_CODES.includes(c)) ? 'quota' : 'rate_limited';
  if (status === 401 || status === 403) return 'auth';
  if (status === 408) return 'timeout';
  if (status >= 500) return 'server';
  return 'bad_request';
}

// Never log the messages or the response body here: both can carry chat text (ADR 0005).
function failure(model: string, kind: AiErrorKind, status?: number, codes?: (number | undefined)[]): Attempt {
  logger[kind === 'auth' ? 'error' : 'warn']({ model, kind, status, codes }, 'AI call failed');
  return { ok: false, kind, model, status };
}

function parseJson(body: string): CfResponse | null {
  try {
    return JSON.parse(body) as CfResponse;
  } catch {
    return null;
  }
}

/** Null when the response has no reply to read. An empty string is a valid reply. */
function replyText(payload: CfResponse | null): string | null {
  const message = payload?.choices?.[0]?.message;
  const content = message?.content ?? payload?.response;
  if (!message && content == null) return null;

  const joined = Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : (content ?? '');
  if (typeof joined !== 'string') return null;
  return joined.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}
