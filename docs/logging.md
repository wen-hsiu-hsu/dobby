# 日誌查看器（/logs）

`GET /logs` 是內建的日誌查看頁面（需要 `LOGS_ACCESS_TOKEN`，見 `docs/development.md` 的環境變數表）。日誌檔案本身的保留機制、時區、Docker log driver 限制記錄在 `docs/overview.md` 的「日誌」小節——這份文件只講這個網頁本身怎麼用。頁面明明沒東西可看、但 bot 其實還在正常處理流量（`docker compose logs app` 有動靜），通常不是這個頁面的問題，是 log 檔案本身出了狀況，見 `docs/overview.md`「日誌」小節裡「千萬不要對正在跑的容器直接 `rm` log 檔案」那段。

## 主從式版面：事件列表 + 處理過程時間軸

頁面左側是「事件」列表，每個事件對應同一個 `reqId` 底下的完整處理過程（一次 LINE 事件、一次排程執行，或一筆完全無關聯的系統層級訊息）；點一個事件，右側會顯示它的完整處理過程時間軸。不是「先看扁平表格、再切換到流程表」的兩段式設計——一次只看一個事件的完整故事，跟 `docs/architecture.md`「Request Correlation ID」小節說的 reqId 分組概念直接對應。

左側列表上方有五個分頁：

- **全部**：所有事件，由新到舊排列。
- **需要注意**：只顯示狀態不是「完成」的事件（降級／警告／失敗）。
- **訊息**：LINE 事件觸發的事件——指令、一般對話、成員加入都算在內。
- **排程**：排程觸發的事件（`weekly-push`/`display-name-update`、讀取快取重載、AI 群組近況與假日，以及有寫出 log 的 R2 同步，見下方「事件種類」）。
- **系統**：跟任何一次事件處理都無關的系統層級訊息（例如 webhook 簽章驗證失敗、log-cleanup 刪除舊 log 檔、背景作業 `.catch` 記下的錯誤）。

每個分頁標籤上都有一個小徽章顯示該分類目前的事件筆數（例如「全部 4」「需要注意 0」），跟卡片本身一樣是伺服器端算好的、對應目前的 `?days=` 讀取範圍，不會隨搜尋框輸入即時更新（搜尋只在前端顯示/隱藏卡片，不重新計算徽章數字）。日誌量大時（徽章數字變長）五個標籤可能塞不進 400px 的側欄寬度，這時分頁列會改成橫向捲動，而不是把文字拆成兩行；捲得動的時候右側會淡入一個漸層提示，滑到底或原本就放得下就不會顯示。

搜尋框比對的是事件標題、預覽內容、`reqId`、使用者顯示名稱/userId、報名／請假的「對象」名稱、「來自」欄位，不是逐行比對 log 訊息文字。

事件卡片（清單這一側）都是伺服器端一次算好、跟著頁面一起送出，切換分頁、搜尋都只是顯示/隱藏已經渲染好的區塊，不需要等瀏覽器重新整理或重新計算。**完整時間軸明細**（含展開後的 Notion/LINE payload JSON 樹）則只有預設選中的那筆事件會內嵌在初始頁面裡（最新一筆「不會被折疊」的事件，見下方「連續 R2 同步、讀取快取重載折疊成一列」；全部都可折疊時才退回最新一筆），其餘事件第一次點開時才由前端呼叫 `?detail=<reqId>` 現組現拿、插入頁面並快取起來，之後再點回同一筆不會重複打 API——7 天份量的事件裡實際只會點開其中一兩筆，先把每一筆的 JSON 樹都組好送出去很浪費（見下方「讀取範圍與載入效能」）。

## 有新 log 時的提示

頁面不會自動輪詢重畫整份清單（避免使用者正在看的事件被換掉），但右上角「重新整理」按鈕會每 20 秒用既有的 `?format=text` 端點（見下方「精簡純文字匯出」）比對最新一筆事件有沒有變化，有的話按鈕會變色並加上「（有新 log）」文字提示。比對時會跳過成功的 R2 同步、讀取快取重載、AI 群組近況（`[排程/完成]` 且標題是 `R2 log sync complete`／`Read cache refresh complete`／`AI group status refresh complete` 的那行）跟「…還有 N 筆」那行——這些每 10～15 分鐘一輪，算進去的話按鈕幾乎永遠亮著。這些後綴字串要跟 `renderEventListText()` 的行格式對得上，改行格式時記得一起看 `POLL_IGNORED_LINE_SUFFIXES`。這只是提示，實際重新整理仍要使用者自己按下去；分頁切到背景（`document.hidden`）時會跳過這次檢查。

## 讀取範圍與載入效能

事件列表上方的「24 小時／3 天／7 天」下拉選單是讀取範圍切換（`?days=`），預設 24 小時。這是刻意的效能取捨：正式環境日誌量大時，一次讀 7 天全部日誌、把每一筆事件完整時間軸都算好送出會讓頁面載入很慢，所以預設只讀最近 24 小時；要看更舊的事件，切到「3 天」或「7 天」（保留期上限，見 `docs/overview.md`「日誌」小節）。`?format=text`／`?format=text&reqId=` 一樣吃 `?days=` 參數，預設也是 24 小時，需要更舊的 reqId 時記得加。

切換讀取範圍是換頁（下拉選單 `onchange` 直接 `location.href` 跳轉，每個選項本身就是一個完整網址），不是前端重新整理同一份資料——因為 `LOGS_ACCESS_TOKEN` 只能用 query string 帶（見下方「精簡純文字匯出」的說明），換頁時要把 token 一起帶著走。

## 事件種類

每個事件會被分類成五種之一，決定列表上的標籤樣式跟分頁歸屬：

