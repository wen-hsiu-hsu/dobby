# AI 人設 v1 多 PR 計畫

> 2026-12-25 寫，基準 `main` = `38fdc8e`（936 個測試全過）。範圍以 [`README.md`](README.md) 的 2026-12-25 定案為準，跟 [`spec-v1.md`](spec-v1.md) 衝突時以 README 為準。**這份是計畫，還沒有任何實作。**

## 目標

群組裡有人叫 Dobby 時，用「厭世社畜小精靈」人設回一句；`AI_ENABLED=false` 時 bot 行為跟現在一模一樣。v1 只做：明確召喚、短期對話視窗（只在記憶體）、防洗版（每日上限、冷卻、同群同時只跑一個）、額度用完處理。`@Dobby 別記我` 原本在 v1，2026-12-25 討論後捨棄（見文末「已定案的使用者可見設定」）。

## 開工前實測的三個假設（已回答）

| 假設 | 結果 | 證據 |
|---|---|---|
| Workers AI 額度用完的錯誤格式 | HTTP 429，body `{"errors":[{"message":"AiError: AiError: you have used up your daily free allocation of 10,000 neurons, please upgrade …","code":4006}],"success":false,"result":{},"messages":[]}` | **實測**：`model-test/results/2026-12-24T06-39-14/results.jsonl` 84 次呼叫全部是 429／4006，端點就是規格用的 `/ai/v1/chat/completions`。沒看過「非額度的 429」長怎樣 |
| `@line/bot-sdk` 的 `replyMessage` 是否回傳 `sentMessages` | 會。10.6.0 的 `replyMessage` 直接回傳解析後的 response body（型別 `ReplyMessageResponse { sentMessages: { id, quoteToken? }[] }`）；body 是空的時候回 `null` | **實測**：用真的 SDK 打本機假 LINE 伺服器，回傳值等於伺服器送的 JSON，空 body 回 `null`。真 LINE 會不會帶 `sentMessages` 是看 LINE 文件，沒有真的送訊息確認，留給 P1 的上線檢查 |
| Notion 欄位不存在時 `getCheckbox` 回什麼 | `false`（`property-helpers.ts:39`：`!prop` 或型別不是 checkbox 都回 false） | **實測**：tsx 跑真的 `getCheckbox`：缺欄位→false、型別錯→false、有勾→true。後來 `AI 不記錄` 欄位整個捨棄，v1 用不到這個結果 |

原型都是丟棄式的，放在 scratchpad，不進 repo。

## 跟規格相比砍掉的東西

照 README 定案，下面這些 v1 不做，也不留骨架：隨機插話、心情（prompt 沒有心情行）、CPU 溫度、梗庫與相關指令、群組近況、節日、天氣、熱搜、**狀態 JSON 檔**。

狀態檔砍掉帶來的連帶簡化：

- 計數、冷卻、額度狀態、Dobby 送出的訊息 ID 全部放記憶體，重啟就清空。
- userId 不用雜湊：雜湊是為了寫進狀態檔。v1 只有冷卻用 userId 當 key，只活在記憶體，不進 prompt、不進 log；視窗不存 userId。
- 不用每日 Neurons 累計（只拿來算「厭世」心情），每次呼叫的 neurons 只記在 log。
- 不需要 `AI_STATE_PATH`、docker volume、`.gitignore`、`graceful-shutdown.ts` 的改動。

README 沒有明講、這份計畫也不做的：`@Dobby 失憶`、口頭禪一天一次、「不要虧我」自動勾選。規則過濾和所有「記不記」的設定已定案不做。

## PR 一覽與相依

落地順序：**P1 ∥ P2 → P3 → P4**

```
main ─┬─ P1 reply-ids ──────────────┐
      └─ P2 ai-client ── P3 ai-window ─┴─ P4 ai-summon
```

