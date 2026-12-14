// Per-test facts the Detection leaves out: how often a test ran, when it first and last failed, and its results over time.

import type { Run } from './observation.ts';

export interface TestHistory {
  /** Non-skipped results. */
  runs: number;
  firstFailedAt?: string;
  lastFailedAt?: string;
}

export function historyByTest(runs: readonly Run[]): Map<string, TestHistory> {
  const byTest = new Map<string, TestHistory>();
  for (const run of runs) {
    for (const test of run.tests) {
      if (test.outcome === 'skipped') continue;
      const h = byTest.get(test.testId) ?? { runs: 0 };
      h.runs++;
      if (test.outcome === 'failed') {
        if (!h.firstFailedAt || run.startedAt < h.firstFailedAt) h.firstFailedAt = run.startedAt;
        if (!h.lastFailedAt || run.startedAt > h.lastFailedAt) h.lastFailedAt = run.startedAt;
      }
      byTest.set(test.testId, h);
    }
  }
  return byTest;
}

export type RunOutcome = 'passed' | 'failed';

/** Each test's non-skipped results, oldest run first; re-run attempts of one run follow their first attempt. */
export function outcomesByTest(runs: readonly Run[]): Record<string, RunOutcome[]> {
  const ordered = runs.toSorted((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.attempt - b.attempt));
  const byTest: Record<string, RunOutcome[]> = {};
  for (const run of ordered) {
    for (const test of run.tests) {
      if (test.outcome === 'skipped') continue;
      (byTest[test.testId] ??= []).push(test.outcome);
    }
  }
  return byTest;
}
