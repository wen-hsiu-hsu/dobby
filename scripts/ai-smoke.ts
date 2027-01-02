/**
 * Call Workers AI once through the real callAi(). Talks to Cloudflare only: no LINE, no database.
 *
 *   npx tsx scripts/ai-smoke.ts [primary-model-id]
 *
 * Reads .env. Set CF_ACCOUNT_ID and CF_AI_API_TOKEN, plus the variables env.ts always
 * requires (LINE_*, DATABASE_URL, LOGS_ACCESS_TOKEN). AI_ENABLED can stay false.
 * Pass a model ID that does not exist to see the fallback model take over.
 */
import { env } from '../src/config/env.js';
import { callAi } from '../src/services/ai/workers-ai-client.js';

if (!env.CF_ACCOUNT_ID || !env.CF_AI_API_TOKEN) {
  console.error('Set CF_ACCOUNT_ID and CF_AI_API_TOKEN in .env first.');
  process.exit(1);
}

const primaryOverride = process.argv[2];
if (primaryOverride) env.AI_PRIMARY_MODEL = primaryOverride;

const result = await callAi(
  [
    { role: 'system', content: '你是 Dobby，羽球社的厭世社畜小精靈。用繁體中文回一句 40 字以內的話。' },
    { role: 'user', content: 'Dobby 你好' },
  ],
  Date.now() + env.AI_TOTAL_DEADLINE_MS
);

console.log(result);
process.exitCode = result.ok ? 0 : 1;
