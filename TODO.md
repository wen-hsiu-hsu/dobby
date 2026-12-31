# TODO

> 時區：Asia/Taipei ｜ 季度定義：Q1=1~3月, Q2=4~6月, Q3=7~9月, Q4=10~12月
>
> 完成且有文件記錄的項目直接刪除（機制細節在 `docs/`、`docs/adr/`）。已否決的提案見 `docs/rejected-proposals.md`，效能待辦見 `docs/performance-observations.md`。

---

## 手動測試追蹤（ngrok 接真實 LINE 帳號測試）

> 測完通過就直接刪掉該項，結論寫進 commit message，值得留的觀察在對應 ADR 加一兩句，不要把整段實測紀錄貼進來。有問題時才在該項下方貼機器人實際回應（code block，保留換行），加「備註：」說明差異。
>
> **Flex 卡共通檢查**（下面每個 Flex 項目都要看，各項只列額外重點）：iOS、Android、電腦版各看一次；標題照片與徽章／按鈕圖示正常顯示；按鈕送出的指令文字正確、bot 有照該指令回覆；推播通知和 `/logs` 顯示的是 altText 純文字（不是卡片 JSON 或空白）。所用圖示 2026-10-05 已確認 `https://wen-hsiu-hsu.github.io/dobby/flex/` 全部回 200。

