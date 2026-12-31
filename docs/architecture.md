# 系統架構

## 整體架構

```
LINE → POST /webhook → Signature Verification → Event Router
```

Event Router 依事件類型分派：

- **message** → Message Handler：是否以 `@Dobby` 開頭？是 → Command Parser → Command Router → 對應 Command Handler；否 → 不回覆（自動回覆已於 2026-12-26 移除，見 [ADR 0022](adr/0022-remove-keyword-auto-reply.md)）。啟用 AI 的群組，非指令訊息另外寫進對話視窗（存在 [AI 狀態檔](ai.md#狀態檔)），叫 Dobby 的訊息（含認不得的 `@Dobby` 指令）改由 AI 回覆（見 [ai.md](ai.md)）。群組/聊天室訊息同時在背景追蹤使用者（`user-management.ts`，建立或更新 [`members`](members.md)）；唯一會等追蹤完成的情況是查無此成員且訊息是指令。
- **join** → Welcome Message Handler
- **memberJoined** → Member Joined Handler（@mention 替換為新成員，並建立[成員](members.md)記錄）

## 指令系統

```
parseCommand(text)
    │
    ├── '@Dobby'           → INTRODUCE
    ├── '@Dobby +N / -N'   → REGISTRATION
    ├── '@Dobby @Name +N'  → REGISTRATION（代他人）
    ├── '@Dobby 假'        → LEAVE
    ├── '@Dobby 銷假'      → CANCEL_LEAVE
    ├── '@Dobby owe/欠'    → OWE
    ├── '@Dobby command/指令' → COMMAND_LIST
    ├── '@Dobby participants/people/報名人' → PARTICIPANTS
    ├── '@Dobby next'      → NEXT_EVENT
    ├── '@Dobby news/公告/announcement' → NEWS
    ├── '@Dobby payment/付款' → PAYMENT
    └── '@Dobby season 2026Q2' → SEASON_ANNOUNCEMENT（管理員）
```

全形字元（＋／－）在解析前統一轉換為半形。

## Notion 資料層

bot 已經不讀寫 Notion。`src/services/notion/` 剩 `notion-fetch.ts`、`property-helpers.ts` 兩支沒有呼叫端的底層封裝，移除 Notion 時一起刪。

## Postgres 資料層

成員（LINE 帳號和名冊）、公告、付款方式、季租、活動、報名／請假和欠費都在 Postgres。SQL 只寫在 `src/services/db/`（`check-conventions.sh` 會擋）：

```
src/services/db/
├── pool.ts                       ← 連線池、query()、transaction()；int8 轉 number、date 保持 'YYYY-MM-DD' 字串
├── member-repository.ts          ← 成員（docs/members.md）
├── announcement-repository.ts    ← 公告內文（解析在 src/services/markdown.ts）
├── payment-method-repository.ts  ← 付款方式
├── season-repository.ts          ← 季租資料和成員名單
├── activity-repository.ts        ← 單場活動、報名／請假的寫入（鎖活動列）、一季的打球日
└── transaction-repository.ts     ← 欠費名單
```

`src/services/event-occupancy.ts` 把活動和季資料合成名額（報名／請假、`next`、週報、AI 群組近況）。

## 自動回覆（已移除）

關鍵字自動回覆已於 2026-12-26 移除，原本的 `auto-reply.ts` 和 JSON 規則檔都不存在了。理由與後果見 [ADR 0022](adr/0022-remove-keyword-auto-reply.md)。

## 關鍵設計決策

### Fire-and-Forget Webhook 處理

Webhook 收到 LINE 事件後，立即回傳 200，再非同步處理事件。

**原因：** LINE 只等 bot 伺服器 2 秒，超過就記成 `request_timeout`（[Check webhook error statistics](https://developers.line.biz/en/docs/messaging-api/check-webhook-error-statistics/)）；Reply Token 也只保證在收到 webhook 後 1 分鐘內可用。指令處理可能超過 2 秒（等列鎖、呼叫 LINE API），同步處理完才回 200 會逾時，所以先回 200 再非同步處理。

LINE 的 webhook 重送（redelivery）預設關閉，本專案也沒有開啟（2026-09-29 在 LINE Developers Console 確認），而且決定不會打開，所以回應逾時或非 2xx 時 LINE **不會**重送。程式沒有用 `webhookEventId` 去重，同一事件送達兩次就會處理兩次；決定不做去重的理由和重新評估的條件見 [rejected-proposals.md](rejected-proposals.md)「用 `webhookEventId` 對 webhook 事件去重」。

### 活動列鎖與進鎖順序

報名／請假在一個 Postgres transaction 裡先用 `SELECT … FOR UPDATE` 鎖住當天的活動列，再讀名單、寫入；成員記錄的建立和計數靠唯一限制和單句 `UPDATE`（[members.md](members.md#什麼時候建立)）。10 秒內做不完就整筆 rollback（[ADR 0028](adr/0028-row-lock-replaces-mutex.md)）。開 transaction 前還有一道號碼牌閘門（`src/services/entry-gate.ts`）：收到訊息時依序拿號碼，前一號拿到列鎖後下一號才進去（[ADR 0018](adr/0018-entry-gate-orders-lock-entry.md)）。行為細節見 [registration.md](registration.md#列鎖與逾時)。

**原因：** 任何「讀取 → 計算 → 寫回」都需要原子性。鎖在資料庫裡，後台改同一場活動時也排同一把鎖。

**限制：** 閘門的號碼只存在記憶體，只保證單一 bot 程序內的順序。

### Zod 環境變數驗證

`src/config/env.ts` 在啟動時驗證所有必要環境變數，任何缺失立即 `process.exit(1)`。

**原因：** Fail-fast 比執行到一半才爆炸好排查。

### Request Correlation ID + quoteToken 透傳

`src/utils/request-context.ts` 用同一個 AsyncLocalStorage（`runWithContext`，在 `event-router.ts` 對每個事件呼叫一次）注入兩樣東西：

- `reqId`：唯一 correlation ID，所有 log 自動帶上，用來追蹤單一事件的完整日誌。
- `quoteToken`：inbound 文字訊息的 quoteToken（若 LINE webhook 事件有帶）。`reply-service.ts` 的 `replyMessage` 會自動從這個 context 取出並附加到送出的文字訊息上，讓使用者能看到自己的訊息被回應（LINE 的「引用回覆」效果）。

這兩者都靠同一個 context 統一處理，**新增/修改 command handler 不需要逐一手動傳遞 `reqId`/`quoteToken`**——只要最終呼叫的是 `reply-service.ts` 的 `replyMessage`，就會自動帶上；不要繞過它直接呼叫 LINE SDK 送訊息，否則會漏掉這個機制。

同一個 `request-context.ts` 還提供 `withPurpose(purpose, fn)`，疊加（不是取代）在這個 context 之上，讓 `*-repository.ts` 的函式能幫自己的 Notion API 呼叫和資料庫查詢標上「打的目的」，`/logs` 頁面的處理過程時間軸會用這個欄位把一組 `reqId` 的呼叫鏈顯示成「目的 → method/db」的敘事。設計理由（為什麼疊加、為什麼在 repository 函式內部包而不改簽名、為什麼 Notion API log 要分 info/debug 兩行記）見 [`docs/adr/0005-purpose-context-layered-on-reqid.md`](adr/0005-purpose-context-layered-on-reqid.md)。排程（`weekly-push.ts`/`display-name-update.ts`/`ai-context-refresh.ts`）也各自用 `runWithContext` 包住整次執行，讓每次排程執行有自己專屬的 reqId，見 [`docs/logging.md`](logging.md)。

這個 context 只放請求的後設資料（`reqId`、`quoteToken`、purpose），**不要拿來快取查詢結果**（理由見 [ADR 0009](adr/0009-actor-users-snapshot-non-null-only.md)）。

**原因：** Webhook 處理是非同步的，沒有 correlation ID 很難追蹤單一事件的完整日誌；quoteToken 若不使用，使用者在群組裡容易搞不清楚機器人是在回應哪一則訊息。

## 目錄結構

```
src/
├── index.ts              ← Express app 入口，啟動排程
├── config/               ← 環境變數、常數、LINE client
├── middleware/           ← LINE signature 驗證
├── routes/               ← webhook, health, logs
├── handlers/             ← Event router, message/join handler
├── commands/             ← 指令解析與各指令 handler
│   └── registration/     ← 報名子系統（parser, resolver, handler, calculator）
├── services/
│   ├── notion/           ← Notion 資料層
│   └── line/             ← Reply, Push, Profile 服務
├── schedulers/           ← 排程任務
├── types/                ← TypeScript 型別定義
└── utils/                ← 日誌、日期、文字工具
```
