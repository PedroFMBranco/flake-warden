// The parts of the eval that decide a score, kept apart from scripts/eval.ts so they can be tested
// without calling the model.

import type { Investigation } from '../src/investigate/investigate.ts';
import type { ReproResult } from '../src/investigate/repro.ts';

export interface Confirmed {
  runs: number;
  failures: number;
}

/** A crashed run, or a run the test did not run in, counts as a failure. */
export function confirmedFrom(result: ReproResult, testId: string): Confirmed {
  const missing = result.runs - (result.ran.get(testId) ?? 0);
  return { runs: result.runs + result.crashed, failures: (result.failures.get(testId) ?? 0) + missing + result.crashed };
}

/** A fix counts only where the answer key puts the bug: a patch that also touches the test is not a product fix. */
export function isAcceptable(
  planted: { acceptableOutcomes: string[]; fixIn: 'test' | 'product' },
  inv: Pick<Investigation, 'outcome' | 'where'>,
  confirmed: Confirmed | null,
): boolean {
  if (!planted.acceptableOutcomes.includes(inv.outcome)) return false;
  if (inv.outcome === 'handoff') return true;
  return inv.where === planted.fixIn && confirmed?.failures === 0;
}

export function sourceLine(commit: string, porcelain: string): string {
  return porcelain.trim() ? `Uncommitted changes on top of ${commit}` : `Commit ${commit}`;
}

export function totalCost(costs: (number | null)[]): string {
  const known = costs.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  return `${costs.includes(null) ? 'at least ' : ''}$${known.toFixed(2)}`;
}
