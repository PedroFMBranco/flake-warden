import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_OPTIONS, detect } from './detect.ts';
import type { Outcome, Run } from './observation.ts';

let clock = 0;

function run(commit: string, results: Record<string, Outcome>, opts: { runId?: string; attempt?: number; durationMs?: number } = {}): Run {
  clock++;
  return {
    runId: opts.runId ?? `run-${clock}`,
    attempt: opts.attempt ?? 1,
    commit,
    startedAt: new Date(Date.UTC(2026, 0, 1, 0, clock)).toISOString(),
    durationMs: opts.durationMs ?? 60_000,
    tests: Object.entries(results).map(([testId, outcome]) => ({
      testId,
      outcome,
      durationMs: 5,
      ...(outcome === 'failed' ? { failure: { message: `${testId} failed`, stack: [] } } : {}),
    })),
  };
}

const ids = (d: ReturnType<typeof detect>) => ({
  flaky: d.flaky.map((t) => t.testId),
  broken: d.broken.map((t) => t.testId),
  stable: d.stable,
  watching: d.watching,
});

test('fails mixed with passes on one commit is flaky', () => {
  const d = detect([run('a', { t: 'failed' }), run('a', { t: 'passed' }), run('a', { t: 'failed' }), run('a', { t: 'passed' })]);
  assert.deepEqual(ids(d), { flaky: ['t'], broken: [], stable: [], watching: [] });
  assert.equal(d.flaky[0].failRate, 0.5);
});

test('passes on one commit and fails every run of the next is broken, not flaky', () => {
  const d = detect([run('a', { t: 'passed' }), run('a', { t: 'passed' }), run('b', { t: 'failed' }), run('b', { t: 'failed' })]);
  assert.deepEqual(ids(d), { flaky: [], broken: ['t'], stable: [], watching: [] });
  assert.equal(d.broken[0].commit, 'b');
});

test('fails on one commit and passes on the next is neither: the commit fixed it', () => {
  const d = detect([run('a', { t: 'failed' }), run('a', { t: 'failed' }), run('b', { t: 'passed' })]);
  assert.deepEqual(ids(d), { flaky: [], broken: [], stable: [], watching: ['t'] });
});

test('one lone failure among passes is watched, not flagged', () => {
  const d = detect([run('a', { t: 'passed' }), run('a', { t: 'failed' }), run('a', { t: 'passed' })]);
  assert.deepEqual(ids(d), { flaky: [], broken: [], stable: [], watching: ['t'] });
});

test('failures spread over commits where the test never passed do not count toward flaky', () => {
  const d = detect([run('a', { t: 'failed' }), run('a', { t: 'passed' }), run('b', { t: 'failed' }), run('c', { t: 'passed' })]);
  assert.deepEqual(ids(d).flaky, []);
});

test('skipped results are ignored', () => {
  const d = detect([run('a', { t: 'skipped', u: 'passed' }), run('a', { t: 'skipped', u: 'passed' })]);
  assert.deepEqual(ids(d), { flaky: [], broken: [], stable: ['u'], watching: [] });
});

test('a single failed run on the newest commit is not enough to call a test broken', () => {
  const d = detect([run('a', { t: 'passed' }), run('b', { t: 'failed' })]);
  assert.deepEqual(ids(d), { flaky: [], broken: [], stable: [], watching: ['t'] });
});

test('a re-run that changes the result counts as a flip and charges the re-run to the flaky test', () => {
  const d = detect([
    run('a', { t: 'failed', u: 'passed' }, { runId: 'r1', attempt: 1, durationMs: 120_000 }),
    run('a', { t: 'passed', u: 'passed' }, { runId: 'r1', attempt: 2 }),
    run('a', { t: 'failed', u: 'passed' }, { runId: 'r2', attempt: 1, durationMs: 60_000 }),
    run('a', { t: 'passed', u: 'passed' }, { runId: 'r2', attempt: 2 }),
  ]);
  assert.equal(d.rerunAttempts, 2);
  assert.equal(d.flaky[0].rerunFlips, 2);
  assert.equal(d.flaky[0].rerunCostMs, 180_000);
});

