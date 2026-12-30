// Group memory: short notes Dobby keeps about a group, written by the daily summary and by
// admins. Like the rest of the state file, never log their text (ADR 0023).
import { logger } from '../../utils/logger.js';
import { getWindow } from './conversation-window.js';
import { scrubPii } from './pii-scrub.js';
import { MAX_MEMORY_CHARS, parseSummary, summarySystemPrompt, summaryUserPrompt } from './prompt.js';
import { aiState, markDirty, type GroupMemory, type Memory } from './state-store.js';
import { callAi } from './workers-ai-client.js';

export const MAX_MEMORIES = 40;
export { MAX_MEMORY_CHARS } from './prompt.js';

// Five lines of 50 Chinese characters, with room to spare.
const SUMMARY_MAX_TOKENS = 600;
const SUMMARY_TEMPERATURE = 0.3;
// Up to 200 messages in, and nobody waiting on a replyToken: far more room than a summon gets,
// or a slow day would time out, leave the cursor, and time out again on a bigger input tomorrow.
const SUMMARY_TIMEOUT_MS = 30_000;
const SUMMARY_DEADLINE_MS = 70_000;

function groupMemory(groupId: string): GroupMemory {
  return (aiState().memories[groupId] ??= { nextId: 1, summarizedUpTo: 0, items: [] });
}

export function listMemories(groupId: string): Memory[] {
  return aiState().memories[groupId]?.items ?? [];
}

export type AddResult = { ok: true; memory: Memory } | { ok: false; reason: 'empty' | 'too-long' | 'full' };

export function addMemory(groupId: string, text: string, source: Memory['source'], at: number): AddResult {
  // Admins' notes too: every memory goes to Cloudflare on each summon and Dobby may repeat it.
  const trimmed = scrubPii(text.trim());
  if (trimmed === '') return { ok: false, reason: 'empty' };
  if ([...trimmed].length > MAX_MEMORY_CHARS) return { ok: false, reason: 'too-long' };
  const group = groupMemory(groupId);
  if (group.items.length >= MAX_MEMORIES) return { ok: false, reason: 'full' };

  const memory = { id: group.nextId, text: trimmed, at, source };
  group.nextId += 1;
  group.items.push(memory);
  markDirty();
  return { ok: true, memory };
}

/** The removed memory, or undefined when no memory has that id. */
export function forgetMemory(groupId: string, id: number): Memory | undefined {
  const items = listMemories(groupId);
  const index = items.findIndex((memory) => memory.id === id);
  if (index === -1) return undefined;
  const [removed] = items.splice(index, 1);
  markDirty();
  return removed;
}

export type SummaryOutcome = 'added' | 'nothing-new' | 'full' | 'ai-error';

/**
 * Asks the AI for new memories from the messages since the last run. It only adds: old
 * memories are the admins' to remove. On failure the same messages are read again tomorrow.
 */
export async function summarizeGroup(groupId: string, now: number): Promise<SummaryOutcome> {
  const group = groupMemory(groupId);
  const entries = getWindow(groupId).filter((entry) => entry.at > group.summarizedUpTo);
  if (!entries.some((entry) => !entry.isDobby)) return log('nothing-new');
  // Memories never expire, so a full group stays full until an admin removes some.
  if (group.items.length >= MAX_MEMORIES) return log('full');

  const result = await callAi(
    [
      { role: 'system', content: summarySystemPrompt() },
      { role: 'user', content: summaryUserPrompt(entries, group.items) },
    ],
    now + SUMMARY_DEADLINE_MS,
    { maxTokens: SUMMARY_MAX_TOKENS, temperature: SUMMARY_TEMPERATURE, timeoutMs: SUMMARY_TIMEOUT_MS },
  );
  if (!result.ok) return log('ai-error', { kind: result.kind, model: result.model });

  const known = new Set(group.items.map((memory) => memory.text));
  let added = 0;
  let hitLimit = false;
  // Scrubbed here as well as in addMemory, so a line differing only by a phone number is a repeat.
  for (const text of parseSummary(result.text).map(scrubPii)) {
    if (known.has(text)) continue;
    const outcome = addMemory(groupId, text, 'ai', now);
    if (!outcome.ok && outcome.reason === 'full') {
      hitLimit = true;
      break;
    }
    if (outcome.ok) {
      known.add(text);
      added += 1;
    }
  }
  group.summarizedUpTo = entries.at(-1)!.at;
  markDirty();
  return log(hitLimit ? 'full' : 'added', {
    added,
    total: group.items.length,
    model: result.model,
    usedFallback: result.usedFallback,
    latencyMs: result.latencyMs,
    neurons: result.neurons,
  });
}

// Counts and model figures only: never a memory, the chat or a groupId.
function log(outcome: SummaryOutcome, details: Record<string, unknown> = {}): SummaryOutcome {
  const level = outcome === 'full' || outcome === 'ai-error' ? 'warn' : 'info';
  logger[level]({ outcome, ...details }, 'AI memory summary');
  return outcome;
}

/** For tests: memory is module state. */
export function resetMemories(): void {
  aiState().memories = {};
}