- [ ] 後台（`migration/hetzner`）的零打、請假名單跟 `@Dobby` 回覆一致：bot 已讀寫 Postgres，可以對照了。真手機操作已在 2026-12-31 測過
- [ ] 後台（`migration/hetzner`）的未繳名單跟 `@Dobby owe` 一致：要等 bot 改讀 Postgres（計畫的 P5）。P5 的欠費查詢要拿 `db/fixtures/owe-cases.sql` 跑，名字跟 `owe-cases.expected.json` 一樣
- [ ] 全形 `＋`/`－` 符號 —— 程式碼已支援（`normalizeFullWidth()`），實際傳一次 `@Dobby ＋1` 驗證即可，不用改 code
- [ ] 第一次正式 `display-name-update`（2026-09-28 週一 04:00）—— 到 `/logs` 排程分頁確認有跑完、更新筆數合理。USERS `groups` 殘留測試群組 ID 造成的 404 是預期的（見 `docs/overview.md`「從 n8n 遷移」）；2026-09-29 已清掉無關群組 ID，之後應少很多
- [ ] AI 群組近況與假日（[`docs/ai.md`](docs/ai.md#群組近況與假日)）部署後（需 `AI_ENABLED=true`），到 `/logs` 排程分頁確認：`AI group status refresh complete` 的名額、請假人數跟 `@Dobby next` 的卡片一致；`AI holiday refresh complete` 有出現（Pi 連得到假日 API）；群組近況連續幾張折疊成「AI 群組近況重讀 × N」。再到群組問一次「Dobby 這週還有名額嗎」看回答
- [ ] AI 群組記憶（[`docs/ai.md`](docs/ai.md#群組記憶)）部署後（需 `AI_ENABLED=true`）：私訊 Dobby `@Dobby 記住 測試記憶` → `@Dobby 記憶` 看得到 → 到群組召喚一次，回答可能帶到它 → `@Dobby 忘記 <編號>`。隔天 08:10 後到 `/logs` 排程分頁看「來自」`memory-summary` 的卡片，`AI memory summary` 的 `outcome`、`added` 合理，再用 `@Dobby 記憶` 看 AI 記了什麼，有不該記的（報名、付款、個人的事）用 `忘記` 刪掉並回報
- [ ] Pi `/logs` footer 的「R2 備份」徽章：確認 R2 同步有啟用、最近一次成功（徽章語意見 `docs/logging.md`）。本機 log 只留約 7 天，季末對帳要靠 R2（`/logs` 讀不到 R2，要下載後用 `jq` 查）
- [ ] 報名／請假 Flex 卡（[ADR 0010](docs/adr/0010-registration-status-flex-card.md)）：另加深色模式；文字疊在照片上仍清楚（深淺色漸層遮罩都看）；底部三顆按鈕 `+1 零打`／`−1 零打`／`請假`
- [ ] 指令清單 Flex 卡（[ADR 0012](docs/adr/0012-command-list-flex-card.md)）：一般成員和管理員各下一次 `@Dobby 指令`，每列、每顆按鈕都按過；一般成員看不到「管理員專用」區、查詢區第一列是「本週打球資訊」（[ADR 0019](docs/adr/0019-members-verify-timeout-via-next.md)）；「下一季公告草稿」送出的是下一季
- [ ] 欠費名單／本季報名人 Flex 卡（[ADR 0013](docs/adr/0013-name-list-flex-card.md)）：`@Dobby 欠`、`@Dobby 報名人` 名單完整、長名字換行；欠費卡「付款資訊」按鈕回付款卡；沒人欠費時顯示「全部繳清」卡
- [ ] 付款資訊 Flex 卡（[ADR 0014](docs/adr/0014-payment-flex-card.md)）：`@Dobby 付款` 和欠費卡的「付款資訊」各一次；按「複製」後剪貼簿是 `20201800934932`、無多餘字元、LINE 有已複製提示；Line Pay Money、現金沒有按鈕；有 LINE 14.0.0 以下舊版的話看按鈕行為。另下一次 `@Dobby 公告`，「付款方式」是 `PAYMENT_V2` 三種（一行一種），沒有 `{PAYMENT_V2}` 字樣
- [ ] 公告 Flex 卡（[ADR 0015](docs/adr/0015-news-flex-card.md)）：`@Dobby 公告` 和指令清單卡「最新公告」各一次
    - 標題區是當季季度（例如「2026 Q4（10~12月）」），副標題人數、次數跟季租紀錄一致
    - 第一段是「報名名單」（模板開頭的季度段已於 2026-10-01 從 Notion 刪除）；小標是公告的標題行文字，段落間有細線、沒有多出 `—`
    - 報名名單、打球日期、「其他」長句完整換行
    - 「付款資訊」回付款卡，「指令清單」回指令清單卡

- [ ] 週報推播／`@Dobby next` Flex 卡（[ADR 0011](docs/adr/0011-weekly-status-flex-card.md)）：下 `@Dobby next` 即可，輸出應跟週日 09:00 推播一樣；一般成員下也回同一張卡，不再回「僅限管理員」
    - 正常週：灰底徽章＋`calendar-check-dark.png`、標題「本週打球」、副標題「不能到請喊聲」；當週場地數與季預設不同時副標題變「不能到請喊聲・本週 N 面場」、altText 場地行有「（本週調整）」；底部按鈕跟報名卡一致
    - 暫停週（活動類型設「打球暫停」）：只有這裡跟推播不同，推播只送「下週停打」一句；`next` 是灰底＋`ban-dark.png`、標題「本週活動暫停」；剩餘名額／進度條與三段內文都不見，改成一行灰字「本週因故暫停，恢復後另行公告」；沒有按鈕

- [ ] `@Dobby season` 純文字＋Flex 卡（[ADR 0016](docs/adr/0016-season-announcement-flex-card.md)）：管理員下 `@Dobby season 2026Q4`，也從指令清單卡「下一季公告草稿」點一次
    - 第一則是純文字（`NEWS_TEMPLATE`），長按複製貼進 LINE 記事本換行正常，人數、日期是指定那一季
    - 兩張卡標題「中華科大 - 2026 Q4 (10~12月)」「2026 Q4 費用說明」。版面對照 mockup（https://claude.ai/artifact/88WHEHW8c8V8htGL3wjSSe 最上面「定案」）：第一張數據格兩兩一列、場租佔滿一列、同列等高；第二張續打／新朋友／退費是螢光綠標籤、上季結餘佔半格，底部「付款方式」跟付款卡一樣、「複製」得到 `20201800934932`。大數字前後綴（`$`、`個場`）與數字同行，長 mention 名單有換行
    - 續打費用 = 每人實際收費 − 上一季季打退費；退費、結餘是上一季的數字
    - 轉傳到群組後其他人看到的一樣；有 LINE 14.0.0 以下舊版的話看轉傳卡的「複製」（這張會轉傳全群組，碰到舊版機會較多）
    - 只打 `@Dobby season` 回「請指定季度」；暫時清空上一季 `季打退費` 再下一次，回「季租承租紀錄還沒填」並列出該欄（測完填回去）

    **部署之後**：確認正式環境跑新版後，到 Notion 刪掉「所有公告」的舊 `PAYMENT` 頁面（新版已不讀）；並刪掉 `NEWS_TEMPLATE`「季打費用」段的「(此金額為直接除以人數，並非真正的繳費金額)」（`{PRICE_PER_PERSON_FOR_SEASON}` 已改成每人實際收費）。這句要在匯入 Postgres 之前從 Notion 刪掉；匯入之後改 `announcements` 的 `NEWS_TEMPLATE`。

---

## 規劃中功能（尚未開發）

- [ ] **AI 召喚時限從各事件開始處理起算，同一個 webhook 裡排後面的召喚可能超過 replyToken 期限** —— `src/handlers/message-handler.ts:73` 的 `receivedAt = Date.now()` 傳進 `src/services/ai/responder.ts` 的 `callAi(..., target.receivedAt + env.AI_TOTAL_DEADLINE_MS)`。`src/handlers/event-router.ts:9` 逐一 await 同一個 webhook 裡的事件，所以後面的事件開始時，前面的 AI 呼叫可能已經用掉最多 20 秒（`AI_TOTAL_DEADLINE_MS` 預設 20000）。replyToken 在收到 webhook 後約 1 分鐘失效。
    - 是潛在 bug，現在很少發生：同一群的第二則召喚會被 20 秒群組冷卻（`src/services/ai/limits.ts` 的 `GROUP_COOLDOWN_MS`）擋掉，要前一次 AI 呼叫幾乎用滿 20 秒才會放行，第三則才可能超過 1 分鐘；`AI_GROUP_IDS` 只有一個群組時不會有跨群的情況。發生時的樣子：AI 回答了、neurons 也用了，但送不出去，`AI responder` 記 `outcome: reply-failed`。加 AI 群組或調大 `AI_TOTAL_DEADLINE_MS` 會讓機率變高。隨機插話（`maybeInterject`）也會在同一條路徑上呼叫 AI，讓排在後面的事件（包括指令）多等最多 20 秒；插話一天最多 2 次、失敗後停 10 分鐘，影響有限。
    - 如果要處理：時限取 `receivedAt + AI_TOTAL_DEADLINE_MS` 和「LINE 的 `event.timestamp` + 不到 60 秒的餘裕」兩者較早的。陷阱：不能直接把 `receivedAt` 換成 `event.timestamp`，那樣排後面的事件時限可能已經過了，`src/services/ai/workers-ai-client.ts:62` 的 `setTimeout` 拿到負數會立刻中止，本來送得出去的回覆也變沉默；Pi 和 LINE 的時鐘差也要算進餘裕。

- [ ] **成就系統（含賽季彩蛋）** —— 規則見 [`docs/achievements-rulebook.md`](docs/achievements-rulebook.md)。只有遊戲規則，**沒有實作設計、未排入開發**，不是急件。開工前要注意：
    - **可行性要用當下程式碼重新分析。** 2026-09-27 對照 commit `6e28250` 做過初步分析，結論沒寫進 repo，只留下規則書第 11 節的待確認事項；不要假設當時的判斷還成立。
    - **先把規則書第 11 節的待確認事項定案。** 那些是規則本身矛盾或定義不足，照目前文字寫不出唯一正確行為，不是實作細節。
    - **規則書第 9 節不是完整的資料庫清單。** 只列管理者要填的設定；成就解鎖紀錄、已結算的打球週、發話統計等系統狀態都沒列，要另外盤點。
    - **對照 `CLAUDE.md` 慣例**：`replyMessage`、Notion rate limit（約 3 req/s）、讀取 → 計算 → 寫回用活動列鎖（[ADR 0028](docs/adr/0028-row-lock-replaces-mutex.md)）。每則群組訊息都要判定成就，不能每則都打 Notion。

---

## 已知問題（尚未處理）

- [ ] **`src/services/ai/__tests__/conversation-window.test.ts:88` 的效能斷言（每則寫入平均 < 0.1 ms）在機器很忙時掛過一次**（2026-12-27）。load average 約 40 的 8 核 Mac 上跑整套掛了一次（當次平均值沒留下），之後整套 5 次、單檔 30 次都沒重現，原因是機器負載（推論）。CI 沒掛過。
    - 不是產品問題：忙碌的同一台機器上整套實測平均 16～57 µs；單獨量約 18 µs（上限 30 則時約 10 µs，每次寫入掃的量隨上限變多）。
    - 如果要處理：CI 上出現時先看斷言訊息裡的平均值。接近上限才值得把 `addToWindow`（`src/services/ai/conversation-window.ts`）的重複掃描併成一次；陷阱：不要只放寬門檻。

- [ ] **`src/routes/__tests__/logs.test.ts` 跑整套測試時偶發逾時，一次掛 2～12 個。**（2026-10-04 發現，還沒分析；commit 前 hook `.githooks/pre-commit` 和 CI `.github/workflows/ci.yml` 先用「失敗重跑一次」吸收，修好後兩處都拿掉）
    - 現象：`npx vitest run --dir src` 跑約 15 次，有 3 次這支檔案的測試超過 vitest 預設 5 秒逾時（`Error: Test timed out in 5000ms`），每次掛的不一樣，例如第 1123 行 `shows a short request-body summary…`、第 1020 行 `shows lagMs in the 起點 step note…`、第 1037 行 `renders a service-restart boundary marker…`。單獨跑這支（83 個測試）約 0.34 秒，從沒失敗。同一天另有一次 `src/__tests__/logs-auth.test.ts` 的 `GET /logs > accepts requests with the correct Bearer token` 失敗（也打 `/logs`，失敗訊息沒保留），可能是同一問題。
    - 不是產品 bug，`/logs` 頁面本身沒問題，只影響測試結果可信度。發現當時的改動（反向 relation 查詢）沒碰 `src/routes`；這支檔案最近一次改動是 commit `f75a27d`。應該是原本就有的問題，但沒在更早的 commit 上重現確認。
    - 推測一（沒驗證）：整套平行跑時負載高，每個測試都用 supertest 起新的 express app（第 92-124 行 `getLogsHtml`／`getEventDetailHtml`／`getLogsText`），偶爾超過 5 秒。
    - 推測二（沒驗證）：連鎖失敗。這支檔案沒有 `beforeEach`／`afterEach` 重設 mock，很多測試用 `vi.mocked(readRecentLogs).mockResolvedValueOnce(...)` 疊加假資料（第 100-107 行註解有疊加規則）。一個測試逾時，沒被消耗的 Once mock 會留給後面的測試，後面拿到錯的資料而失敗。
    - 如果要處理：先在更早的 commit 跑整套確認是否原本就有；再看失敗是「逾時」還是「斷言失敗」以分辨兩個推測。陷阱：不要只把 `testTimeout` 調大，推測二成立的話殘留 Once mock 仍會造成連鎖失敗。加 `beforeEach` 重設 mock 時注意檔案開頭 `vi.mock('../../utils/log-reader.js', ...)` 有一組預設假資料（第 13-87 行），很多測試依賴它，`vi.resetAllMocks()` 會清掉，要改用只清 Once 佇列的做法，或在 `beforeEach` 重設預設值。

- [ ] **用 supertest 的測試偶爾打到別的程式的伺服器**（`src/routes/__tests__/logs.test.ts:92-125` 的三個 helper、`src/routes/__tests__/logs.ai-summon.test.ts:34`、`src/__tests__/webhook.test.ts:47`）。不是產品 bug，只影響本機測試結果。
    - 2026-12-31 確認過的機制：macOS 上 `request(app)` 的 `listen(0)`（不指定位址）可能拿到別的行程只綁在 `127.0.0.1` 的埠（本機的 Claude、Notion app 都有這種監聽），打 `127.0.0.1:<port>` 的請求由對方回應。用自己開的兩個伺服器重現過，約每 16,000 次 `listen(0)` 對一個被佔的埠撞一次。
    - 症狀：一個 `expected 404 to be 200`，接著 `logs.test.ts` 同檔連掛十幾個（沒消耗掉的 `mockResolvedValueOnce` 留給後面的測試）。2026-12-31 整套跑約 25 次遇到 2 次；這兩次撞到誰沒有查，歸因是推測。`logs.ai-summon`、`webhook` 那兩次各一的失敗沒留輸出，是不是同一原因也是推測。
    - 如果要處理：讓伺服器明確 `listen(0, '127.0.0.1')` 再交給 `request(server)`，測完關掉。陷阱：只加 `beforeEach` 重設 mock 能擋連鎖，擋不掉第一個 404。CI 的乾淨 runner 不太會遇到。

- [ ] **整套測試在機器很忙時，用資料庫的測試成批失敗**（`src/test-utils/db-server.ts:30` 的 `connectionTimeoutMillis: 3000`、`src/services/db/pool.ts:11` 的 5000、vitest 預設 5 秒）。2026-12-31 本機 load average 約 23（另有其他 worktree 在跑 tsc）時遇到 1 次，之後同樣負載再跑 16 次沒重現，原因是推測。
    - 失敗的是：`command-list.test.ts`、`target-resolver.test.ts`、`pool.test.ts` 整支（建庫連線 `timeout expired`）、`season-activity.test.ts` 的 `names guests after their host…`（5 秒逾時）、`registration-concurrency.test.ts` 的 `never oversells…`（7 成功、只有 2 個「名額不足」，名單本身沒超賣）。
    - 最後那支不經號碼牌、30 個請求同時搶 10 條連線，推測其餘是等連線超過 5 秒回「系統錯誤」。斷言現在整包比對回覆種類，下次失敗看得到分佈。
    - 如果要處理：先看分佈再決定。陷阱：不要為了測試調高正式的 pool 逾時。
