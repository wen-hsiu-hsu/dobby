# 成員（`members`）

LINE 帳號和球員名冊合成一張 Postgres 表 `members`，取代 Notion 的 USERS 和「人員清單」的帳號、姓名部分。一列是一個人：有的只在名冊上（沒連 LINE 帳號），有的只有 LINE 帳號（還沒有名冊名），多數兩邊都有。為什麼合成一張表、季租身分目前怎麼對，見 [ADR 0027](adr/0027-members-table.md)。

**Repository：** `src/services/db/member-repository.ts`　**建立邏輯：** `src/services/user-management.ts`

## 欄位

| 欄位 | 用途 |
|------|------|
| `line_user_id` | LINE userId，不重複。空的代表只在名冊上 |
| `name` | 名冊名，不重複。報名顯示、管理員用 `@名字` 代人操作都用它 |
| `line_display_name` | LINE 顯示名稱。建立時寫入（查不到時填 userId），之後由[每週排程](schedulers.md#顯示名稱批次更新)同步 |
| `is_admin` | 管理員：可執行管理員指令、代他人操作。在後台勾選 |
| `line_groups`、`line_rooms` | 這個帳號出現過的群組／聊天室 ID |
| `message_count` | 在群組／聊天室發的文字訊息數。貼圖、圖片、一對一私訊、加入群組都不計 |

## 什麼時候建立

- **加入 bot 所在的群組／聊天室**（`memberJoined`）：不用等發言，`message_count` 是 0。
- **在群組／聊天室第一次發言**：涵蓋 bot 進群前就在的人，以及加入時寫入失敗的人。一般訊息是背景建立；第一則訊息就是指令時，`message-handler.ts` 會先等建立完成再處理，否則第一個指令必定回「找不到您的帳號」（請假是「找不到您的資料」）。多花的時間是一次 LINE profile 查詢加幾句 SQL。
- 一對一私訊不建立。

同一個人的兩個事件同時到（加入後馬上發言）：`line_user_id` 的唯一限制讓它只會有一列，兩次都會記到，不需要 mutex。

## 名冊名

- 新帳號的 `name` 是建立當下的 LINE 顯示名稱。
- 這個名稱已經有別的成員在用時，`name` 留空並記 warn `Roster name already taken, left empty`（`/logs` 顯示為降級）。不自動連到同名的人：同名不代表同一人，連錯會讓新帳號拿到對方的季租身分和請假權限。
- 查不到顯示名稱時 `name` 留空。
- 之後 LINE 改名不會改 `name`，要改由管理員在後台改。

`name` 空著的帳號可以報零打（顯示 LINE 名稱）。

## 管理員把 LINE 帳號連到名冊上的人

新帳號其實是名冊上已經有的人時（名冊是本名、LINE 是暱稱，或撞名而 `name` 空著）：在後台「成員」打開**新帳號**那一筆，按「合併到另一位成員」，選名冊上的那個人。

方向不能反：合併後的名冊名以你**選的**那位為準，LINE 帳號以你**打開的**那位為準。反過來做會把名冊名換成 LINE 顯示名稱。

## 季租身分

季租身分看 `season_members`，後台在季租紀錄的「報名成員」增減；報名、請假都用它判斷。

匯入後才加進 Notion 人員清單的人不在 `members` 裡，`@名字` 代報找不到他。重跑匯入腳本會清空所有表再重灌（[scripts/migrate-from-notion](../scripts/migrate-from-notion/README.md)），bot 收到的報名和請假、自己建的成員列和後台的改動都會消失。
