# 排程任務

定時排程任務都在 `src/index.ts` 啟動時初始化。

## 每週打球資訊推播

**觸發時間：** 每週日 09:00（Asia/Taipei）

**實作：** `src/schedulers/weekly-push.ts`

### 執行流程

1. 讀取 `DOBBY_GROUP_IDS` 環境變數（逗號分隔字串），解析成多個推播目標的 LINE 群組 ID 清單
2. 計算下一個週六的日期
3. 呼叫 `getEventOccupancy(nextSaturday)`（`src/services/notion/event-occupancy.ts`）取得該日行事曆活動、活動日所屬季度的 season 資料（不是推播當天的季度，見 [ADR 0008](adr/0008-season-derived-from-event-date.md)）、總名額（`totalSlots`）與季租出席人數（`presentSeasonMembers`）——這個 helper 也被 `next-event.ts`、報名/請假流程共用，名額計算邏輯統一在一處，這支排程沒有另外算一次。活動或季資料任一個查不到時回 `null`，排程記 `Weekly push aborted: no calendar/season data for date` 後中止；是哪一個缺，看同一事件裡 `getEventOccupancy` 記的 info `Event occupancy unavailable: no event or season for date`（`{date, hasEvent, hasSeason}`）
4. 把 `occupancy` 交給 `buildWeeklyStatusReply()`（`src/commands/weekly-status-message.ts`）組出 Flex 訊息——這個 builder 同時也是 `@Dobby next`（`docs/commands.md`）的訊息來源，兩邊輸出**完全相同的卡片**，不是各自維護一份格式：`next` 除了讓成員查看目前狀態，也是這支推播失敗時的手動補發手段，見 [ADR 0011](adr/0011-weekly-status-flex-card.md)
5. 逐一發送 Push Message 到每個群組，個別 try/catch（單一群組失敗只記 log、不影響其他群組、不重試），跑完後記一行總結 log（成功/失敗/總數）

### 訊息格式