| 種類 | 判斷依據 | 分頁 |
|------|----------|------|
| 指令 | 有 `Processing event`（`type: 'message'`），且 info 摘要 `Message classified` 的 `isCommand` 是 `true`（`parseCommand()` 只對不是 `@Dobby` 開頭的文字回 `null`，打錯的指令仍算指令，是 `commandType: 'unknown'`，AI 群組裡它是召喚，見 [ai.md](ai.md)）。舊 log 檔沒有這行時，改看底下有沒有 `Routing command` 或 `Message looks like command but failed to parse`（見下方說明） | 訊息 |
| 對話 | 有 `Processing event`（`type: 'message'`），但不是指令（移除前的關鍵字自動回覆也屬於這類，見 [ADR 0022](adr/0022-remove-keyword-auto-reply.md)）。`message-handler.ts` 直接略過的訊息（`Message ignored: not text`、`Message ignored: no userId`）也算對話 | 訊息 |
| 加入 | `Processing event` 的 `type` 是 `join` 或 `memberJoined` | 訊息 |
| 排程 | 沒有 `Processing event`，但有 `reqId`——`weekly-push.ts`/`display-name-update.ts`/`read-cache-refresh.ts`/`ai-context-refresh.ts` 各自用 `runWithContext` 包住整次執行；R2 同步的 `uploadAllLogs()`（`log-upload.ts`，含 graceful shutdown 那次）也一樣（見下方「排程事件的 reqId」） | 排程 |
| 系統 | 完全沒有 `reqId`，且不是伺服器生命週期訊息（見下方「服務重啟分隔線」；排程啟動時各記一次的 `... scheduler started` 也算生命週期訊息，不會變成卡片）。有專屬文案的有三種：LINE webhook 簽章驗證失敗（`index.ts` 的全域錯誤處理，發生在事件處理、也就是 reqId 產生之前，真正的異常）、`webhook.ts` 一次收到兩筆以上事件時的批次提示（正常、預期內的情況，不是錯誤）、`log-upload.ts` 在 R2 未設定時於啟動時記一次的提示（debug 層，非錯誤）。其他沒有 reqId 的訊息——例如 `log-cleanup.ts` 的 `Deleted old log file`、錯誤處理的 `.catch` 記下的 `Log cleanup run failed`/`R2 log sync run failed`/`R2 log sync on shutdown failed`/`Error processing events`、`index.ts` 的 `Unhandled request error`、`crash-handlers.ts` 在 process crash 前記的 fatal（見 `docs/overview.md`「日誌」小節）——會退回通用文案：「來自」顯示「（未知系統來源）」，「來源」顯示中性的「未知」 | 系統 |

**指令 vs 對話靠 `message-handler.ts` 的 info 摘要 `Message classified` 判斷，`LOG_LEVEL=info` 下也準確。** 這行在訊息處理的所有分支之前記（包括 USERS 查詢失敗這個提早 return 的分支），欄位是 `isCommand`，指令另外有 `commandType`。2026-10-04 之前的 log 另有 `parsed` 欄位，但它永遠是 `true`（`parseCommand()` 從來沒對 `@Dobby` 開頭的文字回過 `null`），已拿掉。依 [ADR 0005](adr/0005-purpose-context-layered-on-reqid.md)，這行不含訊息原文，也不含 userId。

比這行更早 return 的兩種訊息各有自己的一行，在 info 層也分得出來：非文字訊息（貼圖、圖片等）記 debug 的 `Message ignored: not text`（帶 `messageType`；群組裡量大、又不需要處理，所以放 debug），來源沒有 userId 的文字訊息記 info 的 `Message ignored: no userId`（使用者會覺得 bot 沒反應，所以要在 info 看得到；刻意不用 warn，免得每一筆都被標成「警告」）。這兩種都算「對話」、狀態是「完成」。

**舊 log 檔的 fallback**：加這行之前寫下的 log 沒有 `Message classified`，改看 debug 層的 `Routing command`/`Message looks like command but failed to parse`（指令；後者是已移除的解析失敗分支，實際上從沒出現過，留著比對無害）或 `Auto-reply lookup`/`Skipping auto-reply for admin`（對話）；再沒有就退而用「這個流程有沒有 Notion API 呼叫」猜。這個猜法不準——`message-handler.ts` 對每則文字訊息都會查一次 USERS，所以舊的 info log 檔裡，文字訊息都會被判成指令，沒回覆的閒聊還會被標成「警告」。正式環境常駐 `debug`（見 `docs/overview.md`「日誌」小節），舊檔也有 debug 行，不受影響。

## 每個事件卡片顯示什麼

列表裡每張卡片顯示：狀態圓點（綠/黃/紅）、種類標籤、標題、時間、使用者顯示名稱與 userId（有才顯示，userId 預設遮蔽，見下方）、報名／請假的「對象」（有才顯示）、內容預覽、來源、總耗時、以及重試次數/失敗種類的小標記（如果有）。

- **使用者**：觸發這次事件的人，只有 LINE 事件（有 `Processing event`）才有。userId 依序取 `message-handler.ts` 的 debug `handleMessage`（發話者）→ `Processing event detail` 的 `source.userId` → 第一筆帶 `userId` 的 log（`memberJoined` 這類 source 是群組的事件）。顯示名稱**只從同一筆 log 也帶著這個 userId 的 log 取**（目前是 `profile-service.ts` 的 `LINE get profile detail`），找不到就只顯示 userId，不會拿同一事件裡別人的名字湊——一般指令不會查 profile，所以大部分指令卡片只有 userId 沒有名字，這是預期的。排程（例如 display-name 批次更新會連續處理好幾個人）沒有單一使用者，不顯示這欄。
- **對象**：報名／請假改到的人，來自 `registration-handler.ts`／`leave-handler.ts` 的 info log（`Registration handler outcome`／`Leave handler outcome` 成功那一行）的 `targetDisplayName`，是人員清單上的名字。log 分不出是自己報名還是管理員代報 `+1 @X`，所以自己報名時也會顯示（就是自己在人員清單上的名字，可能跟 LINE 顯示名稱不同），不會併進「使用者」的名字。對應程式碼是 `src/routes/logs.ts` 的 `groupWho()`／`groupTargetName()`。

