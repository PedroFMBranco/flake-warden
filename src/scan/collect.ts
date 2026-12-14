// Fetches what a scan reads, stage by stage, within its caps. Every limit hit becomes a note, and a rate-limit
// stop ends with what was fetched so far rather than an error.

import { unzip } from '../sources/github.ts';
import { isTestResults, junitFindings } from './artifacts.ts';
import { RateLimitStop, type ScanClient } from './client.ts';
import { analyseRuns } from './jobs.ts';
import type { RepoRef } from './repo.ts';
import type { ApiArtifact, ApiJob, ApiRun, ScanInput } from './types.ts';

export interface CollectOptions {
  repo: RepoRef;
  days: number;
  now: Date;
  /** Runs to list, newest first. The API lists at most 1000 for one query. */
  maxRuns: number;
  /** Re-run runs whose attempts are fetched, newest first. */
  maxReruns: number;
  artifacts: boolean;
  maxDownloads: number;
  maxArtifactBytes: number;
  logs: boolean;
  maxLogs: number;
  maxLogBytes: number;
}

export const DEFAULTS = {
  days: 30,
  maxRuns: 1000,
  maxReruns: 300,
  maxDownloads: 30,
  maxArtifactBytes: 20 * 1024 * 1024,
  maxLogs: 50,
  maxLogBytes: 5 * 1024 * 1024,
};

const PAGE = 100;
const API_LIST_CAP = 1000;
const MAX_JOB_PAGES = 10;

