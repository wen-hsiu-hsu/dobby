# 換掉 Notion 的評估

> **狀態：方向已定（2026-12-30），spike 通過（12-31），在 `migration/hetzner` 分支實裝中。** 2026-12-27 清查、12-30 跟使用者逐題定案。決策紀錄見 [ADR 0026](../../adr/0026-postgres-filament-on-hetzner.md)，這份不改成決策紀錄。12-27 版傾向 Grist／NocoDB，已推翻，舊內容見 git 歷史。

目標：把 dobby 的資料從 Notion 搬到自己管的資料庫，管理員用網頁後台手動改資料，bot 直接讀寫同一個資料庫。

現況的欄位、relation 和管理員視圖見 [databases.md](databases.md)，公式原文見 `schemas/*.json`。

## 定案摘要

- **資料庫**：Postgres，schema 由我們自己管。可以加表，例如「報名」表（人 × 季）。
- **後台**：Filament（Laravel），只是接在資料庫上、可以替換的後台。
- **schema 歸屬**：Laravel migration 管 schema（放在 repo），bot（TypeScript）只用 SQL 讀寫，不改 schema。
- **放哪裡**：使用者既有的 Hetzner 主機（x86_64，機房應在德國）。bot 一起從 Pi 搬過去，dobby 用自己的 Postgres 容器，不共用 n8n 的。理由見第 4 節。
- **開發方式**：在長期分支上開發，**切換前不進 `main`**，因為 `main` 一合併就會自動部署到 Pi。切換順序見第 5 節。

## 1. 要搬的量

| Database | 筆數 | 欄位數 |
|---|---|---|
| USERS | 35 | 8 |
| 人員清單 | 44 | 8 |
| 季租承租紀錄 | 14 | 18 |
| 行事曆 | 78 | 8 |
| 所有公告 | 7 頁（內文含 3 個表格） | 3 |
| 收支明細 | 509 | 11 |

總共約 690 筆，量不是問題。難的是 `結清` 的公式鏈和公告頁的內文。

## 2. 每條公式／rollup 的處置

改成 SQL 之後，算出來的值用 view 或查詢時計算，不存成欄位。下表的寫法是示意，欄位名稱要在 spike 時定一份對照表。

| 位置 | Notion 原文 | bot 依賴 | 處置 |
|---|---|---|---|
| 季租 `場租總金額` | `prop("場地數")*prop("租借次數 (2hrs)")*prop("每場/小時 定價")*2` | R（`news` 的 `{TOTAL_PRICE}`） | 照搬成計算式 |
| 季租 `報名人數` | `prop("報名人").length()` | 無 | 改成數「報名」表的列數。管理員的「收費」視圖在看，要保留 |
| 季租 `每人平均場租`、`每人平均場租（特殊狀況）` | 前者在後者空白時算 `場租總金額 / 報名人數` | 無（2026-10-01 起改讀 `每人實際收費`） | **不搬**，Notion 也不刪，隨 Notion 退役 |
| 人員 `未繳季租` | `filter(map(prop("報名季度"), if(includes(prop("已繳季租"), current), "", current)), current)` | 間接（餵 `結清`） | 改成篩選：沒有對應付款的「報名」列 |
| 人員 `結清` | `if(length(prop("未繳季租")) == 0, true, false)` | R F（`owe`） | 改成 `NOT EXISTS`（該人沒有未繳的報名列） |
| 人員 `已繳季租`（rollup） | `付款` → `子項｜季租繳費` | 間接 | 付款改連到「報名」列，不需要 rollup |
| 收支 `付款 - 人 / 明細` | `if(prop("付款｜人"), prop("付款｜人"), prop("付款｜明細"))` | 無 | 純顯示，後台用 `COALESCE` 或刪掉 |
| 收支 `金額` | `prop("收入")-prop("支出")` | 無 | 照搬成計算式 |

12-27 版不推薦「自己的 schema」，理由是算出來的值在後台只能唯讀。加了「報名」表之後，「未繳」變成單純的篩選，不再需要可編輯的公式欄，這個理由就不成立了。

## 3. 後台選型

使用者的條件：穩健、不常變動；是真的資料庫、不綁平台、可以自架；OSI 開源授權、功能完整、持續維護；不要試算表風格。另外**不用考慮管理員自己在介面上加欄位**。

最後兩個候選是 Django admin 和 Filament。我建議 Django admin（最穩），**使用者選了 Filament**。已知的取捨：

