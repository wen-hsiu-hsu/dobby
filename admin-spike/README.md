# Spike：Postgres＋Filament（2026-12-30，Mac arm64）

驗證 `docs/notion/migration-evaluation.md` 第 7 節。用的是假資料，沒有從 Notion 匯出任何東西。這裡的程式是用完就丟的，正式版照 Feature 流程重寫。

## 怎麼跑

```sh
docker compose build && docker compose up -d db
docker compose run --rm --no-deps admin composer install   # first time only, app/vendor is gitignored
cp app/.env.example app/.env  # set DB_CONNECTION=pgsql, DB_HOST=db, DB_DATABASE/USERNAME/PASSWORD=dobby, then: php artisan key:generate
docker compose run --rm admin php artisan migrate:fresh --seed
docker compose up -d admin    # http://localhost:8088/admin  admin@example.com / password
npx tsx admin-spike/bot-tx-spike.ts   # from repo root
```

## 結果

| 項目 | 結果 |
|---|---|
| 兩張表（Laravel migration） | `activities`（type 用 CHECK 限定打球／暫停、date 唯一、courts 1–3）、`registrations`（活動 × 姓名，唯一） |
| 清單 | 截圖 01（手機）、04（桌面）。手機寬度只露出日期／時段／類型，其他欄要橫向捲動 |
| 預填表單 | 截圖 02：打球、2027-01-09（跳過已有活動的 01-02）、20:00–22:00、2 面 |
| 新增、修改 | 用手機 viewport 送出新增，再改成 3 面，DB 都確認寫入（截圖 03） |
| 記憶體（docker stats） | 閒置 Postgres 37 MiB＋FrankenPHP 82 MiB = 119 MiB；600 次請求、10 個並行時峰值 51＋117 = 168 MiB；壓完 154 MiB |
| TS 讀後台建的列 | 讀得到；`bigint` id 會回傳字串 `'8'`，正式版要處理 |
| 不加鎖（naive） | 30 人同時報名 1 面場（上限 7），20 輪都超賣到 30 |
| `SELECT … FOR UPDATE` 鎖活動列 | 20 輪最終人數都是 7；30 人整輪 789 ms（全部排隊） |
| 同名連點 5 次 | 唯一鍵＋`ON CONFLICT DO NOTHING`：1 ok、4 dup |
| 單次報名 transaction | 約 9.5 ms（本機） |
| bot 寫入後台看得到 | 截圖 05：2027-01-09 顯示 1 / 21 |

## 沒做的
- 請管理員用真的手機實際操作（這裡只用 Chrome 模擬手機 viewport）。
- Hetzner 實機的記憶體，以及 Hetzner 到 `api.line.me` 的延遲。
