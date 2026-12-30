# AI 狀態寫進一個檔案

> 後續變更：見 [ADR 0024](0024-group-memory.md)（狀態檔加上群組記憶 `memories`，用 `default` 不升版本）
>
> 後續變更：見 [ADR 0025](0025-interjection-and-mood.md)（`limits` 加上插話次數 `interjections`，同樣用 `default`）

讓 Dobby 重啟（含每次部署）後還記得冷卻、今日次數、額度狀態和群組聊過的話。行為見 [`../ai.md`](../ai.md#狀態檔)，以下是決定了什麼、為什麼。推翻 [ADR 0021](0021-ai-persona-summon.md) 的「狀態全在記憶體」。

## 決定

- **一個型別化物件、一個 JSON 檔**（`src/services/ai/state-store.ts` 的 `AiState`，路徑 `AI_STATE_PATH`，放在 docker volume `data`）。`limits.ts` 和 `conversation-window.ts` 直接讀寫這個物件、改完呼叫 `markDirty()`，沒有另外的快照／匯入函式。資料量是一個群組最多 200 則訊息，不需要資料庫。
- **groupId、userId 存原始值，不雜湊**（不照 [規格](../ai-persona/spec-v1.md) 7.4 的 HMAC）。檔案本來就有顯示名稱和聊天原文，雜湊 ID 沒有多保護什麼；之後的每日整理和隨機插話要拿原始 groupId 對 `AI_GROUP_IDS`。
- **有改動後 2 秒寫一次，期間的改動併在一起**，不是「最後一次改動後 2 秒」：群組一直有人講話時，後者會一直延後。
- **先寫 `.tmp` 再 rename，而且是同步寫**。rename 是原子的，寫到一半當掉時舊檔還在。同步是為了只有一條寫入路徑：非同步寫入會跟關機前的同步寫入搶同一個暫存檔。代價是寫檔那一下卡住 event loop。
- **關機時在 `process.exit()` 前寫**，不是收到 SIGTERM 時：同步 R2 log 的那幾秒 server 還在收 webhook。crash 或 SIGKILL 最多丟最後 2 秒。
- **只有 `AI_ENABLED=true` 才讀檔和寫檔**，啟動時在 `listen` 之前讀一次。
- **讀不到、不是 JSON、形狀或版本不對，記 warn、從空狀態開始**，不讓 bot 起不來（報名請假跟 AI 是同一個 process）。warn 不附解析錯誤：`JSON.parse` 和 zod 的訊息可能引用檔案內容，也就是聊天原文和 LINE ID。
- **「這個群組正在處理中」不存**。重啟前在跑的呼叫已經不在了，存下來那個群組會永遠 `in-flight`。

## 已知取捨

- **壞檔不保留**：從空狀態開始後，下一次寫入就蓋掉原檔。
- **之後在 `AiState` 加欄位，schema 要給 `default` 或 `optional`**。否則舊檔整份驗證失敗，冷卻和聊天紀錄全部清空。回滾到舊版程式時，它不認得的欄位會在下一次寫入時消失。
- **聊天原文落在磁碟上**。超過 90 天的訊息要等那個群組有新訊息才移除，沒有新訊息的群組（例如移出 `AI_GROUP_IDS`、或 `AI_ENABLED` 改回 `false`）會一直留著。檔案不在 `logs/` 裡，所以 `/logs` 讀不到、R2 log 同步不會帶走；`data/` 也不進 git 和 docker image。
