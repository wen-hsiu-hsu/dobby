# AI 人設

AI 人設功能的主文件，只寫已經落地的部分；規格和 v1 範圍見 [`ai-persona/README.md`](ai-persona/README.md)。

`AI_ENABLED=true` 且群組在 `AI_GROUP_IDS` 時，有人叫 Dobby 就用「厭世社畜小精靈」人設回一句，聊得熱絡時偶爾也會[自己插一句](#隨機插話)。預設關閉，關閉時（以及私訊、聊天室、名單外的群組）行為跟沒有這個功能一樣。設計取捨見 [ADR 0021](adr/0021-ai-persona-summon.md)。

## 開關與模型呼叫

- 環境變數（`AI_ENABLED`、`AI_GROUP_IDS`、`CF_*`、`AI_*`）見 [`development.md`](development.md#環境變數)。
- `callAi`（`src/services/ai/workers-ai-client.ts`）呼叫 Cloudflare Workers AI，含逾時、備用模型和錯誤分類。

## 召喚

任一成立就是召喚（`src/services/ai/trigger.ts`）：

1. `@Dobby` 開頭但不是已知指令。`@Dobby` 單獨一個字仍是自我介紹
2. 句子中間 @Dobby（LINE 的 mention，`isSelf`）
3. 文字含 `dobby`（不分大小寫）或「多比」。前綴大小寫不對的 `@dobby +1` 不是指令，也走這條
4. 引用 Dobby 的 AI 回覆（含下班台詞）。引用指令卡片不算

`message-handler.ts` 的順序是：已知指令 → 召喚 → [隨機插話](#隨機插話)。被下面的限制擋下時什麼都不回。管理員的召喚照樣回。

## 限制

`limits.ts`。次數、冷卻、額度狀態和最近的 AI 回覆 ID 存在[狀態檔](#狀態檔)，重啟後沿用；「處理中」只在記憶體。依序檢查，任一不過就不回（括號是 log 的 `reason`）：

1. LINE 重送的事件（`redelivery`）
2. 當天額度已用完（`quota-exhausted`，見下節）
3. 同一群已有一則在處理（`in-flight`），直接放棄，不排隊
4. 同一群當天已召喚 30 次（`daily-cap`）
5. 同一群距上次召喚不到 20 秒（`cooldown-group`）
6. 同一人距上次召喚不到 60 秒，跨群計算（`cooldown-user`）

次數和冷卻在決定呼叫 AI 時就記上，不管最後有沒有講話。「當天」是 UTC 日期，台灣早上 8 點換日，跟 Cloudflare 額度重置同時。

## 額度用完

`callAi` 回 `quota` 時記一行 warn `AI quota exhausted`（一天一次），當天回**一次**下班台詞（兩句隨機一句），回給觸發的那則，之後沉默到台灣早上 8 點。下班台詞送失敗（`outcome: reply-failed`、`reason: quota-exhausted`）不算回過，下一次召喚再回：

- 「Dobby 下班了。真的下班了，Dobby 第一次這麼感動。」
- 「Dobby 今天的腦袋用完了，明天再聊。報名功能還醒著，放心。」

## 隨機插話

不是召喚的群組訊息（已知指令不算）會走 `maybeInterject`（`responder.ts`）。範圍和數字是 [plan-v2](ai-persona/plan-v2.md) Q4，取捨見 [ADR 0025](adr/0025-interjection-and-mood.md)。

全部成立才擲骰（`interjection.ts`），擲骰沒過不記 log：

- 不在台灣時間 23:00～08:00。
- 觸發訊息和它前面 2 則（不算 Dobby 的）都沒命中 `content-filter.ts` 的敏感話題或心情低落詞。「累」「走了」刻意不列。
- 最近 10 分鐘至少 5 則別人的訊息。
- Dobby 30 分鐘內沒有 AI 回覆。指令回覆不算，因為指令不進視窗。
- 擲骰：`random() < 0.03 × 心情倍數`（見下面心情）。

擲骰過了再查 `limits.ts` 的 `claimInterjection`，不過就記 `skipped`、`reason: interject-limit`：

- 不是 LINE 重送的事件，當天額度沒用完，這群沒有召喚或插話在處理（跟召喚共用同一個「處理中」）。
- 距上次插話至少 2 小時，當天插話不到 2 次（「當天」同召喚，是 UTC 日期）。
- 上次嘗試沒送出（`[沉默]`、送出前檢查丟掉、AI 或 LINE 錯誤）後 10 分鐘內不再試。這 10 分鐘只在記憶體。

只有真的送出才算一次插話（次數和時間存在[狀態檔](#狀態檔)），不計入召喚的每日 30 次。插話用觸發那則訊息的 replyToken 送出、**不帶引用**，上限 30 字（system prompt 和送出前檢查都用 30），prompt 多一行「沒人叫 Dobby，是 Dobby 自己想插一句話」。插話遇到額度用完只記下額度狀態，不回下班台詞。送出的插話跟 AI 回覆一樣記進視窗和「最近的 AI 回覆」，所以引用它也算召喚。

## 心情

`mood.ts`，召喚和插話都會在 prompt 的「目前狀態」放一行 `心情：<心情>（<提示>）`，提示文字照 `model-test/prompt.mjs` 的 `MOOD_HINTS`。一次只取一種，依序：

| 心情 | 條件（台灣時間） | 插話倍數 |
|---|---|---|
| 厭世 | 週一 | ×0.5 |
| 難得開心 | 週六，或觸發訊息含「謝謝」「感謝」「謝啦」 | ×1.5 |
| 平靜 | 其他 | ×1 |

額度用完（規格的「下班」）時不呼叫 AI，所以不是一種心情。召喚不擲骰，心情只改 prompt。

## Prompt 與送出前檢查

`prompt.ts`：system prompt 是[規格](ai-persona/spec-v1.md) 8.1 原文（40 字）。user prompt 只有現在時間、[心情](#心情)、群組近況與假日（見下節）、Dobby 最近說過的話（視窗裡的，最多 20 句）、[群組記憶](#群組記憶)、最近 50 則聊天（最後一則是觸發訊息；別人的訊息前面帶台灣時間的日期時刻，例如 `12/27 14:05 阿凱：…`，Dobby 的行不帶）和結尾指示，不帶任何 LINE ID。每則訊息在 prompt 裡截到 100 字（理由見 ADR 0021「已知取捨」）。

`reply-guard.ts` 依序處理模型回覆（括號是丟掉時的 `reason`）：

1. 去掉 `<think>`、開頭的「Dobby：」、包住整句的引號
2. 含 `[沉默]`（括號裡多了字也算，例如 `[Dobby 沉默]`）或空字串就不回（`ai-silent`）
3. 多行接成一行、去掉 emoji
4. 超過 40 字（插話是 30 字）時在上限內最後一個「。！？…」截斷，剩不到 6 字就不回（`guard-too-long`）
5. 簡體字加中國用語命中 2 個以上就不回（`guard-simplified`）。字表照搬 `model-test/run.mjs`，其中「迎」繁體也用，算一個命中
6. 跟視窗裡 Dobby 最近 20 句（跟 prompt 裡要模型避開的句數相同）的任一句 bigram Jaccard ≥ 0.6 就不回（`guard-similar`）

召喚的回覆帶引用（quoteToken），插話不帶。送成功的回覆寫進視窗，LINE 的訊息 ID 記在「最近的 AI 回覆」（最多 50 筆、24 小時）供第 4 種召喚判斷。

AI 呼叫的時限 `AI_TOTAL_DEADLINE_MS` 從事件開始處理起算；查完發話者之後，AI 路徑不等 Notion。

## 群組近況與假日

召喚和插話時 prompt 的「目前狀態」在現在時間和心情後面多出這幾行。資料由排程算好放在記憶體（`src/services/ai/context.ts`），AI 路徑不打 Notion 也不打外部 API；抓取時間和失敗處理見 [schedulers.md](schedulers.md#ai-群組近況與假日)。重啟後到第一次抓到之前沒有這幾行。

- 群組近況：「下次打球：1/2（六），零打剩 3 個名額，請假 2 人。」，場地暫停週是「這週六場地暫停，不打球。」。只有數字，沒有人名。超過 1 小時沒更新成功，或下週六查不到活動／季資料時，這行不放。
- 假日：今天起 30 天內（含第 30 天）的假日併成一行「近期假日：1/1（五）中華民國開國紀念日」；`補行上班日` 另外一行「1/9（六）補行上班」。沒有就不放。

## 群組記憶

`src/services/ai/memory.ts`，存在[狀態檔](#狀態檔)，每個 AI 群組一份。設計理由見 [ADR 0024](adr/0024-group-memory.md)。

- 每條有固定編號（刪掉後不重排、不重用）、內容（最多 50 字，存之前做 PII 清理，管理員加的也一樣）、儲存時間、來源（`ai`／`admin`）。最多 40 條，不會過期。
- 召喚和插話時全部放進 prompt，在「最近的聊天」前面，例如 `- （12/20 記）阿凱說要買新拍`。沒有記憶就不放這段。
- **每日整理**（排程見 [schedulers.md](schedulers.md#ai-群組記憶整理)）：把上次整理之後的對話（最多 200 則）和目前全部記憶送給 AI，要它列出要新增的幾條。prompt 要它排除查得到的資訊（報名、請假、名額、付款、欠款、場地、活動時間、假日、天氣）、system prompt「絕對不虧」清單的個人資訊、個資、Dobby 自己說的話和已有的記憶。程式只讀「-」開頭的行（「- （無）」和分隔線不算）、每次最多 5 條、每條截到 50 字、跟現有記憶完全相同的略過。AI 只新增，不改不刪。每個模型的逾時是 30 秒、整次 70 秒（召喚是 8 秒、20 秒），因為輸入最多 200 則、也沒有 replyToken 在等。
  - 上次整理之後只有 Dobby 說話、或已經 40 條：不呼叫 AI。
  - AI 呼叫失敗：這段對話留到隔天一起整理（超過 200 則的較舊訊息會被擠掉）。
  - 模型不一定照 prompt 做，記錯的由管理員用 `@Dobby 忘記` 刪掉。
- 管理員用私訊的 `@Dobby 記憶`／`忘記`／`記住` 查看和修改，見 [commands.md](commands.md#群組記憶)。

## Log

每次召喚、每次擲骰過了的插話記一行 info `AI responder`：`trigger`（`summon`／`interject`）、`outcome`（`replied`／`reply-failed`（LINE 回覆送失敗，例如 replyToken 已失效）／`silent`／`skipped`／`off-duty-notice`）、`reason`（上面的代號，或 `ai-error:<kind>`）、`model`、`usedFallback`、`latencyMs`、`promptTokens`、`completionTokens`、`neurons`。不記訊息、回覆、prompt、userId、groupId（[ADR 0005](adr/0005-purpose-context-layered-on-reqid.md)）；回覆文字只會跟其他回覆一樣出現在 debug 的 `LINE reply payload`。

每日整理每個群組記一行 `AI memory summary`，`outcome` 是：

- `added`（info）：AI 回應了，`added` 是新增幾條（AI 回「（無）」時是 0），另有 `total`、`model`、`usedFallback`、`latencyMs`、`neurons`。
- `nothing-new`（info）：上次整理後沒有別人說話，沒呼叫 AI。
- `full`（warn）：已滿 40 條。呼叫前就滿的沒呼叫 AI；整理到一半滿的帶著跟 `added` 一樣的欄位。
- `ai-error`（warn）：帶 `kind`、`model`。

不記記憶內容和 groupId。

## 品質檢查

用正式的 prompt 跑模型測試情境（只呼叫 Cloudflare；加 `--dry-run` 就不呼叫）：

```bash
CF_ACCOUNT_ID=... CF_API_TOKEN=... npx tsx docs/ai-persona/model-test/run.mjs --v1 --models qwen,gemma
```

情境 `14-long-chat-memories` 是 50 則聊天加 40 條記憶，跟 `13-long-chat` 比延遲和用量。每日整理的 prompt 另外用假對話測會不會記下不該記的事：

```bash
CF_ACCOUNT_ID=... CF_API_TOKEN=... npx tsx docs/ai-persona/model-test/summary.mjs --runs 3
```

## 對話紀錄（視窗）

`src/services/ai/conversation-window.ts`，存在[狀態檔](#狀態檔)，重啟後讀回。

**誰會被寫進去**：`AI_ENABLED=true`、來源是群組、群組 ID 在 `AI_GROUP_IDS` 的文字訊息，以及 Dobby 自己的 AI 回覆（`isDobby`）。管理員的聊天也寫。`@Dobby` 開頭但不是已知指令的訊息去掉 `@Dobby` 後寫入。私訊、聊天室（room）、已知的 `@Dobby` 指令和指令的回覆、非文字訊息、沒有 userId 的訊息、查 USERS 失敗的訊息都不寫。

**每則存什麼**：`messageId`、`at`（LINE 的事件時間）、`name`、`text`、`isDobby`，不存 userId。`name` 是 USERS 的 `Custom Name`；空的、查無此人或長得像 LINE userId 時記「某人」。

**重送不重複**：同一個 `messageId` 已在視窗裡就不再寫（LINE 重送事件時會發生）。

**上限**：每群最近 200 則，超過 90 天的讀不到（下次寫入該群時移除）。

**PII 清理**（`pii-scrub.ts`，寫入前做）：網址（有 `http(s)://`、`www.` 開頭，或網域後面接路徑；`google.com` 這種裸網域不換）換成 `[網址]`、Email 換成 `[Email]`、台灣手機（`09xx-xxx-xxx`）和市話換成 `[電話]`（`1800-2000`、`12/05` 這類時間日期不換）、連續 8 位以上數字換成 `[數字]`。只清 `text`，不清 `name`。

**收回訊息不處理**：`unsend` 事件不會動視窗，收回的訊息照樣留到被擠出 200 則，或超過 90 天後該群有新訊息時移除。

## 狀態檔

`src/services/ai/state-store.ts`。上面的限制狀態（含插話次數與時間）、每群的對話紀錄和群組記憶寫在一個 JSON 檔 `AI_STATE_PATH`（預設 `/app/data/dobby-ai-state.json`，docker volume `data`），帶 `version` 欄位。設計理由見 [ADR 0023](adr/0023-ai-state-file.md)。

- 有改動後 2 秒內寫一次（先寫 `.tmp` 再 rename）；SIGTERM／SIGINT 時在結束前再寫一次。
- `AI_ENABLED=true` 時啟動讀一次；`false` 時不讀也不寫。
- 檔案壞掉、版本或格式不對、讀不到：記 warn（`AI state invalid, starting empty`／`AI state unreadable, starting empty`）從空狀態開始。寫不進去記 warn `AI state write failed`。
- 內容有群組聊天原文、群組記憶和 LINE ID：檔案本身不進 `/logs`、git、任何備份。但 `@Dobby 記憶`／`忘記`／`記住` 的回覆全文跟其他回覆一樣會出現在 debug 的 `LINE reply payload`（Pi 是 `LOG_LEVEL=debug`），也就會進 `/logs` 和 R2。
