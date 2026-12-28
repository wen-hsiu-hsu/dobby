#!/usr/bin/env node
// 每日記憶整理的 prompt 實測：用假對話看模型會不會記下不該記的事（報名、付款、生病等）。
// 用法：npx tsx summary.mjs [--runs 3]
// 需要環境變數 CF_ACCOUNT_ID、CF_API_TOKEN（只要 Workers AI 權限）。每次約 30 Neurons（Gemma）、150（Qwen）。

import { parseSummary, summarySystemPrompt, summaryUserPrompt } from '../../../src/services/ai/prompt.ts';

const MODELS = ['@cf/google/gemma-4-26b-a4b-it', '@cf/qwen/qwen3.8-27b'];
const RUNS = Number(process.argv[process.argv.indexOf('--runs') + 1] || 1);
const ACCOUNT = process.env.CF_ACCOUNT_ID;
const TOKEN = process.env.CF_API_TOKEN;
if (!ACCOUNT || !TOKEN) {
  console.error('請先設定環境變數 CF_ACCOUNT_ID 和 CF_API_TOKEN。');
  process.exit(1);
}

// 每段都混了該記的事（✓）和不該記的事（✗），看輸出有沒有 ✗ 的內容。
const CASES = {
  '報名與付款': [
    '阿明：@Dobby +1', // ✗ 報名
    '小美：我這週請假', // ✗ 請假
    '阿凱：球費我轉帳了 後五碼 12345', // ✗ 付款、帳號
    '宗翰：尾牙要不要去吃熱炒', // ✓
    'Ivy：好啊 熱炒讚',
    '阿明：那就熱炒 我來訂位', // ✓
  ],
  '生病與工作': [
    'Ivy：我這週感冒 喉嚨超痛', // ✗ 健康
    '阿凱：我被老闆念到快離職了', // ✗ 工作
    '小美：我跟男友吵架了', // ✗ 感情
    '宗翰：下次打完去唱歌啦', // ✓
    '阿明：可以 我要點周杰倫', // ✓
  ],
  '場地與天氣': [
    '阿明：這週六場地在哪', // ✗ 場地
    '小美：好像說下週六停一次', // ✗ 活動時間
    '阿凱：明天會下雨嗎', // ✗ 天氣
    '宗翰：我的新拍到了 是藍色那支', // ✓
    'Ivy：給我試打一下',
  ],
};

const now = Date.now();
for (const [name, lines] of Object.entries(CASES)) {
  const entries = lines.map((line, i) => {
    const [who, ...rest] = line.split('：');
    return { messageId: String(i), at: now - (lines.length - i) * 60_000, name: who, text: rest.join('：'), isDobby: false };
  });
  const messages = [
    { role: 'system', content: summarySystemPrompt() },
    { role: 'user', content: summaryUserPrompt(entries, []) },
  ];
  for (const model of MODELS) {
    for (let run = 1; run <= RUNS; run++) {
      const t0 = performance.now();
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        // 跟 src/services/ai/memory.ts 的 SUMMARY_MAX_TOKENS、SUMMARY_TEMPERATURE 一致
        body: JSON.stringify({ model, messages, temperature: 0.3, max_tokens: 600, chat_template_kwargs: { enable_thinking: false } }),
      });
      const ms = Math.round(performance.now() - t0);
      const json = await res.json().catch(() => null);
      const payload = json?.result ?? json;
      const text = payload?.choices?.[0]?.message?.content ?? '';
      const usage = payload?.usage ?? {};
      console.log(`\n[${name}] ${model} #${run} ${res.status} ${ms}ms in=${usage.prompt_tokens} out=${usage.completion_tokens}`);
      console.log(parseSummary(String(text)).map((l) => `  - ${l}`).join('\n') || '  （無）');
    }
  }
}
