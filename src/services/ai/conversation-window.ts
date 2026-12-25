import { scrubPii } from './pii-scrub.js';

export interface Entry {
  messageId: string;
  /** Epoch ms. */
  at: number;
  name: string;
  text: string;
  isDobby: boolean;
}

const MAX_ENTRIES = 30;
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
// trackUser stores the userId as the Custom Name when LINE returns no profile.
const LINE_USER_ID = /^U[0-9a-f]{32}$/i;

// Memory only: chat text must not reach a file or a log from here.
const windows = new Map<string, Entry[]>();

export function addToWindow(groupId: string, entry: Entry): void {
  // LINE redelivers an event it thinks failed; the same message must not appear twice.
  if (windows.get(groupId)?.some((e) => e.messageId === entry.messageId)) return;
  const name = !entry.name || LINE_USER_ID.test(entry.name) ? '某人' : entry.name;
  const entries = [...getWindow(groupId), { ...entry, name, text: scrubPii(entry.text) }];
  windows.set(groupId, entries.slice(-MAX_ENTRIES));
}

/** In the order they were added, without the ones older than two hours. */
export function getWindow(groupId: string): Entry[] {
  const cutoff = Date.now() - MAX_AGE_MS;
  return (windows.get(groupId) ?? []).filter((entry) => entry.at >= cutoff);
}

/** For tests: the window is module state. */
export function resetWindows(): void {
  windows.clear();
}
