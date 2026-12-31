# 報名系統

報名系統是 Dobby 最複雜的功能，涉及容量計算、guest 命名、並發保護、跨平台 mention 解析。

## 流程概覽

```
@Dobby +2（或 @Dobby @Vic +1）
    │
    ▼
message-handler 判斷是報名／請假 → 依收到順序拿號碼（同步，見下方「進鎖順序」），再查發話者的[成員](members.md)記錄
    │
    ▼
Registration Parser
  └── 解析 delta（+2）和目標（自己或 @Vic）
    │
    ▼
並行執行（互不相依）：
  ├── Target Resolver：判斷操作對象（self / mention userId / name 文字）
  └── 取得活動日（下週六）所屬季度的 Season 資料（供 isSelfSeasonMember 判斷）
  兩者都查無時，以找不到對象優先：報名回「找不到您的帳號，請先向管理員登記」、
  請假回「找不到您的資料」（管理員代報 @Name 時，兩者都改回「找不到「Name」的資料，請確認名稱與人員清單一致」）；
  對象有找到但 Season 查無，才回「找不到 YYYY-QN 季租資料」
  任一查詢 throw（資料庫連不上等）→ handler 自己 catch，回「系統錯誤，請稍後再試」
  （還沒寫入任何東西，引導重試是安全的）
    │
    ▼
等前面的號碼都拿到列鎖（號碼牌閘門，最多等到拿號碼後 5 秒，見下方「進鎖順序」）
    │
    ▼
一個 transaction（`changeByDate()`，`src/services/db/activity-repository.ts`）
  ├── SELECT … FOR UPDATE 鎖住下一個週六的活動列（查無此活動 → 回「找不到活動」，不視為系統錯誤）
  ├── 讀目前的 guests／leaves
  ├── Capacity Calculator：決定要新增／取消幾位
  └── 寫 guests／leaves，COMMIT
  超過 10 秒 → 整筆 rollback，什麼都沒寫入，回逾時訊息（見下方「列鎖與逾時」）
    │
    ▼
用寫入後的名單組狀態卡並回覆 LINE
  └── 組卡片 throw → 回 headline 純文字＋「（名額狀態暫時無法顯示）」，不回「系統錯誤」
```

失敗或邊界情況（名額不足、重複請假、未請假卻銷假等）也會回覆同一種「完整名額狀態」卡片，只是徽章顏色／圖示、標題、副標題換成對應的說明，而不是只回一句話。從取鎖開始的流程中，只有暫停週的請假／銷假（「本週活動暫停，不用請假」，見下方「請假邏輯」）和 `write-activity.ts` 統一處理的四種情況維持純文字：找不到活動、逾時（見下方「列鎖與逾時」）、transaction 裡其他非預期錯誤（「系統錯誤，請稍後再試」）、組狀態卡失敗（回 headline，例如「報名成功 ✅」，下一行接「（名額狀態暫時無法顯示）」）。最後一種不回「系統錯誤」，因為這時寫入已經成功，`+N` 不是冪等的，引導重試會重複報名。取鎖前的檢查（指定對象語法錯誤、非管理員代操、查無對象、查無季資料、對象不是季租成員、查詢 throw 時的「系統錯誤」）也都是純文字，因為這些情況還沒有活動資料可以組卡片。例外情況見下方「請假邏輯」一節。

### 狀態卡（Flex）

報名／請假操作後的完整回覆是 LINE Flex 卡片：日期＋零打費用、徽章（顏色／圖示＋標題／副標題）、目前完整零打名單（空位合併成一行「還有 N 個空位」／「尚無人報名」，不逐格列出）、這次新增的條目標「新增」＋淺綠底色、請假名單（沒有任何名字的人顯示「（未命名）」，因為 LINE 不收空字串的 text；永遠完整列出，不截斷）、本週出席人數，底部三顆按鈕（`+1 零打`／`−1 零打`／`請假`，見 `docs/commands.md`）。卡片 JSON 由純函式 `buildStatusCardBubble()` 組裝（`src/commands/registration/flex-status-card.ts`），`replyStatus()`（`src/commands/registration/write-activity.ts`）組出完整的 `{ type: 'flex', altText, contents }` 訊息。改用卡片的取捨（altText 的用途、按鈕為何用 message action、圖片資產怎麼部署）見 [ADR 0010](adr/0010-registration-status-flex-card.md)。

