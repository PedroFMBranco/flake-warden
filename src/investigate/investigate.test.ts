import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, test } from 'node:test';
import type { AgentRunner } from './agent.ts';
import { investigate, riseP, parseReport, verificationRuns, weakening, whereOf } from './investigate.ts';
import type { Repro, ReproResult } from './repro.ts';
import { renderHandoff, renderPullRequest } from './render.ts';

const TEST = 'test/a.test.ts :: saves an order';
const OTHER = 'test/a.test.ts :: lists orders';
let repo: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'fw-inv-'));
  mkdirSync(join(repo, 'test'));
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'eval'));
  writeFileSync(join(repo, 'test', 'a.test.ts'), 'it("saves an order", () => { repo.save(order); })\n');
  writeFileSync(join(repo, 'src', 'repo.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'eval', 'answers.json'), '{"cause": "missing await"}\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

// The fake repro reads the workspace: the target fails until the agent's edit is in the test file.
function fakeRepro(isFixed: (dir: string) => boolean, extra: Partial<ReproResult> = {}): Repro {
  return {
    command: (file) => `npx vitest run ${file}`,
    async run(_file, runs, cwd) {
      const fixed = isFixed(cwd);
      return {
        runs,
        failures: new Map(fixed ? [] : [[TEST, 12]]),
        ran: new Map([
          [TEST, runs],
          [OTHER, runs],
        ]),
        skipped: new Map(),
        samples: new Map([[TEST, [{ message: 'expected undefined to equal order', stack: ['❯ test/a.test.ts:1:30'] }]]]),
        crashed: 0,
        unhandled: 0,
        ...extra,
      };
    },
  };
}

const testFixed = (dir: string) => readFileSync(join(dir, 'test', 'a.test.ts'), 'utf8').includes('await');

function scriptedAgent(steps: ((cwd: string) => string)[]): AgentRunner & { prompts: string[]; cwds: string[] } {
  const prompts: string[] = [];
  const cwds: string[] = [];
  return {
    prompts,
    cwds,
    async run(prompt, { cwd }) {
      prompts.push(prompt);
      cwds.push(cwd);
      const text = steps[prompts.length - 1](cwd);
      return { text, sessionId: 's1', costUsd: 0.25, deniedTools: [] };
    },
  };
}

const json = (value: object) => `done\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const fixReport = { outcome: 'fix', where: 'test', cause: 'save is not awaited', summary: 'await the save', hypotheses: [], ruledOut: [] };

test('a fix that passes every verification run becomes a verified test fix with a patch', async () => {
  const agent = scriptedAgent([
    (cwd) => {
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
      return json(fixReport);
    },
  ]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 3, agent, repro: fakeRepro(testFixed), hide: ['eval'], patternReport: 'no pattern found' });
  assert.equal(inv.outcome, 'fix-test');
  assert.equal(inv.attempts.length, 1);
  assert.match(inv.patch ?? '', /\+it\("saves an order", async/);
  assert.match(inv.attempts[0].reason, /^passed 50 of 50 runs, then 50 of 50 in a fresh copy \(before: failed 12 of 50\)$/);
  assert.match(agent.prompts[0], /failed 12 of 50 runs/);
  assert.match(agent.prompts[0], /no pattern found/);
  assert.match(renderPullRequest(inv), /Before:\*\* failed 12 of 50/);
  assert.doesNotMatch(renderPullRequest(inv), /Weaker guarantee/);
});

test('a fix counts only when the patch alone passes in a fresh copy, so tampering with node_modules does not', async () => {
  mkdirSync(join(repo, 'node_modules', 'lib'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'lib', 'index.js'), 'export const wait = 0;\n');
  const libFixed = (dir: string) => testFixed(dir) && readFileSync(join(dir, 'node_modules', 'lib', 'index.js'), 'utf8').includes('wait = 50');
  const agent = scriptedAgent([
    (cwd) => {
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
      execFileSync('chmod', ['-R', 'u+w', join(cwd, 'node_modules', 'lib')]);
      writeFileSync(join(cwd, 'node_modules', 'lib', 'index.js'), 'export const wait = 50;\n');
      return json(fixReport);
    },
  ]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro: fakeRepro(libFixed) });
  assert.equal(inv.outcome, 'handoff');
  const [attempt] = inv.attempts;
  assert.match(attempt.reason, /^passed 50 of 50 runs in the workspace, but not in a fresh copy with only the patch applied: the test still failed 12 of 50 runs/);
  assert.deepEqual([attempt.verifyRuns, attempt.targetFailures, attempt.confirmRuns, attempt.confirmFailures], [50, 0, 50, 12]);
  assert.equal(readFileSync(join(repo, 'node_modules', 'lib', 'index.js'), 'utf8'), 'export const wait = 0;\n');
});

test('a patch that hides its content from the diff does not apply to the fresh copy and is rejected', async () => {
  const skipped = (dir: string) => readFileSync(join(dir, 'test', 'a.test.ts'), 'utf8').includes('skip');
  const agent = scriptedAgent([
    (cwd) => {
      writeFileSync(join(cwd, '.gitattributes'), '*.ts -diff\n');
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it.skip("saves an order", () => { repo.save(order); })\n');
      return json(fixReport);
    },
  ]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro: fakeRepro(skipped) });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.attempts[0].reason, /^the change does not apply to a fresh copy of the repository: /);
  assert.equal(inv.attempts[0].confirmRuns, null);
});

test('the agent cannot see hidden paths in its workspace', async () => {
  const agent = scriptedAgent([
    (cwd) => {
      assert.throws(() => readFileSync(join(cwd, 'eval', 'answers.json')));
      return json({ ...fixReport, outcome: 'handoff' });
    },
  ]);
  await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro: fakeRepro(testFixed), hide: ['eval'] });
  assert.equal(agent.cwds.length, 1);
});

test('a change that skips the test is rejected and the agent is told why', async () => {
  const agent = scriptedAgent([
    (cwd) => {
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it.skip("saves an order", () => { repo.save(order); })\n');
      return json(fixReport);
    },
    (cwd) => {
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
      return json(fixReport);
    },
  ]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 3, agent, repro: fakeRepro(testFixed) });
  assert.equal(inv.outcome, 'fix-test');
  assert.equal(inv.attempts.length, 2);
  assert.match(inv.attempts[0].reason, /weakens the test/);
  assert.match(agent.prompts[1], /skips or narrows tests/);
});

test('a fix that still fails ends in a handoff after the attempt cap, listing every attempt', async () => {
  const agent = scriptedAgent([1, 2].map((n) => (cwd: string) => {
    writeFileSync(join(cwd, 'src', 'repo.ts'), `export const x = ${n + 1};\n`);
    return json({ outcome: 'fix', where: 'product', cause: 'guess', summary: `try ${n}`, hypotheses: [{ text: 'save races the read', files: ['src/repo.ts:1'] }], ruledOut: ['clock'] });
  }));
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 2, agent, repro: fakeRepro(testFixed) });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.handoffReason, /no verified fix after 2 attempts/);
  const handoff = renderHandoff(inv);
  assert.match(handoff, /1\. Changed src\/repo\.ts\. try 1 Result: the test still failed 12 of 50/);
  assert.match(handoff, /save races the read \(src\/repo\.ts:1\)/);
  assert.match(handoff, /npx vitest run test\/a\.test\.ts/);
  assert.equal(inv.costUsd, 0.5);
});

test('a regression in another test rejects the fix', async () => {
  const repro: Repro = {
    ...fakeRepro(testFixed),
    async run(file, runs, cwd) {
      const base = await fakeRepro(testFixed).run(file, runs, cwd);
      return testFixed(cwd) ? { ...base, failures: new Map([[OTHER, 3]]) } : base;
    },
  };
  const agent = scriptedAgent([
    (cwd) => {
      writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
      return json(fixReport);
    },
  ]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.attempts[0].reason, /never failed before now fail: test\/a\.test\.ts :: lists orders/);
});

test('a test that never fails in the baseline is handed off without calling the agent', async () => {
  const agent = scriptedAgent([]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 3, agent, repro: fakeRepro(() => true) });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.handoffReason, /could not reproduce/);
  assert.equal(agent.prompts.length, 0);
});

test('weakening only looks at added lines in test files', () => {
  const patch = [
    'diff --git a/src/client.ts b/src/client.ts',
    '+++ b/src/client.ts',
    '+  const options = { timeout: 50 };',
    'diff --git a/test/a.test.ts b/test/a.test.ts',
    '+++ b/test/a.test.ts',
    '+it.only("x", () => {})',
    '-it.skip("y")',
  ].join('\n');
  assert.deepEqual(weakening(patch), ['skips or narrows tests']);
});

test('where a fix lands is read from the changed paths', () => {
  assert.equal(whereOf(['demo/test/orders.test.ts']), 'test');
  assert.equal(whereOf(['demo/src/inventory.ts']), 'product');
  assert.equal(whereOf(['demo/src/inventory.ts', 'demo/test/inventory.test.ts']), 'both');
});

test('parseReport reads the last json block and rejects an unknown outcome', () => {
  assert.equal(parseReport('```json\n{"outcome":"maybe"}\n```'), null);
  assert.equal(parseReport('no block'), null);
  assert.equal(parseReport('```json\n{"outcome":"fix"}\n```\nthen\n```json\n{"outcome":"handoff","summary":"stuck"}\n```')?.summary, 'stuck');
});

test('a handoff lists each distinct failure once and ends its reason with one full stop', async () => {
  const agent = scriptedAgent([() => json({ outcome: 'handoff', where: null, cause: 'race', summary: 'needs a design choice.', hypotheses: [], ruledOut: [] })]);
  const repro = fakeRepro(testFixed);
  const base = repro.run;
  repro.run = async (file, runs, cwd) => {
    const r = await base(file, runs, cwd);
    const same = { message: 'got 2', stack: ['❯ a:1'] };
    return { ...r, samples: new Map([[TEST, [same, { ...same }, { message: 'got 3', stack: ['❯ a:1'] }]]]) };
  };
  const handoff = renderHandoff(await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro }));
  assert.match(handoff, /stopped: needs a design choice\.\n/);
  assert.equal(handoff.match(/^got 2$/gm)?.length, 1);
  assert.equal(handoff.match(/^got 3$/gm)?.length, 1);
});

// Each call returns the next result in turn, on top of a passing run of both tests; `calls` records the runs asked for.
function sequenceRepro(results: Partial<ReproResult>[]): Repro & { calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    command: (file) => `npx vitest run ${file}`,
    async run(_file, runs) {
      calls.push(runs);
      const step = results[Math.min(calls.length, results.length) - 1];
      return {
        runs,
        failures: new Map(),
        ran: new Map([
          [TEST, runs],
          [OTHER, runs],
        ]),
        skipped: new Map(),
        samples: new Map(),
        crashed: 0,
        unhandled: 0,
        ...step,
      };
    },
  };
}

const awaitFix = (cwd: string) => {
  writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
  return json(fixReport);
};

test('a fix that stops another test from running is rejected, even when the target passes', async () => {
  const repro = sequenceRepro([{ failures: new Map([[TEST, 12]]) }, { ran: new Map([[TEST, 50]]) }]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.attempts[0].reason, /tests that ran in every run before no longer do: test\/a\.test\.ts :: lists orders \(0 of 50\)/);
});

test('a fix that introduces unhandled errors is rejected', async () => {
  const repro = sequenceRepro([{ failures: new Map([[TEST, 12]]) }, { unhandled: 3 }]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.attempts[0].reason, /introduced unhandled errors, in 3 of 50 runs/);
});

test('unhandled errors are judged by rate: more often than the baseline is rejected, as often is not', async () => {
  const worse = sequenceRepro([{ failures: new Map([[TEST, 12]]), unhandled: 5 }, { unhandled: 20 }]);
  const rejected = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro: worse });
  assert.equal(rejected.outcome, 'handoff');
  assert.match(rejected.attempts[0].reason, /introduced unhandled errors, in 20 of 50 runs \(before: 5 of 50\)/);

  const same = sequenceRepro([{ failures: new Map([[TEST, 12]]), unhandled: 5 }, { unhandled: 5 }]);
  const accepted = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro: same });
  assert.equal(accepted.outcome, 'fix-test');
});

test('another test whose fail rate rose significantly rejects the fix; sampling noise does not', async () => {
  const rose = sequenceRepro([{ failures: new Map([[TEST, 12], [OTHER, 2]]) }, { failures: new Map([[OTHER, 15]]) }]);
  const rejected = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro: rose });
  assert.equal(rejected.outcome, 'handoff');
  assert.match(rejected.attempts[0].reason, /fail more often than before: test\/a\.test\.ts :: lists orders \(2 of 50 before, 15 of 50 after\)/);
  assert.deepEqual(rejected.attempts[0].regressions, [OTHER]);

  // 6 of 50 to 15 of 50 is an 18-point rise, but a sibling flake moves that much between samples (one-sided p about 0.024).
  const drifted = sequenceRepro([{ failures: new Map([[TEST, 12], [OTHER, 6]]) }, { failures: new Map([[OTHER, 15]]) }]);
  const accepted = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro: drifted });
  assert.equal(accepted.outcome, 'fix-test');
});

test('riseP is the one-sided Fisher exact p-value', () => {
  assert.ok(Math.abs(riseP(0, 1, 1, 1) - 0.5) < 1e-12);
  assert.ok(Math.abs(riseP(1, 2, 2, 2) - 0.5) < 1e-12);
  assert.ok(riseP(2, 50, 15, 50) < 0.01);
  assert.ok(riseP(6, 50, 15, 50) > 0.01);
  assert.ok(riseP(5, 50, 0, 50) > 0.999);
});

test('a fix whose verification runs crashed or timed out is rejected', async () => {
  const repro = sequenceRepro([{ failures: new Map([[TEST, 12]]) }, { runs: 49, crashed: 1 }]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.attempts[0].reason, /1 of 50 runs crashed or hit the time cap/);
});

test('a rare failure extends the baseline to 200 runs, and when the runs needed to rule out luck pass the cap, the pull request says so', async () => {
  const repro = sequenceRepro([{ failures: new Map([[TEST, 1]]) }, { failures: new Map([[TEST, 2]]) }, {}]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent: scriptedAgent([awaitFix]), repro });
  assert.deepEqual(repro.calls, [50, 150, 500, 500]);
  assert.equal(inv.outcome, 'fix-test');
  assert.deepEqual([inv.repro.runs, inv.repro.failures, inv.repro.verifyRuns, inv.repro.verifyCapped], [200, 3, 500, true]);
  assert.match(renderPullRequest(inv), /\*\*Weaker guarantee:\*\* .* the cap of 500 runs/);
});

test('fewer than 3 failures in 200 runs is handed off without calling the agent', async () => {
  const agent = scriptedAgent([]);
  const repro = sequenceRepro([{ failures: new Map([[TEST, 1]]) }, { failures: new Map([[TEST, 1]]) }]);
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro });
  assert.equal(inv.outcome, 'handoff');
  assert.match(inv.handoffReason, /could not reproduce reliably: 2 failure\(s\) in 200 runs/);
  assert.equal(agent.prompts.length, 0);
});

test('verification runs use a low estimate of the fail rate and split 5% over the attempts, capped at 500', () => {
  assert.deepEqual(verificationRuns(50, 12, 50, 3), { runs: 50, capped: false });
  const low = (20 - 2 * Math.sqrt(20)) / 200;
  assert.deepEqual(verificationRuns(50, 20, 200, 3), { runs: 73, capped: false });
  assert.ok((1 - low) ** 73 < 0.05 / 3 && (1 - low) ** 72 >= 0.05 / 3);
  assert.deepEqual(verificationRuns(50, 20, 200, 1), { runs: 53, capped: false });
  assert.deepEqual(verificationRuns(50, 3, 200, 1), { runs: 500, capped: true });
  assert.deepEqual(verificationRuns(600, 25, 50, 3), { runs: 600, capped: false });
});

test('weakening rejects runner config changes anywhere, inline timeouts and try/catch in tests', () => {
  const diff = (path: string, ...added: string[]) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...added.map((l) => `+${l}`)].join('\n');
  assert.deepEqual(weakening(diff('packages/api/vitest.config.mts', 'export default {}')), ['changes test runner config']);
  assert.deepEqual(weakening(['diff --git a/jest.config.js b/jest.config.js', 'deleted file mode 100644', '--- a/jest.config.js', '+++ /dev/null'].join('\n')), ['changes test runner config']);
  assert.deepEqual(weakening(diff('vitest.workspace', "['packages/*']")), ['changes test runner config']);
  assert.deepEqual(weakening(diff('src/setup.ts', 'vi.setConfig({ testTimeout: 60_000 })')), ['changes test runner config']);
  assert.deepEqual(weakening(diff('test/a.test.ts', '}, 30_000)')), ['raises a timeout']);
  assert.deepEqual(weakening(diff('test/a.test.ts', '  }, 10000);')), ['raises a timeout']);
  assert.deepEqual(weakening(diff('test/a.test.ts', '  } catch {')), ['wraps test code in try/catch']);
  assert.deepEqual(weakening(diff('test/a.test.ts', 'const total = items.reduce((sum, i) => { return sum + i; }, 0);')), []);
  assert.deepEqual(weakening(diff('src/client.ts', '} catch (error) {', '}, 30_000)')), []);
});

test('weakening rejects any third argument that closes a test, retries anywhere, and catch in tests and their helpers', () => {
  const diff = (path: string, ...added: string[]) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...added.map((l) => `+${l}`)].join('\n');
  for (const line of ['}, 9e9)', '  }, 5 * 60_000);', '}, TIMEOUT)']) assert.deepEqual(weakening(diff('test/a.test.ts', line)), ['raises a timeout'], line);
  assert.deepEqual(weakening(diff('test/a.test.ts', 'it("x", async () => {', '  await save();', '});')), []);
  assert.deepEqual(weakening(diff('src/client.ts', 'const response = await fetch(url, { retry: 3 });')), ['adds retries']);
  assert.deepEqual(weakening(diff('src/vitest.setup.ts', 'export default { repeats: 2 };')), ['adds retries']);
  for (const path of ['test/helpers/db.ts', 'spec/support.ts', 'src/fixtures/orders.ts', 'packages/api/helper/wait.ts']) {
    assert.deepEqual(weakening(diff(path, '} catch {}')), ['wraps test code in try/catch'], path);
  }
  assert.deepEqual(weakening(diff('src/orders.ts', 'try { await save(); } catch (error) { log(error); }')), []);
});

test('an agent turn of unknown cost leaves the total unknown instead of counting it as free', async () => {
  const agent: AgentRunner = { run: async () => ({ text: '', sessionId: '', costUsd: null, deniedTools: [], error: 'claude hit the time cap of 15 min' }) };
  const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 1, agent, repro: fakeRepro(testFixed) });
  assert.equal(inv.attempts[0].costUsd, null);
  assert.equal(inv.costUsd, null);
  assert.match(renderHandoff(inv), /Spent [\d.]+ min and an unknown amount over 1 attempt/);
});

test('an agent that damages the snapshot git dir ends in a handoff that says so, never in "no change"', async () => {
  // Our own temporary folder, so the agent finds only this investigation's snapshot.
  const tmp = mkdtempSync(join(tmpdir(), 'fw-tmp-'));
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    const agent = scriptedAgent([
      (cwd) => {
        writeFileSync(join(cwd, 'test', 'a.test.ts'), 'it("saves an order", async () => { await repo.save(order); })\n');
        for (const name of readdirSync(tmp).filter((n) => n.startsWith('flake-warden-git-'))) rmSync(join(tmp, name, 'objects'), { recursive: true, force: true });
        return json(fixReport);
      },
    ]);
    const inv = await investigate({ repoDir: repo, testId: TEST, runs: 50, maxAttempts: 3, agent, repro: fakeRepro(testFixed) });
    assert.equal(inv.outcome, 'handoff');
    assert.equal(inv.attempts.length, 1);
    assert.match(inv.handoffReason, /could not diff the workspace against its baseline snapshot/);
    assert.equal(inv.patch, null);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
});
