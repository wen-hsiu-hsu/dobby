# AI 人設

AI 人設功能的主文件，只寫已經落地的部分；規格和 v1 範圍見 [`ai-persona/README.md`](ai-persona/README.md)。

目前使用者看不到任何差別：召喚回覆還沒接上，沒有程式會呼叫 AI 或讀取對話視窗。

## 開關與模型呼叫

- 環境變數（`AI_ENABLED`、`AI_GROUP_IDS`、`CF_*`、`AI_*`）見 [`development.md`](development.md#環境變數)。
- `callAi`（`src/services/ai/workers-ai-client.ts`）呼叫 Cloudflare Workers AI，含逾時、備用模型和錯誤分類。

## 短期對話視窗

`src/services/ai/conversation-window.ts`，只在記憶體，重啟就清空。

**誰會被寫進去**：`AI_ENABLED=true`、來源是群組、群組 ID 在 `AI_GROUP_IDS`，而且是不以 `@Dobby` 開頭的文字訊息。管理員的聊天也寫。私訊、聊天室（room）、`@Dobby` 指令、非文字訊息、沒有 userId 的訊息、查 USERS 失敗的訊息都不寫。

**每則存什麼**：`messageId`、`at`（LINE 的事件時間）、`name`、`text`、`isDobby`，不存 userId。`name` 是 USERS 的 `Custom Name`；空的、查無此人或長得像 LINE userId 時記「某人」。

**重送不重複**：同一個 `messageId` 已在視窗裡就不再寫（LINE 重送事件時會發生）。

**上限**：每群最近 30 則，超過 2 小時的讀不到（下次寫入該群時移除）。

**PII 清理**（`pii-scrub.ts`，寫入前做）：網址（有 `http(s)://`、`www.` 開頭，或網域後面接路徑；`google.com` 這種裸網域不換）換成 `[網址]`、Email 換成 `[Email]`、台灣手機（`09xx-xxx-xxx`）和市話換成 `[電話]`（`1800-2000`、`12/05` 這類時間日期不換）、連續 8 位以上數字換成 `[數字]`。只清 `text`，不清 `name`。

**收回訊息不處理**：`unsend` 事件不會動視窗，收回的訊息照樣留到被擠出 30 則或超過 2 小時。
