// The lookbehinds on the first two rules let a match start only at the head of a token;
// without them a 5000-character word takes tens of milliseconds.
const RULES: [RegExp, string][] = [
  // Emails go first: the URL rule would otherwise eat the domain and leave the local part.
  [/(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi, '[Email]'],
  // ASCII only, so a link glued to Chinese text stops where the Chinese starts.
  [/(?:https?:\/\/|www\.)[!-~]+|(?<![a-z0-9.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[!-~]*/gi, '[網址]'],
  // Taiwan mobile: exactly 09xx-xxx-xxx, so a time range such as 0900-1200 is not one.
  [/(?<!\d)09\d{2}[- ]?\d{3}[- ]?\d{3}(?!\d)/g, '[電話]'],
  // Landline and +886. A bare landline prefix needs a separator after it and no / or - before
  // it, so the "05 " of "12/05 1800-2000" is not an area code; unseparated landlines fall to
  // the long-digit rule.
  [
    /(?<!\d)(?:\+886[- ]?\d{1,3}|[(（]0\d{1,3}[)）]|(?<![/-])0[2-8]\d{0,2}(?=[- ]))[- ]?\d{3,4}[- ]?\d{3,4}(?!\d)/g,
    '[電話]',
  ],
  // \p{Nd} also covers full-width digits.
  [/\p{Nd}{8,}/gu, '[數字]'],
];

export function scrubPii(text: string): string {
  return RULES.reduce((result, [pattern, label]) => result.replace(pattern, label), text);
}
