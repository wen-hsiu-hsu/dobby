# 換掉 Notion 的評估

> **狀態：評估中，還沒決定。** 2026-12-27 清查。所有工具都沒有實際安裝測試，下面的取捨來自官方文件和第三方量測，標「未驗證」的是推論。決定之後寫 ADR，這份不改成決策紀錄。

目標：把 dobby 的資料從 Notion 搬到能自架在 Pi 上的開源後台。管理員仍然能用像試算表的介面手動改資料，bot 透過 API 讀寫。

目前傾向：**Grist Community（`gristlabs/grist-oss`），備選 NocoDB**。五個工具裡只有 Grist 能把 `未繳季租` 這條差集公式原樣寫出來。下一步是在 Mac 上做半天 PoC（見文末）。

現況的欄位、relation 和管理員視圖見 [databases.md](databases.md)，公式原文見 `schemas/*.json`。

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

「處置」看的是搬到 Grist。欄位 id 在 Grist 只能用 ASCII，中文名稱只能當顯示用的 label（grist-core `sandbox/grist/identifiers.py`），下表的英文 id 是示意，遷移時要定一份對照表。

| 位置 | Notion 原文 | bot 依賴 | 處置 | Grist 寫法 |
|---|---|---|---|---|
| 季租 `場租總金額` | `prop("場地數")*prop("租借次數 (2hrs)")*prop("每場/小時 定價")*2` | R（`news` 的 `{TOTAL_PRICE}`） | 照搬 | `$courts * $rent_count * $price_per_hour * 2` |
| 季租 `報名人數` | `prop("報名人").length()` | 無 | 改寫 | `len($members)`。管理員的「收費」視圖在看，不能刪 |
| 季租 `每人平均場租` | `每人平均場租（特殊狀況）` 空的就用 `場租總金額 / 報名人數` | 無（2026-10-01 起改讀 `每人實際收費`） | 待決定，預設刪 | 連同 `每人平均場租（特殊狀況）` 一起刪 |
| 人員 `未繳季租` | `filter(map(prop("報名季度"), if(includes(prop("已繳季租"), current), "", current)), current)` | 間接（餵 `結清`） | 改寫 | `paid = $payments.season_paid` 再 `[s for s in $seasons if s not in paid]`（未實測） |
| 人員 `結清` | `if(length(prop("未繳季租")) == 0, true, false)` | R F（`owe`） | 改寫 | `not $unpaid_seasons` |
| 人員 `已繳季租`（rollup） | `付款` → `子項｜季租繳費`，show_original | 間接 | 改寫 | Grist 沒有 rollup 欄，寫成公式 `$payments.season_paid` |
| 收支 `付款 - 人 / 明細` | `if(prop("付款｜人"), prop("付款｜人"), prop("付款｜明細"))` | 無 | 改寫或刪 | `$payer.name or $payer_note`，純顯示 |
| 收支 `金額` | `prop("收入")-prop("支出")` | 無 | 照搬 | `$income - $expense` |

## 3. 開源後台比較

前提：6 張表約 700 列，Raspberry Pi（arm64）＋ Docker，管理員在手機和電腦手動改資料，bot 走 REST API。

| | Grist | NocoDB | Baserow | Teable | Directus |
|---|---|---|---|---|---|
| 授權 | Apache-2.0（core） | Sustainable Use License（非 OSI） | MIT（core）＋付費版 | AGPL-3.0 ＋品牌條款 | MSCL（非開源），有免費 grant |
| 必要服務 | 無（SQLite） | 可單容器；陣列函式要 Postgres | all-in-one 內含 Postgres、Redis | Postgres ＋ Redis | SQLite 或 Postgres |
| 閒置 RAM¹ | 約 246 MB | 約 560 MB（arm64）～1.9 GB | 約 1.45 GB | 約 1.6 GB | 約 240 MB |
| 差集公式（`未繳季租`） | 可以（Python） | 做不到 | 或許（未驗證） | 做不到 | 沒有公式欄，要寫 SQL view |
| API 依 relation 篩選 | 多選 relation 要用 `/sql` | 從反向 link 端查（未驗證） | `link_row_has` | has any of | `_some` |
| 手機 | 網頁，偏弱 | iOS App 支援自架，Android 還沒有 | 網頁，官方說不是優先 | iOS／Android App（能否連自架未驗證） | 網頁（未驗證） |
| cell 內富文本 | 標題、清單；**不渲染表格和分隔線** | 標題、清單、分隔線、表格 | 沒有表格（推論） | 未驗證 | 未驗證 |

¹ x86 首次開機、沒有資料的量測（https://selfhostatlas.com/blog/low-code-builders-and-vector-databases-idle-ram 、https://selfhostatlas.com/self-host/directus ）。NocoDB 的 aarch64 量測：https://forja.run/guides/self-hosted-apps-memory 。兩邊差很多，以 Pi 實測為準。

差集公式的依據：
- NocoDB 的陣列函式只有 sort／unique／compact／slice／join／flatten／count，且限 PostgreSQL：https://nocodb.com/docs/product/tables/fields/field-types/formula/array-functions
- Teable 的陣列函式只有 ARRAY_JOIN／UNIQUE／FLATTEN／COMPACT 和 COUNT 系列：https://help.teable.ai/en/basic/field/formula/cheat-sheet.md
- Baserow 有 `filter()`、`contains()`、`join()`，但用子字串比對做差集有誤判風險，沒測過。
- Directus 官方建議改用 DB view、generated column 或 Flows：https://directus.com/airtable

做不到差集的工具，共通解法是加一張「報名」中介表（人 × 季），付款改連到報名列，「未繳」變成單純的篩選。代價是資料模型和管理員記帳流程都要改。

