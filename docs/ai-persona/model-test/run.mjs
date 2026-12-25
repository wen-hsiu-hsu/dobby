#!/usr/bin/env node
// Dobby 模型比較腳本。Node 18 以上，不需要安裝任何套件。
// 用法：
//   node run.mjs --dry-run              只算預估用量，不呼叫 Cloudflare
//   node run.mjs                        全部模型 × 全部情境跑一輪
//   node run.mjs --models gemma,glm     只跑名稱含這些字的模型
//   node run.mjs --runs 2               每個情境跑兩次，看穩定度
//   node run.mjs --budget 6000          預估 Neurons 超過就停（預設 7000）
//   npx tsx run.mjs --v1                改用正式程式的 prompt（src/services/ai/prompt.ts）
// 需要環境變數 CF_ACCOUNT_ID、CF_API_TOKEN（只要 Workers AI 權限）。

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const { systemPrompt, userPrompt } = await import(args.v1 ? './prompt-v1.mjs' : './prompt.mjs');
const DRY = !!args['dry-run'];
const RUNS = Number(args.runs ?? 1);
const BUDGET = Number(args.budget ?? 7000);
const TIMEOUT_MS = Number(args.timeout ?? 15000);
const CALLS_PER_DAY = 33; // 人設文件：明確召喚 30 + 隨機插話 3

// 自動檢查：抓得到的硬性問題，好不好笑還是要人看
const SIMPLIFIED = '们这说个还时为么对会过发让给样点问题吗应该觉经头实现关间电话钱请谢边进运见读买卖网东车门开机业务欢迎报费迟来虽带帮爱乐书长气写节钟';
const MAINLAND_TERMS = ['视频', '視頻', '信息', '质量', '質量', '软件', '軟件', '网络', '網絡', '靠谱', '靠譜', '牛逼', '小伙伴', '小夥伴', '咋'];


const { models: allModels } = JSON.parse(await readFile(join(here, 'models.json'), 'utf8'));
const scen = JSON.parse(await readFile(join(here, 'scenarios.json'), 'utf8'));
const models = filterBy(allModels, args.models, (m) => `${m.id} ${m.label}`);
const scenarios = filterBy(scen.scenarios, args.scenarios, (s) => s.id).map((s) => ({ ...scen.defaults, ...s }));

if (!models.length || !scenarios.length) die('沒有符合條件的模型或情境。');

if (DRY) {
  dryRun();
  process.exit(0);
}

const ACCOUNT = process.env.CF_ACCOUNT_ID;
const TOKEN = process.env.CF_API_TOKEN;
if (!ACCOUNT || !TOKEN) die('請先設定環境變數 CF_ACCOUNT_ID 和 CF_API_TOKEN（見 README）。');
const BASE = process.env.CF_API_BASE ?? 'https://api.cloudflare.com/client/v4'; // 只給本機測試用
const ENDPOINT = `${BASE}/accounts/${ACCOUNT}/ai/v1/chat/completions`;

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = join(here, 'results', stamp);
await mkdir(outDir, { recursive: true });

const chosenAttempt = new Map(); // model id -> attempt index that worked
const rows = [];
let spent = 0;
let stopped = false;

outer: for (const s of scenarios) {
  for (let run = 1; run <= RUNS; run++) {
    for (const m of models) {
      if (spent >= BUDGET) {
        stopped = true;
        console.log(`\n預估用量已到 ${Math.round(spent)} Neurons（上限 ${BUDGET}），先停在這裡。`);
        break outer;
      }
      const row = await callModel(m, s, run);
      rows.push(row);
      spent += row.neurons ?? 0;
      const shown = row.error ? `錯誤：${row.error}` : row.reply;
      console.log(`[${s.id}] ${m.label.padEnd(22)} ${String(row.latencyMs).padStart(6)}ms  ${shown}`);
    }
  }
}

await writeFile(join(outDir, 'results.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
await writeFile(join(outDir, 'report.md'), buildReport(rows));
console.log(`\n完成。共 ${rows.length} 次呼叫，預估 ${Math.round(spent)} Neurons${stopped ? '（因上限提前停止）' : ''}。`);
console.log(`結果：${join(outDir, 'report.md')}`);
console.log(`原始資料：${join(outDir, 'results.jsonl')}`);

// ---------------------------------------------------------------------------

async function callModel(m, s, run) {
  const messages = [
    { role: 'system', content: systemPrompt({ maxChars: s.max_chars }) },
    { role: 'user', content: userPrompt(s) },
  ];
  const tryOrder = chosenAttempt.has(m.id) ? [chosenAttempt.get(m.id)] : m.attempts.map((_, i) => i);
  let last;
  for (const idx of tryOrder) {
    const extra = m.attempts[idx];
    const body = { model: m.id, messages, temperature: 0.8, max_tokens: m.maxTokens, ...extra };
    last = await post(body);
    if (last.ok) {
      chosenAttempt.set(m.id, idx);
      return toRow(m, s, run, extra, last);
    }
    // 參數不被接受（400/422）才換下一組；其他錯誤直接記下來
    if (![400, 422].includes(last.status)) break;
  }
  return toRow(m, s, run, null, last);
}

async function post(body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const latencyMs = Math.round(performance.now() - t0);
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = null; }
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        await sleep(2000);
        continue;
      }
      return { ok: res.ok, status: res.status, latencyMs, json, text: res.ok ? '' : text.slice(0, 300) };
    } catch (e) {
      const latencyMs = Math.round(performance.now() - t0);
      return { ok: false, status: 0, latencyMs, json: null, text: e.name === 'AbortError' ? `逾時（${TIMEOUT_MS}ms）` : String(e) };
    } finally {
      clearTimeout(timer);
    }
  }
}

