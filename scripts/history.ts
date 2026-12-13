// One line of out/history.jsonl: one test in one census run.

export type Outcome = 'passed' | 'failed' | 'skipped';

export interface Failure {
  message: string;
  stack: string[];
}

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

export function testIdOf(file: string, name: string): string {
  return `${file} :: ${name}`;
}
