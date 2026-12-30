import { describe, it, expect } from 'vitest';
import { refinedEnvSchema } from '../env.js';

const required = {
  LINE_CHANNEL_SECRET: 'secret',
  LINE_CHANNEL_ACCESS_TOKEN: 'token',
  NOTION_API_KEY: 'key',
  NOTION_DB_USERS: 'users',
  NOTION_DB_CALENDAR: 'calendar',
  NOTION_DB_PEOPLE: 'people',
  NOTION_DB_SEASON: 'season',
  NOTION_DB_ANNOUNCEMENT: 'announcement',
  LOGS_ACCESS_TOKEN: 'logs',
  DATABASE_URL: 'postgres://localhost/dobby',
};

const cfCredentials = { CF_ACCOUNT_ID: 'account', CF_AI_API_TOKEN: 'cf-token' };

describe('env: AI variables', () => {
  it('defaults to AI disabled, with no Cloudflare credentials needed', () => {
    const result = refinedEnvSchema.safeParse(required);

    expect(result.data).toMatchObject({
      AI_ENABLED: false,
      AI_GROUP_IDS: [],
      AI_PRIMARY_MODEL: '@cf/google/gemma-4-26b-a4b-it',
      AI_FALLBACK_MODEL: '@cf/qwen/qwen3.8-27b',
      AI_TIMEOUT_MS: 8000,
      AI_TOTAL_DEADLINE_MS: 20000,
    });
  });

  it('reads the string "false" as false', () => {
    const result = refinedEnvSchema.safeParse({ ...required, AI_ENABLED: 'false' });

    expect(result.data?.AI_ENABLED).toBe(false);
  });

  it.each(['', '1', 'TRUE', 'yes'])('rejects AI_ENABLED=%j instead of guessing', (value) => {
    const result = refinedEnvSchema.safeParse({ ...required, ...cfCredentials, AI_ENABLED: value });

    expect(result.success).toBe(false);
  });

  it('accepts AI_ENABLED=true when both Cloudflare credentials are set', () => {
    const result = refinedEnvSchema.safeParse({ ...required, ...cfCredentials, AI_ENABLED: 'true' });

    expect(result.data?.AI_ENABLED).toBe(true);
  });

  it.each([
    [{}, 'Missing: CF_ACCOUNT_ID, CF_AI_API_TOKEN'],
    [{ CF_ACCOUNT_ID: 'account' }, 'Missing: CF_AI_API_TOKEN'],
    [{ CF_AI_API_TOKEN: 'cf-token' }, 'Missing: CF_ACCOUNT_ID'],
    [{ CF_ACCOUNT_ID: '', CF_AI_API_TOKEN: 'cf-token' }, 'Missing: CF_ACCOUNT_ID'],
  ])('rejects AI_ENABLED=true with credentials %j', (credentials, message) => {
    const result = refinedEnvSchema.safeParse({ ...required, ...credentials, AI_ENABLED: 'true' });

    expect(result.error?.issues.map((issue) => issue.message)).toEqual([expect.stringContaining(message)]);
  });

  it('splits AI_GROUP_IDS on commas and drops blanks', () => {
    const result = refinedEnvSchema.safeParse({ ...required, AI_GROUP_IDS: ' C1 , C2 ,,' });

    expect(result.data?.AI_GROUP_IDS).toEqual(['C1', 'C2']);
  });
});