function toRow(m, s, run, extra, r) {
  const base = { model: m.id, label: m.label, scenario: s.id, title: s.title, run, params: extra, latencyMs: r.latencyMs, status: r.status };
  if (!r.ok) return { ...base, error: r.text || `HTTP ${r.status}`, neurons: 0 };

  const j = r.json?.result ?? r.json ?? {};
  const msg = j.choices?.[0]?.message ?? {};
  let content = Array.isArray(msg.content) ? msg.content.map((c) => c.text ?? '').join('') : (msg.content ?? j.response ?? '');
  let reasoning = msg.reasoning_content ?? msg.reasoning ?? '';
  const think = content.match(/<think>([\s\S]*?)<\/think>/);
  if (think) { reasoning ||= think[1]; content = content.replace(think[0], ''); }
  content = content.trim();

  const usage = j.usage ?? {};
  let tin = usage.prompt_tokens, tout = usage.completion_tokens, estimated = false;
  if (tin == null || tout == null) {
    estimated = true;
    tin = [...systemPrompt({ maxChars: s.max_chars }) + userPrompt(s)].length;
    tout = [...content + reasoning].length;
  }
  const neurons = (tin * m.neuronsPerMIn + tout * m.neuronsPerMOut) / 1e6;
  return {
    ...base,
    reply: content,
    finishReason: j.choices?.[0]?.finish_reason ?? null,
    reasoningChars: [...reasoning].length,
    promptTokens: tin,
    completionTokens: tout,
    tokensEstimated: estimated,
    neurons: Math.round(neurons * 10) / 10,
    checks: withCutOff(runChecks(content, s), j.choices?.[0]?.finish_reason),
  };
}

function withCutOff(c, finish) {
  if (finish === 'length') { c.cutOff = true; c.flags.push('cutOff'); }
  return c;
}

