// When Dobby speaks up without being called: the chat-only conditions of
// docs/ai-persona/plan-v2.md Q4. The per-group limits live in limits.ts (claimInterjection).
import { isSensitive } from './content-filter.js';
import type { Entry } from './conversation-window.js';

const BASE_CHANCE = 0.03;
const ACTIVE_WINDOW_MS = 10 * 60 * 1000;
const ACTIVE_MIN_MESSAGES = 5;
const DOBBY_QUIET_MS = 30 * 60 * 1000;
/** The triggering message and the 2 before it. */
const FILTERED_MESSAGES = 3;

const taipeiHour = (at: number) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', hour: 'numeric', hourCycle: 'h23' }).format(at));

/** `entries` is the window ending with the triggering message; `factor` is the mood's. */
export function wantsToInterject(entries: Entry[], now: number, factor: number, random: () => number): boolean {
  const hour = taipeiHour(now);
  if (hour >= 23 || hour < 8) return false;

  const others = entries.filter((entry) => !entry.isDobby);
  if (others.slice(-FILTERED_MESSAGES).some((entry) => isSensitive(entry.text))) return false;
  if (others.filter((entry) => now - entry.at < ACTIVE_WINDOW_MS).length < ACTIVE_MIN_MESSAGES) return false;

  // Only AI replies are in the window; a command reply does not count as Dobby speaking.
  const lastDobby = entries.filter((entry) => entry.isDobby).at(-1);
  if (lastDobby && now - lastDobby.at < DOBBY_QUIET_MS) return false;

  return random() < BASE_CHANCE * factor;
}
