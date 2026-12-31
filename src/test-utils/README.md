# test-utils

測試輔助工具，讓 bot 測試更簡單。

## createTestBot

用一行指令驅動 bot，直接取得 LINE 回傳訊息。

### 基本用法

每個使用 `createTestBot` 的測試檔案開頭需要這行 mock 宣告：

```ts
vi.mock('../config/line.js');
```

每則訊息都會查發話者的[成員](../../docs/members.md)記錄，所以這些檔案也要接測試資料庫、放進成員（見下方「資料庫」）：

```ts
useTestDatabase();
beforeEach(() => seedMembers(ALICE, BOB));
```

然後在測試中：

```ts
import { replyText } from '../../../test-utils/index.js';

const bot = createTestBot();
const messages = await bot.run('@Dobby +1', { userId: 'user-alice' });

// 直接看訊息內容——不要假設 messages[0] 一定有 .text：報名／請假的回覆現在
// 多半是 Flex 卡片（type: 'flex'），沒有 .text 欄位，只有 .altText。
expect(replyText(messages[0])).toContain('報名成功');

// 確認資料庫寫入的結果
expect((await readRoster(date)).guests).toEqual([['Alice', 1]]);
```

### `replyText(message)`

`src/test-utils/reply-text.ts`。`text`/`textV2` 訊息回傳 `.text`，`flex` 訊息回傳 `.altText`（卡片的精簡文字版；狀態卡的規則見 `src/commands/registration/flex-status-card.ts` 的 `buildStatusCardAltText`，指令清單卡、名單卡見 ADR 0012、0013）。讓測試不用關心某個分支現在是純文字還是卡片，繼續用字串斷言內容；其他訊息型別會 throw，提醒你這個型別還沒被涵蓋。

**什麼時候不夠、要直接斷言卡片 contents**：`replyText()` 只看得到 altText 這一段精簡文字，卡片本身的徽章底色（`badgeColor`）、徽章圖示（`badgeIcon`）不會反映在 altText 裡——handler 把這兩個參數接錯，altText 斷言不會失敗。要驗證這類「卡片專屬」的欄位，得直接讀 `messages[0].contents`（`messagingApi.FlexBubble`），照卡片的巢狀 box/contents 結構往下找。`src/commands/registration/__tests__/flex-status-card.test.ts` 有一組導覽用小工具（`heroTitleRow`、`guestSectionRows` 等）；跨測試檔共用的版本在 `src/commands/registration/__tests__/card-nav.ts`（`cardHeroSummary`、`guestRows`），`registration-handler.test.ts`／`leave-handler.test.ts` 的每個結束分支都用它斷言徽章顏色／圖示／標題／副標題。名單卡（欠費、報名人）的版本在 `src/commands/__tests__/name-list-nav.ts`（`heroTitleOf`、`listNamesOf`）。

### UserContext

```ts
await bot.run('@Dobby +1', {
  userId: 'user-alice',      // 必填，對應 members.line_user_id
  displayName: 'Alice',      // 選填
  groupId: 'group-123',      // 選填，模擬群組訊息
  messageId: 'm-1',          // 選填，預設 'msg-1'
  mention: { mentionees: [] }, // 選填，LINE 的 mention 物件
  quotedMessageId: 'sent-1', // 選填，模擬引用回覆
  isRedelivery: true,        // 選填，預設 false
});
```

`replyMessage` 的 mock 每次回傳 `{ sentMessages: [{ id: 'sent-<n>' }] }`，`<n>` 從 1 起，每個 `createTestBot()` 各自計數。

---

## 資料庫

bot 的資料都在 Postgres。會讀寫資料庫的測試檔在最上層呼叫一次 `useTestDatabase()`，再用 `seedMembers`／`seedSeason`／`seedActivity`／`seedAnnouncements`／`seedPaymentMethods` 放資料（`src/test-utils/database.ts`）：

```ts
import { ALICE, seedAnnouncements, seedMembers, useTestDatabase } from '../test-utils/database.js';

useTestDatabase();

await seedMembers(ALICE, { lineUserId: 'user-boss', isAdmin: true });
await seedAnnouncements({ INTRODUCE: '嗨，我是 {MANAGER} 的小幫手' });
```

`ALICE` 是 `user-alice`（名冊名 `Alice`），`BOB` 只在名冊上。`seedEventSeason()` 放下週六那一季（成員是這兩人、3 面場），報名／請假的測試要先放它和 `seedActivity()`，不然回「找不到季租資料」或「找不到 … 的活動」。清表前會先等沒人 await 的寫入結束（例如上一個測試背景跑的 `trackUser`），不然它可能寫進清空後的表。

斷言名單用 `readRoster(date)`（零打的 `[人, 序號]` 和請假人）。要讓寫入卡在列鎖上，用 `holdActivityLock(date)`：它從另一條連線鎖住活動列，回傳放鎖的函式。

每個測試檔有自己的資料庫（從依 `db/schema.sql` 建好的範本複製），每個測試前清空。伺服器由 `global-setup.ts` 準備：設了 `TEST_DATABASE_URL` 就用那一台（帳號要能建資料庫，CI 用這個），沒設就自動起一個名為 `dobby-test-db` 的 Docker 容器（`127.0.0.1:55432`，資料放記憶體，不用時 `docker rm -f dobby-test-db`）。Docker 沒開的話，只有用到資料庫的測試檔會失敗。

不需要真的資料庫的測試（手動 mock repository 的那種）mock `services/db/*-repository.js` 就好。
