// The history every reading command shares: --history from a census, or --github from Actions artifacts.

import { readFileSync } from 'node:fs';
import { UsageError } from '../cli-error.ts';
import { DEFAULT_OPTIONS, detect, type Detection } from '../detect.ts';
import type { Run } from '../observation.ts';
import { readHistory, runsFromHistory } from '../sources/census.ts';
import { defaultBranch, githubApi, runsFromGitHub } from '../sources/github.ts';

export const historyOptions = {
  history: { type: 'string' },
  github: { type: 'string' },
  days: { type: 'string', default: '14' },
  'min-failures': { type: 'string', default: String(DEFAULT_OPTIONS.minFailures) },
  'min-broken-runs': { type: 'string', default: String(DEFAULT_OPTIONS.minBrokenRuns) },
  'min-broken-runs-over-flaky': { type: 'string', default: String(DEFAULT_OPTIONS.minBrokenRunsOverFlaky) },
} as const;

export const historyUsage = `  --min-failures N      failures on mixed commits before a test is flaky (default ${DEFAULT_OPTIONS.minFailures})
  --min-broken-runs N   all-failed runs on the newest commit before a test is broken (default ${DEFAULT_OPTIONS.minBrokenRuns})
  --min-broken-runs-over-flaky N
                        all-failed runs on the newest commit before a flaky test is broken instead (default ${DEFAULT_OPTIONS.minBrokenRunsOverFlaky})`;

interface HistoryValues {
  history?: string;
  github?: string;
  days: string;
  'min-failures': string;
  'min-broken-runs': string;
  'min-broken-runs-over-flaky': string;
}

export async function loadRuns(values: HistoryValues): Promise<{ runs: Run[]; branch?: string }> {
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

export async function loadDetection(values: HistoryValues): Promise<{ runs: Run[]; detection: Detection }> {
  const { runs, branch } = await loadRuns(values);
  const detection = detect(runs, {
    minFailures: Number(values['min-failures']),
    minBrokenRuns: Number(values['min-broken-runs']),
    minBrokenRunsOverFlaky: Number(values['min-broken-runs-over-flaky']),
    ...(branch ? { branch } : {}),
  });
  return { runs, detection };
}
