// One line of out/history.jsonl: one test in one census run.

import type { Failure, Outcome, Run } from '../observation.ts';

export { testIdOf } from '../observation.ts';

export interface HistoryRecord {
  runIndex: number;
  seed: number;
  testId: string;
  outcome: Outcome;
  durationMs: number;
  /** Zero-based index in the order its file ran in this run. Files run in parallel. */
  positionInFile: number;
  previousTestId: string | null;
  startedAt: string;
  failure?: Failure;
}

/** Census runs test the working tree, not a commit. */
export const CENSUS_COMMIT = 'working-tree';

// Census runs have no commits and no re-runs: every run is attempt 1 of its own job on one working tree.
export function runsFromHistory(records: HistoryRecord[]): Run[] {
  return [...Map.groupBy(records, (r) => r.runIndex)].map(([runIndex, tests]) => {
    const starts = tests.map((t) => Date.parse(t.startedAt));
    const ends = tests.map((t) => Date.parse(t.startedAt) + t.durationMs);
    return {
      runId: `census-${runIndex}`,
      attempt: 1,
      commit: CENSUS_COMMIT,
      startedAt: new Date(Math.min(...starts)).toISOString(),
      durationMs: Math.max(...ends) - Math.min(...starts),
      tests: tests.map(({ testId, outcome, durationMs, failure }) => ({ testId, outcome, durationMs, ...(failure ? { failure } : {}) })),
    };
  });
}

export function readHistory(text: string): HistoryRecord[] {
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as HistoryRecord);
}