- **標題**：訊息類事件用 `Processing event detail`（debug 層）解析出的指令/對話文字加引號；加入事件顯示事件類型；排程/系統事件用它自己的摘要 log 訊息名稱當標題：排程事件優先取符合 `SCHEDULE_ORIGIN_MARKERS` 的那一行（訊息相等，或以「標記:」開頭），找不到才取第一筆單行 log——共用 service 可能在排程摘要之前記 info（例如 `Event occupancy unavailable…`），直接取第一筆會讓週報中止事件的標題變成那一行。
- **來源**：訊息類事件顯示群組／多人聊天室／1 對 1；排程顯示「排程 · cron」；系統事件依訊息各自顯示（對照 `src/routes/logs.ts` 的 `SYSTEM_EVENT_INFO`）：webhook 簽章驗證失敗跟批次提示是「HTTP · POST /webhook」，R2 未設定的啟動提示是「啟動 · log-upload.ts」，其他沒有專屬文案的訊息顯示中性的「未知」（這類訊息多半不是 HTTP 請求來的，例如 log-cleanup 或背景作業的 `.catch`，不猜成 `POST /webhook`）。
- **來自**（詳情頁欄位）：有 `AI responder` 這行的事件（欄位見 [ai.md](ai.md)）顯示「AI 召喚」，`trigger` 是 `interject` 的顯示「AI 插話」。其他指令類事件顯示 `Message classified` 的 `commandType`；舊 log 檔沒有這行時改用 `Routing command` 的 `command.type`（debug 層才有，否則顯示「（未知，需要 LOG_LEVEL=debug）」）；對話顯示「對話（非指令）」；加入顯示事件類型（`join`/`memberJoined`）；排程顯示排程的短名稱（`weekly-push`/`display-name-update`/`log-upload`/`group-status-refresh`/`holiday-refresh`/`memory-summary` 等，靠比對已知的摘要 log 訊息辨認，猜不到就顯示「排程作業」）；系統事件依訊息顯示各自的文案（對照 `src/routes/logs.ts` 的 `SYSTEM_EVENT_INFO`，例如簽章驗證失敗是「index.ts 錯誤處理」、批次提示是 `webhook.ts`、R2 未設定提示是 `log-upload.ts`），未知訊息顯示「（未知系統來源）」。
- **狀態**（完成／完成（有降級）／警告／失敗）：見下一節。

## 狀態判定：完成／降級／警告／失敗

狀態不是單純看 log level 最高到哪裡，判斷順序如下（愈前面優先權愈高）：

1. **失敗**：Notion API 呼叫失敗、資料庫查詢失敗（`services/db/pool.ts` 記的 `DB query failed`），或 LINE 回覆/推播失敗（一個事件回覆兩次時，任何一次失敗都算，不只看最後一次）——不論那筆失敗 log 實際記錄的 level 是 warn 還是 error，一律算失敗。Notion 這邊認的是 `notion-fetch.ts` 記的 `Notion API error`：HTTP 錯誤、錯誤回應不是 JSON（例如 proxy 回 HTML 的 502/503，`err` 記截斷後的原文）、網路錯誤（DNS 失敗、連線中斷、逾時）、成功回應的 body 讀不出來，都會記這一行。網路錯誤沒有 HTTP status，時間軸那一步只顯示「Notion API 呼叫失敗」，不帶 HTTP 碼。
2. **失敗**：事件底下有 error/fatal 等級的 log 行，**但先逐行濾掉規則 4 表格裡的降級訊息**，再看剩下的行。例如指令處理中途丟出、沒被 handler 自己接住的例外，`handlers/event-router.ts` 會記一行 `Error handling event`，而且因為沒有回覆，要排在規則 3 前面，不然會跟「指令打錯字」一樣只顯示「警告」。濾掉降級訊息是因為 `buildMemberJoinedWelcome error, using fallback` 是 error 等級、但屬於降級（見規則 4）；濾的單位是「行」而不是「事件」——同時有 `User tracking failed (non-blocking)` 跟 `Error handling event` 的事件，後者仍然讓事件判成失敗。
3. **警告**：看起來像指令（見上方「事件種類」），但整個流程從頭到尾沒有送出任何 LINE 回覆——通常代表打了 bot 不認得的指令（`commandType: 'unknown'`，例如 `@Dobby hello`，`command-router.ts` 直接忽略、不回覆），使用者完全沒收到反應。這種「安靜的失敗」跟真正的錯誤分開標示，方便定期檢查指令說明是不是不夠清楚。這個規則只套用在指令類事件，不套用在對話（一般聊天本來就不回覆，不該被標成警告），也不套用在 AI 召喚和插話（冷卻或模型選擇沉默是刻意的；呼叫 AI 失敗另有 warn）。
4. **完成（有降級）**：流程仍然正常送出了回覆，但過程中出現已知的、不影響最終結果的降級訊息——目前認得六種：

   | 訊息 | 什麼情況 |
   |------|----------|
   | `Could not get user profile` | LINE profile API 呼叫失敗，只能用 userId 顯示，看不到顯示名稱 |
   | `buildMemberJoinedWelcome error, using fallback` | 從 Notion 讀取歡迎詞失敗，送出的是內建備用文案 |
   | `User tracking failed (non-blocking)` | 使用者記錄的建立或更新失敗。已知使用者不影響這次回覆；還沒有記錄的使用者若下的是指令，報名會回「找不到您的帳號」、請假會回「找不到您的資料」（該指令有等追蹤完成，見 `docs/notion/databases.md` USERS 小節） |
   | `Failed to record joined member (non-blocking)` | 新成員的 USERS 記錄寫入逾時（mutex 10 秒）或發生非 Notion API 的錯誤，歡迎訊息照常送出；逾時時寫入仍在背景進行。Notion API 本身回錯時會先被規則 1 判成失敗，不會落到這裡 |
   | `People list already has this name, skipped auto-link` | 新使用者的名稱在人員清單已有同名頁面，沒有自動建立或連結，需要管理員手動設定 `Registered name` |
   | `Failed to create people record for new user (non-blocking)` | 新使用者的人員清單頁面建立失敗（非 Notion API 錯誤），USERS 照常建立但沒有連結，不會自動重試 |

   出現這些訊息時，詳情頁標題下方會有一塊黃色的降級原因說明。這個判定故意跟 log level 分開處理——`buildMemberJoinedWelcome error, using fallback` 是 `logger.error`，但歡迎訊息其實正常送出了，全部算「失敗」會蓋掉「其實有正常運作，只是走了備援路徑」這個更重要的訊息。