| | Filament |
|---|---|
| 授權 | MIT（https://github.com/filamentphp/filament ） |
| 手機 | `stackedOnMobile()` 把表格列變成卡片（https://filamentphp.com/docs/5.x/tables/layout ） |
| 版本節奏 | 快：v5 在 2026-01 發布，v6 升級指南已有草稿；Laravel 每年一個大版本。4.x 安全修補到 2028-01（https://filamentphp.com/docs/5.x/introduction/version-support-policy ） |
| 代價 | repo 多一套 PHP |

已排除，不用再查：

- **NocoDB**：2026-01 改成非 OSI 的 Sustainable Use License。
- **Directus**：非 OSI 授權。
- **Grist、Mathesar、Supabase Studio**：都是試算表風格。Grist 的資料和公式還綁在 Grist 裡，bot 只能走它的 API。
- **Frappe**：太重、要 MariaDB、表名照框架規則命名。主要優勢是管理員能自己加欄位，這個需求已經不考慮。
- **Teable**：有 CVE，schema 由它管。
- **Baserow**：月曆功能要付費，內部表名不是我們取的。
- **NocoBase**：v3 重寫中。
- **Appsmith**：要 8 GB 記憶體。
- **ToolJet**：沒有 arm64 版本。
- **PocketBase**：還沒到 1.0。
- **Payload、Django admin**：比較後沒選。

### 後台畫面

- **不裝月曆外掛。** 使用者說不一定要月曆，只要新增日期和時間容易就好。少一個第三方外掛，Filament 升大版本時也少一個可能跟不上的東西。
- **活動清單**：用內建表格，預設只列今天以後的活動，依時間由近到遠排，對應 Notion 現在的「lastest events」。
- **新增活動的表單預填**：
  - 類型「打球」。
  - 時間是星期六 20:00–22:00（使用者給的平常時段）。
  - 場地數 2。
  - 日期預設成下一個還沒有活動的星期六（助理提議，使用者沒有反對）。
- **手機**：日期時間欄位應該會用手機內建的選擇器（推論）。

## 4. 放置位置

**Pi 放不下。** Pi 是 Raspberry Pi 4 Model B Rev 1.4，記憶體 1.8 GiB，2026-12-30 實測：

- 已用 1.3 GiB，available 548 MiB，swap 已用 538 MiB（swap 在 SD 卡上）。
- 容器合計約 543 MiB，dobby 本身只佔 49 MiB。
- 容器以外：AdGuardHome 約 210 MiB、dockerd 約 240 MiB（含 swap）。
- 監控 stack（Grafana、Prometheus、cadvisor、node-exporter）約 250 MiB，homepage 約 135 MiB。

Filament 加 Postgres 估計還要 200–300 MiB（推論）。要放 Pi，得先拿掉監控和 homepage，而且只能用 SQLite。

**Hetzner 放得下。** 使用者已經有一台，不會多花錢。12-30 實測：

- 3.7 GiB RAM、2 核、available 1.9 GiB，swap 只用 214 MiB。
- 上面跑著 trek、n8n、Caddy 和 n8n 用的 Postgres。

dobby 整套（bot、Filament、Postgres）估計約 300 MiB（推論）。Caddy 已經在處理 HTTPS，可以直接沿用。

**bot 一起搬，回覆不會變慢（回覆那段已實測，其餘推論）**：