export async function collect(client: ScanClient, options: CollectOptions): Promise<ScanInput> {
  const repo = options.repo.full;
  const since = new Date(options.now.getTime() - options.days * 86_400_000);
  const input: ScanInput = {
    repo,
    window: { days: options.days, since: since.toISOString(), until: options.now.toISOString() },
    runsInWindow: 0,
    runs: [],
    jobs: {},
    artifacts: {},
    artifactFiles: {},
    logs: {},
    notes: [],
    usage: client.usage,
  };
  const notes = input.notes;

  // One item that cannot be fetched or read, such as an expired log or a bad zip, becomes a note, and the stages
  // go on with what they have. After a rate-limit stop only cached answers come back.
  async function get<T>(label: string, fetchIt: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fetchIt();
    } catch (error) {
      if (!(error instanceof RateLimitStop)) notes.push(`${label}: ${(error as Error).message.split('\n')[0]}`);
      return undefined;
    }
  }

  const created = since.toISOString().slice(0, 10);
  const wanted = Math.min(options.maxRuns, API_LIST_CAP);
  const seen = new Set<number>();
  for (let page = 1; (page - 1) * PAGE < wanted; page++) {
    const path = `/repos/${repo}/actions/runs?status=completed&created=>=${created}&per_page=${PAGE}&page=${page}`;
    // The run list is the one request a scan cannot do without, so its errors are not swallowed.
    let body: { total_count: number; workflow_runs: ApiRun[] };
    try {
      body = await client.json(path);
    } catch (error) {
      if (error instanceof RateLimitStop) break;
      throw error;
    }
    if (page === 1) input.runsInWindow = body.total_count;
    for (const r of body.workflow_runs) {
      if (seen.has(r.id) || input.runs.length >= wanted) continue;
      seen.add(r.id);
      input.runs.push(pickRun(r));
    }
    if (body.workflow_runs.length < PAGE) break;
  }
  const oldest = input.runs.at(-1)?.created_at ?? 'none';
  if (input.runsInWindow > input.runs.length) {
    if (input.runs.length >= API_LIST_CAP) {
      notes.push(`run list cap: the API lists at most ${API_LIST_CAP} runs for one query and the window holds ${input.runsInWindow}, so only the newest ${input.runs.length} were read, back to ${oldest}; use fewer --days to cover the whole window`);
    } else if (input.runs.length >= options.maxRuns) {
      notes.push(`--max-runs: listed the newest ${input.runs.length} of ${input.runsInWindow} completed runs, back to ${oldest}`);
    } else {
      notes.push(`listed ${input.runs.length} of ${input.runsInWindow} completed runs before stopping, back to ${oldest}`);
    }
  }

  const reruns = input.runs.filter((r) => r.run_attempt > 1);
  const examined = reruns.slice(0, options.maxReruns);
  if (reruns.length > examined.length) notes.push(`--max-reruns: examined the newest ${examined.length} of ${reruns.length} re-run runs`);
  for (const run of examined) {
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const jobs = await get(`jobs of run ${run.id} attempt ${attempt}`, () => attemptJobs(client, repo, run.id, attempt));
      if (!jobs) break;
      input.jobs[`${run.id}/${attempt}`] = jobs;
    }
  }

  const flipped = analyseRuns(input).filter((a) => a.flips.length > 0);
  if (options.artifacts) {
    let downloads = 0;
    let skippedForCap = 0;
    let expired = 0;
    for (const a of flipped) {
      const listing = await get(`artifacts of run ${a.run.id}`, () => client.json<{ artifacts: ApiArtifact[] }>(`/repos/${repo}/actions/runs/${a.run.id}/artifacts?per_page=${PAGE}`));
      if (!listing) continue;
      const testResults = listing.artifacts.filter(isTestResults);
      expired += testResults.filter((t) => t.expired).length;
      const usable = testResults.filter((t) => !t.expired).map(pickArtifact);
      input.artifacts[String(a.run.id)] = usable;
      for (const artifact of usable) {
        if (artifact.size_in_bytes > options.maxArtifactBytes) {
          notes.push(`artifact "${artifact.name}" on run ${a.run.id} is ${mb(artifact.size_in_bytes)}, over the ${mb(options.maxArtifactBytes)} cap; not downloaded`);
          continue;
        }
        if (downloads >= options.maxDownloads) {
          skippedForCap++;
          continue;
        }
        downloads++;
        const files = await get(`artifact "${artifact.name}" on run ${a.run.id}`, () =>
          client.download(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`, xmlFiles, { maxBytes: options.maxArtifactBytes, keep: 'refuse' }),
        );
        if (files) input.artifactFiles[String(artifact.id)] = JSON.parse(files);
      }
    }
    if (skippedForCap > 0) notes.push(`--max-downloads: ${skippedForCap} more test-results artifact(s) were not downloaded after ${options.maxDownloads}`);
    if (expired > 0) notes.push(`${expired} test-results artifact(s) of flipped runs had expired`);
  }

  if (options.logs) {
    let read = 0;
    let skippedForCap = 0;
    let cut = 0;
    for (const a of flipped) {
      const artifacts = input.artifacts[String(a.run.id)] ?? [];
      const junitCovers = junitFindings(a, artifacts, input.artifactFiles).findings.some((f) => f.occurrence.failedAttempt !== null);
      if (junitCovers) continue;
      for (const flip of a.flips) {
        if (read >= options.maxLogs) {
          skippedForCap++;
          continue;
        }
        read++;
        const log = await get(`log of job ${flip.failed.job.id} (run ${a.run.id})`, () =>
          client.download(`/repos/${repo}/actions/jobs/${flip.failed.job.id}/logs`, (body) => body.toString('utf8'), { maxBytes: options.maxLogBytes, keep: 'tail' }),
        );
        if (log === undefined) continue;
        input.logs[String(flip.failed.job.id)] = log;
        // A tail cut mid-character decodes to a few more bytes than it had.
        if (Buffer.byteLength(log) >= options.maxLogBytes - 3) cut++;
      }
    }
    if (skippedForCap > 0) notes.push(`--max-logs: ${skippedForCap} more failed job log(s) were not read after ${options.maxLogs}`);
    if (cut > 0) notes.push(`${cut} job log(s) were longer than ${mb(options.maxLogBytes)}; only their end was read, so a failure printed earlier is missed`);
  }

  const stopped = client.stopped();
  if (stopped) {
    const done = examined.filter((r) => input.jobs[`${r.id}/${r.run_attempt}`]).length;
    notes.push(`rate limit reached: ${stopped}. Partial result: ${input.runs.length} runs listed, ${done} of ${reruns.length} re-run runs examined; run again later and the cache picks up where this stopped`);
  }
  return input;
}

async function attemptJobs(client: ScanClient, repo: string, runId: number, attempt: number): Promise<ApiJob[]> {
  const jobs: ApiJob[] = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    const body = await client.json<{ total_count: number; jobs: ApiJob[] }>(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${PAGE}&page=${page}`);
    jobs.push(...body.jobs.map(pickJob));
    if (body.jobs.length < PAGE || jobs.length >= body.total_count) break;
  }
  return jobs;
}

function xmlFiles(zip: Buffer): string {
  return JSON.stringify(Object.fromEntries([...unzip(zip)].filter(([path]) => path.toLowerCase().endsWith('.xml'))));
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function pickRun(r: ApiRun): ApiRun {
  const { id, name, path, run_attempt, conclusion, event, head_sha, head_branch, html_url, created_at } = r;
  return { id, name, path, run_attempt, conclusion, event, head_sha, head_branch, html_url, created_at };
}

function pickJob(j: ApiJob): ApiJob {
  const { id, name, run_attempt, conclusion, started_at, completed_at, html_url } = j;
  return { id, name, run_attempt, conclusion, started_at, completed_at, html_url };
}

function pickArtifact(a: ApiArtifact): ApiArtifact {
  const { id, name, size_in_bytes, expired, created_at } = a;
  return { id, name, size_in_bytes, expired, created_at };
}
