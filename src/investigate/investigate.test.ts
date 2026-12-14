import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { AgentRunner } from './agent.ts';
import { investigate, parseReport, weakening, whereOf } from './investigate.ts';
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
  assert.match(agent.prompts[0], /failed 12 of 50 runs/);
  assert.match(agent.prompts[0], /no pattern found/);
  assert.match(renderPullRequest(inv), /Before:\*\* failed 12 of 50/);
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
  const patch = ['+++ b/src/client.ts', '+  const options = { timeout: 50 };', '+++ b/test/a.test.ts', '+it.only("x", () => {})', '-it.skip("y")'].join('\n');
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