推播的是 LINE Flex 卡片，不是純文字（打球暫停週例外，見下方）——版面（照片、徽章、進度條、零打名單、請假名單、底部按鈕）跟報名／請假的狀態卡是同一套產生器（`src/commands/registration/flex-status-card.ts`），細節見 [registration.md](registration.md#狀態卡flex)。正常週徽章灰底＋calendar-check-dark 圖示，標題「本週打球」，副標題「不能到請喊聲」（場地數跟季預設不同時是「不能到請喊聲・本週 N 面場」）；「本週出席」＝季租出席（`presentSeasonMembers`）＋零打數，不是只算季租——這是刻意的語意變更，舊文字版的「應到」只算季租，理由見 ADR 0011。

卡片帶不了單一字串，`/logs` 頁面跟 LINE 推播通知彈出的內容都是 `buildStatusCardAltText()` 組出的精簡文字版（altText），例如：

```
本週打球・不能到請喊聲
場地：2 面

2026-09-26
零打名額 4 人 | $170/人
1. 許文修的朋友
剩餘名額：3 人
請假：官穗妙
總人數：共 11 人
```

`場地` 行顯示本週實際採用的場地數（行事曆 `場地數` 優先，未填用季預設，見 [registration.md](registration.md#容量計算公式)）；若跟季預設不同，會加註「（本週調整）」，例如 `場地：1 面（本週調整）`，讓換季複製頁面帶錯的值在週日推播時被看到。卡片本身的零打名單只列已報名者，空位合併成一行「還有 N 個空位」（額滿時不出現這行）；`請假` 的空白名字顯示「（未命名）」（同報名卡，見 registration.md）；有多人時用頓號（`、`）分隔真實姓名，沒人請假顯示「無」，永遠完整列出不截斷。

若活動狀態為「打球暫停」，週日推播**不送卡片**，只送一句純文字「下週停打」（2026-12-28 起，推翻 ADR 0011「推播和 `next` 一致」這一點）。`@Dobby next` 則改用簡化版卡片：只留照片、日期與費用行、徽章（灰底＋ban-dark 圖示）、標題「本週活動暫停」，拿掉右上剩餘名額／進度條、零打名單／請假／本週出席三段內文、底部按鈕，內文改放一行灰字「本週因故暫停，恢復後另行公告」。altText：

```
本週活動暫停

2026-09-26
本週因故暫停，恢復後另行公告
```

### 除錯

若推播沒有發送，檢查：
- `DOBBY_GROUP_IDS` 環境變數是否有設定（沒設定會記一行 `Weekly push aborted: DOBBY_GROUP_IDS is not set` 並跳過，不會讓 app 啟動失敗）
- 下一個週六是否有對應的行事曆頁面
- 伺服器時區是否正確（應為 Asia/Taipei）
- 若卡片有送出但照片／圖示破圖，先查 GitHub Pages 圖片網址（`https://wen-hsiu-hsu.github.io/dobby/flex/`）是不是能回 200——這不是這支排程獨有的問題，卡片圖片資產的部署方式跟已知限制見 [ADR 0010](adr/0010-registration-status-flex-card.md)

`sendWeeklyPush()` 整次執行包在 `runWithContext()` 裡，每次觸發都有自己的 `reqId`，在 `/logs` 頁面會是一個獨立的「排程」事件（不會跟其他次執行混在一起），見 `docs/logging.md`。

**歷史備註**：這個群組 ID 原本是執行時查 USERS 資料庫裡 `is_admin = true` 管理員的 `groups[0]`（該欄位由 `user-management.ts` 的 `trackUser()` 在使用者發言時自動累加寫入）。改成環境變數是因為那個來源容易被意外改動（`groups` 欄位不是為了這個用途設計的，管理員在別的群組發言就可能讓 `groups[0]` 變成別的群組），而且讓這支排程沒辦法在不打 Notion API 的情況下測試。

**可同時推播給多個群組**：`DOBBY_GROUP_IDS` 用逗號分隔多個群組 ID（例如 `C123,C456`），`weekly-push.ts` 會逐一推播給每一個，單一群組推播失敗不影響其他群組（個別 try/catch、不重試）。push 呼叫之間刻意不加 delay，因為 LINE 官方 push 端點 rate limit 是 2,000 req/s/channel，遠大於實際會設定的群組數量。

---

## 顯示名稱批次更新

**觸發時間：** 每週一 04:00（Asia/Taipei）

**實作：** `src/schedulers/display-name-update.ts`

新使用者建立 USERS 記錄時就已經寫入當下的顯示名稱（見 `docs/notion/databases.md` USERS 小節），這支排程負責同步之後的改名，以及建立時沒查到名稱、先填 userId 的人。只更新 USERS 的 `Custom Name`，**刻意不動**人員清單的 `Name`：那個欄位會被管理員改成真名，排程分不出哪些頁面是自動建立的，同步會蓋掉管理員的修改。

### 執行流程

1. 查詢所有 USERS 資料庫的使用者
2. 對每個使用者，**依序嘗試 `groups` 欄位（該使用者曾出現過的所有群組 ID，可能包含已離開的群組）裡的每一個 group ID**，用 `getGroupMemberProfile(groupId, userId)` 查詢，取第一個查詢成功的 displayName；`groups` 為空或全部查詢失敗則跳過該使用者（記 log，不影響其他使用者）
3. 若 displayName 有變動，更新 Notion 的 `Custom Name` 欄位
4. 每個處理過的使用者之間 delay 400ms（避免觸發 Notion rate limit）——這個 delay 寫在迴圈本體最底部、try/catch 之後，只要這次迴圈沒有提早 `continue`（例如 `groups` 為空、查不到 profile），就會執行，不論這次有沒有真的呼叫 Notion 更新、或是進了 catch 記錄失敗
5. 跑完記一行 `Display name update complete`，每個使用者剛好落在一個計數裡：`updated`（改名並寫回）、`unchanged`（名稱沒變）、`skipped`（`groups` 為空或全部群組都查不到 profile）、`failed`（例外）、`noUserId`（USERS 記錄沒有 userId），加起來等於 `total`。`/logs` 的批次結果圖靠這些計數畫比例，漏算的人會讓比例失真（見 `docs/logging.md`「排程事件的批次結果圖」）

**⚠️ 這裡一定要帶 `groupId` 查詢**：LINE 的 profile API 不帶 `groupId` 查的是「一對一好友」資料，社團成員多半只在群組互動、沒加 bot 為個人好友，不帶 `groupId` 幾乎必定回 404。2026-09-17 曾經因為漏帶這個參數，讓這支排程實質上永遠不會成功更新任何人，詳見 `docs/archive/code-review-2026-09-17.md` 第 5.1 節。

### 注意事項

- 使用者必須在 `groups` 欄位裡至少有一個目前仍有效（bot 還在其中）的群組 ID 才查得到；若曾經在的所有群組都已離開，API 全部回 404，該使用者會被跳過且不影響其他人
- 查詢 USERS 資料庫時會用 cursor 分頁抓完所有使用者（不受單次查詢 100 筆上限影響）；單一使用者更新失敗只會被個別 try/catch 隔離、記 log 後跳過，不會中斷整批
- `getGroupMemberProfile()` 呼叫的 `profile-service.ts`/`getProfile()` 有摘要 log，跑這支批次作業時 `/logs` 會出現對應數量的 `'LINE get profile'` log 行（每個使用者一行）——這是預期行為，不是 bug，見 `docs/logging.md`。

## 讀取快取重載

**觸發時間：** 服務啟動時跑一次，之後每 15 分鐘一次（`setInterval`）

**實作：** `src/schedulers/read-cache-refresh.ts`

用整張 USERS 表和 People 表換掉報名／請假進鎖前查詢的讀取快取（`usersRepo.refreshCache`、`peopleRepo.refreshCache`）。為什麼要整表預載、快取怎麼失效，見 [ADR 0020](adr/0020-pre-lock-read-cache.md)。

- 每輪包在 `runWithContext` 裡，`/logs` 上是一張「排程」卡片，「來自」顯示 `read-cache-refresh`。成功的連續幾張會折疊成一列（`docs/logging.md`「連續 R2 同步、讀取快取重載折疊成一列」）。
- 兩張表各自 try/catch：一邊失敗記 warn `Read cache refresh failed: users`／`Read cache refresh failed: people`，另一邊照樣更新；失敗的那邊沿用舊快取，項目滿 30 分鐘就過期，改回直接查 Notion。
- 兩邊都成功才記 info `Read cache refresh complete`，筆數放在 `entries: { users, people }` 物件裡。不放成頂層數字欄位，是因為 `/logs` 會把兩個以上的頂層數字畫成批次比例條，「users 對 people」的比例沒有意義。
- 上一輪還沒跑完時，這一輪直接跳過，不會疊兩輪。
- `/logs` 的「清除快取」按鈕（`clearAndReloadReadCaches`）會清空快取後立刻跑一輪。如果剛好有一輪正在跑，會先等它結束：那一輪是清除前開始的，結果會被丟掉，所以要再自己重跑一輪。

---

## AI 群組近況與假日

**觸發時間：** 只在 `AI_ENABLED=true` 時啟動。兩件事啟動時都先跑一次；之後群組近況每 10 分鐘（`setInterval`），假日每天 00:05（Asia/Taipei）。

**實作：** `src/schedulers/ai-context-refresh.ts`。結果放進 prompt 的樣子見 [ai.md](ai.md#群組近況與假日)。

- 群組近況：`getEventOccupancy(下週六)`，跟 `next` 用同一個 helper。每輪 2 個 Notion 請求（行事曆、季租各一）；行事曆 `請假人` 或季租 `報名人` 回傳剛好 25 筆時各多打分頁請求。沒有用快取：行事曆刻意不快取，季資料快取只有 60 秒（[ADR 0020](adr/0020-pre-lock-read-cache.md)）。
- 假日：新北市政府假日 API（`data.ntpc.gov.tw`，端點在 `src/services/ai/holidays.ts`），是 LINE、Notion、Cloudflare 以外唯一的外部 API，逾時 10 秒。
  - 一定要帶 `size=1000`，預設一頁 30 筆，只拿得到 1～3 月。
  - 篩選在程式裡做：`$filter` 加中文條件會被防火牆擋下。
  - 被擋時回的是 HTTP 200 加 HTML 頁面，所以回應一定要解析成 JSON 陣列才算成功。
  - 12 月抓當年和隔年，其他月只抓當年。隔年還沒公布時回 `[]`，不算錯誤。
  - 丟掉 `星期六、星期日` 和軍人節（只有軍人放假）。名稱用 `name`，`補假` 這類 `name` 是 null 的改用 `description`。
- 失敗時兩者都沿用上一次的結果，記一行 warn `AI group status refresh failed`／`AI holiday refresh failed`。假日要等隔天 00:05 或重啟才會再抓。
- 每次執行包在 `runWithContext` 裡，`/logs` 上是「排程」卡片，「來自」顯示 `group-status-refresh`／`holiday-refresh`。成功的群組近況跟讀取快取重載折疊在一起（[logging.md](logging.md#連續-r2-同步讀取快取重載折疊成一列)）。

## AI 群組記憶整理

**觸發時間：** 只在 `AI_ENABLED=true` 時啟動。每天 08:10（Asia/Taipei），啟動時不跑。Cloudflare 免費額度在 08:00 重置，排在剛重置後，不會吃掉前一天最後的召喚額度。

**實作：** `summarizeMemories()`（`src/schedulers/ai-context-refresh.ts`）對 `AI_GROUP_IDS` 每個群組依序呼叫 `summarizeGroup()`（`src/services/ai/memory.ts`）。整理規則見 [ai.md](ai.md#群組記憶)。

- 一個群組一次 AI 呼叫，用量推算 Gemma 約 30～150 neurons（看當天聊多少，最多 200 則），退到 Qwen 約 4.5 倍。沒有新對話或記憶已滿時不呼叫。逾時比召喚長（見 [ai.md](ai.md#群組記憶)）。
- 失敗不重試，等隔天。某個群組丟出例外時記 warn `AI memory summary failed`，繼續下一個群組。
- 整輪包在一個 `runWithContext` 裡，`/logs` 上是一張「排程」卡片，「來自」顯示 `memory-summary`。