- **P1、P2 互相獨立**，都從 `main` 開分支。
- **P3 等 P2**：`AI_ENABLED`、`AI_GROUP_IDS` 由 P2 加進 `env.ts`，P3 不再碰 `env.ts`，避免兩個 PR 改同一段 schema。
- **P4 等 P1 和 P3**：要用 P1 回傳的訊息 ID 判斷「引用 Dobby 的回覆」，要用 P3 的視窗組 prompt。
- **要你看過才能合併**：P4（Dobby 開始在群組講話）。另外每次合併到 `main` 都會自動部署到樹莓派，所以每個 PR 合併前都要你明講「部署」。

每個 PR 共同的檢查（下面各節不再重複）：

- [ ] `npm run test:brief` 全過，總數 ≥ 936。
- [ ] `git diff --diff-filter=M --name-only main -- '*.test.ts'` 是空的：既有測試檔一個字都沒改（`src/test-utils/` 不是測試檔，可以改）。
- [ ] `bash scripts/check-conventions.sh`、`tsc` 通過。
- [ ] 照 `/doc-sync` 同步這個 PR 動到的行為；AI 的主文件是 P3 新建的 `docs/ai.md`，其他文件一句話加連結。
- [ ] 功能等級的 PR（P3、P4）跑一個 code review agent（程式審查＋文件同步檢查合在一起）；P4 動到訊息主流程，用預設模型。

---

## P1 `reply-ids`：`replyMessage` 回傳送出的訊息 ID

**依賴**
- [ ] 無，從 `main` 開。

**會改的檔案**
- [ ] `src/services/line/reply-service.ts`
- [ ] `src/services/line/__tests__/reply-service.helpers.test.ts`（新檔，名稱可調；不改既有的 `reply-service.test.ts`）

**做的事**
- [ ] 新增 `replyMessageWithIds`（回傳 `Promise<string[]>`）：成功時回 `res?.sentMessages?.map(m => m.id) ?? []`，失敗（catch）回 `[]`。`replyMessage` 維持 `Promise<void>`、轉呼叫它：原本打算直接改 `replyMessage` 的回傳型別，但既有測試 `with-fresh-calendar-event.test.ts:90` 把它 mock 成回傳 `void`，改型別會讓 tsc 失敗，而既有測試檔不能改。P4 送 AI 回覆時用 `replyMessageWithIds`。
- [ ] 陷阱：SDK 在空 body 時回 `null`（實測），既有測試的 mock 有回 `{}`（`create-test-bot.ts:183`）和 `{ sentMessages: [] }`，三種都要回 `[]` 不能丟錯。
- [ ] `LINE reply sent` 的 info log 加 `sentCount`（只放數量，不放 ID）。

**看得到的結果**
- 使用者看不到任何差別；`/logs` 的 `LINE reply sent` 多一個 `sentCount`。

**驗證**
- [ ] 單元（`replyMessageWithIds`）：SDK mock 分別回 `{ sentMessages: [{id:'a'},{id:'b'}] }`、`{}`、`null`、丟錯，回傳值依序是 `['a','b']`、`[]`、`[]`、`[]`。
- [ ] 上線：開發用 channel（`.env.ngrok`）傳 `@Dobby` 自我介紹，`/logs` 該事件的 `LINE reply sent` 出現 `sentCount: 1`。通過條件：`sentCount ≥ 1`。這一步順便確認真 LINE 的回應有 `sentMessages`；如果是 0，P4 的「引用召喚」要改設計，先停下來。
- [ ] 效能：不適用（多一次陣列 map）。

---

## P2 `ai-client`：環境變數與 Workers AI 呼叫

**依賴**
- [ ] 無，從 `main` 開。

**會改的檔案**
- [ ] `src/config/env.ts`、`.env.example`
- [ ] `src/services/ai/workers-ai-client.ts`（新）：模型 ID、Neurons 費率、呼叫、逾時、備用模型、錯誤分類都放這一個檔
- [ ] `src/services/ai/__tests__/workers-ai-client.test.ts`、`src/services/ai/__tests__/fixtures/quota-exhausted.json`（新）
- [ ] `scripts/ai-smoke.ts`（新）
- [ ] `docs/development.md`（環境變數段落）

