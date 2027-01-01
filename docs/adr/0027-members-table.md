# 帳號和名冊合成一張 `members`

> 後續變更：季租名單改看 Postgres 的 `season_members`，只剩請假用名冊名查人員清單（見 [members.md](../members.md#季租身分)）
>
> 後續變更：請假也寫 Postgres，不再查人員清單，見 [ADR 0028](0028-row-lock-replaces-mutex.md)

Notion 上一個人分在兩個資料庫：USERS（LINE 帳號）和「人員清單」（名冊），靠 `Registered name` relation 連起來。遷到 Postgres 時合成一張 `members`：`line_user_id` 和 `name` 各自可空、不重複。欄位和行為見 [`../members.md`](../members.md)。取代 [ADR 0009](0009-actor-users-snapshot-non-null-only.md)。

## 決定

- **一個人一列，不留帳號↔名冊的關聯欄位。** 兩張表的版本要處理「有帳號沒連名冊」「連到重複頁面」「改連」三種狀態；一張表只剩「有沒有帳號」「有沒有名冊名」。管理員把帳號連到名冊上的人，就是後台的「合併」。
- **新帳號的 `name` 填 LINE 顯示名稱，撞名就留空。** 跟原本自動建人員頁、同名略過是同一個規則：同名不代表同一人，自動連上會讓新帳號拿到別人的季租身分。查不到顯示名稱時也留空（原本會拿 userId 當人員頁名稱）。
- **建立靠唯一限制，不用 `withMutex`。** `INSERT … ON CONFLICT DO NOTHING`；沒插入代表撞名或帳號已經建好。訊息數和群組清單用一句 `UPDATE` 累加合併，不讀出來再寫回。
- **拿掉 USERS 快照的傳遞。** [ADR 0009](0009-actor-users-snapshot-non-null-only.md) 把 `message-handler` 查到的記錄往下傳，是為了省一次約 0.45 秒的 Notion 查詢；本機資料庫查詢是毫秒級，`resolveTarget` 直接再查一次。USERS／People 的讀取快取、15 分鐘重載和 `/logs` 的「清除快取」按鈕也跟著拿掉（[ADR 0020](0020-pre-lock-read-cache.md) 剩季資料 60 秒那部分）。[ADR 0017](0017-track-user-always-rereads-inside-lock.md) 的「鎖內重讀」隨著 mutex 一起不需要了。

## 中間狀態：用名冊名對 Notion 人員清單

季租名單（`報名人`）和請假人（`請假人`）這時還在 Notion，值是人員清單的 page ID；`members` 不存 Notion page ID（匯入腳本的決定）。`target-resolver.ts` 用 `members.name` 查人員清單同名頁面拿 page ID，匯入時 `name` 就是人員清單的 `Name`，兩邊對得上。因此 `people-repository.ts` 這次只拿掉建頁和姓名快取，查詢名單的部分留著，等季租名單和請假搬進 Postgres 時整個刪掉。

名冊名為空的帳號不查人員清單，也**不能改用 LINE 顯示名稱去查**：撞名的人正是因此才 `name` 留空，用顯示名稱查會拿到對方的身分。

## 接受的代價

- 在這個中間狀態，後台改了 `name` 而人員清單沒跟著改，那個人就不再被認成季租成員。這個分支切換前不部署，切換前會重新匯入。
- 同樣在中間狀態：撞名檢查只看 `members`，匯入後才加進人員清單的人，會被同顯示名稱的新帳號冒用身分。
- 新帳號的名冊名直接就是 LINE 顯示名稱，名冊上會多出一列。管理員要用「合併」清掉，方向見 [`../members.md`](../members.md#管理員把-line-帳號連到名冊上的人)。