各結束分支對應的徽章與文案（`{name}` 是操作對象的顯示名稱）：

| 情境 | 徽章顏色 | 徽章圖示 | 標題 | 副標題 |
|------|----------|----------|------|--------|
| 報名成功 | lime `#A3E635` | `check-dark.png` | 報名成功 | `{name} 報名 N 位` |
| 報名成功（被截斷，超過剩餘名額） | lime `#A3E635` | `check-dark.png` | 報名成功 | `{name} 報名 {實際位數} 位（名額已滿，原本要求 N 位）` |
| 取消報名成功 | gray `#737373` | `minus-white.png` | 取消報名成功 | `{name} 取消 N 位` |
| 名額不足（剩餘名額 ≤ 0） | orange `#FB923C` | `ban-dark.png` | 名額不足 | `名額不足，目前剩餘 0 個名額`（負數也顯示 0，見下方容量計算公式） |
| 本週活動暫停 | orange `#FB923C` | `ban-dark.png` | 本週活動暫停 | `本次活動已暫停，無法報名` |
| 無法取消（找不到報名紀錄） | orange `#FB923C` | `ban-dark.png` | 無法取消 | `找不到 {name} 的報名紀錄` |
| 無法取消（`+0`／`-0`，實際刪除數為 0） | orange `#FB923C` | `ban-dark.png` | 無法取消 | `取消數量需大於 0` |
| 請假成功 | blue `#60A5FA` | `calendar-x-dark.png` | 請假成功 | `{name} 本週請假，零打名額 +1` |
| 銷假成功 | lime `#A3E635` | `calendar-check-dark.png` | 銷假成功 | `{name} 已銷假，零打名額 −1` |
| 已經請過假（請假但已在請假名單，no-op） | gray `#737373` | `info-white.png` | 已經請過假 | `{name} 已請假，無需重複操作` |
| 目前未請假（銷假但沒請過假，no-op） | gray `#737373` | `info-white.png` | 目前未請假 | `{name} 目前未請假` |

顏色定義在 `src/commands/flex-card-parts.ts` 的 `BADGE_COLORS`（跟指令清單卡、名單卡共用，`flex-status-card.ts` 轉出同名 export）；圖示檔名在 `src/config/flex-assets.ts` 的 `FLEX_ICONS`。零打名單那行的「N / 總名額」若 `totalSlots` 因資料異動算出負數，顯示層一律 clamp 到 0（`Math.max(0, totalSlots)`），不影響名額判斷本身的計算。

**altText（精簡文字版）**：`buildStatusCardAltText()` 另外組一段純文字，保留 headline（含 ✅ 等既有措辭）、日期、零打名額與費用、只列已報名者的編號名單（不含空位列）、剩餘名額、請假名單（空白名字一樣顯示「（未命名）」）、總人數；不含舊版「若要報名請輸入 @Dobby +1」這類提示。這段文字身兼三種用途：LINE 推播通知顯示的內容、`/logs` 看得到的內容（`reply-service.ts` 把 flex 訊息記成 `[flex] ${altText}`）、以及測試斷言的來源（`src/test-utils/reply-text.ts` 的 `replyText()`）。超過 400 字會截斷並以「…」結尾。

季度是用**活動日**判斷，不是用今天：季末最後一週報名時，下週六可能已經屬於下一季，要用下一季的季租名單判斷身分與名額。原因與事故背景見 [ADR 0008](adr/0008-season-derived-from-event-date.md)。

## 容量計算公式

```
可用名額 = 場地數 × 7 - 季租成員數 + 請假人數 - 已報名零打數
```