### 為什麼傾向 Grist

決定性的是 `未繳季租`。它是給人看的「誰哪一季沒繳」，bot 的 `owe` 也靠它衍生的 `結清`。Grist 用 Python 公式一行寫得出來，資料模型不用動；NocoDB、Teable 要加中介表；Directus 全部要寫成 SQL。這是根據官方函式清單的推論，沒有實裝驗證。

### Grist 的弱點和退路

| 弱點 | 在 dobby 的影響 | 退路 |
|---|---|---|
| API 的 `?filter` 篩不了 Reference List（bot 現在用「relation contains」反查整季成員、請假人） | 全部資料不到 700 筆，最大的收支明細 bot 不讀 | 整表抓回來在記憶體篩，或用 `/sql`。`reverse-relation-query.ts`、`paginated-relation.ts`（Notion 的 25 筆 relation 截斷）都能刪 |
| Markdown cell 不渲染表格和分隔線（`MarkdownCellRenderer.ts` 設 `gfm: false`） | 只影響管理員在 UI 看到的樣子，bot 讀到完整原文。3 個表格在 `PAYMENT_V2` 和 `NEW_SEASON` | `PAYMENT_V2` 拆成獨立的「付款方式」表（名稱／帳號／備註），`payment-methods.ts` 的表格解析就不用了。`NEW_SEASON` 保留 Markdown 原文 |
| gVisor 沙箱可能在 Raspberry Pi OS（39-bit VA kernel）上起不來 | 二手來源，沒驗證 | 改用 pyodide 沙箱（1.7.9 以上），或 `unsandboxed`。只有受信任的管理員會寫公式，風險可以接受 |
| 手機上編輯偏弱 | 管理員偶爾手動改 `請假人`、`零打`、`is_admin` | 做一個 Card widget 給手機用；不能接受就改走 NocoDB |
| 2026-08 起新安裝的 OIDC／SAML 要付費版 | dobby 不需要 SSO | 反向代理認證或帳號密碼登入 |

## 4. 不管選哪個都要處理的事

- **`零打` 要改模型。** 現在是 multi_select，選項已累積 94 個，靠「名稱唯一」去重（[ADR 0004](../adr/0004-guest-name-must-be-globally-unique.md)），裡面還混著幾個 `U` 開頭的 LINE userId 格式值（查不到顯示名稱時寫進去的）。新後台改成「零打報名」表（活動 × 來賓姓名，一列一人），或至少改成純文字。
- **`withMutex` 要留著。** 五個工具都不給 bot 跨列的 transaction。
- **測試要大改。** 測試檔、`src/test-utils/fixtures/`、`createTestBot` 的斷言都是照 Notion 的回應形狀寫的，這是遷移成本最大的一塊。
- **`withPurpose` 和 `/logs` 的 Notion 事件**要改名，或改成泛用的「後台呼叫」。
- **公告的 Notion 頁面內文**要轉成一個長文字 Markdown 欄，bot 改成解析 Markdown，取代現在讀 block 的邏輯。
- **`rejected-proposals.md` 的 SQLite 提案**：當初不採納的前提是 Notion 維持唯一可信來源，重新評估的條件之一就是「決定不再用 Notion 當後台」。決定要搬時要回頭更新那條。

## 5. 不推薦的基準方案：Postgres／SQLite，schema 由 bot 擁有

公式改寫成 SQL view，手動編輯接 NocoDB 或 Directus 當 UI。好處是差集用 `NOT EXISTS` 很直接，bot 有 transaction，`withMutex` 可能可以拿掉。壞處是計算結果在 UI 只能用唯讀 view 呈現，schema migration 和 UI 設定都要自己維護。只有「bot 是主要使用者、管理員很少手動改」時才划算，dobby 的管理員會手動改請假和零打，不符合。

## 6. 待決定事項

| 問題 | 預設 |
|---|---|
| 選 Grist 還是 NocoDB | Grist，先做 PoC |
| 要不要先在 Mac 上做 Grist PoC | 要（同樣是 arm64），沙箱和 RAM 留到 Pi 上驗 |
| Pi 型號、RAM、OS | 未知，repo 文件沒寫 |
| 管理員用 iOS 還是 Android、多常用手機改資料 | 未知，假設偶爾用；PoC 時拿手機實際改一列 |
| 季租 `每人平均場租`、`每人平均場租（特殊狀況）` 要不要刪 | 刪（`報名人數` 保留） |
| `收支明細` 要不要一起搬 | 一起搬，不搬 `結清` 這條鏈就斷了 |
| `零打` 改成獨立的表 | 改，會改變管理員手動加零打的方式 |

跟遷移無關、但這次清查發現的 Notion 整理事項：

| 問題 | 預設 |
|---|---|
| 首頁手打的「收款方式」改成嵌入 `PAYMENT_V2` 頁面，免得改帳號要改兩處 | 改 |
| integration 改成只分享 bot 用的 5 個 database（現在從 wiki 根節點繼承，能讀寫收支明細和整個 wiki） | 改，收緊前先確認 `owe` 讀 `結清` 仍正常（`結清` 的公式鏈經過收支明細，沒分享時會不會算錯未驗證） |

## 7. PoC（半天）

在 Mac 上起 `gristlabs/grist-oss`，用 Notion 匯出的資料建人員、季租、收支三張表，寫 `未繳季租`、`結清` 公式。接著用 `curl` 測 `/records` 篩 `結清`、用 `/sql` 查「某人參加的季」，再用手機改一列。最後到 Pi 上確認沙箱起得來，用 `docker stats` 量 RAM。任一項不過就改評估 NocoDB。