**做的事**
- [ ] env 只加 v1 需要的：`AI_ENABLED`（預設 false）、`AI_GROUP_IDS`（照 `DOBBY_GROUP_IDS` 的寫法）、`CF_ACCOUNT_ID`、`CF_AI_API_TOKEN`、`AI_PRIMARY_MODEL`（預設 `@cf/google/gemma-4-26b-a4b-it`）、`AI_FALLBACK_MODEL`（預設 `@cf/qwen/qwen3.8-27b`；12-25 實測後對調，見 ADR 0021）、`AI_TIMEOUT_MS`（8000）、`AI_TOTAL_DEADLINE_MS`（20000）。`superRefine`：`AI_ENABLED=true` 時 `CF_ACCOUNT_ID`、`CF_AI_API_TOKEN` 必填，照 R2 那段寫。不加規格裡的 `AI_DAILY_NEURON_BUDGET`、`AI_STATE_PATH`、溫度、梗庫、天氣、熱搜變數。
- [ ] `callAi(messages, deadlineAt)`：請求格式照規格 9.1（`temperature: 0.8`、`max_tokens: 200`、`chat_template_kwargs.enable_thinking: false`），回應解析照 `model-test/run.mjs` 的 `toRow`（content 可能是陣列、去掉 `<think>`）。逾時與備用照規格 9.2：同一個模型不重試、`quota` 和 `auth` 不換備用、剩不到 2 秒不叫備用。
- [ ] 回傳一個判別聯集，不要用例外傳錯誤種類：`{ ok: true, text, model, usedFallback, latencyMs, promptTokens, completionTokens, neurons } | { ok: false, kind: 'quota' | 'rate_limited' | 'timeout' | 'server' | 'bad_request' | 'auth' | 'parse', ... }`。
- [ ] 額度判斷用實測格式：HTTP 429 **且** `errors[].code === 4006`。不要用訊息字串比對當主條件（字串裡有每次不同的 request ID）。其他 429 當 `rate_limited`，換備用模型。
- [ ] fixture 用 2026-12-24 實測的 body 原文，把括號裡的 request ID 換成假的。
- [ ] `scripts/ai-smoke.ts`：用正式的 `callAi` 打一次真的 Cloudflare，印出 `ok/kind/model/usedFallback/latencyMs/neurons` 和回覆。只呼叫 Cloudflare，不碰 LINE 和 Notion。可以用參數把主模型換成不存在的 ID，用來看備用模型。

**看得到的結果**
- `AI_ENABLED=false`（預設）時什麼都沒變，沒有任何程式呼叫 `callAi`。

**驗證**
- [ ] 單元（`vi.stubGlobal('fetch', …)`）：成功、content 是陣列、`<think>` 被去掉、429＋4006→`quota` 且只打一次 fetch、429 其他碼→換備用、500→換備用、400→換備用、401→`auth` 且只打一次、逾時→換備用、剩 1.5 秒時主模型失敗→不叫備用、兩個都失敗→`ok:false`。
- [ ] env 單元：`AI_ENABLED=true` 沒給 CF 變數會驗證失敗；不設 `AI_ENABLED` 等於 false。
- [ ] 上線：你在本機用自己的 token 跑 `npx tsx scripts/ai-smoke.ts`。通過條件：`ok: true`、`usedFallback: false`、回一句繁中。再跑一次帶不存在的主模型 ID，通過條件：`usedFallback: true`、`ok: true`。額度用完沒辦法便宜地在線上重現，以上面的實測 fixture 為準。
- [ ] 效能：smoke 印出的 `latencyMs`，基準是 2026-12-24 實測 Qwen 中位數 0.97 秒、最慢 4.9 秒。超過 8 秒（逾時值）就停下來查。

---

## P3 `ai-window`：短期對話視窗（只在記憶體）

**依賴**
- [ ] P2 已合併（要用 `AI_ENABLED`、`AI_GROUP_IDS`）。

**會改的檔案**
- [ ] `src/services/ai/conversation-window.ts`、`src/services/ai/pii-scrub.ts`（新）＋測試
- [ ] `src/handlers/message-handler.ts`
- [ ] `src/test-utils/create-test-bot.ts`
- [ ] `docs/ai.md`（新，AI 主文件）、`docs/README.md` 目錄表