- **場地數**：本週活動的 `courts`（後台設定），未填則用當季的 `default_courts`（`resolveCourts()`，`src/commands/registration/capacity-calculator.ts`）。`calculateTotalSlots` 內部就會套用這個 fallback，所以報名時的名額判斷（`calculateAddCapacity`）、請假／銷假後重算的名額、週報顯示都一致。為什麼 fallback 只能寫在這一處，見 [ADR 0007](adr/0007-calendar-courts-fallback-in-one-place.md)
- **季租成員數**：活動日所屬季度的 `season_members` 筆數
- **請假人數**：本週活動的 `leaves` 筆數
- **已報名零打數**：本週活動的 `guests` 筆數

管理員報名時**不受名額限制**，但這只在活動未暫停的前提下成立：`calculateAddCapacity`（`src/commands/registration/capacity-calculator.ts`）一開始就檢查活動是否為「打球暫停」，若已暫停會直接拒絕（回「本次活動已暫停，無法報名」），這個檢查在判斷是否為管理員**之前**，管理員也一樣會被擋下。

非管理員 `+N` 超過剩餘名額時，**不會整筆拒絕**：改成報到剩餘名額為止，並在回覆說明「已達上限，僅報名 X 位」。剩餘名額恰好為 0（完全沒有名額可報）時才維持整筆拒絕，回「名額不足」。若季資料異動導致 `availableSlots` 算出負數（既有零打數已超過總名額），錯誤訊息一律顯示「剩餘 0 個名額」，不顯示負數。

取消報名（`calculateRemoveCapacity`）若算出的實際刪除數為 0（例如指令解析出 `-0`／`+0`，或目標存在但要求刪除 0 筆），一律回「取消數量需大於 0」的錯誤，不寫入，也不會誤回「取消報名成功」——這與「找不到報名紀錄」時同樣不寫入、同樣回錯誤的行為一致。

## Guest 命名規則

### 季租成員帶朋友
```
第一位：{姓名}的朋友
第二位：{姓名}的朋友 (2)
第三位：{姓名}的朋友 (3)
```

### 非季租成員（零打本人）
```
第一位：{姓名}
第二位：{姓名} (2)
第三位：{姓名} (3)
```

`guests` 表只存代報人（`member_id`）和序號（`seq`），上面的顯示名稱是讀取時組出來的（`activity-repository.ts` 的 `guestName()`）。哪幾筆是誰的看 `member_id`，不比對名字字串。

- 新增：序號接在這個人目前最大的序號後面，中間有空缺不回填。
- 取消：從序號最大的刪起，沒有編號的第一位最後才刪，名單才不會只剩 `{姓名}的朋友 (2)` 讓人以為第一位不見了（2026-09-25 正式環境發生過）。

## 列鎖與逾時

報名和請假都是「讀取 → 計算 → 寫回」，整段放在一個 Postgres transaction 裡，第一步用 `SELECT … FOR UPDATE` 鎖住當天的活動列：同一天一次只有一筆在做，後到的在資料庫裡等，**不會直接拒絕**；不同天互不影響。後台新增、刪除零打鎖的是同一列（`admin/app/Models/Guest.php`）。鎖列和讀名單必須是兩句 SQL，併成一句會超賣（[ADR 0028](adr/0028-row-lock-replaces-mutex.md)）。

每筆操作有 10 秒預算（`write-activity.ts` 的 `WRITE_BUDGET_MS`），從開始排隊（含下面的閘門）起算。超過時資料庫取消這個 transaction，**什麼都沒寫入**，記 warn `… timed out; nothing written`。

逾時回覆沿用舊文字：「處理時間較長，這次操作可能已經完成，請勿重複操作。稍後可輸入「@Dobby next」查看目前名單。」

從 log 看鎖競爭：同一個 reqId 裡，`鎖定活動並修改名單` 這個目的的 `FOR UPDATE` 那句的 `durationMs` 就是等鎖時間，加上 `Entry gate passed` 的 `gateWaitMs`。

同一天還有操作沒做完時，`next` 會另附「還有 N 筆正在處理」的提醒（[commands.md](commands.md)「查看本週打球資訊」）。

### 進鎖順序（號碼牌閘門）