5. 剩下的有 warn 等級的 log 行就是「警告」；都沒有就是「完成」。（非降級的 error/fatal 已經在規則 2 判掉，走到這裡的 error 行只可能是降級訊息，而有降級訊息的事件已在規則 4 判定。）

**報名／請假 mutex 逾時的事件顯示「警告」。** 不管逾時當下任務開始了沒，`withFreshCalendarEvent` 都記 warn（`… timed out; result unknown to the user`），並依任務開始了沒回覆兩種不同的逾時訊息（文案見 `docs/registration.md`「Mutex 保護」）；mutex 那行 warn 的 `started` 欄位可以區分是哪一種。（2026-10-04 短暫開過取消：那段期間排隊中逾時的任務記 warn `… timed out while queued; cancelled, nothing written`，回覆「這次操作沒有執行，請稍後再送一次」，不會執行，最後的 `Mutex task finished` 帶 `cancelled: true`。）背景任務照常跑完寫入，但不會再組狀態卡、也不會再回覆（2026-10-04 起回覆移到鎖外，逾時的話根本不會走到那步），所以 Notion 寫入可能已經成功，要看時間軸裡的 PATCH 才能確認結果。2026-10-04 以前的 log，背景任務跑完還會再回覆一次，因為 replyToken 已被用掉而被 LINE 拒絕（`Reply failed`；2026-09 以前的舊 log 是 `Reply failed, no fallback available (no groupId for push)`，兩者都認得），套用規則 1 改判「失敗」：時間軸上兩次回覆都會出現，被拒絕的那次（最後一次回覆）標成「終點」，卡片預覽顯示使用者實際收到的逾時訊息，失敗由狀態跟「LINE 回覆失敗」標記呈現。時間軸最後面的 `Mutex task finished`（背景任務真正結束才寫出，`callerTimedOut: true`）可以看出實際持有鎖多久、前面排了幾個、背景任務有沒有丟錯（`fnFailed`），欄位說明見 `docs/registration.md`「從 log 看鎖競爭」。背景設計見 [ADR 0002](adr/0002-mutex-timeout-does-not-cancel-task.md)。報名／請假的號碼牌閘門等滿 5 秒、不照順序進鎖時，也會記 warn `Entry gate wait capped; entering out of order`，事件同樣顯示「警告」；正常進鎖是 info `Entry gate passed`，欄位見 `docs/registration.md`「進鎖順序」。

## 處理過程時間軸

點開一個事件，右側依時間順序畫出這個事件的完整處理過程（`stepsHeading` 依種類略有不同：訊息類是「處理過程」，排程是「執行過程」；系統類則不是固定值，依訊息各自設定——`src/routes/logs.ts` 的 `SYSTEM_EVENT_INFO` 裡，`Webhook received multiple events` 跟 `R2 not configured, log sync disabled` 用「說明」，`LINE signature validation failed` 跟其餘沒有專屬文案的 fallback 才用「發生了什麼」），每一步左側有跟等級對應的色點（綠 info、藍 debug、黃 warn、紅 error），不用點開也看得出哪一步異常。時間軸嚴格依時間排序（Notion 呼叫、其他 log、LINE 收發全部混在一起排，不是先列完所有 Notion 呼叫、再列雜項）；log 的時間只到毫秒，同一毫秒的幾步（例如 `Message classified` 跟緊接著的 USERS 查詢）照 log 檔裡的寫入順序排。Notion 呼叫、LINE 回覆/推播這種合併成一步的，排序用的是第一行（request／「準備送出」）的時間跟位置。只有「起點」固定是第一步；標成「終點」的 LINE 回覆（一個事件回覆兩次時是最後一次）也照實際送出的時間排，不一定是最後一步——fire-and-forget 的 `trackUser`（USERS 重查、累加發言數 PATCH、`Mutex task finished`）常在回覆送出之後才完成，會排在終點後面。

同一次 Notion API 呼叫底層會產生好幾行 log（輕量 info 摘要 + 完整內容的 debug payload，request 跟 response 各一組），LINE 回覆/推播也是「準備送出」跟「已送出/失敗」各一行；時間軸會把這些自動合併成一步：

- **Notion API 呼叫**：步驟標題優先顯示 `withPurpose()` 設的目的（沒有的話退回「Notion API 呼叫」），旁邊顯示實際打的 `method path`跟耗時。點擊該步驟可展開看完整的 request/response 內容——顯示成可以逐層收合/展開的 JSON 樹，超過兩層巢狀預設收合。`LOG_LEVEL` 不是 `debug` 時只記錄了摘要，展開會看到提示文字（例如「開 LOG_LEVEL=debug 才能看到完整回應內容」），不會是空白。失敗時標題不變、下方會多一塊紅色的錯誤提示（含 HTTP 狀態碼）。成功且有捕捉到請求內容（`LOG_LEVEL=debug`）時，步驟下方也會有一行「請求內容: ...」——請求 body 的 JSON 字串，截斷到 300 字元。這行不用點開就看得到，刻意只截斷請求（不含回應，回應通常只是整個頁面物件連同無關的 rollup/relation 一起回顯，才是真正占空間的來源）；`?format=text` 精簡匯出（見下方）就是靠這行才看得到「這次到底寫了什麼」，不然它會完全省略掉展開內容。
- **資料庫呼叫**：跟 Notion 呼叫同一種步驟，標題是 `withPurpose()` 的目的（沒有的話是「資料庫呼叫」），旁邊是 SQL 和耗時。展開看參數和回傳的列（`LOG_LEVEL=debug` 才記）。
- **LINE 回覆/推播**：標題是「LINE 回覆已送出/失敗」或「LINE 推播已送出/失敗」，旁邊顯示 `method path`。成功且抓得到訊息內容（`LOG_LEVEL=debug`）時，下方會有一個引用框顯示 Dobby 實際送出的訊息全文；失敗時引用框標題改成「這則訊息沒有送出」，上方另有一塊紅色的失敗原因。點擊步驟一樣可以展開看完整明細。一次 reply/push 可能包含好幾則獨立訊息（例如 `season` 指令通常一次回 3 則：一則純文字＋兩張卡片）——這種情況引用框標題會加上「（共 N 則）」，每則訊息前面也會加上 `[i/N]` 序號，避免跟「一則有很多行的長訊息」搞混；卡片預覽（列表那一側）同樣會在最前面標「（共 N 則訊息）」。`?format=text` 匯出跟 HTML 版共用同一份資料，也看得到這些標記。

