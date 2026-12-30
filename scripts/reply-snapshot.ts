/**
 * 把唯讀指令的回覆印成 JSON，比對兩個版本的回覆是否一樣（例如 main 讀 Notion、分支讀 Postgres）。
 *
 *   npx tsx scripts/reply-snapshot.ts @Dobby news payment "season 2027Q1" participants next owe
 *
 * 參數是 `@Dobby` 後面的字（`@Dobby` 本身是自我介紹）。不會送出任何 LINE 訊息：replyMessage 換成
 * 收集器、token 是假的，對外請求只放行 Notion 的讀取。只 import main 上也有的模組，同一支兩邊跑。
 * 輸出有真名，存在 repo 外面。
 */

// 要在任何 src 模組之前設好：env.ts 載入 .env 時不會蓋掉已經有值的變數
process.env['LINE_CHANNEL_ACCESS_TOKEN'] = 'reply-snapshot-never-sends';
process.env['NODE_ENV'] = 'production';
process.env['LOG_LEVEL'] = 'fatal'; // log 寫到 stdout，不能混進 JSON

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const reads = method === 'GET' || (method === 'POST' && url.pathname.endsWith('/query'));
  if (url.hostname === 'api.notion.com' && reads) return realFetch(input, init);
  console.error(`reply-snapshot 擋下 ${method} ${url.hostname}${url.pathname}`);
  return Promise.reject(new Error('blocked by reply-snapshot'));
};

const { lineClient } = await import('../src/config/line.js');
const { parseCommand } = await import('../src/commands/command-parser.js');
const { routeCommand } = await import('../src/commands/command-router.js');
const { CommandType } = await import('../src/types/commands.js');

const READ_ONLY = new Set<string>([
  CommandType.INTRODUCE,
  CommandType.NEWS,
  CommandType.PAYMENT,
  CommandType.SEASON_ANNOUNCEMENT,
  CommandType.PARTICIPANTS,
  CommandType.NEXT_EVENT,
  CommandType.OWE,
  CommandType.COMMAND_LIST,
]);

const commands = process.argv.slice(2).map((arg) => {
  const text = arg === '@Dobby' ? arg : `@Dobby ${arg}`;
  const command = parseCommand(text);
  if (!command || !READ_ONLY.has(command.type)) {
    console.error(`不是唯讀指令：${arg}`);
    process.exit(1);
  }
  return { arg, text, command };
});
if (commands.length === 0) {
  console.error('用法：npx tsx scripts/reply-snapshot.ts @Dobby news payment "season 2027Q1"');
  process.exit(1);
}

const replies: Record<string, unknown[]> = {};
for (const { arg, text, command } of commands) {
  const sent: unknown[] = (replies[arg] = []);
  lineClient.replyMessage = async ({ messages }) => {
    sent.push(...messages);
    return { sentMessages: [] };
  };
  const event = { replyToken: 'snapshot', message: { text }, source: { type: 'group', userId: 'U-reply-snapshot' } };
  await routeCommand(command, event, true);
}

// 資料庫連線池還開著，寫完直接結束
process.stdout.write(`${JSON.stringify(replies, null, 2)}\n`, () => process.exit(0));
