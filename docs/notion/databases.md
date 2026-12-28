# Notion 資料庫說明

Dobby 使用 5 個 Notion 資料庫。欄位的詳細型別定義請參考 `schemas/` 資料夾的 JSON 檔案。

---

## USERS（使用者）

**環境變數：** `NOTION_DB_USERS`
**Repository：** `src/services/notion/users-repository.ts`

記錄所有曾與 bot 互動過的 LINE 使用者。記錄在兩個時機建立（`src/services/user-management.ts`）：

- **加入 bot 所在的群組/聊天室**（`memberJoined` 事件）：不用等發言就建立，所以沒講過話的成員也會有記錄（`message_counts = 0`）。
- **在群組/聊天室第一次發言**：涵蓋 bot 進群前就在群裡的成員，以及加入時寫入失敗的人。一般訊息是背景建立、不等待；但如果第一則訊息就是指令（例如 `@Dobby +1`），`message-handler.ts` 會先等記錄建好再處理指令，因為報名、請假都要求 USERS 裡已經有這個人，不等的話第一個指令必定回「找不到您的帳號」（請假是「找不到您的資料」）。代價是這個人的第一個指令會慢約 2～3 秒。例外：建立超過 mutex 的 10 秒逾時的話，指令不再等、照常處理，建立仍在背景跑完，這個指令可能還是回找不到帳號／資料，再打一次就好。一對一私訊不追蹤使用者，不會建立記錄。

建立 USERS 記錄時，會一併在「人員清單」建一頁（`Name` = 建立當下的 `Custom Name`，查不到顯示名稱時就是 userId），並寫入 `Registered name` 連過去。例外：
- **人員清單已有同名頁面**：不建立也不連結，記 warn（`/logs` 顯示為降級），由管理員確認是不是同一個人後手動連結。不自動連到同名頁面，是因為同名不代表同一人，連錯會讓新使用者繼承對方的季租身分與請假權限。
- **建立人員頁面失敗**：USERS 照常建立，只是沒有連結，之後也不會自動重試。

三步（建 USERS、建人員頁面、寫連結）都做完後記一行 info `New user created`，帶 `usersPageId` 和 `personLink`：`created`（已建立並連結）、`same-name-skipped`（同名略過）、`failed`（人員頁面建立失敗）。userId 只在 debug 的 `New user created detail`。USERS 的建立或連結寫入失敗時不會有這行，錯誤由 `trackUser` 的 `User tracking failed (non-blocking)` 記，或由 `trackJoinedMember` 往上丟給呼叫端。這段在第一次發言和成員加入兩種事件都會跑，所以這行會出現在兩種事件裡。

只處理新建立的使用者，這個功能上線前就存在、`Registered name` 空著的使用者不會被回填。兩個不同的新使用者若同時以相同名稱建立（不同 userId 用的是不同的 mutex key），仍可能各建一頁同名頁面。

| 欄位 | 用途 |
|------|------|
| `user_id` | LINE userId（主鍵；Notion 不擋重複，唯一性靠程式的 mutex 維持，見 `docs/architecture.md` 的 In-Process Mutex） |
| `Custom Name` | LINE displayName。建立時就寫入：群組用群組成員 profile，聊天室用好友 profile（使用者沒加 bot 好友就查不到）；查不到時先填 userId。之後由每週的 display name 排程同步，但排程只查 `groups`，只出現在聊天室的使用者不會被同步 |
| `is_admin` | 管理員權限，`true` 可執行管理員指令、代他人操作 |
| `groups` | 使用者所在的 LINE 群組 ID 清單（multi-select） |
| `multi-chat` | 使用者所在的 LINE 聊天室 ID 清單（multi-select） |
| `message_counts` | 在群組/聊天室發的文字訊息數。貼圖、圖片等非文字訊息和一對一私訊都不計（`message-handler.ts` 開頭就略過非文字訊息，且只追蹤群組/聊天室）；加入群組也不計入 |
| `Registered name` | 關聯至「人員清單」（雙向，對應人員清單的 `USER`），建立 LINE 帳號與球員名冊的對應。新使用者會自動連到自動建立的人員頁面（見上方），所以**有值不代表是季租球員**；季租身分一律看季租承租紀錄的 `報名人` |