**做的事**
- [ ] 資料形狀：`Entry = { messageId, at, name, text, isDobby }`，`Map<groupId, Entry[]>`，每群最多 30 則、超過 2 小時丟掉。`text` 先過 `pii-scrub`（網址、Email、台灣電話、連續 8 位以上數字）。`name` 用 `notionUser.customName`，空的或長得像 userId 就用「某人」。視窗不存 userId。
- [ ] `message-handler.ts`：抽一個 `isAiGroup = env.AI_ENABLED && source 是 group && groupId 在 AI_GROUP_IDS`。成立而且不是指令時，把訊息寫進視窗。私訊、room、指令、非文字訊息都不寫。這個 PR 還沒有任何地方讀視窗內容（P4 才讀）。
- [ ] 收回訊息（`unsend` 事件）不做任何處理，`event-router.ts` 不改：被收回的訊息留在視窗裡，直到被擠出 30 則或超過 2 小時（已定案）。
- [ ] `create-test-bot.ts`：`UserContext` 加選填的 `messageId`、`mention`、`quotedMessageId`、`isRedelivery`；`replyMessage` 的 mock 改回 `{ sentMessages: [{ id: 'sent-<n>' }] }`。選填欄位不給時產生的事件要跟現在完全一樣。

**看得到的結果**
- 使用者看不到任何差別，`AI_ENABLED=true` 也一樣（只多了記憶體裡的資料）。

**驗證**
- [ ] 單元：30 則上限、2 小時過期（fake timers）、PII 四種替換、名字退回「某人」。
- [ ] handler 測試：`AI_ENABLED=true`＋群組在名單：聊天進視窗、指令不進、私訊不進、不在名單的群組不進；`AI_ENABLED=false` 時什麼都不進。
- [ ] handler 測試：`AI_ENABLED=true` 時，既有自動回覆和指令的回覆內容、Notion 呼叫跟 `AI_ENABLED=false` 一樣（同一組輸入跑兩次比對）。
- [ ] 上線：開發 channel 開 `AI_ENABLED=true`、`AI_GROUP_IDS` 只放測試群組，傳一般聊天、`@Dobby +1`、一句會觸發自動回覆的話。通過條件：回覆內容跟關掉時一樣，`/logs` 沒有新的 warn/error。
- [ ] 效能：指標是群組聊天訊息的處理時間。探針：vitest 裡對 `window.add`＋`scrub` 連跑 10,000 則量平均時間。主幹基準是 0（主幹沒有這段）；每則超過 0.1 ms 就算失敗。

---

## P4 `ai-summon`：召喚回覆（需要你看過才合併）

**依賴**
- [ ] P1、P3 已合併。

**會改的檔案**
- [ ] `src/services/ai/trigger.ts`、`limits.ts`、`prompt.ts`、`reply-guard.ts`、`responder.ts`（新）＋測試
- [ ] `src/handlers/message-handler.ts`
- [ ] `docs/ai.md`、`docs/adr/0021-ai-persona-summon.md`（新）、`docs/architecture.md`、`docs/logging.md`；`src/routes/logs.ts` 只在 `AI responder` 會被既有字串比對誤判時才改（先 grep）

