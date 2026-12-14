// Fetches what a scan reads, stage by stage, within its caps. Every limit hit becomes a note, and a rate-limit
// stop ends with what was fetched so far rather than an error.

import { unzip } from '../sources/github.ts';
import { attribute, isTestResults, junitFindings, showsFlip } from './artifacts.ts';
import { RequestsStopped, type ScanClient } from './client.ts';
import { analyseRuns, jobKey } from './jobs.ts';
import type { RepoRef } from './repo.ts';
import type { ApiArtifact, ApiJob, ApiRun, ScanInput } from './types.ts';

export interface CollectOptions {
  repo: RepoRef;
  days: number;
  now: Date;
  /** Runs to list, newest first, one day at a time. */
  maxRuns: number;
  /** Re-run runs whose attempts are fetched, newest first. */
  maxReruns: number;
  artifacts: boolean;
  maxDownloads: number;
  maxArtifactBytes: number;
  logs: boolean;
  maxLogs: number;
  maxLogBytes: number;
  /** Called after each request or cached answer. A returned promise is awaited, so a caller can let other work run. */
  onProgress?: (progress: ScanProgress) => void | Promise<void>;
}

export type ScanPhase = 'listing runs' | 'reading jobs' | 'downloading artifacts' | 'reading logs';

export interface ScanProgress {
  phase: ScanPhase;
  apiCalls: number;
  cacheHits: number;
  runsListed: number;
}

export const DEFAULTS = {
  days: 30,
  maxCalls: 1500,
  maxRuns: 5000,
  maxReruns: 300,
  maxDownloads: 30,
  maxArtifactBytes: 20 * 1024 * 1024,
  maxLogs: 50,
  maxLogBytes: 5 * 1024 * 1024,
};

const PAGE = 100;
const API_LIST_CAP = 1000;
// Not in the docs: total_count never reads above 2500, whatever the query matches.
const TOTAL_COUNT_CAP = 2500;
const MAX_JOB_PAGES = 10;
// JUnit XML compresses about tenfold, so a test-results archive that inflates past ten times its download cap is
// not test results worth holding in memory.
const INFLATE_RATIO = 10;