**設定管理員：** 在 Notion 將該使用者的 `is_admin` 勾選為 true 即可。

---

## 人員清單（People List）

**環境變數：** `NOTION_DB_PEOPLE`
**Repository：** `src/services/notion/people-repository.ts`

所有球員的名冊，是整個系統的「人員資料中心」。

| 欄位 | 用途 |
|------|------|
| `Name` | 球員姓名（主鍵，用於報名顯示） |
| `報名季度` | Relation，季租承租紀錄 `報名人` 的反向欄位。`findMembersOfSeasons()` 用它一次查回整季成員（見下方） |
| `📅 行事曆` | Relation，行事曆 `請假人` 的反向欄位。`findAbsenteesOfEvent()` 用它一次查回請假人姓名（見下方） |
| 繳費相關 | 追蹤費用繳納狀態 |

USERS 的 `Registered name` 關聯至此資料庫，建立 LINE 帳號與球員名單的對應。新的 LINE 使用者會自動在這裡建立一頁，只填 `Name`（規則見上方 USERS 小節）；這些頁面沒有報名任何季度，所以不影響季租名額，`結清` 也是 true，不會出現在 `owe` 欠費名單。`Name` 建立後不會跟著 LINE 改名同步，由管理員維護（報名顯示優先用這個名字，見 `docs/registration.md`）。

**整季名單、請假人姓名用反向 relation 一次查回，不逐筆 GET。** Notion query 沒辦法依 page ID 篩選，所以 `participants`／`news`／`season` 要拿整季成員或打球日時，是從另一端反查：People 篩 `報名季度` contains 季度（`people-repository.ts` 的 `findMembersOfSeasons()`），行事曆篩 `季度` contains 季度（`calendar-repository.ts` 的 `findPlayDatesOfSeason()`）。名單以季租紀錄的 `報名人`／`打球日` 為準，query 結果只是批次取回的手段：照 relation 順序重排、多的丟掉、漏的逐筆 GET 補上並記 warn（`reverse-relation-query.ts`）。報名／請假回覆卡和週報的請假人姓名也是同一招：2 人以上時 People 篩 `📅 行事曆` contains 活動（`findAbsenteesOfEvent()`），名單以行事曆的 `請假人` 為準。⚠️ 這依賴三組 relation 維持雙向配對。若在 Notion 把 `報名人`／`打球日`／`請假人` 改成單向，或改名、刪掉反向欄位 `報名季度`／`季度`／`📅 行事曆`，query 會因為欄位不存在而失敗：`participants`／`news`／`season` 會直接回「系統錯誤」；請假人姓名則會退回逐筆 GET 並記 warn（`Absentee reverse-relation lookup failed; falling back to per-page GETs`），使用者照常收到正確的回覆，只是變慢；但 `/logs` 會把那個事件標成「失敗」，因為 query 那一步記了 `Notion API error`（判定規則見 `docs/logging.md`「狀態判定」）。改名的話要同步改這三個函式的 filter。

**管理員要注意：** 自動建立只擋「同名」。如果這個人其實早就在名冊裡、只是用不同名字（例如名冊是真名、LINE 是暱稱），系統會另建一頁並連過去，名冊就多了一個重複的人。要把他加進季租 `報名人` 前，先把他 USERS 的 `Registered name` 改指向既有頁面，再刪掉自動建立的那頁；否則季租身分會掛在錯的頁面上。

---

## 季租承租紀錄（Season Rental Record）

**環境變數：** `NOTION_DB_SEASON`
**Repository：** `src/services/notion/season-repository.ts`

每季（如 2025-Q1）的承租合約資料。

