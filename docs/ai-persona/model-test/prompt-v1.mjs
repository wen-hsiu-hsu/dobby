// run.mjs --v1：用正式程式的 prompt 跑 scenarios.json。要用 tsx 執行（import 了 .ts）。
// 情境裡的心情、群組梗、群組近況、熱門話題在 v1 沒有對應欄位，不帶進 prompt。
import { systemPrompt as v1System, userPrompt as v1User } from '../../../src/services/ai/prompt.ts';

export const systemPrompt = ({ maxChars }) => v1System(maxChars);

export function userPrompt(s) {
  // s.now 是台灣時間，例如「2026-12-23（三）20:15」
  const now = Date.parse(`${s.now.replace(/（.）/, 'T')}:00+08:00`);
  const earlier = [...s.recent_dobby_replies.matchAll(/「([^」]*)」/g)].map((m) => ({ name: 'Dobby', text: m[1], isDobby: true }));
  const chat = s.messages.map((line) => {
    const [name, ...rest] = line.split('：');
    // 正式程式寫進視窗前會去掉開頭的 @Dobby
    return { name, text: rest.join('：').replace(/^@Dobby\s*/, ''), isDobby: false };
  });
  const entries = [...earlier, ...chat].map((entry, i, all) => ({
    ...entry,
    messageId: String(i),
    at: now - (all.length - 1 - i) * 60_000,
  }));
  // 情境的 memories 是記憶內容；儲存時間一律當成前一天
  const memories = (s.memories ?? []).map((text, i) => ({ id: i + 1, text, at: now - 86_400_000, source: 'ai' }));
  return v1User(now, entries, [], memories);
}
