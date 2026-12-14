// The history every reading command shares: --history from a census, or --github from Actions artifacts.

import { readFileSync } from 'node:fs';
import { UsageError } from '../cli-error.ts';
import { localFile } from '../config.ts';
import { DEFAULT_OPTIONS, detect, type Detection } from '../detect.ts';
import type { Run } from '../observation.ts';
import { readHistory, runsFromHistory, type HistoryRecord } from '../sources/census.ts';
import { defaultBranch, githubApi, readRepoFile, runsFromGitHub } from '../sources/github.ts';
import type { WriteTarget } from './writer.ts';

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

function tokenOrThrow(): string {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('set GITHUB_TOKEN to read workflow runs and artifacts');
  return token;
}

/** Reads a file of the target repository, such as .flaky/config.yml; null when it does not exist. */
export type RepoFiles = (path: string) => Promise<string | null>;

/**
 * Where .flaky/ is read from. A command that writes to GitHub obeys the target repository's default branch,
 * whatever the local checkout holds, and so does one that reads its history with --github. Only a dry run on
 * --history reads --repo-dir.
 */
export async function repoFiles(values: { history?: string; github?: string; 'repo-dir': string }, target: WriteTarget | undefined): Promise<RepoFiles> {
  const remote = target ?? (values.history || !values.github ? undefined : { token: tokenOrThrow(), repo: values.github });
  if (!remote) return async (path) => localFile(values['repo-dir'], path);
  const api = githubApi(remote.token);
  const branch = await defaultBranch(api, remote.repo);
  return (path) => readRepoFile(api, remote.repo, path, branch);
}

/** `records` is the raw census history, which keeps the run order that `runs` drops. */
export async function loadRuns(values: HistoryValues): Promise<{ runs: Run[]; records?: HistoryRecord[]; branch?: string }> {
  if (values.history) {
    const records = readHistory(readFileSync(values.history, 'utf8'));
    return { runs: runsFromHistory(records), records };
  }
  if (values.github) {
    const api = githubApi(tokenOrThrow());
    const since = new Date(Date.now() - Number(values.days) * 86_400_000);
    return { runs: await runsFromGitHub(api, { repo: values.github, since }), branch: await defaultBranch(api, values.github) };
  }
  throw new UsageError();
}

export async function loadDetection(values: HistoryValues): Promise<{ runs: Run[]; records?: HistoryRecord[]; detection: Detection }> {
  const { runs, records, branch } = await loadRuns(values);
  const detection = detect(runs, {
    minFailures: Number(values['min-failures']),
    minBrokenRuns: Number(values['min-broken-runs']),
    minBrokenRunsOverFlaky: Number(values['min-broken-runs-over-flaky']),
    ...(branch ? { branch } : {}),
  });
  return { runs, ...(records ? { records } : {}), detection };
}
