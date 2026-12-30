# Spike：Postgres＋Filament（2026-12-30，Mac arm64；12-31 Hetzner x86_64）

驗證 `docs/notion/migration-evaluation.md` 第 7 節。用的是假資料，沒有從 Notion 匯出任何東西。這裡的程式是用完就丟的，正式版照 Feature 流程重寫。

## 怎麼跑

```sh
docker compose build && docker compose up -d db
docker compose run --rm --no-deps admin composer install   # first time only, app/vendor is gitignored
cp app/.env.example app/.env  # set DB_CONNECTION=pgsql, DB_HOST=db, DB_DATABASE/USERNAME/PASSWORD=dobby, then: php artisan key:generate
docker compose run --rm admin php artisan migrate:fresh --seed
docker compose up -d admin    # http://localhost:8088/admin  admin@example.com / password
# ports bind to 127.0.0.1; for a phone on the LAN: docker compose down && ADMIN_BIND=0.0.0.0 docker compose up -d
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

## Hetzner 實測（2026-12-31）

同一份 compose 和假資料（7 筆活動、40 筆報名）rsync 到 Hetzner（x86_64、3.7 GiB、2 核）上跑，量完已經 `compose down -v`、刪掉 image 和目錄，主機上只剩原本的 trek、n8n、Caddy、n8n 的 Postgres。

| 項目 | Hetzner | Mac 對照（同一天、同參數） |
|---|---|---|
| 閒置（起來後 60 秒） | Postgres 29＋FrankenPHP 77 = 106 MiB | 38＋108 = 146 MiB（已跑一陣子） |
| `ab -n 600 -c 10 /admin/login` 峰值 | 37＋88 = 125 MiB | 52＋115 = 167 MiB |
| 壓完 | 30＋88 = 118 MiB | 38＋115 = 153 MiB |
| 吞吐量 | 28.8 req/s，0 失敗；FrankenPHP 吃滿約 140% CPU（共 200%） | 26.6 req/s |
| 主機 available | 起 spike 前 1923 MiB，壓完 1939 MiB（被 page cache 的漲落蓋過） | — |

到 `api.line.me` 的延遲（`curl` 打 `/v2/bot/info`，不帶 token，回 401，不會送出訊息）：

| | TCP 建立 | 新連線整趟（10 次，去掉第一次 DNS 冷啟） | 重用連線整趟 |
|---|---|---|---|
| Hetzner | 18 ms | 317–807 ms，中位數約 331 ms | 330–335 ms |
| Mac（台灣，近似 Pi） | 6–12 ms | 116–201 ms，中位數約 125 ms | 76–79 ms |

- 兩邊 TCP 都只要十幾 ms，表示連到的是附近的 CDN 節點（Hetzner 連到 `23.222.82.121`）。差距出在節點之後：重用連線時 Hetzner 每次多約 255 ms，推論是節點把請求轉回亞洲的 LINE 主機。
- bot 每個指令打一次 reply，多出來的就是這約 0.25 秒。LINE 送 webhook 到德國的那一段沒量（要真的收 webhook），推論也是同一個量級。

## 沒做的
- 請管理員用真的手機實際操作（Mac 上只用 Chrome 模擬手機 viewport）。使用者自己做，Mac 上用 `ADMIN_BIND=0.0.0.0` 起後台給手機連。
