// Layer 1: job-level flips and re-run time, from the jobs of every attempt of each re-run run.

import type { ApiJob, ApiRun, FlipLink, JobStat, ScanInput } from './types.ts';

const FAILED = new Set(['failure', 'timed_out']);
const MAX_LINKS = 5;

export interface Execution {
  attempt: number;
  job: ApiJob;
  failed: boolean;
  passed: boolean;
  ms: number;
}

export interface Flip {
  run: ApiRun;
  workflow: string;
  job: string;
  failed: Execution;
  passed: Execution;
}

export interface RunAnalysis {
  run: ApiRun;
  workflow: string;
  /** Executions per job name, ordered by attempt. */
  executions: Map<string, Execution[]>;
  flips: Flip[];
  /** Failed executions that a later attempt ran again. */
  rerun: Execution[];
  missingAttempts: number[];
  approvalWaits: number[];
  duplicateNames: string[];
}

export function workflowOf(run: ApiRun): string {
  return run.name ?? run.path;
}

export function jobKey(workflow: string, job: string): string {
  return `${workflow} / ${job}`;
}

/** The attempts of a re-run run, or null when one of them was not fetched. */
export function attemptsOf(input: Pick<ScanInput, 'jobs'>, run: ApiRun): ApiJob[][] | null {
  const attempts: ApiJob[][] = [];
  for (let n = 1; n <= run.run_attempt; n++) {
    const jobs = input.jobs[`${run.id}/${n}`];
    if (!jobs) return null;
    attempts.push(jobs);
  }
  return attempts;
}

// "Re-run failed jobs" lists every job in the new attempt with a new id, but a job that was not run again keeps
// the started_at and completed_at of the attempt it came from. Only a job with new timestamps ran in that attempt.
export function executionsOf(attempts: ApiJob[][]): Map<string, Execution[]> {
  const seen = new Set<string>();
  const byName = new Map<string, Execution[]>();
  attempts.forEach((jobs, index) => {
    for (const job of jobs) {
      const stamp = `${job.name}\0${job.started_at}\0${job.completed_at}`;
      if (seen.has(stamp)) continue;
      seen.add(stamp);
      const list = byName.get(job.name) ?? [];
      list.push({
        attempt: index + 1,
        job,
        failed: FAILED.has(job.conclusion ?? ''),
        passed: job.conclusion === 'success',
        ms: job.completed_at ? Math.max(0, Date.parse(job.completed_at) - Date.parse(job.started_at)) : 0,
      });
      byName.set(job.name, list);
    }
  });
  return byName;
}

// A fork's pull request waits for a maintainer's approval in an attempt that concludes action_required and runs
// no jobs; approving it starts the next attempt. That empty attempt is expected, not missing data.
const APPROVAL = 'action_required';

export function analyseRun(run: ApiRun, attempts: ApiJob[][], conclusions: Record<string, string | null> = {}): RunAnalysis {
  const workflow = workflowOf(run);
  const executions = executionsOf(attempts);
  const flips: Flip[] = [];
  const rerun: Execution[] = [];
  for (const [job, list] of executions) {
    const firstFail = list.find((e) => e.failed);
    const pass = firstFail && list.find((e) => e.passed && e.attempt > firstFail.attempt);
    if (pass) flips.push({ run, workflow, job, failed: list.findLast((e) => e.failed && e.attempt < pass.attempt)!, passed: pass });
    for (const e of list) if (e.failed && list.some((later) => later.attempt > e.attempt)) rerun.push(e);
  }
  const duplicateNames = [...new Set(attempts.flatMap((jobs) => jobs.map((j) => j.name).filter((name, i, all) => all.indexOf(name) !== i)))];
  return {
    run,
    workflow,
    executions,
    flips,
    rerun,
    missingAttempts: attempts.flatMap((jobs, i) => (jobs.length === 0 && conclusions[`${run.id}/${i + 1}`] !== APPROVAL ? [i + 1] : [])),
    approvalWaits: attempts.flatMap((jobs, i) => (jobs.length === 0 && conclusions[`${run.id}/${i + 1}`] === APPROVAL ? [i + 1] : [])),
    duplicateNames,
  };
}

export function analyseRuns(input: Pick<ScanInput, 'runs' | 'jobs'> & Partial<Pick<ScanInput, 'attemptConclusions'>>): RunAnalysis[] {
  return input.runs.flatMap((run) => {
    if (run.run_attempt < 2) return [];
    const attempts = attemptsOf(input, run);
    return attempts ? [analyseRun(run, attempts, input.attemptConclusions)] : [];
  });
}

export function jobStats(runs: ApiRun[], analyses: RunAnalysis[]): JobStat[] {
  const workflowRuns = new Map<string, number>();
  for (const run of runs) workflowRuns.set(run.path, (workflowRuns.get(run.path) ?? 0) + 1);

  const stats = new Map<string, JobStat & { links: FlipLink[] }>();
  const stat = (a: RunAnalysis, job: string) => {
    const key = `${a.run.path}\0${job}`;
    let s = stats.get(key);
    if (!s) {
      s = {
        workflow: a.workflow,
        workflowPath: a.run.path,
        job,
        workflowRuns: workflowRuns.get(a.run.path) ?? 0,
        rerunRuns: 0,
        failedExecutions: 0,
        flips: 0,
        rerunMs: 0,
        lastFlipAt: null,
        flipLinks: [],
        links: [],
      };
      stats.set(key, s);
    }
    return s;
  };

  for (const a of analyses) {
    for (const [job, list] of a.executions) {
      const s = stat(a, job);
      s.rerunRuns++;
      s.failedExecutions += list.filter((e) => e.failed).length;
    }
    for (const e of a.rerun) stat(a, e.job.name).rerunMs += e.ms;
    for (const f of a.flips) {
      const s = stat(a, f.job);
      s.flips++;
      const failedAt = f.failed.job.completed_at ?? f.failed.job.started_at;
      if (!s.lastFlipAt || failedAt > s.lastFlipAt) s.lastFlipAt = failedAt;
      s.links.push({
        runId: a.run.id,
        runUrl: a.run.html_url,
        headSha: a.run.head_sha,
        failedAttempt: f.failed.attempt,
        failedJobUrl: f.failed.job.html_url,
        passedAttempt: f.passed.attempt,
        passedJobUrl: f.passed.job.html_url,
        failedAt,
      });
    }
  }

  return [...stats.values()]
    .map(({ links, ...s }) => ({ ...s, flipLinks: links.sort((x, y) => y.failedAt.localeCompare(x.failedAt)).slice(0, MAX_LINKS) }))
    .filter((s) => s.flips > 0 || s.rerunMs > 0)
    .sort((a, b) => b.rerunMs - a.rerunMs || b.flips - a.flips || jobKey(a.workflow, a.job).localeCompare(jobKey(b.workflow, b.job)));
}