test('when two flaky tests fail in one re-run attempt they split its cost', () => {
  const d = detect([
    run('a', { t: 'failed', u: 'failed' }, { runId: 'r1', attempt: 1, durationMs: 100_000 }),
    run('a', { t: 'passed', u: 'passed' }, { runId: 'r1', attempt: 2 }),
    run('a', { t: 'failed', u: 'passed' }),
    run('a', { t: 'passed', u: 'failed' }),
  ]);
  const cost = Object.fromEntries(d.flaky.map((f) => [f.testId, f.rerunCostMs]));
  assert.deepEqual(cost, { t: 50_000, u: 50_000 });
});

test('a failed final attempt was not re-run, so it costs nothing', () => {
  const d = detect([
    run('a', { t: 'passed' }, { runId: 'r1', attempt: 1 }),
    run('a', { t: 'failed' }, { runId: 'r1', attempt: 2 }),
    run('a', { t: 'failed' }, { runId: 'r2' }),
    run('a', { t: 'passed' }, { runId: 'r3' }),
  ]);
  assert.equal(d.rerunAttempts, 0);
  assert.equal(d.flaky[0].rerunCostMs, 0);
});

test('a re-run caused only by a broken test is not charged to anyone flaky', () => {
  const d = detect([
    run('a', { b: 'failed', t: 'passed' }, { runId: 'r1', attempt: 1 }),
    run('a', { b: 'failed', t: 'failed' }, { runId: 'r1', attempt: 2 }),
    run('a', { b: 'failed', t: 'passed' }),
    run('a', { b: 'failed', t: 'failed' }),
  ]);
  assert.deepEqual(ids(d).broken, ['b']);
  assert.equal(d.rerunAttempts, 1);
  assert.equal(d.flaky[0].rerunCostMs, 0);
});

test('a test that fails every run of a pull request commit is not broken when the default branch passes', () => {
  const runs = [
    { ...run('main-1', { t: 'passed' }), branch: 'main' },
    { ...run('main-1', { t: 'passed' }), branch: 'main' },
    { ...run('pr-1', { t: 'failed' }), branch: 'feature' },
    { ...run('pr-1', { t: 'failed' }), branch: 'feature' },
  ];
  assert.deepEqual(ids(detect(runs, { ...DEFAULT_OPTIONS, branch: 'main' })), { flaky: [], broken: [], stable: [], watching: ['t'] });
  assert.deepEqual(ids(detect(runs)).broken, ['t'], 'without a branch every run counts');
});

test('a flaky test whose newest commit happened to fail twice stays flaky', () => {
  const d = detect([
    run('a', { t: 'failed' }),
    run('a', { t: 'passed' }),
    run('a', { t: 'failed' }),
    run('a', { t: 'passed' }),
    run('b', { t: 'failed' }),
    run('b', { t: 'failed' }),
  ]);
  assert.deepEqual(ids(d), { flaky: ['t'], broken: [], stable: [], watching: [] });
});

test('a flaky test whose newest commit failed five runs in a row is broken, not flaky', () => {
  const flakyPast = [run('a', { t: 'failed' }), run('a', { t: 'passed' }), run('a', { t: 'failed' }), run('a', { t: 'passed' })];
  const d = detect([...flakyPast, ...Array.from({ length: 5 }, () => run('b', { t: 'failed' }))]);
  assert.deepEqual(ids(d), { flaky: [], broken: ['t'], stable: [], watching: [] });
  assert.deepEqual([d.broken[0].commit, d.broken[0].runs], ['b', 5]);
  assert.deepEqual(ids(detect([...flakyPast, ...Array.from({ length: 4 }, () => run('b', { t: 'failed' }))])).flaky, ['t'], 'four is not enough');
});

test('a test that always fails in one job and always passes in another on the same commit is not flaky', () => {
  const inJob = (job: string, outcome: Outcome) => ({ ...run('a', { t: outcome }), job });
  const d = detect([inJob('unit', 'failed'), inJob('e2e', 'passed'), inJob('unit', 'failed'), inJob('e2e', 'passed')]);
  assert.deepEqual(ids(d).flaky, []);
  assert.deepEqual(ids(detect([inJob('unit', 'failed'), inJob('unit', 'passed'), inJob('unit', 'failed'), inJob('e2e', 'passed')])).flaky, ['t'], 'mixed within one job is flaky');
});
