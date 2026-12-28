// Starting lists from docs/ai-persona/spec-v1.md 6.5, for the admin to edit. A hit only stops an
// interjection, so a false hit costs one quiet moment. Left out on purpose: 「累」 (usually a joke
// here) and 「走了」 (「我先走了」 is how people leave the chat).
const SENSITIVE_TOPICS = [
  '政治', '選舉', '政黨', '宗教', '地震', '颱風', '水災', '火災', '車禍', '空難',
  '死亡', '過世', '去世', '罹難', '傷亡', '住院', '生病', '癌', '手術', '疾病',
  '自殺', '犯罪', '殺人', '性別', '族群',
];
const LOW_MOOD = ['難過', '想哭', '崩潰', '心情不好', '心情很差', '失戀', '分手', '被裁', '被資遣', '喪禮'];

export function isSensitive(text: string): boolean {
  return [...SENSITIVE_TOPICS, ...LOW_MOOD].some((word) => text.includes(word));
}
