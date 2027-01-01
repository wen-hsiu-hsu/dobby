# 開發設定

## 前置需求

- Node.js 22 LTS
- npm
- Docker（部署用）

## 本地開發

```bash
# 安裝依賴
npm install

# 複製並填寫環境變數
cp .env.example .env

# 開發模式（檔案變動自動重啟）
npm run dev
```

服務在 `http://localhost:3000` 啟動。

**開發和測試直接用正式的 Notion 資料**：本機 `.env` 的 `NOTION_*` 跟正式環境指向同一組資料庫，不另外建開發用的 DB（這是既定決定）。所以本機測報名、請假時寫進去的都是真的資料，測完要自己改回來。

**本機 `.env` 一律用測試 LINE channel 和測試群組 ID，不要放正式 channel 的值**，有兩個原因：

- 本機啟動時一樣會開排程（`src/index.ts` 的 `startWeeklyPush()`／`startDisplayNameUpdate()` 不看 `NODE_ENV`）。如果本機剛好在週日 09:00 開著，`DOBBY_GROUP_IDS` 又是正式群組，正式群組會收到第二份週報，也會多用掉正式 channel 的 push 額度。
- 一個 channel 只能設一個 Webhook URL，拿正式 channel 接 ngrok 會把正式 bot 的流量整個搶走。

報名、請假和成員記錄（[`members`](members.md)）都寫在本機的 Postgres，不會動到正式資料。

## 用 Docker + ngrok 本地開發（固定網址接真實 LINE）

要用 docker 跑本地服務、並讓 LINE webhook 能打進來測試，用 `docker-compose.dev.yml`（純本地開發用，跟 production 的 `docker-compose.yml` 分開）：

```bash
# 1. 複製並填寫環境變數（若還沒做過）
cp .env.example .env

# 2. 複製並填寫 ngrok 設定
cp .env.ngrok.example .env.ngrok
# NGROK_AUTHTOKEN: https://dashboard.ngrok.com/get-started/your-authtoken
# NGROK_DOMAIN: 到 https://dashboard.ngrok.com/domains 申請一個免費 static domain
#   （每個帳號可以申請一個永久固定的網域，不會因為重啟而換掉）

# 3. 啟動（app 用 volume mount + tsx watch，改檔案會自動重啟；ngrok 建好固定網址的 tunnel）
npm run dev:docker
```

啟動後：
- app 本身在 `http://localhost:3000`
- ngrok 面板在 `http://localhost:4040`（可以看到每次 webhook 的原始 request/response，比對簽章驗證失敗時很好用）
- 把 `https://<NGROK_DOMAIN>/webhook` 填到 LINE Developers Console 的 Webhook URL 欄位，設定一次之後網址不會變，不用每次重啟都重新貼

Flex 卡片的圖片在本機開發時一樣讀正式的 GitHub Pages（`src/config/flex-assets.ts`，不分環境）。新增或換掉 `assets/flex/` 的圖片後，要等它 push 到 `main`、Pages 發布完成，ngrok 測試時才看得到；在那之前卡片會顯示成破圖，不是程式錯誤（見 [ADR 0010](adr/0010-registration-status-flex-card.md)）。

寫 Flex 卡片有兩個陷阱，LINE Flex Message Simulator 和單元測試都抓不到，只有真機看得出來，而且電腦版、手機版的症狀不一樣：

- **用 span 的 text 也要帶 `text` 屬性**，內容跟 span 拼起來一樣（例如 `season-card.ts` 的 `statTileBox()`）。電腦版 LINE 不顯示 span，只讀 `text`，沒帶就整行空白。
- **`flex: 0`（依內容收縮）的水平 box 裡，text 也要設 `flex: 0`**。text 在水平 box 裡預設 `flex: 1`，手機版會把它的寬度算成 0，只剩旁邊的圖示（例如 `payment-card.ts` 的 `copyButton()`）。電腦版照常顯示，所以只看電腦版會漏掉。

狀態卡的「本週出席」列兩個都踩過（`flex-status-card.ts`），之後新增卡片時對照一下。

`docker-compose.dev.yml` 的 `app` service 只把 `npm ci` 的結果 bake 進 image（`Dockerfile` 的 `dev` stage），原始碼是 bind mount 進去的，所以改 TypeScript 檔案會即時重啟，不用重建 image；只有改 `package.json` 才需要 `npm run dev:docker` 重新 `--build`。

