# 系統架構

## 整體架構

```
LINE → POST /webhook → Signature Verification → Event Router
```

Event Router 依事件類型分派：

- **message** → Message Handler：是否以 `@Dobby` 開頭？是 → Command Parser → Command Router → 對應 Command Handler；否 → 不回覆（自動回覆已於 2026-12-26 移除，見 [ADR 0022](adr/0022-remove-keyword-auto-reply.md)）。啟用 AI 的群組，非指令訊息另外寫進對話視窗（存在 [AI 狀態檔](ai.md#狀態檔)），叫 Dobby 的訊息（含認不得的 `@Dobby` 指令）改由 AI 回覆（見 [ai.md](ai.md)）。群組/聊天室訊息同時在背景追蹤使用者（`user-management.ts`，建立或更新 USERS）；唯一會等追蹤完成的情況是 USERS 查無此人且訊息是指令，因為報名、請假需要先有記錄。開頭查到的 USERS 記錄會經 Command Router 傳給報名／請假的 Target Resolver 沿用（只採信非 `null` 的記錄，`null` 一律重查，見 [ADR 0009](adr/0009-actor-users-snapshot-non-null-only.md)）
- **join** → Welcome Message Handler
- **memberJoined** → Member Joined Handler（@mention 替換為新成員，並寫入 USERS 資料庫）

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

採用 Repository Pattern，每個資料庫對應一個 repository：

```
src/services/notion/
├── notion-fetch.ts         ← REST API 底層封裝（notionGet, notionPost, notionPatch, notionGetAllResults）
├── property-helpers.ts     ← 讀寫各種 Notion property 型別的 helper
├── paginated-relation.ts   ← relation/people/rollup 屬性補抓超過 25 筆截斷的完整清單
├── event-occupancy.ts      ← 彙整單一活動的名額／已報名人數等 occupancy 資訊
├── users-repository.ts     ← USERS 資料庫
├── people-repository.ts    ← 人員清單
├── calendar-repository.ts  ← 行事曆
└── season-repository.ts    ← 季租承租紀錄
```

（`@notionhq/client` 只被用來 import type，專案沒有 Notion SDK client 實例，一律走上面的 REST API 封裝。）

## Postgres 資料層

公告和付款方式已從 Notion 搬到 Postgres（其餘陸續搬移中）。SQL 只寫在 `src/services/db/`（`check-conventions.sh` 會擋）：

```
src/services/db/
├── pool.ts                       ← 連線池、query()；int8 轉 number、date 保持 'YYYY-MM-DD' 字串
├── announcement-repository.ts    ← 公告內文（解析在 src/services/markdown.ts）
└── payment-method-repository.ts  ← 付款方式
```

## 自動回覆（已移除）

關鍵字自動回覆已於 2026-12-26 移除，原本的 `auto-reply.ts` 和 JSON 規則檔都不存在了。理由與後果見 [ADR 0022](adr/0022-remove-keyword-auto-reply.md)。

## 關鍵設計決策

### Fire-and-Forget Webhook 處理

Webhook 收到 LINE 事件後，立即回傳 200，再非同步處理事件。

**原因：** LINE 只等 bot 伺服器 2 秒，超過就記成 `request_timeout`（[Check webhook error statistics](https://developers.line.biz/en/docs/messaging-api/check-webhook-error-statistics/)）；Reply Token 也只保證在收到 webhook 後 1 分鐘內可用。指令處理常要好幾秒（多次 Notion 呼叫），同步處理完才回 200 會逾時，所以先回 200 再非同步處理。

LINE 的 webhook 重送（redelivery）預設關閉，本專案也沒有開啟（2026-09-29 在 LINE Developers Console 確認），而且決定不會打開，所以回應逾時或非 2xx 時 LINE **不會**重送。程式沒有用 `webhookEventId` 去重，同一事件送達兩次就會處理兩次；決定不做去重的理由和重新評估的條件見 [rejected-proposals.md](rejected-proposals.md)「用 `webhookEventId` 對 webhook 事件去重」。

### In-Process Mutex

使用 Map-based 的記憶體 mutex，key 依用途而定：報名/請假以活動日期字串為 key（不是 Notion 頁面 ID，避免多一次查詢才能知道要鎖哪個 key）；`user-management.ts` 的使用者統計（訊息計數、groups/multiChats 合併）以 `user-track-${userId}` 為 key——發言（`trackUser`）和加入群組（`trackJoinedMember`）共用這把鎖，新成員加入後馬上發言也不會建出兩筆記錄。每次呼叫有 10 秒逾時（從呼叫 `withMutex` 起算，含排隊時間），但逾時只是呼叫端不再等待，已開始的工作仍在背景跑完，下一個排隊的呼叫也會等它真正結束才開始，還在排隊的任務之後也照常執行（見 `docs/adr/0002-mutex-timeout-does-not-cancel-task.md`）。報名／請假在呼叫 `withMutex` 前還有一道號碼牌閘門（`src/services/entry-gate.ts`）：收到訊息時就依序拿號碼，查完進鎖前的資料後，照號碼順序呼叫 `withMutex`，避免進鎖前查詢快慢不一讓順序對調（見 `docs/adr/0018-entry-gate-orders-lock-entry.md`）。

**原因：** 單一 server 不需要 Redis。任何「讀取 → 計算 → 寫回」的操作都需要這個原子性，避免並發覆蓋。

**限制：** mutex 狀態只存在記憶體，重啟時排隊中的呼叫會遺失，只影響重啟當下正在處理的請求（接受）。多 instance 部署需改用 Redis。

**`trackUser` 不沿用呼叫端的 USERS 快照：** 鎖內一律重讀（有 pageId 讀頁面，沒有才用 `findByUserId` 查），否則會用過時的快照蓋掉同一人前一次寫入的 groups／message_counts，見 [ADR 0017](adr/0017-track-user-always-rereads-inside-lock.md)。

**USERS 不重複建頁的前提：** Notion 沒有 unique constraint，同一 `user_id` 不會建出兩頁靠的是：(1) 呼叫端傳入的「查無此人」（`null`）快照不採信，一律在鎖內重新 `findByUserId`，所以前一個呼叫建好頁面並放鎖後，後一個呼叫看得到它；(2) Notion database query 對剛建立的頁面沒有索引延遲。(2) 於 2026-09-27 在真實 USERS 資料庫實測過：建頁後立即以 `user_id` 查詢，20 輪全部第一次就查得到，當時正式資料也沒有重複的 `user_id`。若日後真的看到同一 `user_id` 有兩頁，先懷疑 bot 跑了多個 process（見上方限制），再懷疑 Notion 行為改變。

### Zod 環境變數驗證

`src/config/env.ts` 在啟動時驗證所有必要環境變數，任何缺失立即 `process.exit(1)`。

**原因：** Fail-fast 比執行到一半才爆炸好排查。

### Request Correlation ID + quoteToken 透傳

`src/utils/request-context.ts` 用同一個 AsyncLocalStorage（`runWithContext`，在 `event-router.ts` 對每個事件呼叫一次）注入兩樣東西：

- `reqId`：唯一 correlation ID，所有 log 自動帶上，用來追蹤單一事件的完整日誌。
- `quoteToken`：inbound 文字訊息的 quoteToken（若 LINE webhook 事件有帶）。`reply-service.ts` 的 `replyMessage` 會自動從這個 context 取出並附加到送出的文字訊息上，讓使用者能看到自己的訊息被回應（LINE 的「引用回覆」效果）。

這兩者都靠同一個 context 統一處理，**新增/修改 command handler 不需要逐一手動傳遞 `reqId`/`quoteToken`**——只要最終呼叫的是 `reply-service.ts` 的 `replyMessage`，就會自動帶上；不要繞過它直接呼叫 LINE SDK 送訊息，否則會漏掉這個機制。

同一個 `request-context.ts` 還提供 `withPurpose(purpose, fn)`，疊加（不是取代）在這個 context 之上，讓 `*-repository.ts` 的函式能幫自己的 Notion API 呼叫和資料庫查詢標上「打的目的」，`/logs` 頁面的處理過程時間軸會用這個欄位把一組 `reqId` 的呼叫鏈顯示成「目的 → method/db」的敘事。設計理由（為什麼疊加、為什麼在 repository 函式內部包而不改簽名、為什麼 Notion API log 要分 info/debug 兩行記）見 [`docs/adr/0005-purpose-context-layered-on-reqid.md`](adr/0005-purpose-context-layered-on-reqid.md)。排程（`weekly-push.ts`/`display-name-update.ts`/`read-cache-refresh.ts`/`ai-context-refresh.ts`）也各自用 `runWithContext` 包住整次執行，讓每次排程執行有自己專屬的 reqId，見 [`docs/logging.md`](logging.md)。

這個 context 只放請求的後設資料（`reqId`、`quoteToken`、purpose），**不要拿來快取 Notion 查詢結果**（例如 `findByUserId`）：`trackUser` 在同一個 context 裡 fire-and-forget 執行，它在 mutex 內刻意重讀（[ADR 0017](adr/0017-track-user-always-rereads-inside-lock.md)），快取會讓它拿到舊資料，理由見 [ADR 0009](adr/0009-actor-users-snapshot-non-null-only.md)。報名／請假進鎖前的讀取快取做在 repository 層，`track-user` 一律繞過，見 [ADR 0020](adr/0020-pre-lock-read-cache.md)。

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
