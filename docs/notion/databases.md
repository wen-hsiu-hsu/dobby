# Notion 資料庫說明

Dobby 讀寫 3 個 Notion 資料庫（行事曆、季租承租紀錄、人員清單，`.env` 的 `NOTION_DB_*`）。USERS 和「所有公告」bot 已不讀，只是匯入來源（見下方）。「收支明細」bot 不查，但 `owe` 用的 `結清` 公式經過它。欄位型別、公式原文、relation 配對見 `schemas/` 的 JSON（產生方式見文末「更新 Schema」）。

頁面怎麼擺、管理員在哪些視圖看哪些欄位，見文末「頁面樹與視圖」。換掉 Notion 的評估見 [migration-evaluation.md](migration-evaluation.md)。

---

## USERS（使用者）

**環境變數：** `NOTION_DB_USERS`（只有匯入腳本用）
**Repository：** 無

bot 已不讀寫這個資料庫：LINE 帳號和名冊在 Postgres 的 `members` 表，建立時機、名冊名規則和管理員怎麼連結帳號見 [members.md](../members.md)。這裡的頁面是匯入的來源：

| 欄位 | 匯入到 `members` |
|------|------|
| `user_id` | `line_user_id` |
| `Custom Name` | `line_display_name` |
| `is_admin` | `is_admin` |
| `groups`、`multi-chat` | `line_groups`、`line_rooms` |
| `message_counts` | `message_count` |
| `Registered name` | 有值的跟那位名冊成員合成一列；沒有的 `name` 留空 |

---

## 人員清單（People List）

**環境變數：** `NOTION_DB_PEOPLE`
**Repository：** `src/services/notion/people-repository.ts`