資料庫的列鎖只管互斥，不管訊息順序：進鎖前要查成員、對象、季資料，還要拿資料庫連線，每則花的時間長短不一，單靠列鎖會變成「誰先送出 `FOR UPDATE` 誰先寫」。為了做到先送先報，`+N`／`-N`／`假`／`銷假` 在 `message-handler.ts` 查成員之前，就依收到的順序拿號碼（`src/services/entry-gate.ts`，key 同樣是活動日期，四種指令共用一條序列）。查詢照常並行，`writeActivity` 要開 transaction 時才等前面的號碼都**拿到列鎖**或提早結束。前一號卡住時，從拿號碼起最多等 5 秒，超過就不照順序進鎖，記 warn `Entry gate wait capped; entering out of order`。正常進鎖記 info `Entry gate passed`（key 不是純日期時降為 debug 且不記 key，避免 key 帶身分時寫進 info 層，ADR 0005），欄位：

| 欄位 | 意思 |
|------|------|
| `key` | 活動日期 |
| `ticket` | 這個日期目前這一輪的號碼，從 1 起算；整條線都清空後會重新從 1 開始，所以不能拿來跨輪比較先後 |
| `gateWaitMs` | 從拿號碼到進場的時間，包含自己的查詢時間，不只是等前一號的時間 |
| `lineTimestamp` | LINE 收到訊息的時間（`event.timestamp`）。同一個 key 的 `Entry gate passed` 依出現先後排，`lineTimestamp` 沒有跟著遞增，表示進鎖順序和 LINE 的順序對調了 |

設計理由、不能改成的寫法見 [ADR 0018](adr/0018-entry-gate-orders-lock-entry.md)。

### 進鎖前的查詢

成員和季資料查 Postgres，不快取，後台改完下一則指令就生效。

## Target Resolver（誰在報名）

### 三種情境

| 情境 | 判斷條件 | 處理方式 |
|------|----------|----------|
| 自己報名 | 無 mention | 用發話者的 userId 查 `members` |
| @mention 指定 | 有目標 userId | 用目標 userId 查 `members` |
| 名字指定 | `@名字` 沒帶 userId（LINE 電腦版的 mention），或 @mention 的 userId 不在 `members` | 用 `@` 後面的文字比對 `members.name` |

顯示名稱是名冊名（`name`），空著才用 LINE 顯示名稱。季租身分看對象在不在 `season_members`。

「名字指定」是 `name` 精確比對。沒有 `@` 的純文字（例如 `@Dobby +1 名字`）不會走到這裡，會直接回「指令格式錯誤：指定對象需使用 @Name」。在群組發過言的人都有名冊名（撞名或查不到顯示名稱除外），所以用他建立當下的 LINE 名稱也能指定到；之後他在 LINE 改名，mention 帶出的新名字不會對到 `name`。

管理員才能代他人操作（非管理員發出代他人指令會被拒絕）。`handleRegistration`／`handleLeave` 檢查順序是先判斷 `target.parseError`（指定對象語法錯誤，例如漏了 `@`）、再判斷是否為管理員：語法錯誤跟權限無關，優先回報，避免一般成員打錯 `@Name` 語法時被誤導以為是權限問題（收到「你不是管理員」而非「指令格式錯誤：指定對象需使用 @Name」）。

## 跨平台 Mention 解析問題

LINE 電腦版和手機版的 `mentionees` 行為不一致：

| 平台 | `@Dobby @Vic +1` | `mentionees.length` |
|------|-----------------|---------------------|
| 手機版 | 正常 | 2（@Dobby + @Vic） |
| 電腦版 | 可能少 @Dobby | 1（只有 @Vic） |

**解法：一律取 `mentionees` 最後一個 `type === "user"` 的項目為目標。**

原因：
1. 手機版代操（2 個）：最後一個是目標
2. 電腦版代操（1 個）：最後一個是目標
3. 自己操作（0 個）：走 `isSelf` 分支，不進 mention 邏輯

實作位置：`src/commands/registration/registration-parser.ts`

## 請假邏輯