- 2026-12-31 實測，打一次 LINE API 從台灣約 0.08 秒變成約 0.33 秒，多約 0.25 秒（數字見 [`admin-spike/README.md`](https://github.com/wen-hsiu-hsu/dobby/blob/d2cccd0/admin-spike/README.md)）。LINE 送 webhook 到德國那段沒量，推論是同一個量級，一來一回合計多約 0.5 秒。
- 但每次查資料從打 Notion API（每次 0.3–0.5 秒，一個指令常要好幾次）變成本機查詢，省下的時間比多出來的多。
- 只有不查資料的回覆（例如關鍵字自動回覆）會慢約半秒。
- bot 留在 Pi、資料庫放德國是最慢的組合，每次查詢都要跨海。

## 5. 不管怎麼做都要處理的事

- **切換順序。** 先讓 Hetzner 的部署流程和資料庫就緒、資料搬完，再讓 Pi 不再部署 dobby（改 pi-deployer 設定），最後才合併進 `main`。如果先合併，Pi 會拿到新版本，在連不到資料庫的情況下跑起來。改 pi-deployer 和合併 `main` 都要使用者明講「部署」。
- **長期分支要定期合入 `main`**，隔越久衝突越多。
- **因 Notion 限制才存在的欄位，設計 schema 時逐一討論刪除或合併**（使用者 2026-12-30 要求）。前提是不改變 bot 的行為和回覆內容；bot 的程式本來就要改寫成接新 schema，所以「不影響 bot」指的是使用者看到的結果，不是程式不動。目前看到的候選，細節見 [databases.md](databases.md)：
  - 行事曆 `名稱`：Notion 強制要有的 title 欄，內容通常是日期字串，跟 `時間` 重複。要刪的話，先查實際資料裡有沒有不是日期的名稱，並決定後台清單改顯示什麼。
  - 收支明細 `-`：title 欄，留空不用（Notion 不能隱藏 title 欄），可以直接刪。
  - 雙向 relation 的反向欄位，例如人員清單的 `報名季度`、`📅 行事曆`、`付款`、`USER`，以及行事曆的 `季度`：在 SQL 裡用外鍵或中介表表示，不需要兩邊各一欄。
  - 收支 `付款 - 人 / 明細`：把兩欄合併顯示的公式，後台查詢時處理就好。
  - 只為了繞過 Notion 才有的程式，例如 `reverse-relation-query.ts`、`paginated-relation.ts`（25 筆 relation 截斷），換掉後可以刪。
- **`零打` 要改模型。** 現在是 multi_select，選項已累積 94 個，靠「名稱唯一」去重（[ADR 0004](../../adr/0004-guest-name-must-be-globally-unique.md)），裡面還混著幾個 `U` 開頭的 LINE userId 格式值（查不到顯示名稱時寫進去的）。改成「零打報名」表（活動 × 來賓姓名，一列一人）。
- **`withMutex` 可能可以拿掉。** bot 有了 transaction 就不一定需要它（推論，spike 時確認）。
- **測試要大改。** 測試檔、`src/test-utils/fixtures/`、`createTestBot` 的斷言都是照 Notion 的回應形狀寫的，這是遷移成本最大的一塊。
- **`withPurpose` 和 `/logs` 的 Notion 事件**要改名，或改成泛用的「資料庫呼叫」。
- **公告的 Notion 頁面內文**要轉成一個長文字 Markdown 欄，bot 改成解析 Markdown，取代現在讀 block 的邏輯。`PAYMENT_V2` 可以拆成獨立的「付款方式」表（名稱／帳號／備註），`payment-methods.ts` 的表格解析就不用了。
- **Notion integration 的權限維持現狀**，也就是從 wiki 根節點繼承，等 Notion 退役時一起撤掉。理由有兩個：收緊後 `結清` 經由 relation 拿到的值可能變成空的（推論），搬資料時也要讀得到 `收支明細`。
- **從 Notion 匯出資料到檔案前要先問使用者。**

## 6. schema 定案

`收支明細` 整張搬、`零打` 改獨立表、行事曆 `名稱` 刪除，三題由使用者 2026-12-31 定案。各表欄位和算出來的值寫在遷移計畫的「資料形狀」（`~/.claude/plans/postgres-migration/PLAN.md`，不在 repo 內）；實際的 schema 以 [`db/schema.sql`](../../../db/schema.sql) 為準。

跟遷移無關、這次清查發現的 Notion 整理事項：

| 問題 | 預設 |
|---|---|
| 首頁手打的「收款方式」改成嵌入 `PAYMENT_V2` 頁面，免得改帳號要改兩處 | 改 |

## 7. Spike（半天到一天）

**結果：五項都通過（2026-12-31）。** 數字和截圖見 [`admin-spike/README.md`](https://github.com/wen-hsiu-hsu/dobby/blob/d2cccd0/admin-spike/README.md)。

1. 在長期分支上，於 Hetzner（或先在 Mac 上）起 Postgres 和 Filament。**通過**：Mac arm64 和 Hetzner x86_64 都用同一份 compose 起來。
2. 用 Laravel migration 建「活動」和「報名」兩張表，放一點假資料或匯出的資料（匯出前先問使用者）。**通過**：只用假資料。
3. 做活動清單和含預填值的新增表單，請一位管理員用手機實際新增、修改一筆。**通過**：先用 Chrome 模擬手機 viewport 驗功能，再由使用者用真手機新增、修改，操作都沒問題。樣式和操作流程留到正式版再調。
4. 用 `docker stats` 量記憶體，用 `curl` 量 Hetzner 到 `api.line.me` 的延遲。**通過**：Hetzner 上閒置 106 MiB、壓測峰值 125 MiB，主機 available 約 1.9 GiB；打一次 LINE API 約 0.33 秒，比台灣多約 0.25 秒。
5. 從 TypeScript 用 SQL 讀寫同一張表，確認 transaction 能不能取代 `withMutex`。**通過**：`SELECT … FOR UPDATE` 鎖活動列，30 人同時報名 20 輪都沒有超賣。

任何一項不過，就回頭重新評估放置位置或後台。
