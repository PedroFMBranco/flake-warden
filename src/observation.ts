// What the detector reads: one attempt of one CI job, and every test result in it.

export type Outcome = 'passed' | 'failed' | 'skipped';

export interface Failure {
  message: string;
  stack: string[];
}

export interface TestResult {
  testId: string;
  outcome: Outcome;
  durationMs: number;
  failure?: Failure;
}

export interface Run {
  /** The same for every attempt of one job in one workflow run, so a re-run shares it. */
  runId: string;
  /** 1 for the first attempt, 2 for the first re-run, and so on. */
  attempt: number;
  /** The code under test. Mixed results on one commit are what make a test flaky. */
  commit: string;
  /** The branch the run tested, when the source knows it. Runs of other events, such as pull requests, carry a prefixed name like `pr:main` that never equals a branch. */
  branch?: string;
  /** The CI job, when the source knows it. A test can pass in one job and fail in another on the same code without being flaky. */
  job?: string;
  startedAt: string;
  /** Wall time of the job: what a re-run of this attempt costs. */
  durationMs: number;
  tests: TestResult[];
}

const SEPARATOR = ' :: ';

export function testIdOf(file: string, name: string): string {
  return `${file}${SEPARATOR}${name}`;
}

export function fileOf(testId: string): string {
  return testId.split(SEPARATOR, 1)[0];
}

export function splitTestId(testId: string): { file: string; name: string } {
  const at = testId.indexOf(SEPARATOR);
  return at < 0 ? { file: '', name: testId } : { file: testId.slice(0, at), name: testId.slice(at + SEPARATOR.length) };
}
