import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { DEFAULT_OPTIONS, detect, type Detection } from '../detect.ts';
import type { Run } from '../observation.ts';
import { defaultBranch, githubApi, runsFromGitHub } from '../sources/github.ts';
import { readHistory, runsFromHistory } from '../sources/census.ts';

export const summary = 'sort tests into flaky, broken, watching and stable';

export const usage = `usage:
  flake-warden detect --history out/history.jsonl [--json]
  GITHUB_TOKEN=... flake-warden detect --github owner/repo [--days 14] [--json]

options:
  --min-failures N      failures on mixed commits before a test is flaky (default ${DEFAULT_OPTIONS.minFailures})
  --min-broken-runs N   all-failed runs on the newest commit before a test is broken (default ${DEFAULT_OPTIONS.minBrokenRuns})`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      history: { type: 'string' },
      github: { type: 'string' },
      days: { type: 'string', default: '14' },
      json: { type: 'boolean', default: false },
      'min-failures': { type: 'string', default: String(DEFAULT_OPTIONS.minFailures) },
      'min-broken-runs': { type: 'string', default: String(DEFAULT_OPTIONS.minBrokenRuns) },
    },
  });

  const { runs, branch } = await loadRuns(values);
  const detection = detect(runs, {
    minFailures: Number(values['min-failures']),
    minBrokenRuns: Number(values['min-broken-runs']),
    ...(branch ? { branch } : {}),
  });
  if (values.json) console.log(JSON.stringify(detection, null, 2));
  else print(detection);
}

async function loadRuns(values: { history?: string; github?: string; days: string }): Promise<{ runs: Run[]; branch?: string }> {
  if (values.history) return { runs: runsFromHistory(readHistory(readFileSync(values.history, 'utf8'))) };
  if (values.github) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) throw new Error('set GITHUB_TOKEN to read workflow runs and artifacts');
    const api = githubApi(token);
    const since = new Date(Date.now() - Number(values.days) * 86_400_000);
    return { runs: await runsFromGitHub(api, { repo: values.github, since }), branch: await defaultBranch(api, values.github) };
  }
  throw new UsageError();
}

function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

function print(d: Detection): void {
  console.log(`${d.runs} runs from ${d.from ?? '-'} to ${d.to ?? '-'}`);
  console.log(`${d.flaky.length} flaky, ${d.broken.length} broken, ${d.stable.length} stable, ${d.watching.length} watching\n`);
  if (d.flaky.length) {
    const hasReruns = d.rerunAttempts > 0;
    console.log(hasReruns ? 'flaky, most expensive first' : 'flaky, most failures first (no re-runs in this history, so no hours lost)');
    for (const f of d.flaky) {
      const cost = hasReruns ? `, ${f.rerunFlips} re-run flip(s), ${hours(f.rerunCostMs)} lost to re-runs` : '';
      console.log(`  ${f.testId}`);
      console.log(`    ${f.failures}/${f.runs} failed (${(f.failRate * 100).toFixed(0)}%) on ${f.mixedCommits} commit(s)${cost}`);
      if (f.lastFailure) console.log(`    last: ${f.lastFailure.message.split('\n')[0].slice(0, 120)}`);
    }
  }
  if (d.broken.length) {
    console.log(`\nbroken: failed every run on its newest commit`);
    for (const b of d.broken) console.log(`  ${b.testId} (${b.runs} runs on ${b.commit.slice(0, 12)})`);
  }
  if (d.watching.length) {
    console.log(`\nwatching: failed, but not enough evidence yet`);
    for (const id of d.watching) console.log(`  ${id}`);
  }
}