- 僅限**活動日所屬季度的季租成員**（季末最後一週請下一季活動的假，看的是下一季名單，見 [ADR 0008](adr/0008-season-derived-from-event-date.md)）
- 活動是「打球暫停」時，`假`／`銷假`（含管理員代他人）一律不寫入，只回一句純文字「本週活動暫停，不用請假」，不回狀態卡。這個判斷在拿到列鎖、讀到最新名單後、檢查是否已請假之前（outcome `paused`）。`+N` 照舊被拒（見上面狀態卡表），`-N` 照常取消
- 已請假者再次請假：回錯誤
- 未請假者銷假：回錯誤
- 請假成功後，名額立即增加（其他人可以報名）
- 資料寫入：`leaves` 表，跟報名走同一把列鎖

**例外**：管理員代非季租成員操作 `假`/`銷假` 時，回應是單一句「請假/銷假功能僅限季租成員使用」，**不是**上面「流程概覽」提到的完整名額狀態格式。這是刻意的：這個判斷發生在還沒抓到活動資料之前（對方根本不是季租成員，沒有「本週名額」的意義可顯示），不像其他失敗情境是在拿到活動資料後才判斷。活動日所屬季度的季租資料不存在（例如季末最後一週還沒建下一季紀錄）時，同樣在抓活動資料前就回單一句，但回的是「找不到 YYYY-QN 季租資料」，不是「僅限季租成員」，以免讓真正的季租成員誤以為自己不在名單上。

## 決策摘要 log

報名（`+N`／`-N`）和請假（`假`／`銷假`）的每個結束分支都會記**一行 info** 決策摘要，被拒絕、no-op 的分支也有，不用點開 debug 的回覆全文就看得出這次怎麼判的。訊息字串固定兩個：

- 報名：`Registration handler outcome`
- 請假：`Leave handler outcome`

跟 `writeActivity` 逾時／錯誤時的 `Registration handler timed out…`／`Registration handler error` 同一個前綴（handler 傳給它的 `context`）。取鎖前的查詢 throw 時，handler 自己也會記同名的 `… error`，見下方「outcome 行不是每個事件恰好一行」的例外清單。有 debug 明細的分支，另外記一行 `… outcome detail`（debug）。helper 在 `src/commands/registration/outcome-log.ts`。

**等級一律 info，不能用 warn**：`/logs` 的事件狀態會掃所有行的等級（`src/routes/logs.ts` 的 `groupStatus`），用 warn 會讓「名額不足」「已請假」這類正常的拒絕被標成「警告」。

### `outcome` 列舉

| outcome | 報名 | 請假 | 分支 |
|---------|:---:|:---:|------|
| `parse-error` | ✓ | ✓ | 指定對象沒用 `@`（取鎖前） |
| `not-admin` | ✓ | ✓ | 非管理員代他人操作（取鎖前） |
| `target-not-found` | ✓ | ✓ | `resolveTarget` 回 `null`（取鎖前） |
| `season-not-found` | ✓ | ✓ | 活動日所屬季度的 Season 查無（取鎖前） |
| `not-season-member` | | ✓ | 對象不在該季的 `season_members`（取鎖前） |
| `event-not-found` | ✓ | ✓ | 查無下週六的活動，由 `writeActivity` 記 |
| `paused` | ✓ | ✓ | 活動是「打球暫停」：報名 `+N` 被拒、請假／銷假不寫入（管理員也一樣） |
| `full` | ✓ | | 非管理員、剩餘名額 ≤ 0 |
| `no-registration` | ✓ | | `-N`（N ≥ 1）但對象沒有零打條目 |
| `zero-delta` | ✓ | | `+0`／`-0`：走取消路徑且一律被拒，回覆是「找不到…的報名紀錄」或「取消數量需大於 0」（看有沒有條目），不是「報名被拒」 |
| `added` | ✓ | | `+N` 寫入成功（被截到剩餘名額時帶 `cappedAt`） |
| `removed` | ✓ | | `-N` 寫入成功 |
| `already-absent` | | ✓ | 已請假又請假（no-op） |
| `not-absent` | | ✓ | 未請假卻銷假（no-op） |
| `leave-recorded` | | ✓ | 請假寫入成功 |
| `leave-cancelled` | | ✓ | 銷假寫入成功 |

outcome 行不是「每個事件恰好一行」，例外有這些：

