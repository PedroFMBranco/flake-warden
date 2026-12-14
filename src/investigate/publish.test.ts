import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { testKey } from '../report.ts';
import { dryRunWriter } from '../sinks/github.ts';
import { fakeWriter } from '../test-support/writer.ts';
import type { Investigation } from './investigate.ts';
import { applyPatch, publishInvestigation } from './publish.ts';
import { createWorkspace } from './workspace.ts';

const TEST = 'test/a.test.ts :: saves an order';
const BEFORE = "import { a } from './a';\nimport { b } from './b';\nimport { c } from './c';\nimport { d } from './d';\n\nit('saves an order', () => {\n  repo.save(order);\n  expect(1).toBe(1);\n});\n";

const AWAITED = BEFORE.replace('() => {', 'async () => {').replace('  repo.save', '  await repo.save');

// A real patch from a workspace. By default the agent adds the missing await.
function fixPatch(edit = (dir: string) => writeFileSync(join(dir, 'test', 'a.test.ts'), AWAITED)): string {
  const repo = mkdtempSync(join(tmpdir(), 'fw-pub-'));
  mkdirSync(join(repo, 'test'));
  writeFileSync(join(repo, 'test', 'a.test.ts'), BEFORE);
  const ws = createWorkspace(repo);
  try {
    edit(ws.dir);
    return ws.diff().patch;
  } finally {
    ws.dispose();
    rmSync(repo, { recursive: true, force: true });
  }
}

function investigation(over: Partial<Investigation>): Investigation {
  return {
    testId: TEST,
    file: 'test/a.test.ts',
    patternReport: null,
    repro: { command: 'npx vitest run test/a.test.ts', runs: 50, failures: 12, verifyRuns: 50, verifyCapped: false, samples: [] },
    outcome: 'fix-test',
    where: 'test',
    handoffReason: '',
    attempts: [
      { index: 1, verified: true, reason: 'passed 50 of 50 runs', changedFiles: ['test/a.test.ts'], targetFailures: 0, verifyRuns: 50, confirmFailures: 0, confirmRuns: 50, regressions: [], costUsd: 0.2, deniedTools: [], report: null },
    ],
    patch: fixPatch(),
    costUsd: 0.2,
    durationMs: 60_000,
    ...over,
  };
}

test('a verified fix opens a draft pull request on its own branch, with the patch applied to the base branch files', async () => {
  const writer = fakeWriter();
  const upstream = `// a newer line on the default branch\n${BEFORE}`;
  const line = await publishInvestigation(investigation({}), writer, async (path) => (path === 'test/a.test.ts' ? upstream : null));
  assert.match(line, /opened: draft pull request #99/);
  assert.equal(writer.pulls.length, 1);
  const pr = writer.pulls[0];
  assert.equal(pr.branch, `flake-warden/fix-${testKey(TEST)}-${createHash('sha1').update(fixPatch()).digest('hex').slice(0, 8)}`);
  assert.equal(pr.draft, true);
  assert.deepEqual(pr.files.map((f) => f.path), ['test/a.test.ts']);
  assert.match(pr.files[0].content, /^\/\/ a newer line on the default branch\n/, 'the newer upstream line survives');
  assert.match(pr.files[0].content, /await repo\.save\(order\)/);
  assert.match(pr.body, /review the assertion diff/);
});

test('a fix that does not apply to the default branch is not published, and says why instead of throwing', async () => {
  const writer = fakeWriter();
  const line = await publishInvestigation(investigation({}), writer, async () => 'something else entirely\n');
  assert.match(line, /^not published: the fix does not apply to the default branch: /);
  assert.deepEqual(writer.writes, []);
});

test('a fix that renames or deletes a file is not published', async () => {
  const writer = fakeWriter();
  const renamed = fixPatch((dir) => {
    writeFileSync(join(dir, 'test', 'b.test.ts'), AWAITED);
    rmSync(join(dir, 'test', 'a.test.ts'));
  });
  const files = ['test/a.test.ts', 'test/b.test.ts'];
  const line = await publishInvestigation(investigation({ patch: renamed, attempts: [{ ...investigation({}).attempts[0], changedFiles: files }] }), writer, async (path) => (path === 'test/a.test.ts' ? BEFORE : null));
  assert.equal(line, 'not published: the fix deletes or renames test/a.test.ts; open that pull request by hand');
  assert.deepEqual(writer.writes, []);
});

test('each fix gets its own branch: the same fix finds its open pull request, a different fix opens a new one', async () => {
  const out = mkdtempSync(join(tmpdir(), 'fw-pub-dry-'));
  try {
    const writer = dryRunWriter(out);
    const readBase = async (path: string) => (path === 'test/a.test.ts' ? BEFORE : null);
    assert.match(await publishInvestigation(investigation({}), writer, readBase), /^opened: draft pull request #1/);
    assert.match(await publishInvestigation(investigation({}), writer, readBase), /^already open: draft pull request #1/);
    const other = fixPatch((dir) => writeFileSync(join(dir, 'test', 'a.test.ts'), AWAITED.replace('expect(1)', 'expect(2)')));
    assert.match(await publishInvestigation(investigation({ patch: other }), writer, readBase), /^opened: draft pull request #2/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a handoff is posted on the test's issue, found by its marker, and labelled needs-human", async () => {
  const writer = fakeWriter([
    { number: 4, title: 'Flaky test: other', body: '<!-- flake-warden:test=000000000000 -->', labels: ['flaky-test'], url: '' },
    { number: 7, title: `Flaky test: ${TEST}`, body: `<!-- flake-warden:test=${testKey(TEST)} -->\nbody`, labels: [], url: '' },
  ]);
  const handoff = investigation({ outcome: 'handoff', where: null, handoffReason: 'needs a design choice', patch: null, attempts: [] });
  const line = await publishInvestigation(handoff, writer, async () => null);
  assert.match(line, /posted the handoff on issue #7/);
  assert.deepEqual(writer.writes, ['comment #7', 'label #7 needs-human']);
  assert.match(writer.comments[0].body, /## Needs a human: `test\/a\.test\.ts :: saves an order`/);
  assert.deepEqual(writer.issues.find((i) => i.number === 7)!.labels, ['needs-human']);
});

test('a handoff with no issue for its test writes nothing and says so', async () => {
  const writer = fakeWriter();
  const line = await publishInvestigation(investigation({ outcome: 'handoff', where: null, patch: null, attempts: [] }), writer, async () => null);
  assert.match(line, /run report first/);
  assert.deepEqual(writer.writes, []);
});

test('applyPatch refuses a fix that deletes a file', () => {
  const patch = ['diff --git a/src/x.ts b/src/x.ts', 'deleted file mode 100644', '--- a/src/x.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-x', ''].join('\n');
  assert.deepEqual(applyPatch(patch, new Map([['src/x.ts', 'x\n']])), { refused: 'the fix deletes or renames src/x.ts; open that pull request by hand' });
});
