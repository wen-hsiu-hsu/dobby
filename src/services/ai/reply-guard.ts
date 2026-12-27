const MAX_CHARS = 40;
const MIN_TRUNCATED_CHARS = 6;
const SIMILARITY_LIMIT = 0.6;
// The same 20 lines the prompt asks the model not to repeat (RECENT_DOBBY_REPLIES in prompt.ts).
// The window holds 90 days: a line from weeks ago must not keep Dobby quiet today.
const COMPARED_LINES = 20;

// Both tables are copied from docs/ai-persona/model-test/run.mjs.
const SIMPLIFIED = '们这说个还时为么对会过发让给样点问题吗应该觉经头实现关间电话钱请谢边进运见读买卖网东车门开机业务欢迎报费迟来虽带帮爱乐书长气写节钟';
const MAINLAND_TERMS = ['视频', '視頻', '信息', '质量', '質量', '软件', '軟件', '网络', '網絡', '靠谱', '靠譜', '牛逼', '小伙伴', '小夥伴', '咋'];

export type GuardReason = 'ai-silent' | 'guard-too-long' | 'guard-simplified' | 'guard-similar';

export type GuardResult = { ok: true; text: string } | { ok: false; reason: GuardReason };

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{20E3}]/gu;

// Models sometimes add words inside the brackets, e.g. "[Dobby 沉默]" (Qwen, 2026-12-25 model test).
const SILENT = /[[［【][^\]］】]*沉默[^\]］】]*[\]］】]/;

const stripSpeaker = (text: string) => text.replace(/^Dobby\s*[：:]\s*/i, '');

// Only quotes that wrap the whole reply, not two quoted words at its two ends.
const stripQuotes = (text: string) => text.replace(/^(?:「([^「」]*)」|"([^"]*)"|“([^“”]*)”)$/, '$1$2$3');

/** Cleans up a model reply, or says why Dobby should keep quiet. `dobbyLines` is what Dobby has said, oldest first. */
export function guardReply(raw: string, dobbyLines: string[]): GuardResult {
  const trimmed = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();
  let text = stripSpeaker(stripQuotes(stripSpeaker(trimmed))).trim();
  if (!text || SILENT.test(text)) return { ok: false, reason: 'ai-silent' };

  text = text
    .replace(EMOJI, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  if (!text) return { ok: false, reason: 'ai-silent' };

  const chars = [...text];
  if (chars.length > MAX_CHARS) {
    const head = chars.slice(0, MAX_CHARS);
    const end = Math.max(...[...'。！？…'].map((mark) => head.lastIndexOf(mark)));
    if (end + 1 < MIN_TRUNCATED_CHARS) return { ok: false, reason: 'guard-too-long' };
    text = head.slice(0, end + 1).join('');
  }

  const simplifiedHits =
    new Set([...text].filter((char) => SIMPLIFIED.includes(char))).size +
    MAINLAND_TERMS.filter((term) => text.includes(term)).length;
  if (simplifiedHits >= 2) return { ok: false, reason: 'guard-simplified' };

  if (dobbyLines.slice(-COMPARED_LINES).some((line) => similarity(text, line) >= SIMILARITY_LIMIT)) {
    return { ok: false, reason: 'guard-similar' };
  }
  return { ok: true, text };
}

function bigrams(text: string): Set<string> {
  const chars = [...text];
  if (chars.length < 2) return new Set(chars);
  return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

/** Jaccard similarity of the two texts' character bigrams. */
function similarity(a: string, b: string): number {
  const first = bigrams(a);
  const second = bigrams(b);
  const shared = [...first].filter((gram) => second.has(gram)).length;
  return shared / (first.size + second.size - shared);
}
