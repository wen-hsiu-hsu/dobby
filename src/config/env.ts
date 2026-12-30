import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  LINE_CHANNEL_SECRET: z.string().min(1),
  LINE_CHANNEL_ACCESS_TOKEN: z.string().min(1),
  NOTION_API_KEY: z.string().min(1),
  NOTION_DB_USERS: z.string().min(1),
  NOTION_DB_CALENDAR: z.string().min(1),
  NOTION_DB_PEOPLE: z.string().min(1),
  NOTION_DB_SEASON: z.string().min(1),
  NOTION_DB_ANNOUNCEMENT: z.string().min(1),
  DATABASE_URL: z.string().min(1),
  LOGS_ACCESS_TOKEN: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.string().default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DOBBY_GROUP_IDS: z
    .string()
    .default('')
    .transform((val) =>
      val
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
    ),
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET_NAME: z.string().optional(),
  // 沒設定時邏輯層（log-upload.ts）用 NODE_ENV 當預設，不在這裡塞 default。
  R2_LOG_PREFIX: z.string().optional(),
  R2_LOG_SYNC_INTERVAL_MINUTES: z.coerce.number().int().positive().optional(),
  // 不用 z.coerce.boolean()：它會把字串 "false" 轉成 true。
  AI_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  AI_GROUP_IDS: z
    .string()
    .default('')
    .transform((val) =>
      val
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
    ),
  CF_ACCOUNT_ID: z.string().optional(),
  CF_AI_API_TOKEN: z.string().optional(),
  AI_PRIMARY_MODEL: z.string().min(1).default('@cf/google/gemma-4-26b-a4b-it'),
  AI_FALLBACK_MODEL: z.string().min(1).default('@cf/qwen/qwen3.8-27b'),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  AI_TOTAL_DEADLINE_MS: z.coerce.number().int().positive().default(20000),
  AI_STATE_PATH: z.string().min(1).default('/app/data/dobby-ai-state.json'),
});

// R2 四個核心變數（帳號、金鑰、bucket）必須「全部有值」或「全部沒值」——
// 避免只設了一部分卻沒注意到，導致功能看似啟用實際上呼叫 S3 API 時才炸開。
const R2_CORE_VARS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'] as const;

const schemaWithR2Refine = envSchema.superRefine((val, ctx) => {
  const present = R2_CORE_VARS.filter((key) => !!val[key]);
  if (present.length === 0 || present.length === R2_CORE_VARS.length) return;

  const missing = R2_CORE_VARS.filter((key) => !val[key]);
  ctx.addIssue({
    code: 'custom',
    message: `R2 log sync is partially configured — set all of ${R2_CORE_VARS.join(', ')} or none. Missing: ${missing.join(', ')}`,
    path: ['R2_ACCOUNT_ID'],
  });
});

const AI_REQUIRED_VARS = ['CF_ACCOUNT_ID', 'CF_AI_API_TOKEN'] as const;

export const refinedEnvSchema = schemaWithR2Refine.superRefine((val, ctx) => {
  if (!val.AI_ENABLED) return;
  const missing = AI_REQUIRED_VARS.filter((key) => !val[key]);
  if (missing.length === 0) return;

  ctx.addIssue({
    code: 'custom',
    message: `AI_ENABLED=true requires ${AI_REQUIRED_VARS.join(' and ')}. Missing: ${missing.join(', ')}`,
    path: [missing[0]!],
  });
});

export type Env = z.infer<typeof envSchema>;

const result = refinedEnvSchema.safeParse(process.env);

if (!result.success) {
  console.error('Invalid environment variables:');
  console.error(result.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = result.data;
