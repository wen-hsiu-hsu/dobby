import { scrubPii } from './pii-scrub.js';
import { aiState, markDirty, type Entry } from './state-store.js';

export type { Entry };

const MAX_ENTRIES = 200;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
// trackUser stores the userId as the LINE display name when LINE returns no profile.
const LINE_USER_ID = /^U[0-9a-f]{32}$/i;

export function addToWindow(groupId: string, entry: Entry): void {
  // LINE redelivers an event it thinks failed; the same message must not appear twice.
  if (aiState().conversations[groupId]?.some((e) => e.messageId === entry.messageId)) return;
  const name = !entry.name || LINE_USER_ID.test(entry.name) ? '某人' : entry.name;
  const entries = [...getWindow(groupId), { ...entry, name, text: scrubPii(entry.text) }];
  aiState().conversations[groupId] = entries.slice(-MAX_ENTRIES);
  markDirty();
}

/** In the order they were added, without the ones older than 90 days. */
export function getWindow(groupId: string): Entry[] {
  const cutoff = Date.now() - MAX_AGE_MS;
  return (aiState().conversations[groupId] ?? []).filter((entry) => entry.at >= cutoff);
}

/** For tests: the window is module state. */
export function resetWindows(): void {
  aiState().conversations = {};
}
