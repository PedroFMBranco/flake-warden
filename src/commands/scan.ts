import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { analyse } from '../scan/analyze.ts';
import { scanClient } from '../scan/client.ts';
import { collect, DEFAULTS } from '../scan/collect.ts';
import { parseRepo } from '../scan/repo.ts';
import type { ScanResult } from '../scan/types.ts';
import { apiBase } from '../sources/github.ts';

export const summary = 'preview re-run flips on any public repository, read-only, nothing installed';

export const usage = `usage:
  flake-warden scan owner/repo|https://github.com/owner/repo [options]

Reads the repository's GitHub Actions history and reports jobs that failed and then passed on a re-run of
the same run, the hours those re-runs cost, and, where JUnit artifacts or job logs show it, the tests behind
them. It only reads. GITHUB_TOKEN is optional, but without it GitHub allows 60 requests an hour and no
artifact or log downloads, so only job-level flips are found.

options:
  --days N              window, counted back from now (default ${DEFAULTS.days})
  --json                print the ScanResult as JSON
  --max-calls N         requests to send at most; cached answers are free (default ${DEFAULTS.maxCalls})
  --max-runs N          runs to list, newest first, one query per day (default ${DEFAULTS.maxRuns})
  --max-reruns N        re-run runs whose attempts are fetched (default ${DEFAULTS.maxReruns})
  --max-downloads N     test-results artifacts to download (default ${DEFAULTS.maxDownloads})
  --max-artifact-mb N   largest artifact to download (default ${DEFAULTS.maxArtifactBytes / 1024 / 1024})
  --max-logs N          failed job logs to read (default ${DEFAULTS.maxLogs})
  --max-log-mb N        read only the end of each log, this many MB (default ${DEFAULTS.maxLogBytes / 1024 / 1024})
  --no-artifacts        skip JUnit artifacts
  --no-logs             skip job logs
  --no-cache            neither read nor write out/scan-cache/`;

const CACHE_DIR = 'out/scan-cache';
const TOP_JOBS = 10;
const TOP_TESTS = 15;

// Most re-runs cost minutes, which "0.0 h" would hide.
function duration(ms: number): string {
  return ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`;
}

function count(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${flag} takes a number, got ${value}`);
  return n;
}

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    allowNegative: true,
    options: {
      days: { type: 'string', default: String(DEFAULTS.days) },
      json: { type: 'boolean', default: false },
      'max-calls': { type: 'string', default: String(DEFAULTS.maxCalls) },
      'max-runs': { type: 'string', default: String(DEFAULTS.maxRuns) },
      'max-reruns': { type: 'string', default: String(DEFAULTS.maxReruns) },
      'max-downloads': { type: 'string', default: String(DEFAULTS.maxDownloads) },
      'max-artifact-mb': { type: 'string', default: String(DEFAULTS.maxArtifactBytes / 1024 / 1024) },
      'max-logs': { type: 'string', default: String(DEFAULTS.maxLogs) },
      'max-log-mb': { type: 'string', default: String(DEFAULTS.maxLogBytes / 1024 / 1024) },
      artifacts: { type: 'boolean', default: true },
      logs: { type: 'boolean', default: true },
      cache: { type: 'boolean', default: true },
    },
  });
  if (positionals.length !== 1) throw new UsageError();
  const repo = parseRepo(positionals[0]);
  const days = count(values.days, '--days');
  if (days === 0) throw new Error('--days must be at least 1');

  const token = process.env.GITHUB_TOKEN || undefined;
  const client = scanClient({ repo, base: apiBase(), token, cacheDir: values.cache ? CACHE_DIR : null, maxCalls: count(values['max-calls'], '--max-calls') });
  const input = await collect(client, {
    repo,
    days,
    now: new Date(),
    maxRuns: count(values['max-runs'], '--max-runs'),
    maxReruns: count(values['max-reruns'], '--max-reruns'),
    // Without a token GitHub answers 401 for artifact downloads and 403 for job logs, even on public repositories.
    artifacts: values.artifacts && token !== undefined,
    maxDownloads: count(values['max-downloads'], '--max-downloads'),
    maxArtifactBytes: count(values['max-artifact-mb'], '--max-artifact-mb') * 1024 * 1024,
    logs: values.logs && token !== undefined,
    maxLogs: count(values['max-logs'], '--max-logs'),
    maxLogBytes: count(values['max-log-mb'], '--max-log-mb') * 1024 * 1024,
  });
  if (!token) {
    input.notes.unshift('no GITHUB_TOKEN: GitHub allows 60 unauthenticated requests an hour and refuses artifact and log downloads, so the scan stops early and finds no test names');
  }
  const result = analyse(input);
  console.log(values.json ? JSON.stringify(result, null, 2) : render(result));
}

export function render(r: ScanResult): string {
  const t = r.totals;
  const lines = [
    `${r.repo}, last ${r.window.days} days (${r.window.since.slice(0, 10)} to ${r.window.until.slice(0, 10)})` +
      (r.window.oldestRunListed && r.window.oldestRunListed.slice(0, 10) > r.window.since.slice(0, 10) ? `, runs read back to ${r.window.oldestRunListed.slice(0, 10)} only` : ''),
    `${t.runsListed} completed runs read${t.runsReported > t.runsListed ? ` (GitHub counts ${t.runsReported} on the days listed)` : ''}, ${t.runsRerun} re-run (${t.runsRerunExamined} examined${t.approvalWaits > 0 ? `, ${t.approvalWaits} of them only waited for approval` : ''}), ` +
      `${t.flips} job flip(s) in ${t.runsWithFlips} run(s), ${duration(t.rerunMs)} lost to re-runs, ${t.runsFailedNotRerun} failed run(s) never re-run. ` +
      `${t.apiCalls} API call(s), ${t.cacheHits} from cache.`,
  ];

  lines.push('', 'top jobs by hours lost to re-runs');
  if (r.jobs.length === 0) lines.push('  none: no job failed and then ran again in the runs examined');
  for (const j of r.jobs.slice(0, TOP_JOBS)) {
    const last = j.lastFlipAt ? `, last ${j.lastFlipAt.slice(0, 10)}` : '';
    lines.push(`  ${duration(j.rerunMs).padStart(7)}  ${j.workflow} / ${j.job}`);
    lines.push(`           ${j.flips} flip(s) in ${j.rerunRuns} re-run run(s)${last}${j.flipLinks[0] ? `, e.g. ${j.flipLinks[0].failedJobUrl ?? j.flipLinks[0].runUrl}` : ''}`);
  }

  lines.push('', 'flaky test candidates (best effort; each says how it was found)');
  if (r.tests.length === 0) lines.push('  none found in JUnit artifacts or job logs');
  for (const c of r.tests.slice(0, TOP_TESTS)) {
    lines.push(`  ${String(c.flips).padStart(3)} flip(s)  [${c.source}, ${c.confidence}]  ${c.test}`);
    if (c.jobs.length > 0) lines.push(`                  in ${c.jobs.join('; ')}`);
  }
  if (r.tests.length > TOP_TESTS) lines.push(`  and ${r.tests.length - TOP_TESTS} more in --json`);

  if (r.notes.length > 0) lines.push('', 'notes', ...r.notes.map((n) => `  - ${n}`));
  return lines.join('\n');
}
