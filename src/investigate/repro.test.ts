import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { vitestRepro } from './repro.ts';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'fw-repro-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const report = (cases: string) => `printf '<testsuites><testsuite>${cases}</testsuite></testsuites>' > {junit}`;

test('repro runs do not see secrets from the environment', async () => {
  const saved = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'leaked';
  try {
    const repro = vitestRepro(`printf '<testsuites><testsuite><testcase classname="{file}" name="token=%s"/></testsuite></testsuites>' "\${GITHUB_TOKEN:-none}" > {junit}`, { concurrency: 1 });
    const result = await repro.run('a.test.ts', 1, dir);
    assert.deepEqual([...result.ran.keys()], ['a.test.ts :: token=none']);
  } finally {
    if (saved === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved;
  }
});

test('a run past its time cap counts as crashed, and its whole process group is killed', async () => {
  const pidFile = join(dir, 'pid');
  const repro = vitestRepro(`${report('<testcase classname="a.test.ts" name="x"/>')}; sleep 30 & echo $! > ${pidFile}; wait`, { concurrency: 1, timeoutMs: 300 });
  const started = Date.now();
  const result = await repro.run('a.test.ts', 2, dir);
  assert.ok(Date.now() - started < 5_000, 'did not wait for the sleep');
  assert.deepEqual([result.runs, result.crashed], [0, 2]);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 20 && alive; i++) {
    try {
      process.kill(pid, 0);
      await new Promise((r) => setTimeout(r, 50));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, 'the background sleep was killed with the run');
});

test('runs with vitest unhandled errors are counted, and the error entry is not a test', async () => {
  const repro = vitestRepro(report('<testcase classname="a.test.ts" name="x"/><testcase classname="vitest unhandled errors" name="Error"><failure message="boom"/></testcase>'), { concurrency: 1 });
  const result = await repro.run('a.test.ts', 2, dir);
  assert.equal(result.unhandled, 2);
  assert.deepEqual([...result.ran.keys()], ['a.test.ts :: x']);
  assert.equal(result.failures.size, 0);
});
