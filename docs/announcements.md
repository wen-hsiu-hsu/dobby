# 公告與付款方式

公告內文和付款方式存在 Postgres（`migration/hetzner` 分支起；正式環境切換前仍讀 Notion）。資料先由 Notion 匯入腳本寫入，之後管理員在[後台](development.md#後台的操作行為)改，改完下一次下指令就是新內容。

## 資料在哪

| 表 | Repository | 內容 |
|----|------------|------|
| `announcements`（`key`、`body_markdown`） | `src/services/db/announcement-repository.ts` | 公告內文 |
| `payment_methods`（`name`、`account`、`note`、`sort_order`） | `src/services/db/payment-method-repository.ts` | 付款方式，依 `sort_order`、`id` 排序 |

| `key` | 用途 |
|-------|------|
| `NEWS_TEMPLATE` | [`@Dobby 公告`](commands.md#查看公告) 的模板；`@Dobby season` 的 `{NEW_SEASON_NEWS}` 也是這篇 |
| `NEW_SEASON` | [`@Dobby season`](commands.md#產生新一季公告) 的模板 |
| `PAYMENT_V2` | 付款方式列表下方的補充說明，可以沒有這筆 |
| `INTRODUCE` | `@Dobby` 自我介紹 |
| `WELCOME_MESSAGE` | 機器人加入群組（`join`）和新成員加入群組（`memberJoined`）的歡迎訊息 |

## 內文格式

`body_markdown` 由 `src/services/markdown.ts` 解析。它不是完整的 Markdown：**一行就是 LINE 訊息的一行，空行就是空行**，只有下面的寫法有特別意思，其他（`*`、`+`、`**粗體**`、連結語法、`1.` 編號…）照字面送出。

| 寫法（行首） | bot 的輸出 |
|------|------|
| `# 標題`、`## `、`### ` | 公告卡的段落小標；純文字只留字。只有 `#`、沒有字是一個段落邊界。標題裡的 `<br>` 是換行 |
| `---` | 段落邊界；純文字是 `—`。它**不會**切 `season` 的訊息，那要單獨一行 `————————` |
| `- 文字`（可縮排） | `• 文字` |
| `- [ ] 文字`、`- [x] 文字` | `☐ 文字`、`☑ 文字` |
| `\`（縮排後） | 拿掉一個反斜線，後面照字面（`\- 不是清單`） |
| GFM 表格 | 純文字不輸出；`season` 卡片依欄名畫（見 [commands.md](commands.md#產生新一季公告)） |

- 緊接在標題行下面的縮排行是那個標題的內容，公告卡裡少縮兩格。
- 整篇開頭和結尾的空行會去掉。
- 表格要頂格寫（縮排的表格不顯示），相鄰兩個表格中間空一行。標題列每格都空代表沒有標題列。儲存格裡的 `<br>` 是換行，`|` 寫成 `\|`，`\` 寫成 `\\`。
- `{PAYMENT_V2}` 和 `————————` 單獨一行時才有整塊的效果（付款列、切訊息），規則見 [commands.md](commands.md#產生新一季公告)。

## 付款方式

`name`、`account`、`note` 三欄，`account`、`note` 可以空著。`account` 有值的那格在付款卡上有「複製」按鈕，複製原字串。`PAYMENT_V2` 公告的文字接在列表下方。沒有任何付款方式時，只回那段文字；兩者都沒有時回「付款資訊為空」。

## Placeholder

`WELCOME_MESSAGE` 和 `INTRODUCE` 的下列字樣在發送時換成 LINE textV2 mention：

| Placeholder | 替換為 |
|-------------|--------|
| `{NEW_FRIEND}` | 新加入群組的成員（memberJoined 事件） |
| `{USER}` | 觸發指令的使用者 |
| `{MANAGER}` | `is_admin = true` 的管理員。發送時要查一次 USERS 取得管理員的 userId（`findAdmin()`，不論內容有沒有用到這個 placeholder 都會查）；有多位管理員時只取查詢結果的第一筆，順序不保證 |

`NEWS_TEMPLATE`、`NEW_SEASON` 的變數見 [commands.md](commands.md)。
