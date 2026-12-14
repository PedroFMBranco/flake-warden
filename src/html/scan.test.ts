import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS } from '../scan/collect.ts';
import type { ScanResult } from '../scan/types.ts';
import { renderScanPage, type ScanPageMeta } from './scan.ts';

const evil = `<img src=x onerror=alert(1)>`;

function result(extra: Partial<ScanResult> = {}): ScanResult {
  return {
    repo: 'o/r',
    window: { days: 14, since: '2026-01-01T00:00:00.000Z', until: '2026-01-15T00:00:00.000Z', oldestRunListed: '2026-01-01T03:00:00Z' },
    totals: { runsReported: 120, runsListed: 120, runsRerun: 6, runsRerunExamined: 6, runsFailedNotRerun: 9, attemptsMissing: 0, approvalWaits: 0, flips: 4, runsWithFlips: 4, rerunMs: 5_400_000, apiCalls: 31, cacheHits: 7 },
    jobs: [
      {
        workflow: `CI ${evil}`,
        workflowPath: '.github/workflows/ci.yml',
        job: `test "windows" \u001b[31m`,
        workflowRuns: 120,
        rerunRuns: 5,
        failedExecutions: 4,
        flips: 3,
        rerunMs: 1_500_000,
        lastFlipAt: '2026-01-12T10:00:00Z',
        flipLinks: [
          { runId: 9, runUrl: 'https://github.com/o/r/actions/runs/9', headSha: 'abc', failedAttempt: 1, failedJobUrl: 'https://github.com/o/r/actions/runs/9/job/91', passedAttempt: 2, passedJobUrl: null, failedAt: '2026-01-12T10:00:00Z' },
          { runId: 8, runUrl: 'https://github.com/o/r/actions/runs/8', headSha: 'abd', failedAttempt: 1, failedJobUrl: 'javascript:alert(1)', passedAttempt: 2, passedJobUrl: null, failedAt: '2026-01-11T10:00:00Z' },
        ],
      },
    ],
    tests: [
      {
        test: `tests/a.test.ts > ${evil}\u0000`,
        source: 'junit',
        confidence: 'high',
        flips: 2,
        jobs: [`CI ${evil} / test`],
        occurrences: [
          { runId: 9, runUrl: 'https://github.com/o/r/actions/runs/9', job: null, failedAttempt: 1, evidence: 'fail-then-pass', confidence: 'high', attemptFrom: 'artifact-name', link: 'https://github.com.evil.test/o/r/actions/runs/9/artifacts/1' },
        ],
      },
      { test: 'tests/test_api.py::test_health', source: 'log:pytest', confidence: 'medium', flips: 1, jobs: [], occurrences: [] },
    ],
    notes: [`run list cap: ${evil}`, 'artifact "x" on run 9: the archive inflates to more than 100.0 MB; not read'],
    ...extra,
  };
}

const meta: ScanPageMeta = {
  options: { ...DEFAULTS, days: 14, maxCalls: 600, artifacts: true, logs: true },
  token: true,
  cache: true,
  cachedSince: '2026-01-15T09:30:00.000Z',
  generatedAt: '2026-01-15T10:00:00.000Z',
};

test('names, notes and links from a scan render inert, and links go only to github.com or back to the form', () => {
  const page = renderScanPage(result(), meta);
  assert.equal(page.match(/<img/gi), null);
  assert.equal(page.match(/<script/gi), null, 'the page runs no script');
  assert.ok(page.includes('tests/a.test.ts &gt; &lt;img src=x onerror=alert(1)&gt;�'));
  assert.ok(page.includes('test &quot;windows&quot; �[31m'), 'quotes escaped and control characters replaced');
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(page), 'no control character reaches the page');
  const hrefs = [...page.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, ['/', 'https://github.com/o/r/actions/runs/9/job/91']);
  assert.ok(page.includes('<span>run 8, attempt 1</span>'), 'a javascript: link stays text');
  assert.ok(page.includes('<span>run 9</span>'), 'a link to a look-alike host stays text');
});

test('the page gives the totals, the jobs by hours lost, each test with its source and confidence, every note and the caps used', () => {
  const page = renderScanPage(result(), meta);
  const text = page.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const expected of [
    'runs read 120',
    're-run 6 6 examined',
    'job flips 4 in 4 runs',
    'requests 31 7 from cache',
    'hours lost to re-runs 1.5 h',
    '25 min CI &lt;img src=x onerror=alert(1)&gt; / test',
    'JUnit report high failed, then passed in a later attempt',
    'job log, pytest output medium',
    'artifact &quot;x&quot; on run 9: the archive inflates to more than 100.0 MB; not read',
    'Cached answers date from 2026-01-15 09:30 UTC, 30 min before this page',
    'Caps used: 14 days, 600 requests, 5000 runs, 300 re-run runs, 30 test-results artifacts of up to 20 MB, 50 job logs, the last 5 MB of each.',
  ]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.ok(!text.includes('No GITHUB_TOKEN'));
  assert.ok(renderScanPage(result(), { ...meta, token: false }).includes('No GITHUB_TOKEN: only job flips are found'));
});
