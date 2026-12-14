import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { analyse } from './analyze.ts';
import type { ApiArtifact, ApiJob, ApiRun, ScanInput } from './types.ts';

const RUN: ApiRun = {
  id: 7,
  name: 'CI',
  path: '.github/workflows/ci.yml',
  run_attempt: 2,
  conclusion: 'success',
  event: 'push',
  head_sha: 'abc',
  head_branch: 'main',
  html_url: 'https://github.com/o/r/actions/runs/7',
  created_at: '2026-01-02T10:00:00Z',
};

function job(id: number, name: string, attempt: number, conclusion: string, start: string, end: string): ApiJob {
  return { id, name, run_attempt: attempt, conclusion, started_at: `2026-01-02T${start}:00Z`, completed_at: `2026-01-02T${end}:00Z`, html_url: `https://github.com/o/r/actions/runs/7/job/${id}` };
}

// Attempt 1: "test" fails from 10:00 to 10:10. Attempt 2: it passes from 10:20 to 10:30. "lint" passed once and was carried over.
const JOBS = {
  '7/1': [job(1, 'test', 1, 'failure', '10:00', '10:10'), job(2, 'lint', 1, 'success', '10:00', '10:02')],
  '7/2': [job(3, 'test', 2, 'success', '10:20', '10:30'), job(4, 'lint', 2, 'success', '10:00', '10:02')],
};

function artifact(id: number, name: string, at: string): ApiArtifact {
  return { id, name, size_in_bytes: 1000, expired: false, created_at: `2026-01-02T${at}:00Z` };
}

function junit(outcome: 'passed' | 'failed'): Record<string, string> {
  const body = outcome === 'failed' ? '<failure message="expected 200, got 503">AssertionError</failure>' : '';
  return {
    'reports/junit.xml': `<testsuites><testsuite name="api"><testcase classname="tests.test_api" name="test_health" time="0.2">${body}</testcase><testcase classname="tests.test_api" name="test_list" time="0.1"/></testsuite></testsuites>`,
  };
}

function input(extra: Partial<ScanInput>): ScanInput {
  return {
    repo: 'o/r',
    window: { days: 14, since: '2026-01-01T00:00:00.000Z', until: '2026-01-15T00:00:00.000Z' },
    runsReported: 2,
    runs: [RUN, { ...RUN, id: 8, run_attempt: 1, conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/8' }],
    jobs: JOBS,
    attemptConclusions: {},
    artifacts: {},
    artifactFiles: {},
    logs: {},
    notes: [],
    usage: { apiCalls: 5, cacheHits: 0 },
    ...extra,
  };
}

const summary = (r: ReturnType<typeof analyse>) => r.tests.map((t) => [t.test, t.source, t.confidence, t.occurrences.map((o) => [o.evidence, o.attemptFrom, o.failedAttempt, o.job])]);

test('totals: runs, re-runs, flips, re-run time and runs that failed and were never re-run', () => {
  const r = analyse(input({}));
  assert.deepEqual(
    { ...r.totals },
    { runsReported: 2, runsListed: 2, runsRerun: 1, runsRerunExamined: 1, runsFailedNotRerun: 1, attemptsMissing: 0, approvalWaits: 0, flips: 1, runsWithFlips: 1, rerunMs: 600_000, apiCalls: 5, cacheHits: 0 },
  );
  assert.deepEqual(r.jobs.map((j) => [j.job, j.flips, j.rerunMs]), [['test', 1, 600_000]]);
  assert.equal(r.window.oldestRunListed, '2026-01-02T10:00:00Z');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(r)), 'the result is plain JSON');
});

test('junit: an artifact named with its attempt gives a high-confidence fail-then-pass candidate', () => {
  const r = analyse(input({
    artifacts: { 7: [artifact(51, 'junit-attempt-1', '10:09'), artifact(52, 'junit-attempt-2', '10:29')] },
    artifactFiles: { 51: junit('failed'), 52: junit('passed') },
  }));
  assert.deepEqual(summary(r), [['tests.test_api :: test_health', 'junit', 'high', [['fail-then-pass', 'artifact-name', 1, 'CI / test']]]]);
  assert.deepEqual(r.notes, []);
});

test('junit: an attempt read from the upload time is labelled as such and ranked medium', () => {
  const r = analyse(input({
    artifacts: { 7: [artifact(51, 'test-results-a', '10:09'), artifact(52, 'test-results-b', '10:29')] },
    artifactFiles: { 51: junit('failed'), 52: junit('passed') },
  }));
  assert.deepEqual(summary(r), [['tests.test_api :: test_health', 'junit', 'medium', [['fail-then-pass', 'upload-time', 1, 'CI / test']]]]);
});

