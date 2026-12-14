import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScanResult } from '../scan/types.ts';
import { render } from './scan.ts';

const result: ScanResult = {
  repo: 'o/r',
  window: { days: 14, since: '2026-01-01T00:00:00.000Z', until: '2026-01-15T00:00:00.000Z', oldestRunListed: '2026-01-01T03:00:00Z' },
  totals: { runsReported: 120, runsListed: 120, runsRerun: 6, runsRerunExamined: 6, runsFailedNotRerun: 9, attemptsMissing: 0, approvalWaits: 0, flips: 4, runsWithFlips: 4, rerunMs: 5_400_000, apiCalls: 31, cacheHits: 0 },
  jobs: [
    {
      workflow: 'CI',
      workflowPath: '.github/workflows/ci.yml',
      job: 'test (windows)',
      workflowRuns: 120,
      rerunRuns: 5,
      failedExecutions: 4,
      flips: 3,
      rerunMs: 1_500_000,
      lastFlipAt: '2026-01-12T10:00:00Z',
      flipLinks: [{ runId: 9, runUrl: 'https://github.com/o/r/actions/runs/9', headSha: 'abc', failedAttempt: 1, failedJobUrl: 'https://github.com/o/r/actions/runs/9/job/91', passedAttempt: 2, passedJobUrl: null, failedAt: '2026-01-12T10:00:00Z' }],
    },
  ],
  tests: [
    {
      test: 'tests/test_api.py::test_health',
      source: 'log:pytest',
      confidence: 'medium',
      flips: 2,
      jobs: ['CI / test (windows)'],
      occurrences: [],
    },
  ],
  notes: ['run list cap: example'],
};

test('the terminal summary gives totals, then jobs by hours lost, then test candidates with their source, then notes', () => {
  const lines = render(result).split('\n');
  assert.equal(lines[0], 'o/r, last 14 days (2026-01-01 to 2026-01-15)');
  assert.equal(lines[1], '120 completed runs read, 6 re-run (6 examined), 4 job flip(s) in 4 run(s), 1.5 h lost to re-runs, 9 failed run(s) never re-run. 31 API call(s), 0 from cache.');
  const at = (text: string) => lines.findIndex((l) => l.includes(text));
  assert.ok(at('top jobs by hours') < at('CI / test (windows)'));
  assert.ok(at('CI / test (windows)') < at('flaky test candidates'));
  assert.ok(at('[log:pytest, medium]  tests/test_api.py::test_health') > at('flaky test candidates'));
  assert.ok(at('notes') < at('- run list cap: example'));
  assert.match(lines[at('CI / test (windows)')], /^\s+25 min  CI \/ test \(windows\)$/);
  assert.match(lines[at('CI / test (windows)') + 1], /3 flip\(s\) in 5 re-run run\(s\), last 2026-01-12, e\.g\. https:\/\/github\.com\/o\/r\/actions\/runs\/9\/job\/91/);
});

test('the header says when the runs read stop short of the window', () => {
  const short = { ...result, window: { ...result.window, oldestRunListed: '2026-01-11T23:55:45Z' } };
  assert.equal(render(short).split('\n')[0], 'o/r, last 14 days (2026-01-01 to 2026-01-15), runs read back to 2026-01-11 only');
});
