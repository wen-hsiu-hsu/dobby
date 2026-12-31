# Notion → Postgres 匯入與對帳

把正式 Notion 的資料匯進本機 Postgres，再證明兩邊一樣。切換當天之前可以一直重跑，匯入時間就是切換的停機時間。C1 切換完成後，這個目錄和 `src/__tests__/migrate-from-notion/` 一起刪掉。

- **每次讀 Notion 前先問使用者。** 三個指令都會讀正式 Notion（只讀，不寫）。
- **輸出有真名。** 報告和 guest-map 放在 repo 外面，不要 commit、不要貼進 PR。

## 執行

需要 `.env` 裡的 `NOTION_API_KEY` 和五個 `NOTION_DB_*`。不在目前目錄時用 `DOTENV_CONFIG_PATH=<路徑>` 指定。收支明細沒有環境變數，腳本從人員清單的 `付款` relation 找到它。

先起資料庫、建表（第一次的完整步驟見 [docs/development.md](../../docs/development.md#資料庫與後台notion-遷移中)）：

```bash
docker compose -f docker-compose.dev.yml -p dobby-dev up -d --wait db
docker compose -f docker-compose.dev.yml -p dobby-dev run --rm admin php artisan migrate
```

1. 看報告（不需要資料庫）：

   ```bash
   npx tsx scripts/migrate-from-notion/import.ts --dry-run --guest-map ~/dobby-migration/guest-map.json
   ```

2. 匯入（清空後重灌）：

   ```bash
   DATABASE_URL=postgres://dobby:dobby@127.0.0.1:5432/dobby npx tsx scripts/migrate-from-notion/import.ts --guest-map ~/dobby-migration/guest-map.json
   ```

3. 對帳，全部相同回 0：

   ```bash
   DATABASE_URL=postgres://dobby:dobby@127.0.0.1:5432/dobby npx tsx scripts/migrate-from-notion/reconcile.ts --guest-map ~/dobby-migration/guest-map.json
   ```

第一次還沒有 guest-map 時拿掉 `--guest-map`。匯入完馬上對帳；中間有人改了 Notion（含報名、請假）會顯示差異，重跑匯入即可。

`DATABASE_URL` 只接受 `localhost`、`127.0.0.1`、`::1`、`db`。SSH tunnel 轉到別台的 `localhost` 擋不住，匯入前自己確認那個埠接的是哪個資料庫。匯入只清搬移的那幾張表，後台登入帳號（`users`）不動。

## guest-map

零打字串照 `X`、`X (N)`、`X的朋友`、`X的朋友 (N)`、LINE userId 自動對到人；2026-09 以前手寫的 `X朋友`、`X朋友+N`、`X+N` 也認。`X` 對不到名冊名時，再用名冊成員 LINE 帳號的暱稱對（Notion 存的是最新暱稱，寫下字串後改過暱稱的就對不到，要寫進 guest-map；value 用 LINE userId 最穩）。匯入後零打存的是成員 id，之後改名不影響。對不到的由使用者逐筆決定，寫成 JSON：

```json
{ "舊暱稱": "成員姓名", "某人的朋友 (2)": "LINE userId", "路人": null }
```

- key 可以是整個零打字串，也可以只寫名字（同時套到帶「的朋友」和序號的寫法）。
- value 是成員姓名（沒連名冊的帳號用 LINE 暱稱）或 LINE userId。`null` 表示確認不匯入。
- 沒列到又對不到人的字串不匯入，dry-run 和對帳都會列出來。

## 匯入時怎麼處理

| 情況 | 處理 |
|---|---|
| USERS 有 `Registered name` | 併進那個人員列 |
| 兩個帳號連到同一人 | 管理員、發言多的那個併進去，另一個自成一列（`name` 留空） |
| 同一個 `user_id` 有多筆 USERS | 合併成一列 |
| 季租 `場地數`、`零打費用`、`租借次數`、`定價` 空白 | 照 bot 的預設 2、170、0、450 |
| 季租 `租借次數` 有小數（半次） | 照搬，欄位存到小數一位 |
| 行事曆 `時間` 只有日期 | 20:00–22:00 |
| 行事曆 `名稱` 不是那天的日期 | 接到 `note` 前面；預設名稱「🏸打球日」「⚠️ 季打暫停一日」不接 |
| 類型「繳費」「報名」 | 不是活動。同一天有活動就併進它的 `note`，沒有就不匯入；有人在上面報名或請假的話當「打球」匯入 |
| 收支明細整列空白 | 不匯入 |
| 收支明細的 `收入`、`支出` | 併成一個金額（收入 − 支出）：正的是收入，負的是支出。兩欄都有值的照差額匯入 |
| `PAYMENT_V2` 表格外的文字 | 存成 `announcements` 的 `PAYMENT_V2` |

以上每一筆都列在報告裡。下面這些是**阻擋問題**，正式匯入不寫入任何東西，要先在 Notion 改：

- 人員清單、季租時段、公告頁同名
- 同一天有兩筆打球（含打球暫停）的行事曆頁
- 場地數超過 3、不認得的行事曆類型
- 收支明細缺時間或項目、金額不是整數、「季租繳費」「場地費」以外的項目填了 `子項｜季租繳費`（場地費連季度記的是付給哪一季的場租）
- `PAYMENT_V2` 沒有開標題列且含「名稱」欄的表格
- guest-map 指到不存在的成員

Notion 欄位改名或改型別時腳本直接報錯。

## 對帳檢查什麼

1. 各表筆數，`members` = 名冊數＋沒連名冊的帳號數。
2. `結清` = false 的人名（Notion 公式 vs SQL）。
3. 每個活動的請假人、每季的報名人，含順序。
4. 每個活動的零打顯示名：SQL 照 bot 的規則組字串，跟 Notion 原字串比。
5. 每張表的每個欄位。`message_count` 例外：bot 一直在累加，Notion 比 Postgres 大只提醒。

零打顯示名有三種差異不算失敗：guest-map 指定的、用 LINE userId 對到的、用 LINE 暱稱對到的。過去的活動可能因為季租身分後來變了而多或少「的朋友」，使用者看過清單後可以加 `--allow-past-display-diff` 放行；今天以後的活動不放行。

欠費名單對不上時，先在 Notion 打開那個人看公式結果。Notion API 對超過 25 筆關聯的公式可能算不完整（未驗證）。

## 公告的 Markdown 格式

`announcements.body_markdown` 一行對應 bot 回覆的一行，換行照字面，不照 Markdown 的段落合併規則。P3 要照下面解析，輸出才會和現在讀 Notion 區塊一樣。

| 寫法 | bot 的輸出 |
|---|---|
| `# `、`## `、`### `（行首，沒有縮排） | 段落小標；純文字版只留字。只有 `#` 是沒有字的段落邊界 |
| `---`（行首） | 段落邊界；純文字版是 `—` |
| `- 文字` | `• 文字` |
| `- [ ] 文字`、`- [x] 文字` | `☐ 文字`、`☑ 文字` |
| `1. `、`a. `、`i. ` | 照字面 |
| `<br>`（標題行內） | 換行 |
| 行首的 `\` | 拿掉一個，後面照字面 |
| GFM 表格 | 純文字版不輸出 |

表格的標題列全空表示原本沒有標題列。儲存格裡的 `<br>` 是換行，直線和反斜線前面多一個反斜線。兩個表格之間的空行不算內容。

巢狀區塊每層縮排兩個空格。緊接在標題行下面的縮排行是可展開標題的內容，切段時去掉一層縮排。空行照留，整篇開頭和結尾的空行去掉。

## 測試

`npm run test:brief -- src/__tests__/migrate-from-notion`。匯入到對帳的端到端測試需要 `TEST_DATABASE_URL` 指到本機 Postgres（帳號要能建資料庫），沒設就略過；CI 有設。
