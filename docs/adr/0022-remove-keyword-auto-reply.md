# 0022：移除關鍵字自動回覆

2026-12-26 決定移除。以前的關鍵字自動回覆（`src/data/auto-reply.json`，`includes()` 比對）連同 `services/auto-reply.ts`、轉換腳本和 Dockerfile 的 `COPY src/data` 一起刪掉。

**為什麼**

- AI 人設（[ADR 0021](0021-ai-persona-summon.md)）上線後，叫 Dobby 的訊息由 AI 回。固定台詞的關鍵字回覆只剩「太無趣」這個理由，留著還會在一般聊天裡插話。
- 使用者要的是「看群組反應再決定加什麼」，所以移除是為了讓 AI 那一套單獨驗證，不是為了省程式碼。

**後果**

- 不在 AI 群組裡的聊天（沒列進 `AI_GROUP_IDS` 的群組、私訊、`AI_ENABLED=false` 時）一律沉默，不會再有「喔不」之類的台詞。
- 管理員的聊天不再需要「略過自動回覆」的分支，流程少一段。
- 一般聊天還是會寫 `Processing event` 和 `Message classified`（`isCommand: false`），`/logs` 仍分得出「對話」。舊 log 檔裡的 `Auto-reply lookup` 字串仍被認得，讓舊資料顯示正確。
- LINE Official Account Manager 的「自動回應訊息」要維持關閉，否則 LINE 會自己回一般聊天，這個開關不在程式裡（見 [overview.md](../overview.md)）。

**不這樣做會怎樣**

- 留著 `auto-reply.json` 又要 AI 上線：非 AI 群組裡命中關鍵字的聊天（管理員除外）都會繼續得到固定台詞，跟使用者要的「安靜」相反。
- 只關掉不刪：死碼會留在 `message-handler.ts` 的流程裡，之後改 handler 的人要跟著看一段不會執行的分支。

**如果要改回來**：從 git 歷史拿回 `src/data/auto-reply.json`、`services/auto-reply.ts` 和 `scripts/convert-auto-reply.mjs`，再接回 `message-handler.ts` 的尾端，並把 Dockerfile 的 `COPY src/data ./src/data` 加回 runtime 階段。否則 Pi 上的容器啟動時會因為讀不到規則檔而 crash。原始資料是 CSV，不在 repo 裡。