配對「準備送出」跟「已送出/失敗」兩行時，底層用的是呼叫當下產生的專屬 `sendId`（不是比對 `to`/`messages` 內容），所以兩個內容完全相同但不同次的呼叫不會被誤配對成同一次。`LINE reply sent` 另帶 `sentCount`：LINE 回應裡 `sentMessages` 的筆數（只記數量，不記訊息 ID）；需要 ID 的呼叫端用 `replyMessageWithIds` 取得，回應沒帶或回覆失敗時是 0。

「起點」（收到訊息）這一步現在也帶 LINE 遞送層級的兩個欄位——`webhookEventId`（這次 webhook 事件的唯一識別碼）跟 `isRedelivery`（LINE 是不是在重送同一筆事件）。這兩個都是 info 層，不用開 `LOG_LEVEL=debug` 就看得到；它們本來記在 `webhook.ts` 收到整批 webhook payload 時的一行獨立摘要（`'Webhook received'`），但因為一次 webhook 幾乎永遠只有一筆事件，那行摘要跟緊接著的「起點」幾乎是重複資訊，還沒有 `reqId` 可用，所以直接搬進「起點」這一步；只有在 LINE 真的一次遞送兩筆以上事件時（極少見），才會另外看到一行 `Webhook received multiple events`。

