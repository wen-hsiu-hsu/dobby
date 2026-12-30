// docs/ai-persona/plan-v2.md Q4: only the conditions that need no extra state. 下班 (quota used
// up) is not a mood here, because then the AI is never called.
export type Mood = '平靜' | '厭世' | '難得開心';

/** Hint texts from docs/ai-persona/model-test/prompt.mjs MOOD_HINTS. */
const HINTS: Record<Mood, string> = {
  平靜: '淡淡地吐槽，正常長度',
  厭世: '更短、更懶，常回「嗯」或選擇沉默',
  難得開心: '嘴硬但透露一點溫暖',
};

const INTERJECT_FACTOR: Record<Mood, number> = { 平靜: 1, 厭世: 0.5, 難得開心: 1.5 };

const THANKS = /謝謝|感謝|謝啦/;

const weekday = (at: number) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' }).format(at);

/** `text` is the message being answered. 厭世 wins over 難得開心, as in spec-v1 6.4. */
export function moodAt(now: number, text: string): Mood {
  const day = weekday(now);
  if (day === 'Mon') return '厭世';
  if (day === 'Sat' || THANKS.test(text)) return '難得開心';
  return '平靜';
}

export const moodLine = (mood: Mood) => `心情：${mood}（${HINTS[mood]}）`;

export const interjectFactor = (mood: Mood) => INTERJECT_FACTOR[mood];