export async function collect(client: ScanClient, options: CollectOptions): Promise<ScanInput> {
  const repo = options.repo.full;
  // Whole UTC days, as the API's created filter counts them.
  const since = new Date(`${new Date(options.now.getTime() - options.days * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`);
  const input: ScanInput = {
    repo,
    window: { days: options.days, since: since.toISOString(), until: options.now.toISOString() },
    runsReported: 0,
    runs: [],
    jobs: {},
    attemptConclusions: {},
    artifacts: {},
    artifactFiles: {},
    logs: {},
    notes: [],
    usage: client.usage,
  };
  const notes = input.notes;
  const report = async (phase: ScanPhase) => options.onProgress?.({ phase, ...client.usage, runsListed: input.runs.length });

  // One item that cannot be fetched or read, such as an expired log or a bad zip, becomes a note, and the stages
  // go on with what they have. After a rate-limit stop only cached answers come back.
  async function get<T>(label: string, fetchIt: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fetchIt();
    } catch (error) {
      if (!(error instanceof RequestsStopped)) notes.push(`${label}: ${(error as Error).message.split('\n')[0]}`);
      return undefined;
    }
  }

  // One query per day: the API lists at most 1000 runs for one query, which a busy repository passes in a
  // few days, so a single query for the window would quietly cover only its newest part.
  const seen = new Set<number>();
  const cappedDays: string[] = [];
  let listStopped = false;
  let listedAny = false;
  for (const day of daysBack(since, options.now)) {
    if (listStopped || input.runs.length >= options.maxRuns) break;
    for (let page = 1; page <= API_LIST_CAP / PAGE; page++) {
      const path = `/repos/${repo}/actions/runs?status=completed&created=${day}&exclude_pull_requests=true&per_page=${PAGE}&page=${page}`;
      let body: { total_count: number; workflow_runs: ApiRun[] };
      try {
        body = await client.json<typeof body>(path, (b) => ({ total_count: b.total_count, workflow_runs: b.workflow_runs.map(pickRun) }));
      } catch (error) {
        // Without a first page there is nothing to scan, and its error (such as a 404 for a missing repository) says why.
        if (!listedAny && !(error instanceof RequestsStopped)) throw error;
        if (!(error instanceof RequestsStopped)) notes.push(`run list for ${day} page ${page}: ${(error as Error).message}`);
        listStopped = true;
        break;
      }
      listedAny = true;
      await report('listing runs');
      if (page === 1) {
        input.runsReported += body.total_count;
        if (body.total_count > API_LIST_CAP) cappedDays.push(`${day} (${body.total_count >= TOTAL_COUNT_CAP ? `${TOTAL_COUNT_CAP} or more` : body.total_count})`);
      }
      for (const r of body.workflow_runs) {
        if (seen.has(r.id) || input.runs.length >= options.maxRuns) continue;
        seen.add(r.id);
        input.runs.push(r);
      }
      if (body.workflow_runs.length < PAGE || input.runs.length >= options.maxRuns) break;
    }
  }
  const oldest = input.runs.at(-1)?.created_at ?? 'none';
  if (cappedDays.length > 0) {
    notes.push(`run list cap: the API lists at most ${API_LIST_CAP} runs for one query, and these days had more, so only the newest ${API_LIST_CAP} of each were read: ${cappedDays.join(', ')}`);
  }
  if (input.runs.length >= options.maxRuns && input.runsReported > input.runs.length) {
    notes.push(`--max-runs: stopped listing at ${input.runs.length} runs, back to ${oldest}; the window starts ${input.window.since}`);
  } else if (listStopped) {
    notes.push(`the run list stopped at ${input.runs.length} runs, back to ${oldest}; the window starts ${input.window.since}`);
  }

  // A run whose earlier attempt only waited for approval is not a re-run, so it does not use up --max-reruns.
  const reruns = input.runs.filter((r) => r.run_attempt > 1);
  let examined = 0;
  let seenReruns = 0;
  for (const run of reruns) {
    if (examined >= options.maxReruns) break;
    seenReruns++;
    let approvals = 0;
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      const jobs = await get(`jobs of run ${run.id} attempt ${attempt}`, () => attemptJobs(client, repo, run.id, attempt));
      if (!jobs) break;
      input.jobs[`${run.id}/${attempt}`] = jobs;
      await report('reading jobs');
      if (jobs.length === 0) {
        const found = await get(`attempt ${attempt} of run ${run.id}`, () =>
          client.json<{ conclusion: string | null }>(`/repos/${repo}/actions/runs/${run.id}/attempts/${attempt}`, (b) => ({ conclusion: b.conclusion })),
        );
        if (found) input.attemptConclusions[`${run.id}/${attempt}`] = found.conclusion;
        if (found?.conclusion === 'action_required') approvals++;
      }
    }
    if (approvals < run.run_attempt - 1) examined++;
  }
  if (seenReruns < reruns.length) notes.push(`--max-reruns: examined the newest ${options.maxReruns} re-run runs; ${reruns.length - seenReruns} older ones were not read`);

  const flipped = analyseRuns(input).filter((a) => a.flips.length > 0);
  if (options.artifacts) {
    let downloads = 0;
    let skippedForCap = 0;
    let expired = 0;
    let attemptUnknown = 0;
    let notFlipped = 0;
    const wanted: { run: ApiRun; artifact: ApiArtifact; jobKnown: boolean }[] = [];
    for (const a of flipped) {
      const listing = await get(`artifacts of run ${a.run.id}`, () =>
        client.json<{ artifacts: ApiArtifact[] }>(`/repos/${repo}/actions/runs/${a.run.id}/artifacts?per_page=${PAGE}`, (b) => ({ artifacts: b.artifacts.map(pickArtifact) })),
      );
      await report('downloading artifacts');
      if (!listing) continue;
      const testResults = listing.artifacts.filter(isTestResults);
      expired += testResults.filter((t) => t.expired).length;
      const usable = testResults.filter((t) => !t.expired);
      input.artifacts[String(a.run.id)] = usable;
      const attributed = usable.map((artifact) => attribute(artifact, a));
      attemptUnknown += attributed.filter((t) => t.attempt === null).length;
      const worth = attributed.filter((t) => showsFlip(t, a));
      notFlipped += attributed.filter((t) => t.attempt !== null).length - worth.length;
      wanted.push(...worth.map((t) => ({ run: a.run, artifact: t.artifact, jobKnown: t.job !== null })));
    }
    // An artifact tied to the flipped job by name is the likeliest to hold the failure, so it goes first.
    for (const { run, artifact } of wanted.sort((x, y) => Number(y.jobKnown) - Number(x.jobKnown))) {
      if (artifact.size_in_bytes > options.maxArtifactBytes) {
        notes.push(`artifact "${artifact.name}" on run ${run.id} is ${mb(artifact.size_in_bytes)}, over the ${mb(options.maxArtifactBytes)} cap; not downloaded`);
        continue;
      }
      if (downloads >= options.maxDownloads) {
        skippedForCap++;
        continue;
      }
      downloads++;
      const files = await get(`artifact "${artifact.name}" on run ${run.id}`, () =>
        client.download(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`, (zip) => xmlFiles(zip, options.maxArtifactBytes * INFLATE_RATIO), { maxBytes: options.maxArtifactBytes, keep: 'refuse' }),
      );
      await report('downloading artifacts');
      if (files) input.artifactFiles[String(artifact.id)] = JSON.parse(files);
    }
    if (skippedForCap > 0) notes.push(`--max-downloads: ${skippedForCap} more test-results artifact(s) were not downloaded after ${options.maxDownloads}`);
    if (expired > 0) notes.push(`${expired} test-results artifact(s) of flipped runs had expired`);
    if (notFlipped > 0) notes.push(`${notFlipped} test-results artifact(s) of flipped runs came from jobs or attempts that did not flip; not downloaded`);
    if (attemptUnknown > 0) {
      notes.push(`artifact attempt unknown: ${attemptUnknown} test-results artifact(s) of flipped runs carry no attempt in their name and were uploaded outside every attempt's jobs; not downloaded`);
    }
  }

  if (options.logs) {
    let read = 0;
    let skippedForCap = 0;
    let cut = 0;
    for (const a of flipped) {
      const junit = junitFindings(a, input.artifacts[String(a.run.id)] ?? [], input.artifactFiles).findings;
      for (const flip of a.flips) {
        // JUnit tied to this job already names its failing test; a finding of unknown job does not cover it.
        if (junit.some((f) => f.occurrence.job === jobKey(a.workflow, flip.job))) continue;
        if (read >= options.maxLogs) {
          skippedForCap++;
          continue;
        }
        read++;
        const log = await get(`log of job ${flip.failed.job.id} (run ${a.run.id})`, () =>
          client.download(`/repos/${repo}/actions/jobs/${flip.failed.job.id}/logs`, (body) => body.toString('utf8'), { maxBytes: options.maxLogBytes, keep: 'tail' }),
        );
        await report('reading logs');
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
    const done = reruns.filter((r) => input.jobs[`${r.id}/${r.run_attempt}`]).length;
    notes.push(`stopped early: ${stopped}. Partial result: ${input.runs.length} runs listed, ${done} of ${reruns.length} re-run runs examined; run again later and the cache picks up where this stopped`);
  }
  return input;
}

/** Every UTC date from now back to since, newest first, as YYYY-MM-DD. */
function daysBack(since: Date, now: Date): string[] {
  const days: string[] = [];
  for (let t = Date.parse(now.toISOString().slice(0, 10)); t >= since.getTime(); t -= 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

async function attemptJobs(client: ScanClient, repo: string, runId: number, attempt: number): Promise<ApiJob[]> {
  const jobs: ApiJob[] = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    const body = await client.json<{ total_count: number; jobs: ApiJob[] }>(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${PAGE}&page=${page}`, (b) => ({
      total_count: b.total_count,
      jobs: b.jobs.map(pickJob),
    }));
    jobs.push(...body.jobs);
    if (body.jobs.length < PAGE || jobs.length >= body.total_count) break;
  }
  return jobs;
}

function xmlFiles(zip: Buffer, maxBytes: number): string {
  return JSON.stringify(Object.fromEntries(unzip(zip, { maxBytes, keep: (path) => path.toLowerCase().endsWith('.xml') })));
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
