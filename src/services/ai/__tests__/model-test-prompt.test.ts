import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { systemPrompt } from '../prompt.js';

const dryRun = (...flags: string[]) =>
  execFileSync(
    process.execPath,
    ['--import', 'tsx', 'docs/ai-persona/model-test/run.mjs', '--dry-run', ...flags],
    { encoding: 'utf8' },
  );

describe('model-test/run.mjs --v1', () => {
  it('runs every scenario through the v1 prompt, offline', () => {
    const [system, user] = dryRun('--v1').split('=== 第一個情境的 user 訊息 ===\n');

    expect(system).toContain(systemPrompt());
    expect(user).toContain('現在時間：12/23（三）20:15');
    expect(user).toContain('12/23 20:14 阿明：今天好無聊\n12/23 20:15 阿明：你在幹嘛\n');
    expect(user).not.toContain('心情');
  }, 30_000);
});
