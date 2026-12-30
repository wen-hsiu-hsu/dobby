# Dobby AI 人設功能

讓 Dobby 在羽球團 LINE 群組裡偶爾用「厭世社畜小精靈」的人設講一句話，用 Cloudflare Workers AI 免費額度。召喚回覆已實作，預設關閉（`AI_ENABLED=false`），已落地的部分見 [`../ai.md`](../ai.md)。

## 檔案

| 檔案 | 內容 |
|---|---|
| [`spec-v1.md`](spec-v1.md) | 2026-12-24 寫的完整實作規格（原始快照，範圍是「一次做完」，已被下方定案縮小） |
| [`plan-v2.md`](plan-v2.md) | 2026-12-27 v2 多 PR 計畫（狀態檔、群組記憶、近況與假日、隨機插話）。Q1、Q2 已上線，Q3 群組記憶見 [ADR 0024](../adr/0024-group-memory.md)，Q4 隨機插話與心情見 [ADR 0025](../adr/0025-interjection-and-mood.md) |
| `model-test/prompt.mjs` | 實測用的 system／user prompt 與 `MOOD_HINTS` |
| `model-test/run.mjs` | 實測腳本：呼叫端點、回應解析 `toRow`、`SIMPLIFIED`／`MAINLAND_TERMS` 簡體字檢查 |
| `model-test/prompt-v1.mjs` | `run.mjs --v1` 用：改走正式程式的 `prompt.ts`（指令見 [`../ai.md`](../ai.md#品質檢查)） |
| `model-test/models.json` | 受測模型與 Neurons 費率 |
| `model-test/scenarios.json` | 測試情境（人名都是假的） |
| `model-test/summary.mjs` | 每日記憶整理 prompt 的實測：假對話裡的報名、付款、生病會不會被記下來 |
| `model-test/results/` | 2026-12-24 兩次實測的原始結果與報告 |

`run.mjs` 從環境變數讀 `CF_ACCOUNT_ID`、`CF_API_TOKEN`，檔案裡沒有金鑰；執行時結果會寫到 `model-test/results/<時間>/`。這些 `.mjs` 不在 `src/` 底下，`tsc`、`check-conventions.sh` 不會掃到；vitest 只有 `model-test-prompt.test.ts` 用 `--dry-run` 跑一次 `run.mjs --v1`。

## 2026-12-25 定案（跟 `spec-v1.md` 衝突時以這裡為準）

> 後續變更：見 [ADR 0023](../adr/0023-ai-state-file.md)（狀態和對話紀錄改成寫進檔案，重啟不再清空）、[ADR 0024](../adr/0024-group-memory.md)（群組記憶；`記住` 改成管理員新增記憶的私訊指令，不是梗庫）

- **v1 只做**：明確召喚、短期對話視窗（只在記憶體）、防洗版（每日上限、冷卻、同群同時只跑一個）、額度用完處理。多 PR 計畫見 [`plan-v1.md`](plan-v1.md)。
- **列為 v2，不留骨架**：隨機插話、心情系統（含 CPU 溫度）、Notion 梗庫與 `記住`／`候選梗`／`核准梗`、群組近況與節日表、天氣與熱搜、狀態 JSON 檔。
  - 2026-12-27：Notion 梗庫（含三個指令）、天氣、熱搜決定不做，見 [`../rejected-proposals.md`](../rejected-proposals.md)。
- **不做「記不記」的設定**（2026-12-25 計畫討論時改的）：`@Dobby 別記我`、`可以記我`、USERS 的 `AI 不記錄` 欄位都不做，AI 群組的聊天全部進短期視窗。同時定案：召喚不擲骰、額度用完當天回一次下班台詞、重啟清空計數、v1 不做規則過濾，細節見 `plan-v1.md` 文末。
- **規格 Q2**：文字含 Dobby／多比時，召喚優先於關鍵字自動回覆。
- **之後移除自動回覆**：AI 上線穩定後，打算整個移除關鍵字自動回覆（`src/data/auto-reply.json`），獨立一個 PR 做。所以 v1 跟自動回覆互動的程式碼是過渡用的，Dobby 送出的訊息 ID 只記 AI 回覆。移除後 Dobby 只在被叫時開口，屆時再評估插話要不要提前。

## 規格裡跟 repo 現況不符的地方

- 規格寫的模型測試路徑 `/mnt/project-files/dobby-model-test/` 不存在，檔案就是本資料夾的 `model-test/`。
- 規格寫的基準 commit `e68d6cd` 在 repo 裡找不到，以開工當下的 `main` 為準；「936 個測試」這個數字也以當下為準。

## 開工前要先實測的假設

- Workers AI 每日額度用完時的錯誤格式（規格 Q11，推測是 HTTP 429、錯誤碼 4006）。
- `@line/bot-sdk` 的 `replyMessage` 是否回傳 `sentMessages[].id`。
- Notion 欄位還沒建立時，`getCheckbox` 回什麼（USERS 的 `AI 不記錄` 欄位）。

三項都已在 2026-12-25 實測，結果見 `plan-v1.md`「開工前實測的三個假設」。
