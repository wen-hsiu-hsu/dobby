# 換掉 Notion：自管 Postgres＋Filament，bot 一起搬到 Hetzner

後續變更：`admin-spike/` 已刪除，正式版在 `admin/`；spike 的 README 和截圖見 [刪除前的版本](https://github.com/wen-hsiu-hsu/dobby/tree/d2cccd0/admin-spike)。

把 dobby 的資料從 Notion 搬到自己管的 Postgres，管理員用 Filament 後台改資料，bot、後台、資料庫都放在使用者既有的 Hetzner 主機。選型和放置位置的比較見 [`../archive/notion/migration-evaluation.md`](../archive/notion/migration-evaluation.md)，spike 數字見 [`../../admin-spike/README.md`](../../admin-spike/README.md)。方向由使用者 2026-12-30 逐題拍板，2026-12-31 spike 通過，含使用者用真手機新增、修改。以下是決定了什麼、為什麼。

## 決定

- **Postgres，schema 由 Laravel migration 管**，bot（TypeScript）只用 SQL 讀寫、不改 schema。Filament 本來就靠 migration 和 model 運作，schema 放在 Laravel 那邊才不會兩邊各管一份。
- **後台用 Filament**，不裝月曆外掛，用內建的活動清單和新增表單。新增活動預填「打球」、星期六 20:00–22:00、2 面、下一個沒有活動的星期六。使用者只要求新增日期和時間要方便，不需要月曆；外掛越少，升級越不容易壞。
- **用 `SELECT … FOR UPDATE` 鎖活動列取代 `withMutex`**。Mac spike 上，30 人同時報名一面場（上限 7），不加鎖 20 輪都超賣到 30，鎖活動列 20 輪都是 7。鎖改由資料庫負責，bot 重啟或將來多一個程序也不會失效。同名連點靠唯一鍵加 `ON CONFLICT DO NOTHING` 擋。
- **放 Hetzner，bot 一起搬，dobby 用自己的 Postgres 容器**，不共用 n8n 的。Pi（1.8 GiB）已經用了 538 MiB swap，放不下。Hetzner 實測 Filament＋Postgres 閒置 106 MiB、壓測峰值 125 MiB，主機 available 約 1.9 GiB。bot 留在 Pi、資料庫放德國，每次查詢都要跨海，是最慢的組合。共用 n8n 的 Postgres，兩邊升級和備份會綁在一起。
- **長期分支 `migration/hetzner` 開發，切換前不進 `main`**，因為合併 `main` 會自動部署到 Pi。

## 已知取捨

- **每次打 LINE API 多約 0.25 秒**：重用連線時台灣約 0.08 秒、Hetzner 約 0.33 秒。TCP 兩邊都只要十幾 ms，差在 CDN 節點轉回亞洲那段。webhook 進來那段沒量，推論也多約 0.25 秒。查資料從打 Notion API 變成本機查詢，指令整體應該不會變慢（推論）；只有不查資料的回覆（例如關鍵字自動回覆）會慢約半秒。
- **多學一套 PHP／Laravel**：後台只做資料的增刪改，業務邏輯留在 bot。Filament 不好用時可以換掉，資料庫和 bot 都不用動。
- **`bigint` id 從 node-postgres 拿到的是字串**，正式版要統一處理。
- **spike 時 compose 的埠原本綁 `0.0.0.0`**，Docker 會繞過 ufw，放到 Hetzner 上等於把資料庫和預設帳密的後台開在公網。spike 改成預設綁 `127.0.0.1`，正式版也只讓 Caddy 對外。