| 欄位 | 用途 |
|------|------|
| `季租時段` | 季度名稱，如 `2025-Q1`（`findByName()` 用此欄位查詢當季） |
| `報名人` | Relation，關聯至「人員清單」（雙向，對應人員清單的 `報名季度`），定義該季的固定成員。⚠️ Notion 對 relation 屬性一律只回傳前 25 筆，超過的部分由 `src/services/notion/paginated-relation.ts` 的 `getFullRelation` 自動補齊（讀到剛好 25 筆才多打一次分頁查詢），不要繞過它直接用 `property-helpers.ts` 的 `getRelation` 讀這個欄位 |
| `場地數` | 本季**預設**場地數，用於容量計算；行事曆當週有填 `場地數` 時以行事曆為準（見下方「行事曆」）。`news` 指令 `{COURT_COUNT}` 固定顯示這個季預設值 |
| `零打費用` | 當季零打（單次）價格 |
| `地點` | 打球地點，`news` 指令 `{LOCATION}` |
| `租借次數 (2hrs)` | 本季總租借次數，`news` 指令 `{WEEK_COUNTS}` |
| `每人實際收費` | 管理員手填，季打每人實際要繳的金額。`news` 指令 `{PRICE_PER_PERSON_FOR_SEASON}`、`season` 指令 `{REAL_PRICE}`（並用來算 `{BACKTOBACK_SIGN_UP_PRICE}`）。沒有預設值：`news` 缺值時顯示提示，`season` 缺值時報錯 |
| `季打退費` | 管理員在**季末**手填，這一季每人退多少。`season` 指令產生**下一季**公告時讀它（`{REFUND_PRICE}`），缺值時報錯 |
| `結餘` | 管理員在**季末**手填。`season` 指令產生**下一季**公告時讀它（`{BALANCE}`），缺值時報錯 |
| `每人平均場租`、`每人平均場租（特殊狀況）` | 程式已不讀（2026-10-01 起 `{PRICE_PER_PERSON_FOR_SEASON}` 改讀 `每人實際收費`） |
| `場租總金額` | formula，本季場租總額，`news` 指令 `{TOTAL_PRICE}` |
| `每場/小時 定價` | 場地每小時定價，`season` 指令 `{COURT_PRICE}` |
| `打球日` | Relation，關聯至「行事曆」（雙向，對應行事曆的 `季度`），本季所有打球日，`news` 指令 `{LIST_ALL_DATES}`／`season` 指令 `{PLAY_DATES}`（程式會跳過 `類型=打球暫停` 的那幾天） |

`findByName(季度名稱)` 依季度名稱查詢。跟某場活動有關的查詢（報名、請假、名額計算、週報、`next`）用 `getSeasonNameForDate(活動日)`；`participants`／`news` 講「這一季」，用 `getCurrentSeasonName()`。不能混用，見 [ADR 0008](../adr/0008-season-derived-from-event-date.md)。`season-repository.ts` 只有 `findByName`，沒有 `findAll()`——不要為了拿當季資料另外查全部再取第一筆。

---

## 行事曆（Calendar）

**環境變數：** `NOTION_DB_CALENDAR`
**Repository：** `src/services/notion/calendar-repository.ts`

每週打球活動的紀錄，是報名系統的核心。

