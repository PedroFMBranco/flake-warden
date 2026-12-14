import type { Failure, Run } from './observation.ts';

export interface DetectOptions {
  /** Failures, counted only on commits where the test also passed, before a test is called flaky. */
  minFailures: number;
  /** Runs on the newest commit, all failed, before a test is called broken. */
  minBrokenRuns: number;
  /** Runs on the newest commit, all failed, before a flaky test is called broken instead: more evidence than luck gives. */
  minBrokenRunsOverFlaky: number;
  /** Only runs on this branch can make a test broken, so a red pull request doesn't. Unset: every run. */
  branch?: string;
}

export const DEFAULT_OPTIONS: DetectOptions = { minFailures: 2, minBrokenRuns: 2, minBrokenRunsOverFlaky: 5 };

export interface FlakyTest {
  testId: string;
  runs: number;
  failures: number;
  /** Failures over runs, counted on mixed commits only. */
  failRate: number;
  mixedCommits: number;
  /** Re-runs of the same job where this test changed result: the strongest evidence. */
  rerunFlips: number;
  /** Wall time of the failed attempts that were re-run, shared among the flaky tests that failed in each. */
  rerunCostMs: number;
  lastFailedAt: string;
  lastFailure?: Failure;
}

export interface BrokenTest {
  testId: string;
  commit: string;
  runs: number;
  lastFailure?: Failure;
}

export interface Detection {
  runs: number;
  from: string | null;
  to: string | null;
  /** Failed attempts that a later attempt of the same job followed. Zero means the input has no re-run data. */
  rerunAttempts: number;
  flaky: FlakyTest[];
  broken: BrokenTest[];
  stable: string[];
  /** Failed at least once but not enough evidence yet: a lone failure, or a failure fixed by a later commit. */
  watching: string[];
}

interface Result {
  run: Run;
  failed: boolean;
  failure?: Failure;
}

export function detect(runs: Run[], options: DetectOptions = DEFAULT_OPTIONS): Detection {
  const byTest = new Map<string, Result[]>();
  for (const run of runs) {
    for (const test of run.tests) {
      if (test.outcome === 'skipped') continue;
      const results = byTest.get(test.testId) ?? [];
      results.push({ run, failed: test.outcome === 'failed', failure: test.failure });
      byTest.set(test.testId, results);
    }
  }

  const flaky: Omit<FlakyTest, 'rerunCostMs'>[] = [];
  const broken: BrokenTest[] = [];
  const stable: string[] = [];
  const watching: string[] = [];

  // A flaky test that happens to fail a couple of runs on its newest commit keeps its evidence. Only a long
  // all-failed streak, which a flaky test rarely produces by luck, makes it broken.
  for (const [testId, results] of byTest) {
    const mixed = mixedResults(results);
    const failures = mixed.filter((r) => r.failed);
    const brokenOn = brokenCommit(results, options.minBrokenRuns, options.branch);
    const brokenOverFlaky = brokenOn !== null && brokenCommit(results, options.minBrokenRunsOverFlaky, options.branch) !== null;
    if (failures.length >= options.minFailures && !brokenOverFlaky) {
      const lastFail = latest(failures)!;
      flaky.push({
        testId,
        runs: mixed.length,
        failures: failures.length,
        failRate: failures.length / mixed.length,
        mixedCommits: new Set(mixed.map((r) => r.run.commit)).size,
        rerunFlips: rerunFlips(results),
        lastFailedAt: lastFail.run.startedAt,
        lastFailure: lastFail.failure,
      });
    } else if (brokenOn) {
      const failedRuns = results.filter((r) => r.run.commit === brokenOn);
      broken.push({ testId, commit: brokenOn, runs: failedRuns.length, lastFailure: latest(failedRuns)?.failure });
    } else if (results.some((r) => r.failed)) {
      watching.push(testId);
    } else {
      stable.push(testId);
    }
  }

  const { costByTest, rerunAttempts } = rerunCost(runs, new Set(flaky.map((f) => f.testId)));
  const starts = runs.map((r) => r.startedAt).sort();

  return {
    runs: runs.length,
    from: starts[0] ?? null,
    to: starts.at(-1) ?? null,
    rerunAttempts,
    flaky: flaky
      .map((f) => ({ ...f, rerunCostMs: costByTest.get(f.testId) ?? 0 }))
      .sort((a, b) => b.rerunCostMs - a.rerunCostMs || b.failures - a.failures || a.testId.localeCompare(b.testId)),
    broken: broken.sort((a, b) => a.testId.localeCompare(b.testId)),
    stable: stable.sort(),
    watching: watching.sort(),
  };
}

function latest(results: Result[]): Result | undefined {
  return results.reduce<Result | undefined>((best, r) => (!best || r.run.startedAt > best.run.startedAt ? r : best), undefined);
}

function brokenCommit(results: Result[], minRuns: number, branch: string | undefined): string | null {
  const onBranch = results.filter((r) => !branch || r.run.branch === undefined || r.run.branch === branch);
  if (onBranch.length === 0) return null;
  const newest = latest(onBranch)!.run.commit;
  const onNewest = onBranch.filter((r) => r.run.commit === newest);
  return onNewest.length >= minRuns && onNewest.every((r) => r.failed) ? newest : null;
}

// Grouped by commit and job: a test that always fails in one job and always passes in another differs by
// environment, not by luck.
function mixedResults(results: Result[]): Result[] {
  const byCode = Map.groupBy(results, (r) => `${r.run.commit}\0${r.run.job ?? ''}`);
  return [...byCode.values()].filter((rs) => rs.some((r) => r.failed) && rs.some((r) => !r.failed)).flat();
}

function rerunFlips(results: Result[]): number {
  let flips = 0;
  for (const attempts of Map.groupBy(results, (r) => r.run.runId).values()) {
    const ordered = attempts.toSorted((a, b) => a.run.attempt - b.run.attempt);
    for (let i = 1; i < ordered.length; i++) if (ordered[i].failed !== ordered[i - 1].failed) flips++;
  }
  return flips;
}

// A failed attempt that a later attempt of the same job followed was re-run. Its wall time is the cost,
// split among the flaky tests that failed in it. Attempts where no flaky test failed cost flakes nothing.
function rerunCost(runs: Run[], flakyIds: Set<string>): { costByTest: Map<string, number>; rerunAttempts: number } {
  const lastAttempt = new Map<string, number>();
  for (const run of runs) lastAttempt.set(run.runId, Math.max(lastAttempt.get(run.runId) ?? 0, run.attempt));

  const costByTest = new Map<string, number>();
  let rerunAttempts = 0;
  for (const run of runs) {
    const failed = run.tests.filter((t) => t.outcome === 'failed');
    if (failed.length === 0 || run.attempt >= lastAttempt.get(run.runId)!) continue;
    rerunAttempts++;
    const culprits = failed.filter((t) => flakyIds.has(t.testId));
    for (const t of culprits) costByTest.set(t.testId, (costByTest.get(t.testId) ?? 0) + run.durationMs / culprits.length);
  }
  return { costByTest, rerunAttempts };
}
