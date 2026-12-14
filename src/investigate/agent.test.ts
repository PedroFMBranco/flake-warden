import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAgent } from './agent.ts';

test('an agent turn that hits the time cap has an unknown cost, not zero', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'fw-agent-'));
  const savedPath = process.env.PATH;
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 30\n');
  chmodSync(join(bin, 'claude'), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
  try {
    const turn = await claudeAgent({ model: 'sonnet', budgetUsd: 1, timeoutMs: 200 }).run('fix it', { cwd: bin });
    assert.equal(turn.costUsd, null);
    assert.match(turn.error ?? '', /hit the time cap/);
  } finally {
    process.env.PATH = savedPath;
    rmSync(bin, { recursive: true, force: true });
  }
});
