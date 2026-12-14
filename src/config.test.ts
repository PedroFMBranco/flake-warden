import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG, mayWrite, parseConfig, readConfig } from './config.ts';

test('a missing config means observe, enabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fw-config-'));
  try {
    assert.deepEqual(readConfig(dir), { level: 'observe', enabled: true });
    mkdirSync(join(dir, '.flaky'));
    writeFileSync(join(dir, '.flaky', 'config.yml'), 'level: quarantine\nenabled: false\n');
    assert.deepEqual(readConfig(dir), { level: 'quarantine', enabled: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty config file keeps the defaults', () => {
  assert.deepEqual(parseConfig(''), DEFAULT_CONFIG);
  assert.deepEqual(parseConfig('level: investigate\n'), { level: 'investigate', enabled: true });
});

test('an unknown level is rejected', () => {
  assert.throws(() => parseConfig('level: autopilot\n'), /unknown level "autopilot"/);
  assert.throws(() => parseConfig('level: Quarantine\n'), /unknown level/);
});

test('a misspelled kill switch is rejected rather than ignored', () => {
  assert.throws(() => parseConfig('enable: false\n'), /unknown key\(s\) enable/);
  assert.throws(() => parseConfig('enabled: "no"\n'), /enabled must be true or false/);
});

test('enabled: false stops every writing command, whatever the level', () => {
  const off = { level: 'investigate', enabled: false } as const;
  for (const needed of ['observe', 'quarantine', 'investigate'] as const) {
    const decision = mayWrite(off, 'report', needed);
    assert.equal(decision.write, false);
    assert.match(!decision.write ? decision.reason : '', /switched off/);
  }
});

test('a command above the configured level is refused', () => {
  const decision = mayWrite({ level: 'observe', enabled: true }, 'quarantine', 'quarantine');
  assert.equal(decision.write, false);
  assert.match(!decision.write ? decision.reason : '', /needs level quarantine or higher, but .* sets level observe/);
  assert.deepEqual(mayWrite({ level: 'quarantine', enabled: true }, 'quarantine', 'quarantine'), { write: true });
  assert.deepEqual(mayWrite({ level: 'investigate', enabled: true }, 'quarantine', 'quarantine'), { write: true });
});
