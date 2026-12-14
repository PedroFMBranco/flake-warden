// Per-test facts the Detection leaves out: how often a test ran, and when it first and last failed.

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
