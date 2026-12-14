import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyseRun, analyseRuns, executionsOf, jobStats } from './jobs.ts';
import type { ApiJob, ApiRun } from './types.ts';

const vite = JSON.parse(readFileSync(new URL('./fixtures/vite-rerun.json', import.meta.url), 'utf8')) as { run: ApiRun; attempts: ApiJob[][] };
const WINDOWS = 'Build&Test: node-26, windows-latest';

function run(id: number, attempts: number, extra: Partial<ApiRun> = {}): ApiRun {
  return {
    id,
    name: 'CI',
    path: '.github/workflows/ci.yml',
    run_attempt: attempts,
    conclusion: 'success',
    event: 'push',
    head_sha: `sha-${id}`,
    head_branch: 'main',
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    created_at: '2026-01-02T10:00:00Z',
    ...extra,
  };
}

let nextId = 1;
function job(name: string, attempt: number, conclusion: string, start: string, minutes: number): ApiJob {
  const started = new Date(`2026-01-02T${start}:00Z`);
  return {
    id: nextId++,
    name,
    run_attempt: attempt,
    conclusion,
    started_at: started.toISOString().replace('.000', ''),
    completed_at: new Date(started.getTime() + minutes * 60_000).toISOString().replace('.000', ''),
    html_url: `https://github.com/o/r/actions/runs/1/job/${nextId}`,
  };
}

test('a recorded "re-run failed jobs" run: only jobs with new timestamps ran again', () => {
  const executions = executionsOf(vite.attempts);
  assert.equal(executions.get('Lint: node-26, ubuntu-latest')!.length, 1, 'a job carried into later attempts ran once');
  assert.deepEqual(executions.get(WINDOWS)!.map((e) => [e.attempt, e.job.conclusion]), [[1, 'failure'], [2, 'failure'], [3, 'success']]);
});

test('fail, fail, pass is one flip, and both failed executions count as re-run time', () => {
  const a = analyseRun(vite.run, vite.attempts);
  assert.deepEqual(a.flips.map((f) => [f.job, f.failed.attempt, f.passed.attempt]), [[WINDOWS, 2, 3]]);
  assert.equal(a.flips[0].failed.job.html_url, 'https://github.com/vitejs/vite/actions/runs/49291223854/job/151670348676');
  assert.equal(a.flips[0].passed.job.html_url, 'https://github.com/vitejs/vite/actions/runs/49291223854/job/151677721002');
  // 12:56:23 to 12:58:45 in attempt 1, 13:13:54 to 13:17:07 in attempt 2.
  assert.equal(a.rerun.reduce((sum, e) => sum + e.ms, 0), (142 + 193) * 1000);
  assert.ok(!a.flips.some((f) => f.job === 'Build & Test Passed or Skipped'), 'skipped then success is not a flip');
});

test('only a failure followed by a later pass is a flip', () => {
  const cases: [string, ApiJob[][], number, number][] = [
    ['fail then pass', [[job('t', 1, 'failure', '10:00', 5)], [job('t', 2, 'success', '10:10', 5)]], 1, 5],
    ['pass then fail', [[job('t', 1, 'success', '10:00', 5)], [job('t', 2, 'failure', '10:10', 5)]], 0, 0],
    ['fail then fail', [[job('t', 1, 'failure', '10:00', 5)], [job('t', 2, 'failure', '10:10', 5)]], 0, 5],
    ['timed out then pass', [[job('t', 1, 'timed_out', '10:00', 7)], [job('t', 2, 'success', '10:10', 5)]], 1, 7],
    ['cancelled then pass', [[job('t', 1, 'cancelled', '10:00', 5)], [job('t', 2, 'success', '10:10', 5)]], 0, 0],
  ];
  for (const [label, attempts, flips, rerunMinutes] of cases) {
    const a = analyseRun(run(1, attempts.length), attempts);
    assert.equal(a.flips.length, flips, label);
    assert.equal(a.rerun.reduce((sum, e) => sum + e.ms, 0), rerunMinutes * 60_000, label);
  }
});

test('a failed job that a later attempt carried over without running is not re-run time', () => {
  const failed = job('a', 1, 'failure', '10:00', 5);
  const attempts = [[failed, job('b', 1, 'failure', '10:00', 3)], [{ ...failed, id: 99, run_attempt: 2 }, job('b', 2, 'success', '10:10', 3)]];
  const a = analyseRun(run(1, 2), attempts);
  assert.deepEqual(a.flips.map((f) => f.job), ['b']);
  assert.deepEqual(a.rerun.map((e) => e.job.name), ['b']);
});

test('an attempt that lists no jobs is counted as missing, not read as a pass or a crash', () => {
  const a = analyseRun(run(1, 2), [[], [job('t', 2, 'success', '10:10', 5)]]);
  assert.deepEqual([a.missingAttempts, a.flips.length], [[1], 0]);
});

test('a run with an attempt that was not fetched is left out of the analysis', () => {
  const runs = [run(1, 2), run(2, 2), run(3, 1)];
  const jobs = {
    '1/1': [job('t', 1, 'failure', '10:00', 5)],
    '1/2': [job('t', 2, 'success', '10:10', 5)],
    '2/1': [job('t', 1, 'failure', '10:00', 5)],
  };
  assert.deepEqual(analyseRuns({ runs, jobs }).map((a) => a.run.id), [1]);
});

test('job stats add flips and re-run time per workflow and job, most re-run time first, with links', () => {
  const runs = [run(1, 2), run(2, 2), run(3, 1), run(4, 1, { path: '.github/workflows/lint.yml', name: 'Lint' })];
  const jobs = {
    '1/1': [job('unit', 1, 'failure', '10:00', 10), job('e2e', 1, 'success', '10:00', 30)],
    '1/2': [job('unit', 2, 'success', '10:20', 10), job('e2e', 2, 'success', '10:20', 30)],
    '2/1': [job('e2e', 1, 'failure', '11:00', 30)],
    '2/2': [job('e2e', 2, 'success', '11:40', 30)],
  };
  const stats = jobStats(runs, analyseRuns({ runs, jobs }));
  assert.deepEqual(
    stats.map((s) => [s.job, s.workflowRuns, s.rerunRuns, s.failedExecutions, s.flips, s.rerunMs / 60_000]),
    [
      ['e2e', 3, 2, 1, 1, 30],
      ['unit', 3, 1, 1, 1, 10],
    ],
  );
  assert.deepEqual(stats[0].flipLinks.map((l) => [l.runUrl, l.failedAttempt, l.passedAttempt]), [['https://github.com/o/r/actions/runs/2', 1, 2]]);
  assert.equal(stats[0].lastFlipAt, '2026-01-02T11:30:00Z');
});
