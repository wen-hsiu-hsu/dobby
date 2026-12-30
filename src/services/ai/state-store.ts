// Holds everything about the AI that has to survive a restart, in one object that is written
// to one file. It contains chat text and raw LINE IDs: never log any of it (ADR 0023).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { logger } from '../../utils/logger.js';

const WRITE_DELAY_MS = 2000;

const entrySchema = z.object({
  messageId: z.string(),
  /** Epoch ms. */
  at: z.number(),
  name: z.string(),
  text: z.string(),
  isDobby: z.boolean(),
});

const memorySchema = z.object({
  id: z.number(),
  text: z.string(),
  /** Epoch ms. */
  at: z.number(),
  source: z.enum(['ai', 'admin']),
});

const groupMemorySchema = z.object({
  /** Ids are never reused, so an admin's `忘記 3` cannot hit a newer memory. */
  nextId: z.number(),
  /** Epoch ms of the newest message the daily summary has read. */
  summarizedUpTo: z.number(),
  items: z.array(memorySchema),
});

const stateSchema = z.object({
  version: z.literal(1),
  limits: z.object({
    groups: z.record(z.string(), z.object({ day: z.string(), count: z.number(), lastAt: z.number() })),
    users: z.record(z.string(), z.number()),
    quotaExhaustedDay: z.string().optional(),
    offDutyNoticeDay: z.string().optional(),
    replyIds: z.array(z.object({ id: z.string(), at: z.number() })),
    // A default, not a version bump, for the same reason as memories below.
    interjections: z.record(z.string(), z.object({ day: z.string(), count: z.number(), lastAt: z.number() })).default({}),
  }),
  conversations: z.record(z.string(), z.array(entrySchema)),
  // A default, not a version bump: a file from before group memory must keep its chat (ADR 0023).
  memories: z.record(z.string(), groupMemorySchema).default({}),
});

export type Entry = z.infer<typeof entrySchema>;
export type Memory = z.infer<typeof memorySchema>;
export type GroupMemory = z.infer<typeof groupMemorySchema>;
export type AiState = z.infer<typeof stateSchema>;

const emptyState = (): AiState => ({
  version: 1,
  limits: { groups: {}, users: {}, replyIds: [], interjections: {} },
  conversations: {},
  memories: {},
});

let state = emptyState();
// Unset until loadAiState(): with AI off, and in most tests, nothing is ever written.
let filePath: string | undefined;
let timer: NodeJS.Timeout | undefined;

export function aiState(): AiState {
  return state;
}

/** Call once at startup, before any event is handled: it replaces the state in memory. */
export function loadAiState(path: string): void {
  filePath = path;
  state = readState(path) ?? emptyState();
}

/** Call after every change to aiState(). The file is written within two seconds. */
export function markDirty(): void {
  if (!filePath) return;
  timer ??= setTimeout(flushAiState, WRITE_DELAY_MS);
}

/** Writes now and synchronously, so it can run right before process.exit(). Never throws. */
export function flushAiState(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!filePath) return;

  try {
    mkdirSync(dirname(filePath), { recursive: true });
    // Rename is atomic: a crash mid-write leaves the previous file whole.
    const temporary = `${filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(state));
    renameSync(temporary, filePath);
  } catch (err) {
    logger.warn({ err }, 'AI state write failed');
  }
}

function readState(path: string): AiState | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    // No file yet is the normal first start.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn({ err }, 'AI state unreadable, starting empty');
    }
    return undefined;
  }

  // Neither error is logged: both can quote the file, which is chat text and LINE IDs.
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    logger.warn({ reason: 'not-json' }, 'AI state invalid, starting empty');
    return undefined;
  }
  const parsed = stateSchema.safeParse(json);
  if (!parsed.success) {
    logger.warn({ reason: 'wrong-shape-or-version' }, 'AI state invalid, starting empty');
    return undefined;
  }
  return parsed.data;
}