`Processing event` 另外帶一個 `lagMs`（info 層，不含 PII）：`Date.now() - event.timestamp`，也就是 LINE 記錄的事件發生時間到 Pi 開始處理這筆事件之間隔了多久。注意它**不能**直接拿來判斷 replyToken 會不會失效：LINE 官方規定 replyToken 要在「收到 webhook 後」1 分鐘內使用（[Send reply message → Reply token](https://developers.line.biz/en/reference/messaging-api/#send-reply-message-reply-token)），計時從 Pi 收到 webhook 開始，不是從事件發生開始，所以 `lagMs` 裡的 LINE→Pi 送達延遲和時鐘偏差都不算在這 1 分鐘內；要看的主要是 `Event processed` 的 `durationMs`，同一個 webhook 有多筆事件時再加上排隊時間（下面第三項）。重送事件另有「事件發生後 20 分鐘」的上限，這時 `lagMs` 才直接相關。LINE 也註明這個時限可能不經通知變更，實作不要依賴它，回覆要越快越好。判讀時注意它不是純網路延遲，混了三樣東西：LINE→Pi 的送達延遲、Pi 的時鐘偏差（Pi 沒校時的話可能出現負值或固定偏移），以及同一個 webhook 有多筆事件時，後面的事件等前面處理完的排隊時間（`event-router.ts` 逐筆 `await`）。重送事件（`isRedelivery=true`）的 `timestamp` 是原始發生時間，`lagMs` 本來就會很大，要搭配 `isRedelivery` 看。「起點」的摘要文字會顯示成「延遲 246ms」（`?format=text` 也有），舊 log 沒有這個欄位就不顯示；負值照實顯示、不標色，因為那是時鐘偏差，不是錯誤。

點擊「起點」這一步可以展開看這次 webhook 事件的完整原始內容（`Processing event`/`Processing event detail`——後者是 debug 層才有的完整 `source`/`message` 物件）。沒開 `LOG_LEVEL=debug` 時，展開後只看得到 `Processing event` 的欄位跟一句「開 LOG_LEVEL=debug 才能看到完整 webhook event 內容」的提示，不是不能點開、也不是空白。

## 其他類型 log 的通用顯示

不屬於 Notion API 呼叫、資料庫呼叫或 LINE 回覆/推播的 log（例如 `handleMessage`、`Routing command`、`Registration handler outcome`／`Leave handler outcome`（報名／請假每個結束分支的決策摘要，欄位見 `docs/registration.md`「決策摘要 log」）、`Event processed` 這類事件/業務摘要 log），一樣會出現在時間軸上，不需要程式碼另外處理：步驟標題就是這筆 log 的 `msg`，除了 `level`/`time`/`msg`/`reqId`/`pid`/`hostname` 這幾個後設欄位以外的其餘欄位，會自動接在下面顯示成一行 `key: value`（值太長會截斷，滑鼠 hover 可以看到沒有截斷的完整內容）。

這代表**之後新增一種 log 訊息或幫既有 log 多加一個欄位，`/logs` 頁面完全不用改**——只要程式碼裡呼叫 `logger.info({...})`/`logger.debug({...})`，畫面上就會自動有對應的顯示，不需要像 Notion 呼叫/LINE 收發那樣額外寫一份專屬的顯示邏輯。這個通用機制只是單純把值印出來，不會做欄位語意上的解讀（例如布林值就是印 `true`/`false`，物件會印成 JSON 字串），所以想要更精緻的呈現方式（自訂標題、狀態顏色）還是要走 Notion 呼叫/LINE 收發那種專屬顯示。

排程事件的預覽文字（列表卡片上那行）也是靠這個通用機制：沒有 LINE 回覆/推播可以摘要時，會拿這個事件裡「最後一筆」通用 log 的訊息名稱＋欄位當預覽（例如顯示名稱批次更新結束時的 `Display name update complete` 摘要），不用為每種排程作業寫專屬的預覽文案。例外是 `Mutex task finished`（`services/mutex.ts` 的鎖摘要）不會被選來當預覽：fire-and-forget 的 `trackUser` 會讓它排在 `Event processed` 之後，而它的 key 可能是 `user-track-${userId}`，當預覽會把列表上本該遮蔽的 userId 明文露出（排除清單是 `src/routes/logs.ts` 的 `PREVIEW_EXCLUDED_MSGS`）。

## 排程事件的批次結果圖

如果一個排程事件（`kind: schedule`）的最後一筆摘要 log 帶了兩個以上的數字欄位（排除掉 `total`），詳情頁會在時間軸上方畫一條依比例分色的長條圖＋圖例，例如 `Display name update complete` 的 `{updated, unchanged, skipped, failed, noUserId, total}`、`Weekly push complete` 的 `{succeeded, failed, total}`。每個欄位顯示成「值 / 其他欄位加總」，分母不是 `total`，程式也不會檢查兩者是否相等——**摘要 log 要讓每個項目都落在某個計數裡**，漏算的項目不會出現在圖上，比例會被放大（display-name 以前沒算「名稱沒變」和「沒有 userId」，30 人只更新 1 人也顯示成 100%、「1 / 1」）。顏色是依欄位名稱關鍵字猜的（`fail`/`error` → 紅，`success`/`succeed`/`updated`/`sent`/`complete` → 綠，其餘 → 灰），不是每個排程都手刻一份——**新增一個排程只要讓它結束時的摘要 log 帶兩個以上數字欄位，批次結果圖就會自動出現**，不用改 `/logs` 頁面。只有一個數字欄位時不會畫圖（長條圖跟单一個數字沒有意義的比例可比）。

## userId／群組 ID／顯示名稱遮蔽

頁面右上角有「遮蔽 ID」按鈕，預設遮蔽（例如 `U1234●●●●●●abc`），點一下切換成顯示完整 userId；每個事件詳情裡使用者欄位旁邊的「顯示/遮蔽」連結是同一個開關。這是純前端顯示層級的遮蔽，並非資料保護機制——頁面本身仍然需要 `LOGS_ACCESS_TOKEN` 才能存取，遮蔽只是避免在螢幕分享/截圖時不小心露出真實 userId。顯示名稱（使用者的 `displayName`、對象的 `targetDisplayName`）不在遮蔽範圍內，一律明碼顯示，只有在對應的 log 有記錄到才會顯示（使用者名稱的來源規則見上方「每個事件卡片顯示什麼」）；沒有使用者的事件（例如排程、系統事件）整個「使用者」欄位/區塊會直接不顯示，不會看到一個空白的「（無 userId）」佔位，「對象」欄位同理。

## 清除讀取快取按鈕

「遮蔽 ID」右邊的「清除快取」按鈕會清空報名／請假進鎖前查詢用的讀取快取（USERS、人員清單姓名、季資料），並立刻重載 USERS 和人員清單。管理員剛在 Notion 手動改了季租名單、季預設場地數、`is_admin`、`Registered name`、People 姓名，不想等 TTL 或下一輪 15 分鐘重載時使用（[ADR 0020](adr/0020-pre-lock-read-cache.md)）。

- **怎麼呼叫**：前端 `POST /logs/read-cache/clear`，跟頁面一樣要 `LOGS_ACCESS_TOKEN`。用 POST 是為了避免連結預覽之類的 GET 意外觸發。
- **按完之後**：按鈕顯示重載後的筆數，例如「已清除並重載（33／41 筆）」。重載失敗時顯示「已清除，重載失敗」，這時快取是空的，查詢會直接打 Notion，結果仍然正確，只是比較慢。
- **在 `/logs` 上**：每按一次會產生一張「排程」卡片，標題 `Read cache cleared from /logs`，「來自」顯示 `read-cache-clear`。它的重載也會記 `Read cache refresh complete`，但不會跟定時重載折疊在一起，也會讓「重新整理」按鈕亮「有新 log」。

群組 ID（`groupId`）比照 userId 用同一套遮蔽規則、同一個全域開關——這是同一類 PII（見 `docs/adr/0005-purpose-context-layered-on-reqid.md`），只有 `LOG_LEVEL=debug` 時才會出現在事件詳情頁的「群組 ID」欄位（來源是 `Processing event detail` 的 `source.groupId`），`LOG_LEVEL=info` 時這個欄位不會出現，不是顯示空白。

## 訊息內容跟身分識別資訊只在 debug 層

頁面底部 footer 有一個徽章，顯示目前**實際生效**的等級（例如 `debug`）——不是 `.env` 裡 `LOG_LEVEL` 設定值本身，本機開發環境不管設定值是什麼，實際生效的都會是 `debug`。徽章文字只顯示等級值本身，完整的 `LOG_LEVEL` 標籤收在滑鼠 hover 才看得到的 title 提示。等於 `debug` 時徽章用強調色，其他等級（`info`/`warn`/`error` 等）用警示色，提醒你這節講的這些內容現在看不看得到。

LINE 回覆/推播的訊息全文，以及 userId 這類身分識別資訊，比照 Notion API 的 body 一樣搬到 `debug` 層記錄。正式環境常駐 `LOG_LEVEL=debug`，所以平常就看得到訊息原文；如果切到 `info`，時間軸只會看到 method/path 跟「開 `LOG_LEVEL=debug` 才能看到訊息內容」的提示——**這是刻意的分層，不是 bug**。

`profile-service.ts` 的 `getProfile()` 現在也有一行摘要 log（`'LINE get profile'`，成功/失敗都有），沒有被時間軸特別合併/配對顯示，會以通用渲染器的樣子出現在時間軸上。

## R2 同步狀態徽章

Footer 的 LOG_LEVEL 徽章旁邊還有一個「R2 備份」徽章，顯示 log 檔案同步到 Cloudflare R2 的狀態（背景說明見 `docs/overview.md`「日誌」小節、`docs/adr/0006-log-r2-sync-is-periodic-full-directory-not-rotation-hook.md`）。三種語意：

- 灰色「R2 備份：未啟用」或「R2 備份：尚未同步」——功能沒開，或開了但還沒跑過第一次。沒開時完全不排程同步，只在啟動時記一行 debug `R2 not configured, log sync disabled`（沒有 reqId，所以在事件列表是一筆「系統」事件，「來自」顯示 `log-upload.ts`、「來源」顯示「啟動 · log-upload.ts」，非錯誤）。因為是 debug 層，只有正式環境＋`LOG_LEVEL=debug`（正式環境的常駐設定）時才會出現在 /logs；切到 `info` 或本機開發環境（不寫 log 檔）都看不到這筆事件。
- 綠色「R2 備份 · `<時間>` 成功」——最近一次同步成功。同步只會上傳有變動的檔案，一整輪所有檔案都沒變動、實際沒傳任何檔案也算成功，所以閒置時時間仍會持續更新。
- 琥珀色「R2 備份 · `<時間>` 失敗，等待下次重試」——最近一次同步失敗，滑鼠 hover 可以看到簡短的失敗原因；不需要手動處理，下一次週期性同步（或下次 graceful shutdown）會自動重試。

**這是跨執行的全域狀態，不屬於任何一個 reqId／事件，不會出現在左側的事件列表或任何分頁裡**——跟這份文件其他小節描述的「事件時間軸」是完全不同的機制，判斷邏輯也不共用「完成／降級／警告／失敗」那套 `STATUS_COLORS`/`groupStatus` 規則（雖然顏色本身有沿用同一組色票）。

## 429 重試怎麼顯示

Notion API 回應 429（rate limit）時程式會自動重試，同一次呼叫因此會在底層產生好幾行 request log。這些重試會被辨識成同一次呼叫、合併成**一個**時間軸步驟，標題後面會加註「· 重試 N 次」；底層記錄重試本身的那行 warn log（`Notion API rate limited, retrying`）則是獨立的一個時間軸步驟（通用渲染器顯示），不會被吃掉。

「是不是同一次呼叫」看的是 `callId`：`notion-fetch.ts` 每次呼叫產生一個，這次呼叫的所有 log 行（request、request payload、response、response payload、`Notion API error`、`Notion API rate limited, retrying`）都帶同一個，429 重試沿用同一個。所以同一個事件裡兩個同時在跑、打同一路徑的呼叫（例如同一個 DB 的 query 路徑都是 `POST /databases/{id}/query`）會分成兩個步驟，不會被當成「重試 1 次」。加上 `callId` 之前寫的舊 log 沒有這個欄位，退回用 method+path 配對，這種情況仍會被誤判成重試。

## reqId 分組／排程事件的 reqId

事件分組底層是 `request-context.ts` 的 `runWithContext`：同一次事件處理過程中所有 log 都會自動帶上同一個 `reqId`（見 `docs/architecture.md` 的「Request Correlation ID」小節）。`weekly-push.ts`/`display-name-update.ts`/`read-cache-refresh.ts`/`ai-context-refresh.ts` 這幾個排程也各自用 `runWithContext` 包住整次執行，所以每次排程執行也會有自己專屬的 reqId、在 `/logs` 頁面上變成一個獨立的「排程」事件，不會跟其他次執行、或其他排程的 log 混在同一組。

R2 同步的 `uploadAllLogs()`（`src/utils/log-upload.ts`）也包在 `runWithContext` 裡，週期性同步跟 graceful shutdown 前多跑的那一次都一樣。只要那一輪有寫出 log——失敗時的 warn/error（例如 `Failed to upload log file to R2, skipping`、`R2 log sync failed: ...`），或 `LOG_LEVEL=debug` 下每輪都會記的 `R2 log sync complete`——就會變成一個「排程」事件：來源顯示「排程 · cron」，「來自」顯示 `log-upload`（`SCHEDULE_ORIGIN_MARKERS` 收錄了 `R2 log sync complete` 跟上面幾種失敗訊息；在 `runWithContext` 外面記的 `R2 log sync run failed`（`log-upload.ts` 的 `.catch`）跟 `R2 log sync on shutdown failed`（`graceful-shutdown.ts`）沒有 reqId，歸在「系統」）。成功的那幾輪在列表上會被折疊，見下方「連續 R2 同步、讀取快取重載折疊成一列」。切到 `LOG_LEVEL=info` 時，同步成功的那一輪不寫任何 log，不會出現卡片。

完全沒有 reqId 的 log 分兩種處理：伺服器生命週期訊息（`Server started`/`Received shutdown signal, closing server`/`Server closed, exiting`/`Graceful shutdown timed out, forcing exit`/`Shutdown already in progress, ignoring signal`/`Weekly push scheduler started`/`Display name update scheduler started`/`Read cache refresh scheduler started`/`AI context refresh scheduler started`）不會列成事件，其中重啟相關的會被拼成下面說的「服務重啟」分隔線；其餘的每一筆各自獨立變成一個「系統」事件，不會因為都沒有 reqId 就被合併成同一筆——有專屬文案的是 webhook 簽章驗證失敗、webhook 一次收到多筆事件、R2 未設定的啟動提示三種，其他（log-cleanup、錯誤處理的 `.catch` 等）退回通用文案，見上方分類表。

## 連續 R2 同步、讀取快取重載折疊成一列

`LOG_LEVEL=debug` 下每一輪 R2 同步都是一張排程卡片，每 15 分鐘一張，一天將近 100 張，真正的指令卡片會被淹沒。讀取快取重載（`docs/schedulers.md`「讀取快取重載」）也是每 15 分鐘一張，而且 info 層就有（每輪都有 Notion 呼叫）。列表上連續 2 張以上同一種的成功卡片會折疊成一列摘要（「R2 備份同步 × N」或「讀取快取重載 × N」＋時間範圍＋「全部成功」），點一下就展開成原本的個別卡片（縮排顯示），每張一樣能點開看時間軸，再點摘要列會收合回去。AI 群組近況（每 10 分鐘，見 `docs/schedulers.md`）算在「讀取快取重載」這一種：分成兩種的話它們交錯出現，相鄰的同類卡片太少，幾乎折不起來。

- **只是畫面上的折疊**：log 檔、`buildEvents()`、`?format=text` 匯出、分頁徽章數字都照舊逐筆計算。伺服器端只替可折疊的卡片加上 `data-merge="r2-sync"`／`data-merge="read-cache-refresh"`（`eventMergeKey()`，「來自」跟折疊種類的對照在 `MERGEABLE_ORIGINS`，種類跟顯示名稱對照在 `MERGE_LABELS`），真正把卡片包成一串的是前端的 `regroupMerges()`。
- **哪些會被收進去**：只有「來自」是 `log-upload`、`read-cache-refresh` 或 `group-status-refresh`、而且狀態是「完成」的排程事件；R2 同步自己成串，後兩者合成一串。某個檔案上傳失敗、某張表重載失敗、或群組近況讀取失敗的那一輪不是「完成」，不會被收進去，而且會打斷一串、照常單獨顯示。`weekly-push`/`display-name-update` 一天或一週才跑一次，不折疊。
- **每次篩選都重新計算**：切分頁或搜尋之後，會用「目前看得到的卡片」重新分串。被篩選藏起來的卡片不會打斷一串，所以在「排程」分頁裡，原本被指令隔開的好幾串會接成一串。搜尋到只剩一張時就不折疊。服務重啟分隔線會打斷一串，不會跨過重啟合併。
- **展開狀態記在成員卡片上**：重新分串後，只要新的一串裡有任何一張之前展開過，就維持展開。切分頁或搜尋後，如果目前選中的卡片被收進某一串，那一串會自動展開；自己按「收合」則照樣收起來。
- **時間範圍**：摘要列顯示最舊到最新一張的時間。同一天內只顯示 `HH:MM–HH:MM`；跨日（例如 7 天範圍的「排程」分頁）會帶上日期 `MM-DD HH:MM–MM-DD HH:MM`，避免誤讀成只過了幾分鐘。
- **「有新 log」輪詢**：成功的 R2 同步、讀取快取重載、AI 群組近況都不算新 log（`POLL_IGNORED_LINE_SUFFIXES`）。如果清單前 50 行全是這幾種，找不到可比對的行，這一輪就跳過、不亮提示（見上方「有新 log 時的提示」）。

## 服務重啟分隔線

事件列表裡偶爾會插入一條「⏻ 服務重新啟動」的分隔線，不是可以點開的事件——它是從 `Server started` 往回找最近一次的 `Received shutdown signal, closing server` 拼出來的（例如「SIGTERM · port 3000」），找不到對應的關閉訊號就只顯示 port。其他生命週期訊息（`Server closed, exiting`、`Graceful shutdown timed out, forcing exit`、排程啟動時的 `... scheduler started`）不參與分隔線的拼湊，也不會打斷關閉訊號跟 `Server started` 的配對，只是單純不列成事件；原始 log 檔裡照樣保留。分隔線依時間插在正確位置，讓你一眼看出「這批事件是在服務重啟前還是重啟後發生的」，尤其是重啟前後的行為對不上時（例如重啟後某個環境變數沒設好）特別有用。

## 看原始 log／複製 JSON

每個事件詳情下方有兩個按鈕：「看這筆的原始 log」展開這個事件底下所有原始 log 行（未經合併/解析的完整 JSON），「複製 JSON」把同樣的內容複製到剪貼簿。這兩個都是這個事件自己的完整原始資料，不受遮蔽 ID 開關影響（跟頁面其他地方一樣，需要 `LOGS_ACCESS_TOKEN` 才能看到）。

「看這筆的原始 log」展開的內容也是可以逐層收合/展開的 JSON 樹，跟時間軸步驟裡的請求/回應內容同一套渲染方式；「複製 JSON」複製的是完整、未省略的原始文字，不受畫面上目前收合了哪些節點影響。

## 精簡純文字匯出（`?format=text`）——給 Claude Code 用的兩段式查詢

`GET /logs?format=text`（需要同一組 `LOGS_ACCESS_TOKEN`）回傳的不是網頁，是精簡的純文字，設計給 Claude Code 直接用 `curl` 抓，取代「把整段 log 手動複製貼上聊天視窗」這種做法：

1. **不帶 `reqId`**：回傳最近（最多 50 筆，由新到舊）事件的索引，一行一筆：`reqId␉時間␉[種類/狀態]␉標題`。先看這份索引找出要查的 reqId。
2. **帶 `?reqId=xxx`**：回傳那一筆事件的精簡詳情——標題、時間、耗時、狀態、使用者、對象、時間軸每一步的 `title`/`path`/`duration`/`note`/回覆內容（`body`）。Notion 呼叫步驟的 `note` 含截斷過的請求內容摘要（見上方「處理過程時間軸」的「請求內容」說明），所以看得出這一步實際寫了/查了什麼，但**刻意不含**每個步驟展開後的完整 request/response JSON（也就是「看這筆的原始 log」那份內容，尤其是回應——通常整個頁面物件連同無關的 rollup/relation 都會回顯一次）——那正是讓一次除錯動輒貼出幾百行 JSON 的來源。找不到這個 reqId（可能已超過保留期、伺服器重啟過，或不在目前查詢的 `?days=` 範圍內，預設只有 24 小時）回 404，純文字說明原因。

平常用 `npm run trace`（`scripts/trace.sh`，Claude Code 有對應的 `/trace` skill）。token 從 `.env` 讀，用 `Authorization: Bearer` header 送，不會出現在網址或對話裡：
```
npm run trace -- --list [days]          # 1. 索引
npm run trace -- 6c27ed [days]          # 2. 單筆詳情；超過 24 小時找不到時 days 給 7（上限）
npm run trace -- --after 6c27ed [N]     # 這筆之後的 N 筆，依時間先後（從索引裡切出來）
LOGS_URL=https://<domain> npm run trace -- 6c27ed   # 查別台，預設 http://localhost:3000
```
直接用 curl 的話也用 header 帶 token：`curl -s -H "Authorization: Bearer $LOGS_ACCESS_TOKEN" "https://<domain>/logs?format=text&reqId=6c27ed&days=7"`。

這個端點跟 HTML 版共用同一套分組邏輯（`buildEvents()`，`src/routes/logs.ts`），不是另外維護一套「哪些訊息該合併」的規則，只是省略了完整 payload 那一層。要看某一步的完整 Notion payload，還是得開瀏覽器用 HTML 版展開對應的時間軸步驟。

事件詳情頁的 reqId 旁邊有一個「⧉」按鈕，點了會用目前頁面的 `token`／`days` 開新視窗直接進 `?format=text&reqId=`（等同上面第 2 種查詢），不用手動組網址、複製 token。這個 reqId 目前落在 HTML 版顯示的 `?days=` 範圍內，所以文字版一定找得到，不會 404。