**做的事**
- [ ] **召喚判斷**（`trigger.ts`，純函式）：任一成立就是召喚：(1) 指令解析結果是 `UNKNOWN`；(2) `mention.mentionees` 有 `isSelf`；(3) 文字含 `dobby`（不分大小寫）或「多比」；(4) `quotedMessageId` 在 Dobby 最近送出的 AI 回覆 ID 裡。只記 AI 回覆的 ID（README 定案），不記自動回覆和指令卡片。
- [ ] **接線順序**（`message-handler.ts`）：已知指令照舊走 `routeCommand`（`@Dobby` 單獨一個字仍是自我介紹）。接著，如果 `isAiGroup` 且是召喚，交給 `responder` 並結束，**不走自動回覆，也不管是不是管理員**（規格 Q2 定案：召喚優先）。其他情況照現在的流程。`AI_ENABLED=false` 時 `isAiGroup` 一定是 false，程式走的路跟主幹逐行相同。
- [ ] **防洗版與狀態**（`limits.ts`，全在記憶體）：依序檢查 redelivery → 額度 → 同群在跑 → 全群今日 30 次 → 同人 60 秒／全群 20 秒。不擲骰（已定案）。冷卻和次數在決定呼叫 AI 時就記上。「每日」用 UTC 日期換日（等於台灣早上 8 點，跟 Cloudflare 額度同一時間）。
- [ ] 陷阱：「同群同時只跑一個」用一個同步的 `Set<groupId>` 判斷「正在跑就直接放棄」，**不要用 `withMutex`**：它會排隊，第二個人的召喚會在第一個回完後再跑一次，變成連發兩則。
- [ ] **額度用完**：`callAi` 回 `kind: 'quota'` 時記下當天已用完，記一行 warn `AI quota exhausted`（一天一次）。當天第一次被召喚時從兩句下班台詞隨機回一句，之後沉默到換日。
- [ ] **prompt**（`prompt.ts`）：system prompt 照規格 8.1 原文。user prompt 只留 v1 有資料的欄位：現在時間、Dobby 最近說過的話（從視窗的 `isDobby` 項目取）、最近 15 則聊天、結尾指示。拿掉心情、群組梗、群組近況、熱門話題、不要虧的人、口頭禪。觸發訊息本身在寫進視窗之後才組 prompt；召喚時 `UNKNOWN` 的文字去掉 `@Dobby` 再寫進視窗。
- [ ] **送出前檢查**（`reply-guard.ts`，純函式）：去頭尾空白／`<think>`／「Dobby：」前綴／外層引號 → `[沉默]` 或空字串就沉默 → 換行接成一行、去掉 emoji → 40 字上限，在最後一個「。！？…」截斷，截完不到 6 字就沉默 → 簡體字（照搬 `run.mjs` 的 `SIMPLIFIED`、`MAINLAND_TERMS`，命中 2 個以上就沉默）→ 跟視窗裡 Dobby 的話比 bigram Jaccard ≥ 0.6 就沉默。
- [ ] **送出**：`replyMessage` 帶 quoteToken（沿用既有行為），把回傳的 ID 記進「最近送出的 AI 回覆」（最多 50 筆、24 小時），把回覆以 `isDobby` 寫進視窗。
- [ ] **log**：每次召喚一行 info `AI responder`，欄位 `{ outcome, reason, model, usedFallback, latencyMs, promptTokens, completionTokens, neurons }`，不放訊息原文、回覆原文、userId、groupId（ADR 0005）。prompt 在任何層級都不記。
- [ ] **ADR 0021**：記下 Workers AI＋Qwen/Gemma、純文字 `[沉默]`、狀態只在記憶體（重啟清空，含額度狀態）、召喚優先於自動回覆且這段是過渡程式碼（自動回覆之後整個移除）、in-flight 不用 mutex 的理由。

**看得到的結果**
- 測試群組裡叫 Dobby（四種方式）會被引用回一句 40 字內的繁中；叫太兇會沉默；額度用完當天回一次下班台詞。其他群組、私訊、`AI_ENABLED=false` 都跟現在一樣。