test('junit: an artifact whose attempt cannot be told is not read as either attempt', () => {
  // Uploaded between the attempts, with no attempt in the name: neither attempt contains it.
  const r = analyse(input({
    artifacts: { 7: [artifact(51, 'test-results', '10:15'), artifact(52, 'junit-attempt-2', '10:29')] },
    artifactFiles: { 51: junit('failed'), 52: junit('passed') },
  }));
  assert.deepEqual(r.tests, []);
});

test('junit: a failure in one job and a pass in another are not a fail then pass', () => {
  const two = {
    '7/1': [job(1, 'test (a)', 1, 'failure', '10:00', '10:10'), job(2, 'test (b)', 1, 'failure', '10:00', '10:10')],
    '7/2': [job(3, 'test (a)', 2, 'failure', '10:20', '10:30'), job(4, 'test (b)', 2, 'success', '10:20', '10:30')],
  };
  const r = analyse(input({
    jobs: two,
    artifacts: { 7: [artifact(51, 'junit a attempt-1', '10:09'), artifact(52, 'junit b attempt-2', '10:29')] },
    artifactFiles: { 51: junit('failed'), 52: junit('passed') },
  }));
  assert.deepEqual(r.tests, [], 'job a never passed, and job b has no failed result for the test');
  const same = analyse(input({
    jobs: two,
    artifacts: { 7: [artifact(51, 'junit b attempt-1', '10:09'), artifact(52, 'junit b attempt-2', '10:29')] },
    artifactFiles: { 51: junit('failed'), 52: junit('passed') },
  }));
  assert.deepEqual(summary(same), [['tests.test_api :: test_health', 'junit', 'high', [['fail-then-pass', 'artifact-name', 1, 'CI / test (b)']]]]);
});

test('junit: artifacts only from the passing attempt are noted, since the failed one may be gone', () => {
  const r = analyse(input({ artifacts: { 7: [artifact(52, 'test-results', '10:29')] }, artifactFiles: { 52: junit('passed') } }));
  assert.deepEqual(r.tests, []);
  assert.match(r.notes.join('\n'), /run 7: no test-results artifact could be tied to the failed attempt/);
});

test('logs: a failed job log gives candidates tied to the flipped job, never above medium', () => {
  const recorded = readFileSync(new URL('./fixtures/vite-windows-job.log', import.meta.url), 'utf8');
  const r = analyse(input({ logs: { 1: recorded } }));
  assert.deepEqual(summary(r), [
    ['playground/hmr-ssr/__tests__/hmr-ssr.spec.ts > hmr works correctly > nested dep propagation', 'log:vitest', 'medium', [['failed-then-job-passed', 'job-log', 1, 'CI / test']]],
  ]);
  assert.equal(r.tests[0].occurrences[0].link, 'https://github.com/o/r/actions/runs/7/job/1');
  assert.match(r.notes.join('\n'), /1 failed job log\(s\) read; 0 had no failing-test line/);
});

test('missing attempt data is a note and a count, and the run shows no flip', () => {
  const r = analyse(input({ jobs: { '7/1': [], '7/2': JOBS['7/2'] } }));
  assert.equal(r.totals.attemptsMissing, 1);
  assert.equal(r.totals.flips, 0);
  assert.deepEqual(r.notes, ['attempt data missing: 1 re-run run(s) had an attempt that listed no jobs and did not wait for approval, so a flip there cannot be seen: https://github.com/o/r/actions/runs/7']);
});

test('an empty attempt that waited for approval is neither missing data nor a re-run', () => {
  // As recorded on apache/airflow: a fork's pull request run, attempt 1 action_required with no jobs, attempt 2 ran.
  const r = analyse(input({ jobs: { '7/1': [], '7/2': JOBS['7/2'] }, attemptConclusions: { '7/1': 'action_required' } }));
  assert.deepEqual([r.totals.attemptsMissing, r.totals.approvalWaits, r.totals.flips, r.totals.rerunMs], [0, 1, 0, 0]);
  assert.deepEqual(r.notes, [
    "1 run(s) counted as re-run only waited for a maintainer's approval in an earlier attempt (action_required, no jobs); that is not a re-run: https://github.com/o/r/actions/runs/7",
  ]);
});