所有球員的名冊。bot 只讀：季租名單、請假人姓名、欠費名單，以及依姓名查 page ID（[members.md](../members.md#季租身分和請假暫時的做法)）。

| 欄位 | 用途 |
|------|------|
| `Name` | 球員姓名。匯入成 `members.name`，bot 靠兩邊同名對季租身分 |
| `報名季度` | Relation，季租承租紀錄 `報名人` 的反向欄位。`findMembersOfSeasons()` 用它一次查回整季成員（見下方） |
| `📅 行事曆` | Relation，行事曆 `請假人` 的反向欄位。`findAbsenteesOfEvent()` 用它一次查回請假人姓名（見下方） |
| `結清` | formula，`未繳季租` 是空的就是 true。`@Dobby owe` 篩 `結清` = false 列出欠費名單；管理員首頁的「未繳費名單」也是同一個篩選，兩邊對不上時問題出在資料 |
| `未繳季租` | formula，`報名季度` 減掉 `已繳季租` 的差集，即「哪幾季還沒繳」。bot 不讀，只透過 `結清` 間接依賴 |
| `已繳季租` | rollup，`付款` → 收支明細的 `子項｜季租繳費`（show_original） |
| `付款` | Relation，收支明細 `付款｜人` 的反向欄位。不出現在任何視圖，純粹給 `已繳季租` 用 |
| `USER` | Relation，USERS `Registered name` 的反向欄位。bot 不讀 |

`結清` 的依賴鏈：`結清` ← `未繳季租` ← `報名季度` ＋ `已繳季租` ← `付款` → 收支明細 `子項｜季租繳費` → 季租承租紀錄。管理員記帳時沒填 `付款｜人` 或 `子項｜季租繳費`，這個人就會一直出現在 `owe` 名單。

**整季名單、請假人姓名用反向 relation 一次查回，不逐筆 GET。** Notion query 沒辦法依 page ID 篩選，所以 `participants`／`news`／`season` 要拿整季成員或打球日時，是從另一端反查：People 篩 `報名季度` contains 季度（`people-repository.ts` 的 `findMembersOfSeasons()`），行事曆篩 `季度` contains 季度（`calendar-repository.ts` 的 `findPlayDatesOfSeason()`）。名單以季租紀錄的 `報名人`／`打球日` 為準，query 結果只是批次取回的手段：照 relation 順序重排、多的丟掉、漏的逐筆 GET 補上並記 warn（`reverse-relation-query.ts`）。報名／請假回覆卡和週報的請假人姓名也是同一招：2 人以上時 People 篩 `📅 行事曆` contains 活動（`findAbsenteesOfEvent()`），名單以行事曆的 `請假人` 為準。⚠️ 這依賴三組 relation 維持雙向配對。若在 Notion 把 `報名人`／`打球日`／`請假人` 改成單向，或改名、刪掉反向欄位 `報名季度`／`季度`／`📅 行事曆`，query 會因為欄位不存在而失敗：`participants`／`news`／`season` 會直接回「系統錯誤」；請假人姓名則會退回逐筆 GET 並記 warn（`Absentee reverse-relation lookup failed; falling back to per-page GETs`），使用者照常收到正確的回覆，只是變慢；但 `/logs` 會把那個事件標成「失敗」，因為 query 那一步記了 `Notion API error`（判定規則見 `docs/logging.md`「狀態判定」）。改名的話要同步改這三個函式的 filter。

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
| `每人平均場租`、`每人平均場租（特殊狀況）` | 程式已不讀（2026-10-01 起 `{PRICE_PER_PERSON_FOR_SEASON}` 改讀 `每人實際收費`）。前者只出現在全欄位寬表，後者不在任何視圖 |
| `場租總金額` | formula，本季場租總額，`news` 指令 `{TOTAL_PRICE}` |
| `每場/小時 定價` | 場地每小時定價，`season` 指令 `{COURT_PRICE}` |
| `打球日` | Relation，關聯至「行事曆」（雙向，對應行事曆的 `季度`），本季所有打球日，`news` 指令 `{LIST_ALL_DATES}`／`season` 指令 `{PLAY_DATES}`（程式會跳過 `類型=打球暫停` 的那幾天） |
| `報名人數` | formula，`報名人` 的數量。bot 不讀，但管理員的「收費」視圖會看，也餵 `每人平均場租` |
| `公告` | Relation，關聯至「所有公告」（雙向，對應所有公告的 `季度`）。bot 不讀，手動 |
| `備註`、`合約` | 手動（rich_text、files），bot 不讀 |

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
| `名稱` | title，內容通常是日期字串。bot 不讀，但這是管理員看月曆視圖的主欄位 |
| `詳細內容` | 手動備註，bot 不讀；月曆視圖會顯示 |
| `季度` | Relation，季租承租紀錄 `打球日` 的反向欄位（每頁限 1 季）。`findPlayDatesOfSeason()` 用它反查本季打球日（見「人員清單」小節） |
| `場地數` | 本週場地數，**優先於**季租承租紀錄的預設場地數，留空則用季預設（`capacity-calculator.ts` 的 `resolveCourts()`）。報名擋名額、請假／銷假回覆、週報與 `next` 全部走同一個 `resolveCourts()`，不要在別處直接讀 `season.courts` 算名額（理由見 [ADR 0007](../adr/0007-calendar-courts-fallback-in-one-place.md)）。只接受正整數，0／負數／小數視為未填並記 warn log——本週不打請用 `類型`=「打球暫停」。⚠️ 若換季時是批次複製舊頁面，舊值會一起帶過來，若新一季季預設改了，記得一併改這欄或清空，否則會靜默沿用舊值（週報的「場地：N 面（本週調整）」可幫忙發現） |

`零打` 欄位的命名規則見 [registration.md](../registration.md#guest-命名規則)。

---

## 所有公告（All Announcements）

**環境變數：** `NOTION_DB_ANNOUNCEMENT`（只有匯入腳本用）
**Repository：** 無

bot 已不讀這個資料庫：公告內文和付款方式在 Postgres，格式、用途和 placeholder 見 [announcements.md](../announcements.md)。這裡的頁面是匯入的來源，依頁面標題（`Name`）對應：`NEWS_TEMPLATE`、`NEW_SEASON`、`INTRODUCE`、`WELCOME_MESSAGE` 匯成同名的公告；`PAYMENT_V2` 第一個有開標題列、含 `名稱` 欄的表格匯成 `payment_methods`，表格以外的文字匯成 `PAYMENT_V2` 公告。舊的 `PAYMENT` 頁面不搬。`Date`、`季度`（對應季租的 `公告`）兩個欄位沒在用。

---

## 收支明細（Income Expense）

**環境變數：** 無（`.env` 沒有它）
**Repository：** 無

社團的收支流水帳，管理員手動記帳。bot 從不查這張表，但人員清單的 `結清` 經由 `付款｜人`、`子項｜季租繳費` 依賴它（依賴鏈見「人員清單」小節）。integration 能讀到它，是因為權限從 wiki 根節點繼承下來，不是 bot 需要。

| 欄位 | 用途 |
|------|------|
| `-` | title，留空不用（Notion 不能隱藏 title 欄） |
| `時間` | 收支日期 |
| `項目` | select：雜項／贊助／零打／季租繳費（收入），設備/耗材／場地費／退款（支出） |
| `收入`、`支出` | 金額 |
| `金額` | formula，`收入` − `支出`，只給人看 |
| `付款｜人` | Relation，關聯至「人員清單」（雙向，對應人員清單的 `付款`，每筆限 1 人）。**`結清` 間接依賴** |
| `付款｜明細` | 付款人不在人員清單時手填的文字 |
| `付款 - 人 / 明細` | formula，有 `付款｜人` 就顯示它，否則顯示 `付款｜明細`，只給人看 |
| `子項｜季租繳費` | Relation，關聯至「季租承租紀錄」，**單向**（整個 workspace 唯一的單向 relation，每筆限 1 季）。**`結清` 間接依賴** |
| `備註 (付款方式、付款人、時間)` | 手填備註 |

---

## 頁面樹與視圖

2026-12-27 清查的結果，只記結構，不記資料列內容。bot 只認 `.env` 裡 `NOTION_DB_*` 的 database id，**不依賴頁面結構**：管理員搬頁面、改版面、增刪視圖都不影響 bot，改 bot 讀寫的欄位名稱或型別才會出事。

```
🏸 羽球資訊板（wiki database，workspace 最上層；2 列空白頁是頁面模板，不要刪）
├─ 首頁
│   ├─ ☠️ 未繳費名單 → 人員清單「未繳費名單」視圖（結清 = false）
│   ├─ 🤑 收款方式   → 手打文字，跟 所有公告/PAYMENT_V2 重複，改帳號要兩邊一起改
│   ├─ 📆 重要的日子 → 行事曆 3 個視圖（lastest events、月曆、全部欄位）
│   ├─ 📋 公告       → 所有公告
│   ├─ 💴 收支       → 收支明細「顯示用」視圖
│   └─ 🧻 所有頁面   → 羽球資訊板 gallery
└─ 📖 頁面存放區
    ├─ 收支紀錄 → DB 收支明細
    ├─ 行事曆頁面 → DB 行事曆
    ├─ 季租承租紀錄 → DB 季租承租紀錄
    ├─ 人員清單 → DB 人員清單
    ├─ 📱 Mobile Dashboard（首頁的精簡版：未繳費名單、收支、行事曆月曆）
    ├─ 所有公告（inline DB）
    └─ Bot → DB USERS
```

各 database 的 saved view：

| Database | 視圖 | 顯示的欄位、篩選 |
|---|---|---|
| USERS | 未命名 table | 全部欄位 |
| 人員清單 | List view | `Name`、`報名季度`、`已繳季租`、`未繳季租`、`結清` |
| 人員清單 | 未繳費名單（list） | `Name`、`未繳季租`、`結清`；篩 `結清` = false，唯一用公式篩選的視圖 |
| 季租承租紀錄 | 未命名寬表 | 除了 `每人平均場租（特殊狀況）` 以外的全部欄位 |
| 季租承租紀錄 | 收費 | `季租時段`、`報名人數`、`場地數`、`場租總金額` |
| 行事曆 | Calendar view | 依 `時間` 排月曆，顯示 `名稱`、`類型`、`詳細內容` |
| 行事曆 | All events | 全部欄位 |
| 行事曆 | lastest events | 全部欄位；篩 `時間` 在昨天之後，依 `時間` 升冪 |
| 所有公告 | 未命名 list | `Name`、`Date` |
| 收支明細 | Main list | 除了 `金額` 以外的欄位；依 `時間` 按月分組 |
| 收支明細 | 顯示用 | `項目`、`付款 - 人 / 明細`、`時間`、`金額`、備註、`-` |
| 收支明細 | Detail、未命名 | 幾乎全部欄位 |

行事曆有 2 個頁面模板（「🏸打球日」「⚠️ 季打暫停一日」），收支明細有 1 個預設模板。

### 欄位：bot 在用 × 管理員在用

R／W／F 是 bot 讀、寫、拿來篩選；「間接」是 bot 不碰、但它讀的公式依賴它。

| 欄位 | bot | 管理員視圖 | 改動前要注意 |
|---|---|---|---|
| 人員清單 `結清`、`未繳季租` | R F（`結清`） | 未繳費名單（首頁、手機版） | 兩邊都重度使用 |
| 人員清單 `報名季度`、`📅 行事曆`、`付款` | F／間接 | 只有 `報名季度` 在 List view | relation 反向欄位，不能刪也不能改名（見「人員清單」小節） |
| 季租 `報名人數` | 無 | 收費 | 管理員在看，不能刪 |
| 季租 `每人平均場租` | 無 | 只在寬表 | 程式不讀，有沒有人看不確定 |
| 季租 `每人平均場租（特殊狀況）` | 無 | 無 | 只餵 `每人平均場租` |
| 季租 `備註`、`合約`、`公告` | 無 | 只在寬表 | 純手動 |
| 行事曆 `名稱`、`詳細內容` | 無 | 月曆、兩個 table | 管理員看月曆的主欄位 |
| 行事曆 `時間`、`類型`、`請假人`、`零打`、`場地數`、`季度` | R W F | All events、lastest events | |
| 所有公告 `季度` | 無 | 無 | 沒在用 |
| 收支明細全部 | 間接（`付款｜人`、`子項｜季租繳費`） | 4 個視圖 | 管理員記帳主體 |
| USERS 全部 | 只有匯入腳本讀 | 全欄位表 | |

沒出現在任何視圖的欄位有 5 個：人員清單 `USER`、`付款`、`📅 行事曆`（relation 和 bot 反查要用，不能刪），季租 `每人平均場租（特殊狀況）`、所有公告 `季度`（真的沒在用）。

---

## 更新 Schema

`schemas/` 下的 JSON 是 Notion 資料庫欄位的快照，供開發參考。欄位變動後重新產生：

```bash
node scripts/dump-notion-schema.mjs
```

腳本只打 `GET /v1/databases/{id}`，不寫 Notion。它從 `.env` 的 5 個 database 出發、沿 relation 追到所有相連的 database，所以收支明細也會產生。各檔案手寫的 `purpose`、`name_en`、`known_pages` 和每個欄位的 `description` 會保留，新欄位的 `description` 是空字串，要手動補。`groups`、`multi-chat`（LINE ID）和 `零打`（來賓姓名）的選項不會寫進檔案。追到沒登記的 database 時會寫成 `db-<id>.json` 並印警告，要在腳本的 `EXTRA` 加一筆。