| 欄位 | 用途 |
|------|------|
| `時間` | 活動日期（通常是週六），報名系統以此欄位查詢當週活動。⚠️ 不要跟 `名稱`（title 欄位，內容通常也是日期字串）搞混，查詢用的是 `時間` |
| `請假人` | Relation，關聯至「人員清單」（雙向，對應人員清單的 `📅 行事曆`），記錄本週請假的季租球員。⚠️ 同樣受 25 筆截斷限制，且 `updateAbsentees` 是整包覆寫（非增量 patch）——若讀取時沒有透過 `getFullRelation` 補齊完整清單就整包寫回，會把第 26 筆以後的請假紀錄永久刪除。唯一安全的來源是 `calendar-repository.ts` 的 `pageToEvent()`，不要用其他管道拼湊這個陣列 |
| `零打` | Multi-select，記錄本週補位名單（guest 名稱字串）。⚠️ multi_select 的選項用名稱去重，陣列裡出現重複字串會被 Notion 靜默合併成一筆、無聲遺失資料，寫入前必須確保完整清單裡沒有重複字串，見 `docs/adr/0004-guest-name-must-be-globally-unique.md` |
| `類型` | 若為「打球暫停」，這週當成不打球：`+N` 被拒、`假`／`銷假` 不寫入（[registration.md](../registration.md#請假邏輯)）、週日推播只送「下週停打」（[schedulers.md](../schedulers.md)）、`news`／`season` 的日期列表不列（[commands.md](../commands.md)） |
| `場地數` | 本週場地數，**優先於**季租承租紀錄的預設場地數，留空則用季預設（`capacity-calculator.ts` 的 `resolveCourts()`）。報名擋名額、請假／銷假回覆、週報與 `next` 全部走同一個 `resolveCourts()`，不要在別處直接讀 `season.courts` 算名額（理由見 [ADR 0007](../adr/0007-calendar-courts-fallback-in-one-place.md)）。只接受正整數，0／負數／小數視為未填並記 warn log——本週不打請用 `類型`=「打球暫停」。⚠️ 若換季時是批次複製舊頁面，舊值會一起帶過來，若新一季季預設改了，記得一併改這欄或清空，否則會靜默沿用舊值（週報的「場地：N 面（本週調整）」可幫忙發現） |

`零打` 欄位的命名規則見 [registration.md](../registration.md#guest-命名規則)。

---

## 所有公告（All Announcements）

**環境變數：** `NOTION_DB_ANNOUNCEMENT`
**Repository：** `src/services/notion/announcement-repository.ts`

儲存各種公告和訊息模板。

| 頁面標題 | 用途 |
|---------|------|
| `NEWS_TEMPLATE` | `@Dobby news` 指令顯示的內容；`@Dobby season` 的 `{NEW_SEASON_NEWS}` 也是這頁（代入指令指定的季，轉成純文字）。公告卡依這頁的標題區塊切段（`blocksToSections()`，見 [commands.md](../commands.md#查看公告)），想讓段落有小標，就用 Notion 的標題（heading）開頭；沒接標題的內容會變成沒有小標的段落 |
| `PAYMENT_V2` | `@Dobby payment` 付款資訊卡、`@Dobby news` 的 `{PAYMENT_V2}` 變數、`@Dobby season` 的付款區塊與 `{PAYMENT_V2}`（`{NEW_SEASON_NEWS}` 也經由 news 的變數讀到）共用的資料：一個有開標題列的表格，欄位是 `名稱`、`帳號`、`備註`（見下方「付款表格」） |
| `PAYMENT` | 舊的付款資訊（純文字段落）。程式已不讀（2026-10-01 `@Dobby season` 拿掉 `{PAYMENT_INFO}`），部署前的舊版仍在讀，部署後可以刪掉（見 `TODO.md`） |
| `WELCOME_MESSAGE` | 歡迎訊息：機器人加入群組（`join`）和新成員加入群組（`memberJoined`）共用這份內容 |
| `INTRODUCE` | `@Dobby` 自我介紹的內容 |
| `NEW_SEASON` | `@Dobby season <季度>` 指令產生新一季公告（一段純文字＋數張 Flex 卡）的模板，見 [commands.md](../commands.md#產生新一季公告) |

`getBlocks()` 會遞迴抓取 `has_children === true` 的區塊（toggle、巢狀清單等），每一層都用 `notionGetAllResults` 分頁抓完，超過 100 個區塊也不會被截斷。`blocksToText()` 輸出時子區塊依巢狀深度縮排（每層 2 個空白），`news`、`introduce`、`WELCOME_MESSAGE`、`season` 都走這個共用實作（`season` 卡片裡的表格另外依欄名解析，見 [commands.md](../commands.md#產生新一季公告)）；`payment` 和 news 的 `{PAYMENT_V2}` 讀 `PAYMENT_V2` 時，付款表格另外解析（`paymentPageToText()`，見下方「付款表格」），只有表格以外的文字和退回純文字時才用 `blocksToText()`。各種區塊的輸出方式：

- `bulleted_list_item` 一律補 `• ` 前綴。
- `numbered_list_item` 補編號：同一層連續的編號項目算同一串，中間夾了其他區塊就從 1 重新開始（跟 Notion 一樣）。編號項目底下再巢狀的編號清單照 Notion 的樣子輪替 `1.` → `a.` → `i.` → `1.`；格式只看上面有幾層編號項目，所以放在 toggle 或分欄裡的編號清單仍從 `1.` 開始。沒有文字的空項目會略過，不佔編號。Notion 較新的 API 版本會在第一項帶 `list_start_index`／`list_format`，有的話會照用（第一項是空的也會讀），但我們固定的 `2022-06-28` 版不會送。
- `to_do` 補 `☐ `（未勾）或 `☑ `（已勾）。
- `divider`（在 Notion 打 `---` 產生的分隔線區塊）輸出成一個 `—`，跟模板裡手打的 `—` 一樣。它**不會**當成 `season` 模板切訊息用的 `————————`，那個仍要手打。
- 空白段落（在 Notion 按 Enter 留下的空行）保留成空行；整段內容開頭和結尾的空行會被去掉。
- 其他有 `rich_text` 的區塊（標題、引言、toggle、callout、程式碼等）只取純文字，不加前綴；callout 的圖示、程式碼區塊的說明文字不會輸出。所有區塊的粗體、顏色等格式都會丟掉，超連結只留文字、網址會丟掉。
- 沒有 `rich_text` 的區塊（圖片、影片、檔案、書籤、嵌入、公式區塊等）那一行略過。但如果它有子區塊，子區塊仍會輸出：分欄（`column_list`／`column`）、同步區塊（`synced_block`）裡的內容照樣出現，只是會多一層沒必要的縮排。表格例外，儲存格放在 `cells` 而不是 `rich_text`，所以整個表格的內容都不會出現。

公告卡另外用 `blocksToSections()` 把頁面切成段落。只有最上層的 heading 1／2／3 和分隔線會切段：標題文字變成段落小標，分隔線只當邊界、不輸出 `—`。每段內文的轉換方式跟上面的規則完全一樣；可展開標題底下的內容就是那段的內文，不縮排。放在 toggle 或分欄裡的標題不切段，照上面的規則當作一般文字。

### 付款表格（`PAYMENT_V2`）

`src/services/notion/payment-methods.ts` 的 `parsePaymentTable()` 讀頁面裡**第一個有開標題列**的表格。表格要放在頁面最上層，放進 toggle 或分欄裡會讀不到（`blocksToText()` 也不輸出表格，等於整個表格消失）：

- 標題列決定欄位：`名稱` 必須有；`帳號`、`備註` 可以整欄不存在。欄位依標題文字對應，調整欄位順序沒關係，但**改了標題文字（例如把「帳號」改成「帳戶」）那一欄就讀不到**。
- 標題列以下每一列是一種付款方式。儲存格只取純文字、去掉前後空白；名稱和帳號都空白的列會略過。
- 「帳號」格有填的列，卡片上會有「複製」按鈕，複製的是該格的原字串（不會去掉中間的空白或 `-`）。帳號超過 1000 字（LINE clipboard action 的上限）時不放按鈕，避免整則被退回。
- 找不到可用的表格（沒有表格、沒開標題列、沒有「名稱」欄、沒有任何一列填了名稱或帳號）時，`@Dobby payment` 和 news 的 `{PAYMENT_V2}` 都改回純文字：`tablesToText()` 把每個表格的每一列串成一行（有開標題列就略過標題列），後面接表格以外的文字。`blocksToText()` 不輸出表格，所以不能只靠它，否則整頁只有表格時會回「付款資訊為空」（news 代入「（付款資訊為空）」）。

### Placeholder 替換規則

`WELCOME_MESSAGE` 和 `INTRODUCE` 支援以下 placeholder，系統會在發送時替換為 LINE textV2 mention：

| Placeholder | 替換為 |
|-------------|--------|
| `{NEW_FRIEND}` | 新加入群組的成員（memberJoined 事件） |
| `{USER}` | 觸發指令的使用者 |
| `{MANAGER}` | `is_admin = true` 的管理員。發送時要查一次 USERS 取得管理員的 userId（`findAdmin()`，不論內容有沒有用到這個 placeholder 都會查）；有多位管理員時只取查詢結果的第一筆，順序不保證 |

---

## 更新 Schema

`schemas/` 下的 JSON 是 Notion 資料庫欄位的快照，供開發參考。repo 內**沒有**自動產生腳本（曾有 `update-notion-schema.js` 的說法但不存在）；欄位變動時需手動比對 Notion 頁面與 JSON 並更新。
