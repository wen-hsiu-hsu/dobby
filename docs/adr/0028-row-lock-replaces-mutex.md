# 報名／請假用活動列鎖，取代記憶體 mutex

報名和請假的寫入搬進 Postgres 後，「讀取 → 計算 → 寫回」要在資料庫裡互斥。原本的記憶體 mutex（`withMutex`）只鎖得住 bot 自己，後台改同一場活動時擋不到。取代 [ADR 0001](0001-explicit-fresh-calendar-event-wrapper.md) 的 wrapper 和 [ADR 0002](0002-mutex-timeout-does-not-cancel-task.md) 的逾時行為，改掉 [ADR 0018](0018-entry-gate-orders-lock-entry.md) 的放行時機。

## 決定

一次報名、取消、請假或銷假是一個 transaction（`activity-repository.ts` 的 `changeByDate()`）：`BEGIN` → `SELECT … FROM activities WHERE date = $1 FOR UPDATE` → 讀 `guests`／`leaves` → 算名額 → 寫 → `COMMIT`。`src/services/mutex.ts` 整支刪掉。

**鎖列和讀名單是兩句 SQL。** READ COMMITTED 下，一句 SQL 看到的是它開始執行當下的資料；併成一句時，等鎖期間別人 commit 的零打讀不到。併成一句的版本跑「30 人同時搶 7 個名額」，寫進了 16 筆。

**閘門等到前一號拿到列鎖才放下一號。** 原本的閘門只要前一號呼叫了 `withMutex` 就放行，因為呼叫當下就同步排進佇列。資料庫沒有這個保證：拿連線、送出 `FOR UPDATE` 有快慢，列鎖的等待佇列看的是送到資料庫的先後。照舊放行的話，第一個拿連線慢一點，後送的人就先寫入（`message-ordering.test.ts` 有測）。

**逾時就 rollback，什麼都不寫。** 每筆操作 10 秒預算，從開 transaction 前（含閘門等待）起算，用 `SET LOCAL lock_timeout`／`statement_timeout` 設剩下的時間。原本是呼叫端放棄等待、任務在背景照做，使用者拿不到結果，只能被告知「可能已經完成」。改成 rollback 後，逾時的結果是確定的，也不會有「回了逾時、幾十秒後才寫入」。

不這樣做的話：讓等鎖的語句在呼叫端放棄後繼續跑，連線會一直被佔著，使用者同樣拿不到結果。

## 使用者看到的回覆

逾時回覆是「系統忙碌，這次操作沒有處理，請再傳一次。」，取代 [ADR 0019](0019-members-verify-timeout-via-next.md) 的兩種訊息：那兩種是因為結果不明，現在逾時一定是沒寫入。保留舊文字的話，使用者照「請勿重複操作」不重送，那一筆就沒有了。

其他回覆文字不變。回覆在 `COMMIT` 之後才組、才送；寫入成功後組卡片失敗，仍只回標題文字，不回「系統錯誤」。

`@Dobby next` 的「還有 N 筆正在處理」提醒移除（ADR 0019 的第 2 點）：筆數原本來自 mutex 的佇列，現在一筆寫入只要毫秒級，提醒幾乎不會出現。代價：寫入真的卡在列鎖上時，`next` 不會提醒名單可能還會變。

## 代價

- 列鎖被佔超過 10 秒時，這段期間的操作全部沒有寫入，要重送。ADR 0002 原本保證「最早送的人不會被跳過」，現在不保證：鎖剛好在兩個人的期限之間放開時，先送的逾時、後送的寫進去。
- 前一號超過 5 秒還沒拿到鎖，閘門照舊放行（ADR 0018「等待上限」），之後誰先寫由資料庫的鎖佇列決定。
- 等鎖的 transaction 各佔一條連線（pool 上限 10）。鎖被佔住超過 5 秒又同時湧入很多操作時，拿不到連線的那幾個回「系統錯誤」（沒有寫入），其他要查資料庫的指令也會跟著等。平常一個 transaction 只要毫秒級，碰不到。
- 10 秒是套在每句語句上的上限，不是整個 transaction 的總時間；實際上只有等鎖那句會久。`COMMIT` 不受它限制，commit 途中斷線時結果不明，回「系統錯誤」。

## 跟後台的關係

後台新增、刪除零打也先鎖活動列（`admin/app/Models/Guest.php`），跟 bot 排同一把鎖，序號不會撞。後台的請假管理不鎖活動列，靠 `leaves` 的唯一限制（bot 用 `ON CONFLICT DO NOTHING`）。成員合併鎖的是成員列：合併同時 bot 正在寫那位成員時，最壞是 bot 碰到外鍵或唯一限制錯誤，回「系統錯誤」、沒有寫入。

## 考慮過沒選

- **保留 `withMutex`，外面再包 transaction**：鎖不到後台，兩套鎖要一起推理。
- **用日期字串當 key 的 advisory lock**：後台鎖的是活動列，兩邊要一起改才排得到同一把鎖。
