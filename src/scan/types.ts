// What a scan reads (GitHub REST shapes, cut to the fields used) and what it produces.
// ScanInput is plain data, so a recorded scan can be analysed again without the network.

/** docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository */
export interface ApiRun {
  id: number;
  name: string | null;
  path: string;
  run_attempt: number;
  conclusion: string | null;
  event: string;
  head_sha: string;
  head_branch: string | null;
  html_url: string;
  created_at: string;
}

/** docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt */
export interface ApiJob {
  id: number;
  name: string;
  run_attempt: number;
  conclusion: string | null;
  started_at: string;
  completed_at: string | null;
  html_url: string | null;
}

/** docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts */
export interface ApiArtifact {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  created_at: string | null;
}

export interface ScanWindow {
  days: number;
  since: string;
  until: string;
}

export interface ScanInput {
  repo: string;
  window: ScanWindow;
  /** GitHub's total_count summed over the days listed. Days after a stop are not in it, and one day's count reads at most 2500. */
  runsReported: number;
  /** Newest first, as the API lists them. */
  runs: ApiRun[];
  /** Jobs of one attempt, keyed `${runId}/${attempt}`. A missing key means that attempt was not fetched. */
  jobs: Record<string, ApiJob[]>;
  /** The conclusion of an attempt that listed no jobs, keyed like `jobs`. `action_required` means it waited for approval. */
  attemptConclusions: Record<string, string | null>;
  /** Artifacts of one run, keyed by run id. Listed only for runs with a flip. */
  artifacts: Record<string, ApiArtifact[]>;
  /** The XML files of one downloaded artifact, keyed by artifact id, then by path in the archive. */
  artifactFiles: Record<string, Record<string, string>>;
  /** The tail of one job's log, keyed by job id. */
  logs: Record<string, string>;
  /** Limits the fetch hit and things it could not read. */
  notes: string[];
  usage: { apiCalls: number; cacheHits: number };
}

export type Confidence = 'high' | 'medium' | 'low';
export type Runner = 'vitest' | 'jest' | 'jest-vitest' | 'pytest' | 'go' | 'ginkgo' | 'maven';
export type TestSource = 'junit' | `log:${Runner}`;

/** How an occurrence ties a test to a flip. */
export type Evidence =
  /** JUnit from both attempts: the test failed in attempt k and passed in a later attempt of the same run. */
  | 'fail-then-pass'
  /** The test failed in the failed attempt and its job passed in a later attempt; the re-run's own result for the test is not known. */
  | 'failed-then-job-passed'
  /** The test failed in a test-results artifact of a flipped run, but which attempt uploaded the artifact is not known. */
  | 'attempt-unknown';

export interface FlipLink {
  runId: number;
  runUrl: string;
  headSha: string;
  failedAttempt: number;
  failedJobUrl: string | null;
  passedAttempt: number;
  passedJobUrl: string | null;
  failedAt: string;
}

export interface JobStat {
  workflow: string;
  workflowPath: string;
  job: string;
  /** Runs of this workflow listed in the window. Jobs were fetched only for re-run runs, so this is not a denominator for the counts below. */
  workflowRuns: number;
  /** Re-run runs examined in which this job ran. */
  rerunRuns: number;
  /** Failed executions of this job inside those re-run runs. Failures in runs that were never re-run are not fetched. */
  failedExecutions: number;
  /** Runs where this job failed in one attempt and passed in a later attempt of the same run. */
  flips: number;
  /** Wall time of this job's failed executions that a later attempt ran again. */
  rerunMs: number;
  lastFlipAt: string | null;
  /** Newest first, at most a few, to check by hand. */
  flipLinks: FlipLink[];
}

export interface TestOccurrence {
  runId: number;
  runUrl: string;
  /** "workflow / job", when the source ties the result to one job. */
  job: string | null;
  failedAttempt: number | null;
  evidence: Evidence;
  confidence: Confidence;
  /** How the attempt was known: from the artifact's name, from its upload time, or from the job log itself. */
  attemptFrom: 'artifact-name' | 'upload-time' | 'job-log' | 'unknown';
  /** The artifact or job log the result came from. */
  link: string | null;
}

export interface TestCandidate {
  test: string;
  source: TestSource;
  /** The best confidence among its occurrences. A log match is never more than medium. */
  confidence: Confidence;
  /** Flipped runs and jobs where this test was seen failing. */
  flips: number;
  jobs: string[];
  occurrences: TestOccurrence[];
}

export interface ScanTotals {
  /** GitHub's total_count summed over the days listed: at least the runs listed, never the whole window after a stop. */
  runsReported: number;
  runsListed: number;
  /** Listed runs with run_attempt above 1, including runs whose earlier attempt only waited for approval. */
  runsRerun: number;
  /** Re-run runs whose every attempt was fetched. */
  runsRerunExamined: number;
  /** Listed runs that concluded failure on their first and only attempt. */
  runsFailedNotRerun: number;
  /** Attempts of examined runs that listed no jobs without having waited for approval: a flip there cannot be seen. */
  attemptsMissing: number;
  /** Attempts that waited for a maintainer's approval (`action_required`) and ran no jobs. The next attempt is not a re-run. */
  approvalWaits: number;
  flips: number;
  runsWithFlips: number;
  rerunMs: number;
  apiCalls: number;
  cacheHits: number;
}

export interface ScanResult {
  repo: string;
  window: ScanWindow & { oldestRunListed: string | null };
  totals: ScanTotals;
  /** Most re-run time first. */
  jobs: JobStat[];
  /** Most flips first. Layer 2, best effort: every entry says how it was found. */
  tests: TestCandidate[];
  notes: string[];
}