**驗證**
- [ ] 單元：四種召喚各一個；引用自動回覆或指令卡的 ID 不算召喚；30 次、60 秒、20 秒、同群在跑時各一個「差一點」的測試；redelivery 不呼叫 AI；額度：第一次回下班台詞、第二次沉默、跨 UTC 00:00 恢復；送出前檢查每條規則各一個。
- [ ] handler 測試：「Dobby 謝謝你」在 AI 群組走召喚、不回自動回覆的台詞；同一句在非 AI 群組或 `AI_ENABLED=false` 時回自動回覆台詞（跟現在一樣）；回覆期間沒有呼叫 `notionPost`（AI 路徑不等 Notion）；`AI responder` log 不含原文和 ID。
- [ ] prompt 單元：塞滿（15 則各 50 字、20 句 Dobby 的話）時 user prompt 不超過 3,000 字。
- [ ] 品質：把 `model-test/run.mjs` 的 prompt 換成從 `prompt.ts` 匯出的 v1 版本，跑一輪 `scenarios.json`。跟 2026-12-24 第二輪比：沉默率、簡體字命中、超過字數的次數。任何一項比原本多一倍以上就停下來調 prompt。
- [ ] 上線：開發 channel 開 `AI_ENABLED=true`，測試群組依序傳：`@Dobby 你好`、`今天多比有來嗎`、句中 @Dobby、引用 Dobby 剛剛的 AI 回覆、引用一張報名卡、10 秒內連叫兩次、一句會觸發自動回覆但含「Dobby」的話。通過條件：前 4 則和最後 1 則有 AI 回覆（模型回 `[沉默]` 時 `/logs` 的 reason 是 `ai-silent`，重傳一次）；引用報名卡沒有回；連叫的第二次 `reason: cooldown-group`。再把 `AI_PRIMARY_MODEL` 改成不存在的 ID 重啟，叫一次，通過條件：有回覆且 log `usedFallback: true`。
- [ ] 效能：指標是 `AI responder` 的 `latencyMs` 和 `neurons`。基準是 2026-12-24 實測（Qwen 中位數 0.97 秒、最慢 4.9 秒、平均 36.2 neurons／次）。上線測試的回覆裡任一次 `latencyMs` 超過 8 秒、或平均 neurons 超過 100（30 次／天就是 3,000，留額度餘裕）就算失敗。另外看非召喚的群組訊息 `Event processed` 的 `durationMs`，不應該比 P3 上線測試時高。

**已知取捨（寫進 ADR，不在這個 PR 解）**
- AI 呼叫最多可能卡住 `AI_TOTAL_DEADLINE_MS`（20 秒）。LINE 很少把多個事件包在同一個 webhook，但真的包了的話，排在召喚後面的事件（例如 `+1`）會等它跑完才處理。現在不另開背景任務，因為那要多處理 request context 和測試等待；如果之後在 `/logs` 看到 `Webhook received multiple events` 後面接著慢的報名，再改成不 await。

---

## P4 之後（不是這份計畫的 PR）

- **正式上線**：你把正式群組 ID 加進樹莓派 `.env` 的 `AI_GROUP_IDS`、設 `AI_ENABLED=true`、重啟。第一週每天看 `/logs` 的 `AI responder`：回覆率、沉默原因分布、延遲、每日 neurons 總和。緊急關閉：`.env` 改 `AI_ENABLED=false` 重啟。
- **移除關鍵字自動回覆**：README 定案為上線穩定後獨立一個 PR。屆時 P4 的「召喚優先於自動回覆」那段分支會一起刪掉。

## 已定案的使用者可見設定（2026-12-25）

1. **召喚不擲骰**：通過防洗版就一定呼叫 AI，模型自己仍可回 `[沉默]`。規格 6.2 的 90% 擲骰不做。
2. **不做任何「記不記」的設定**：`@Dobby 別記我`、`可以記我`、USERS 的 `AI 不記錄` 欄位都不做，AI 群組裡的聊天全部進視窗。原本的 P5 整個刪掉，README 的 v1 範圍同步拿掉 `別記我`。收回（unsend）的訊息也不處理，照樣留在視窗裡。
3. **額度用完**：當天第一次召喚從規格 6.2 那兩句下班台詞隨機回一句，之後沉默到台灣早上 8 點。
4. **重啟就清空計數**：接受。狀態檔留給 v2。
5. **規則過濾**：v1 不做，system prompt 已有界線，上線後看到實例再加。

## 還沒證明的事

- 真 LINE 的 reply 回應有沒有 `sentMessages`：SDK 會原樣傳回（實測），LINE 有沒有送是看文件，P1 上線檢查才算確認。
- 非額度的 429 長怎樣沒看過，所以「429 但不是 4006」一律當暫時性錯誤。
- 額度用完的整條流程只有單元測試＋2026-12-24 的真實回應當 fixture，沒在 bot 上真的用完一次。
- v1 prompt 拿掉心情等欄位後的品質，要等 P4 的品質檢查跑完才知道。