`docker-compose.dev.yml` 跟正式的 `docker-compose.yml` 各自用 `name:` 指定了不同的 compose project 名稱（`dobby-dev` / `dobby`）。兩者預設都會用資料夾名稱當 project 名稱，沒特別指定的話會撞名——`up` 其中一個會把另一個正在跑的 container 悄悄換掉，`down -v` 打錯檔案也會把對方的 volume 一起清掉。改指令時不要拿掉這個 `name:`。

`app` 在 dev 模式（`NODE_ENV=development`）只會把 log 印到 console，不會寫進 `logs/` 資料夾（見 `src/utils/logger.ts` 的 `isDev` 分支），所以 `/logs` 頁面在這個 flow 下看不到即時新進的 log，只能看到已經存在 `logs/` 資料夾裡的歷史檔案。

## 資料庫與後台（Notion 遷移中）

`migration/hetzner` 分支把資料搬到 Postgres，後台是 `admin/` 的 Laravel＋Filament（[ADR 0026](adr/0026-postgres-filament-on-hetzner.md)）。schema 由 `admin/database/migrations/` 管，bot 不改 schema；`db/schema.sql` 是它的 dump，給不裝 PHP 的地方建表用。本機不用裝 PHP 或 psql，全部在 docker 裡跑。bot 讀寫的資料都在這個資料庫（[architecture.md](architecture.md#postgres-資料層)），不讀寫 Notion。把 Notion 的資料匯進來並對帳，見 [`scripts/migrate-from-notion/README.md`](../scripts/migrate-from-notion/README.md)。

第一次（在 repo 根目錄）：

```bash
# compose 啟動任何服務前都要求 .env 和 .env.ngrok 存在；只起 db／admin 時，複製範本就夠
cp -n .env.example .env; cp -n .env.ngrok.example .env.ngrok
cp -n admin/.env.example admin/.env

dc() { docker compose -f docker-compose.dev.yml -p dobby-dev "$@"; }
dc build admin
dc run --rm --no-deps admin composer install        # Mac 上要幾分鐘
dc run --rm --no-deps admin php artisan key:generate
dc run --rm admin php artisan migrate
dc run --rm admin php artisan make:filament-user    # 後台登入帳號，跟 members 無關
dc up -d db admin
```

`dc up -d app`（`npm run dev:docker` 也是）會一起起 `db`，app 在容器裡用 compose 設好的 `DATABASE_URL`。不用 Docker 跑 `npm run dev` 時，`.env` 的 `DATABASE_URL` 要指到這台（`postgres://dobby:dobby@localhost:5432/dobby`）。資料庫要先建表、匯入資料，公告和付款指令才有內容。

後台在 `http://localhost:8088/admin`，之後只要 `dc up -d db admin`。查資料用 `dc exec db psql -U dobby -d dobby`。

- **多份工作目錄同時跑**：每份換一個 `-p <名稱>`（容器和資料 volume 就分開），並用 `export DB_PORT=5442 ADMIN_PORT=8098` 換主機埠（預設 5432、8088）。
- **手機連本機後台**：`ADMIN_BIND=0.0.0.0` 再 `dc up -d admin`，同一個區網的手機開 `http://<電腦 IP>:8088/admin`。`db` 一律只綁 `127.0.0.1`。
- **改 schema**：新增一支 migration（不改舊的），`dc run --rm admin php artisan migrate`，再 `COMPOSE_PROJECT_NAME=dobby-dev bash scripts/check-schema-dump.sh --write` 重產 `db/schema.sql`。CI 的 `schema` job 會比對，不一樣就紅燈。
- **後台測試**：跑在同一個 `db` 的另一個資料庫 `dobby_test`，每次都會清掉它。第一次先 `dc exec db createdb -U dobby dobby_test`，之後 `dc run --rm admin php artisan test`。CI 的 `admin-test` job 跑同一套。測試會讀 `db/fixtures/`（compose 掛在容器的 `/db`），其中 `owe-cases.sql` 是後台未繳名單和 bot 欠費查詢共用的案例。

### 後台的操作行為

- **活動**：清單分「今天以後」（由近到遠）和「過去」。新增表單預填打球、下一個沒有活動的星期六、20:00–22:00、2 面，季度依日期帶出。改日期換到別季時，只要有請假的人不是那一季的季租成員就擋下，要先銷假。
- **批次新增一季活動**：活動清單的「批次新增」選一季季租（名稱要是 `2027-Q2` 這種格式，預選最新一個還沒結束、也還沒有活動的季度），建這一季每個星期六 20:00–22:00 的打球，場地數留空跟季租設定；勾到的星期六建成打球暫停。視窗會比對「打球 N 週／季租設定 M 次」，對不上只提醒。已經有活動的日期不動，建完顯示新增與略過幾場。
- **零打**：在活動頁選代報的成員，一次一位。顯示名跟 bot 同一套（[registration.md](registration.md#guest-命名規則)），季度依活動日判斷。同一人有多位時，不管按哪一列刪除，刪掉的都是編號最大的那位。
- **請假**：只能選活動日那一季、還沒請假的季租成員。
- **打球暫停**：不能新增零打和請假（跟 bot 一樣，管理員也不行）；已經有的可以刪。
- **成員合併**：在要消失的那位的頁面按「合併到另一位成員」（把新的 LINE 帳號連到名冊上的人，就是在新帳號那頁操作，見 [members.md](members.md#管理員把-line-帳號連到名冊上的人)）。LINE 帳號、零打、請假、季租報名、收支搬到選的成員，原本那列刪掉。名冊名以選的成員為準（他沒有才沿用原本的）；兩邊都有 LINE 帳號時只留要消失那位的。同一季或同一場兩邊都有的，只留一筆；零打每一位都保留，接在後面編號。任一邊是管理員，合併後就是管理員；只有一邊是時，確認框會提醒。成員編輯頁保存前會比對開頁時的名冊名、管理員、LINE 帳號，期間被合併或別處改過就擋下，要重新整理再改，免得用舊值蓋掉。
- **名冊名**：沒有 LINE 名稱的成員不能清空。
- 後台沒有「新增成員」：成員由 bot 在第一次發言或加入群組時建立（[members.md](members.md)），名冊上原有的人由匯入腳本灌入。
- **季租**：清單對應 Notion 的「收費」視圖（報名人數、場地數、場租總金額 = 場地數 × 租借次數 × 定價 × 2）。季度名稱必須是 `2027-Q1` 這種格式（20xx 年），bot 和活動靠它用日期找季度，所以已經有報名、收支或這一季活動的季度不能改名；匯入的舊名稱不是這個格式的（例如 `2023-Q4-2`）也不能改，但其他欄位照常能存。「報名成員」可以一次加好幾位，依加入順序排；這一季還有今天以後的請假時不能移除，要先銷假。季租沒有刪除。
- **收支**：清單新的在前，可搜尋付款人、付款明細、備註，可依項目篩選。一筆只有一個 `金額`：收入是正數，支出是負數，留空存 0。`付款 - 人 / 明細` 有付款人顯示付款人，沒有才顯示付款明細。只有季租繳費和場地費能選季度，改成別的項目會清掉。季租繳費一定要有付款人、季度和至少 1 元的金額（匯入時本來就缺付款人或季度的舊資料除外，但補齊後金額一樣要至少 1 元），選了付款人會列出他還沒繳的季度。新增季租繳費時選好或改了季度，金額會換成那一季的「每人實際收費」（不是平均場租）；那一季沒設就不動，換過之後仍可改。編輯舊紀錄時不帶，換季度也保留原本記的金額（實收常跟定價不同）。
- **未繳名單**：有任何一季報名了、卻沒有同一人同一季的季租繳費，就列出來並寫出是哪幾季。金額不比對。跟 bot `owe` 要是同一個條件。
- **公告**：內文是 Markdown 編輯器，語法只認 [announcements.md](announcements.md#內文格式) 列的那些。只能新增 bot 認得、還沒有的篇目；不能刪除；除了「付款補充說明」之外不能清空。標題超過三個 `#` 擋下不存（bot 不認，會照字面送出）。
- **付款方式**：清單左上的排序按鈕打開後拖拉調整，bot 照這個順序列。
- 季租、收支、公告、付款方式和成員的編輯頁，保存前會比對開頁後有沒有被別處改過，改過就擋下，要重新整理再改。

## 環境變數

所有變數在 `src/config/env.ts` 用 Zod schema 驗證，缺少任何必要變數會在啟動時 `process.exit(1)`。

| 變數 | 必要 | 說明 |
|------|------|------|
| `LINE_CHANNEL_SECRET` | ✅ | LINE channel secret |
| `LINE_CHANNEL_ACCESS_TOKEN` | ✅ | LINE channel access token |
| `NOTION_API_KEY` | ✅ | Notion Integration token |
| `NOTION_DB_CALENDAR` | ✅ | 行事曆資料庫 ID |
| `NOTION_DB_PEOPLE` | ✅ | 人員清單資料庫 ID |
| `NOTION_DB_SEASON` | ✅ | 季租承租紀錄資料庫 ID |
| `DATABASE_URL` | ✅ | bot 用的 Postgres 連線字串 |
| `LOGS_ACCESS_TOKEN` | ✅ | `/logs` 存取用的共享密鑰，需帶 `Authorization: Bearer <token>` 或 `?token=` query string 才能查看 |
| `PORT` | ❌ | 伺服器 port（預設 `3000`，須為正整數，非數字字串會讓服務啟動失敗） |
| `NODE_ENV` | ❌ | `development` 或 `production` |
| `DOBBY_GROUP_IDS` | ❌ | 每週打球推播訊息的目標 LINE 群組 ID，可用逗號分隔多個群組 ID，見 `docs/schedulers.md`。沒設定的話該排程會記一行 error log 並跳過，不會讓 app 啟動失敗 |
| `LOG_LEVEL` | ❌ | pino log level（`trace`/`debug`/`info`/`warn`/`error`/`fatal`，程式預設 `info`）。**正式環境（Pi）常駐 `debug`**，理由與 PII 取捨見 `docs/overview.md`「日誌」小節。改這個值要 `docker compose up -d --force-recreate`，因為 `env_file` 只在建立容器時讀取，`restart` 不會重讀。本機開發環境（`NODE_ENV` 不是 `production`）不管設什麼，實際生效的都是 `debug`。 |
| `R2_ACCOUNT_ID` | ❌ | Cloudflare R2 帳號 ID，跟下面三個變數必須「全部有值」或「全部沒值」（`src/config/env.ts` 有驗證，中間狀態會讓服務啟動失敗），見 `docs/adr/0006-log-r2-sync-is-periodic-full-directory-not-rotation-hook.md` |
| `R2_ACCESS_KEY_ID` | ❌ | R2 S3 相容 API 的 access key ID |
| `R2_SECRET_ACCESS_KEY` | ❌ | R2 S3 相容 API 的 secret access key |
| `R2_BUCKET_NAME` | ❌ | 存放 log 備份的 R2 bucket 名稱 |
| `R2_LOG_PREFIX` | ❌ | R2 上 log 物件 key 的前綴（`logs/<prefix>/<檔名>`），沒設定時預設用 `NODE_ENV` |
| `R2_LOG_SYNC_INTERVAL_MINUTES` | ❌ | log 同步到 R2 的週期（分鐘），沒設定時預設 `15` |
| `AI_ENABLED` | ❌ | AI 人設總開關，只接受 `true`／`false`，預設 `false`。開啟後 `AI_GROUP_IDS` 裡的群組叫 Dobby 會由 AI 回覆（見 [ai.md](ai.md)） |
| `AI_GROUP_IDS` | ❌ | 要啟用 AI 的 LINE 群組 ID，逗號分隔 |
| `CF_ACCOUNT_ID` | ❌ | Cloudflare 帳號 ID（Workers AI 用），`AI_ENABLED=true` 時必填 |
| `CF_AI_API_TOKEN` | ❌ | Workers AI 的 API token，`AI_ENABLED=true` 時必填 |
| `AI_PRIMARY_MODEL` | ❌ | 主模型 ID，預設 `@cf/google/gemma-4-26b-a4b-it` |
| `AI_FALLBACK_MODEL` | ❌ | 主模型失敗時換用的模型 ID，預設 `@cf/qwen/qwen3.8-27b` |
| `AI_TIMEOUT_MS` | ❌ | 單次模型呼叫的逾時（毫秒），預設 `8000` |
| `AI_TOTAL_DEADLINE_MS` | ❌ | 一則事件整條 AI 路徑的時限（毫秒），含備用模型，預設 `20000` |
| `AI_STATE_PATH` | ❌ | AI [狀態檔](ai.md#狀態檔)路徑，預設 `/app/data/dobby-ai-state.json`。不用 Docker 跑 `npm run dev` 又開 AI 時設成 `data/dobby-ai-state.json`（`/app` 在本機不存在） |

Notion 資料庫 ID 可從 Notion 頁面 URL 取得（32 字元的 UUID）。

填好 `CF_ACCOUNT_ID`、`CF_AI_API_TOKEN` 後可以用 `npx tsx scripts/ai-smoke.ts` 實打一次 Workers AI 確認設定（只呼叫 Cloudflare，用法見檔頭註解）。

## 測試

```bash
# 執行所有測試
npm test

# 執行測試並產生覆蓋率報告
npm run test:coverage

# 監看模式（開發時使用）
npm test -- --watch

# 精簡輸出（給 AI agent 用：固定 --dir src，通過只印摘要，失敗只印失敗報告）
npm run test:brief
```

Claude Code 的專案 hook（`.claude/settings.json`）：編輯 `.ts` 後跑 `scripts/check-conventions.sh`（CLAUDE.md「專案慣例」裡能用 grep 判斷的幾條）；`git commit` 前依序跑慣例檢查、`tsc --noEmit`、`test:brief`，任一失敗就擋下。只改文件的 commit 不跑。

測試框架：Vitest + supertest

用到資料庫的測試需要一台 Postgres：有 Docker 就會自動起（`dobby-test-db`），或用 `TEST_DATABASE_URL` 指到現成的。寫法見 [`src/test-utils/README.md`](../src/test-utils/README.md#資料庫)。

### 測試結構

```
src/
├── __tests__/                    ← 整合測試 / E2E 測試
│   ├── webhook.test.ts
│   ├── webhook-signature.test.ts
│   ├── command-integration.test.ts
│   ├── registration-flow.test.ts
│   ├── log-dir.test.ts
│   └── logs-auth.test.ts
├── commands/__tests__/           ← 指令單元測試
├── services/__tests__/           ← 服務單元測試
└── utils/__tests__/              ← 工具函式測試
```

## 建置與部署

```bash
# 編譯 TypeScript
npm run build
# 輸出到 dist/index.cjs

# 啟動編譯後版本
npm start
```

### Docker

```bash
# 本地建置測試
docker build -t dobby .
docker run -p 3000:3000 --env-file .env dobby
```

使用 multi-stage build：
1. **builder**：安裝所有依賴、編譯 TypeScript
2. **runtime**：複製 `dist/`、自己獨立 `npm ci --omit=dev` 安裝 production 依賴

`runtime` 特意不用 `COPY --from=builder` 複製 builder 的 `node_modules`，而是自己獨立跑 `npm ci --omit=dev`——這樣 BuildKit 才能把 `runtime` 的安裝跟 `builder` 的編譯平行執行，而不是序列等 builder 全部跑完。實測過在 Pi 上改成「builder prune 完再讓 runtime 複製」反而更慢：一來失去了平行執行的空間，二來 `COPY --from=builder` 本身在慢儲存（SD 卡/eMMC）上複製上百個小檔案也不便宜。

兩個 `npm ci` 都掛了 BuildKit 的 `--mount=type=cache,target=/root/.npm`，讓 npm cache 能跨次 build 保留，加速重複部署（例如 Pi 每次 push 都會重新 build）。這個語法需要 BuildKit（`# syntax=docker/dockerfile:1`），較舊版本的 Docker / `docker-compose` v1 如果沒開 BuildKit 會直接 build 失敗，不是靜默降級。

### 日誌

- 開發環境（`NODE_ENV=development`）：console 輸出（pino-pretty 格式）
- 生產環境：寫入 `logs/` 資料夾，每日輪替，自動保留 7 天
- 日誌查看器：`GET /logs`（讀的是 `logs/` 底下的 log 檔，所以只有正式環境有內容；開發環境不寫檔，頁面會是空的）

## 新增指令

1. 在 `src/types/commands.ts` 新增 `CommandType` 枚舉值
2. 在 `src/commands/command-parser.ts` 新增解析邏輯
3. 在 `src/commands/` 建立 handler 檔案
4. 在 `src/commands/command-router.ts` 新增路由
5. 決定這個指令要不要列進 `@Dobby command` 的指令清單卡（`src/commands/command-list-card.ts`，卡片本身跟 altText 兩處都要加），若列的話是否為管理員限定（管理員限定指令只放在 `isAdmin === true` 才加上的章節裡，一般成員完全看不到）。`command-list.test.ts` 斷言了卡片上完整的按鈕清單，加一列要同步改測試；需要新圖示的話加進 `scripts/generate-flex-icons.mjs` 產生 PNG、在 `src/config/flex-assets.ts` 的 `FLEX_ICONS` 加上檔名，而且圖示要先推上 `main`、GitHub Pages 發布完成，程式才能部署
6. 更新 `docs/commands.md`

## Notion Rate Limit

Notion API 限制約 3 req/s。設計 Notion 查詢時注意：
- 避免不必要的查詢
- 需要快速回應的路徑使用 cache