- **逾時**：沒有 outcome，只有 warn `… timed out; nothing written`，什麼都沒寫入。
- **transaction 裡非預期錯誤**：`… error` 那行就是結果。
- **組狀態卡失敗**：outcome 照常寫出（寫入已經 commit），另外有一行 warn `… status card failed; replied with the headline only`，使用者收到的是 headline 純文字。
- **取鎖前的查詢 throw**（`resolveTarget`／`seasonRepo.findByName`）：沒有 outcome；handler 自己記一行 `… error`（`Registration handler error`／`Leave handler error`），並回「系統錯誤，請稍後再試」。對象查無但 Season 查詢 throw 時，也是回「系統錯誤」，不是「找不到您的帳號」「找不到您的資料」這類查無對象的回覆，因為前兩個查詢並行，`Promise.all` 整個 reject。

報名被拒的四種（`paused`／`full`／`no-registration`／`zero-delta`）是 handler 依 `delta` 和 `isPaused` 推出來的（`registration-handler.ts` 的 `rejectionOutcome()`），因為 `CapacityResult` 只有給使用者看的錯誤文字。**`capacity-calculator.ts` 如果新增拒絕路徑，`rejectionOutcome()` 要一起改**，不然會被歸成 `full` 或 `no-registration`。

### 欄位

欄位依分支拿得到的為準，愈後面的分支欄位愈多。**`event-not-found` 例外**：它在 `writeActivity` 裡記，只有 `outcome` 和 `date`，看不出是 `+N` 還是 `-N`（`假` 還是 `銷假`），要看同一個 reqId 的 `Routing command`（debug）。下表不含這一支：

| 欄位 | 從哪個分支開始有 | 來源 |
|------|------------------|------|
| `requestedDelta`（報名）／`isCancel`（請假）、`isAdmin` | 全部（`event-not-found` 除外） | handler 參數 |
| `date`、`seasonName` | `target-not-found` 起 | `getNextSaturday()`、`getSeasonNameForDate()`；`parse-error`、`not-admin` 在這之前就 return |
| `targetRequest` | 只有 `target-not-found` | 指令要找誰：`self`／`mention`／`name`（`describeTargetRequest()`） |
| `resolvedVia` | `season-not-found` 起 | `resolveTarget` 怎麼找到對象：`self`、`mention`、`mention-name-fallback`（mention 的 userId 不在 `members`，改用名冊名查）、`name`（電腦版 mention 或 `@名字`） |
| `isSelfSeasonMember` | 報名鎖內 | 對象在不在該季的 `season_members`。請假不記：過了 `not-season-member` 那關就恆為 true |
| `courts`、`totalSlots`（報名）／`totalSlotsBefore`（請假）、`guestCountBefore`（報名）／`guestCount`、`absenteeCountBefore`（請假） | 鎖內 | `occupancyOf()`，寫入**前**的數字 |
| `guestCountAfter` | `added`／`removed` | 寫入後名單的筆數 |
| `cappedAt` | 只有被截到剩餘名額的 `added` | `CapacityResult.cappedAt`（其他情況是 undefined，不會輸出） |
| `totalSlotsAfter`、`absenteeCountAfter`、`presentSeasonMembersAfter` | `leave-recorded`／`leave-cancelled` | 寫入後名單的 `occupancyOf()` |
| `targetDisplayName` | 只有寫入成功的四種 | 沿用改版前成功摘要就有的欄位，姓名放 info 是 ADR 0005「現況」段待決的 PII，新分支不加 |

**姓名、userId、零打條目只放 debug 明細**（零打條目本身就是姓名，例如 `Alice的朋友 (2)`）。`… outcome detail` 的欄位：`actorUserId`（handler 內的每個分支）、`targetMemberId`（找到對象後）、`targetUserId`／`targetName`（`target-not-found`，指令裡帶的 mention userId 和 `@` 後面的文字）、`addedGuests`（`added`，寫入後名單比寫入前多出的尾段，新列排在最後）、`removedGuests`（`removed`）。`event-not-found` 在 `writeActivity` 裡記，拿不到這些，所以沒有明細行。