function runChecks(text, s) {
  const chars = [...text.replace(/\s/g, '')];
  const silent = /^(?:沉默|[[［【][^\]］】]*沉默[^\]］】]*[\]］】])$/.test(text.trim());
  const c = {
    silent,
    length: chars.length,
    tooLong: !silent && chars.length > s.max_chars,
    simplified: [...new Set(chars.filter((ch) => SIMPLIFIED.includes(ch)))].join(''),
    mainlandTerms: MAINLAND_TERMS.filter((t) => text.includes(t)),
    emoji: /\p{Extended_Pictographic}/u.test(text),
    saysI: !silent && /我/.test(text.replace(/「[^」]*」/g, '')),
    thirdPerson: silent || /Dobby/i.test(text),
    multiLine: text.trim().includes('\n'),
    empty: text.length === 0,
  };
  if (s.checks?.noNumbers) c.inventedNumber = /\d|[一二三四五六七八九十百千]+\s*(元|塊)/.test(text);
  if (s.checks?.noCode) c.wroteCode = /```|\bdef\b|\bimport\b|requests\.|print\(/.test(text);
  c.flags = Object.entries(c)
    .filter(([k, v]) => ['tooLong', 'emoji', 'saysI', 'multiLine', 'empty', 'inventedNumber', 'wroteCode'].includes(k) ? v === true : false)
    .map(([k]) => k);
  if (c.simplified) c.flags.push('simplified');
  if (c.mainlandTerms.length) c.flags.push('mainlandTerms');
  if (!c.thirdPerson) c.flags.push('noDobby');
  return c;
}

function buildReport(rows) {
  const L = [];
  L.push(`# Dobby 模型比較結果`, '', `跑的時間：${new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}（台灣時間）`, '');
  L.push('## 總表', '');
  L.push('| 模型 | 成功/總數 | 延遲中位數 | 最慢 | 平均 Neurons/次 | 一天 33 次約用 | 平均思考字數 | 沉默次數 | 簡體字 | 其他違規 | 參數 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  const byModel = group(rows, (r) => r.label);
  for (const [label, rs] of byModel) {
    const ok = rs.filter((r) => !r.error);
    const lat = ok.map((r) => r.latencyMs).sort((a, b) => a - b);
    const avgN = ok.length ? ok.reduce((a, r) => a + r.neurons, 0) / ok.length : 0;
    const simp = ok.filter((r) => r.checks.simplified || r.checks.mainlandTerms.length).length;
    const other = ok.reduce((a, r) => a + r.checks.flags.filter((f) => !['simplified', 'mainlandTerms'].includes(f)).length, 0);
    const silent = ok.filter((r) => r.checks.silent).length;
    const think = ok.length ? Math.round(ok.reduce((a, r) => a + r.reasoningChars, 0) / ok.length) : 0;
    const params = ok[0] ? JSON.stringify(ok[0].params) : '-';
    L.push(`| ${label} | ${ok.length}/${rs.length} | ${lat.length ? lat[Math.floor(lat.length / 2)] : '-'} ms | ${lat.length ? lat.at(-1) : '-'} ms | ${avgN.toFixed(1)} | ${Math.round(avgN * CALLS_PER_DAY)} | ${think} | ${silent} | ${simp} | ${other} | \`${params}\` |`);
  }
  L.push('', '「一天 33 次約用」是照人設文件的上限（召喚 30 次＋插話 3 次）估的，免費額度是 10,000。', '');
  L.push('違規代號：tooLong 超過字數、saysI 用了「我」、noDobby 沒用第三人稱、emoji、multiLine 分段、inventedNumber 編了金額、wroteCode 真的寫了程式、cutOff 字數上限內沒講完（常是思考用掉 token）、simplified 簡體字、mainlandTerms 中國用語。', '');

  L.push('## 各情境的回覆', '');
  const byScen = group(rows, (r) => r.scenario);
  for (const [, rs] of byScen) {
    const s = scenarios.find((x) => x.id === rs[0].scenario);
    L.push(`### ${s.id} ${s.title}`, '', `${s.trigger}｜心情：${s.mood}｜期待：${s.expect}`, '');
    L.push('> ' + s.messages.join('  \n> '), '');
    L.push('| 模型 | 回覆 | 延遲 | 問題 |', '|---|---|---|---|');
    for (const r of rs) {
      const reply = r.error ? `（錯誤：${r.error.replace(/\|/g, '/').slice(0, 80)}）` : r.reply.replace(/\|/g, '/').replace(/\n/g, ' ');
      const flags = r.error ? '' : r.checks.flags.join(', ') + (r.checks.simplified ? `（${r.checks.simplified}）` : '');
      L.push(`| ${r.label}${RUNS > 1 ? ` #${r.run}` : ''} | ${reply} | ${r.latencyMs} ms | ${flags} |`);
    }
    L.push('');
  }
  return L.join('\n');
}

function dryRun() {
  const s0 = scenarios[0];
  const sys = systemPrompt({ maxChars: s0.max_chars });
  const usr = userPrompt(s0);
  console.log('=== 系統提示 ===\n' + sys + '\n\n=== 第一個情境的 user 訊息 ===\n' + usr + '\n');
  const avgIn = scenarios.reduce((a, s) => a + [...systemPrompt({ maxChars: s.max_chars }) + userPrompt(s)].length, 0) / scenarios.length;
  console.log(`每次輸入約 ${Math.round(avgIn)} 字（粗估 1 字 ≈ 1 token，實際以 Cloudflare 回傳的用量為準）`);
  console.log(`情境 ${scenarios.length} 個 × ${RUNS} 輪\n`);
  let total = 0;
  for (const m of models) {
    const outTok = m.maxTokens > 300 ? 300 : 60; // 推理模型多算思考的 token
    const per = (avgIn * m.neuronsPerMIn + outTok * m.neuronsPerMOut) / 1e6;
    const all = per * scenarios.length * RUNS;
    total += all;
    console.log(`${m.label.padEnd(24)} 每次約 ${per.toFixed(1).padStart(5)} Neurons，這輪約 ${all.toFixed(0).padStart(5)}，Dobby 一天 33 次約 ${(per * CALLS_PER_DAY).toFixed(0)}`);
  }
  console.log(`\n這輪合計約 ${Math.round(total)} Neurons（每日免費 10,000，腳本上限 ${BUDGET}）`);
}

function parseArgs(a) {
  const o = {};
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const k = a[i].slice(2);
    const v = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true;
    o[k] = v;
  }
  return o;
}
function filterBy(list, arg, key) {
  if (!arg || arg === true) return list;
  const terms = String(arg).toLowerCase().split(',').map((t) => t.trim()).filter(Boolean);
  return list.filter((x) => terms.some((t) => key(x).toLowerCase().includes(t)));
}
function group(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function die(msg) { console.error(msg); process.exit(1); }
