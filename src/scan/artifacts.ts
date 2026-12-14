// Layer 2 from JUnit artifacts. GitHub lists artifacts per run, not per attempt, so each artifact's attempt is
// read from its name when the name carries it, else from its upload time, else left unknown and said so.

import { parseJUnit } from '../junit.ts';
import { testIdOf } from '../observation.ts';
import { jobKey, type RunAnalysis } from './jobs.ts';
import type { ApiArtifact, Confidence, TestOccurrence } from './types.ts';

const TEST_RESULTS = /junit|test[-_ ]?results?|test[-_ ]?reports?|surefire|xunit/i;
const ATTEMPT_IN_NAME = [/attempt[-_ .]?(\d+)/i, /^flake-warden-(\d+)-/];
const VITEST_UNHANDLED = 'vitest unhandled errors';

export function isTestResults(artifact: ApiArtifact): boolean {
  return TEST_RESULTS.test(artifact.name);
}

export interface Attribution {
  artifact: ApiArtifact;
  attempt: number | null;
  attemptFrom: 'artifact-name' | 'upload-time' | 'unknown';
  /** The job the artifact came from: the one whose name holds every word of the artifact's name, else the one job running when it was uploaded. */
  job: string | null;
}

// Words that say "test results" rather than which job: what is left is usually the matrix values.
const GENERIC = /^(?:test|tests|testresults|test-results|test_results|results?|junit|junit-results|reports?|test-reports?|surefire|surefire-reports|xunit|xml|artifacts?|attempt[-_.]?\d+)$/;

function words(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9._-]+/).filter((w) => w && !GENERIC.test(w));
}

export function attribute(artifact: ApiArtifact, analysis: RunAnalysis): Attribution {
  const executions = [...analysis.executions.values()].flat();
  const uploaded = artifact.created_at ? Date.parse(artifact.created_at) : NaN;
  const running = (attempt: number | null) =>
    executions.filter(
      (e) =>
        (attempt === null || e.attempt === attempt) &&
        e.job.completed_at &&
        Date.parse(e.job.started_at) <= uploaded &&
        uploaded <= Date.parse(e.job.completed_at),
    );
  // A matrix runs many jobs at once, so the upload time rarely names the job; the matrix values in the name do.
  const ownWords = words(artifact.name);
  const byName = ownWords.length === 0 ? [] : [...analysis.executions.keys()].filter((job) => {
    const jobWords = new Set(words(job));
    return ownWords.every((w) => jobWords.has(w));
  });
  const job = (attempt: number | null) => {
    if (byName.length === 1) return byName[0];
    const names = new Set(running(attempt).map((e) => e.job.name));
    return names.size === 1 ? [...names][0] : null;
  };

  for (const pattern of ATTEMPT_IN_NAME) {
    const n = Number(artifact.name.match(pattern)?.[1]);
    if (n >= 1 && n <= analysis.run.run_attempt) return { artifact, attempt: n, attemptFrom: 'artifact-name', job: job(n) };
  }
  const attempts = new Set(running(null).map((e) => e.attempt));
  if (attempts.size === 1) {
    const [attempt] = attempts;
    return { artifact, attempt, attemptFrom: 'upload-time', job: job(attempt) };
  }
  return { artifact, attempt: null, attemptFrom: 'unknown', job: byName.length === 1 ? byName[0] : null };
}

/** Whether an artifact can show a flip: it came from a flipped job, or from an unknown job, in an attempt between that job's failure and its pass. */
export function showsFlip(a: Attribution, analysis: RunAnalysis): boolean {
  if (a.attempt === null) return false;
  return analysis.flips.some((f) => (a.job === null || a.job === f.job) && a.attempt! >= f.failed.attempt && a.attempt! <= f.passed.attempt);
}

interface Result {
  attribution: Attribution;
  failed: boolean;
}

export interface JUnitFinding {
  test: string;
  occurrence: TestOccurrence;
}

/** Tests from the JUnit files of one flipped run's downloaded artifacts. `files` holds each artifact's XML by path. */
export function junitFindings(analysis: RunAnalysis, artifacts: ApiArtifact[], files: Record<string, Record<string, string>>): { findings: JUnitFinding[]; notes: string[] } {
  const run = analysis.run;
  const notes: string[] = [];
  const byTest = new Map<string, Result[]>();
  const attributions = artifacts.filter((a) => files[String(a.id)]).map((a) => attribute(a, analysis));
  for (const attribution of attributions) {
    for (const c of Object.values(files[String(attribution.artifact.id)]).flatMap(parseJUnit)) {
      if (c.outcome === 'skipped' || c.file === VITEST_UNHANDLED || !c.name) continue;
      const test = c.file ? testIdOf(c.file, c.name) : c.name;
      const results = byTest.get(test) ?? [];
      results.push({ attribution, failed: c.outcome === 'failed' });
      byTest.set(test, results);
    }
  }

  const findings: JUnitFinding[] = [];
  const flipJobs = new Map(analysis.flips.map((f) => [f.job, f]));
  const occurrence = (r: Result, evidence: TestOccurrence['evidence'], confidence: Confidence, attemptFrom: TestOccurrence['attemptFrom']): TestOccurrence => ({
    runId: run.id,
    runUrl: run.html_url,
    job: r.attribution.job ? jobKey(analysis.workflow, r.attribution.job) : null,
    failedAttempt: r.attribution.attempt,
    evidence,
    confidence,
    attemptFrom,
    link: `${run.html_url}/artifacts/${r.attribution.artifact.id}`,
  });

  for (const [test, results] of byTest) {
    const known = results.filter((r) => r.attribution.attempt !== null);
    const failure = known.find((f) => f.failed && known.some((p) => !p.failed && p.attribution.attempt! > f.attribution.attempt!));
    if (failure) {
      const pass = known.find((p) => !p.failed && p.attribution.attempt! > failure.attribution.attempt!)!;
      const byName = failure.attribution.attemptFrom === 'artifact-name' && pass.attribution.attemptFrom === 'artifact-name';
      findings.push({ test, occurrence: occurrence(failure, 'fail-then-pass', byName ? 'high' : 'medium', byName ? 'artifact-name' : 'upload-time') });
      continue;
    }
    // Failed in a known attempt of a job that passed later, but no later result for the test itself.
    const tied = known.find((f) => {
      const flip = f.failed && f.attribution.job ? flipJobs.get(f.attribution.job) : undefined;
      return flip && flip.passed.attempt > f.attribution.attempt!;
    });
    if (tied) {
      findings.push({ test, occurrence: occurrence(tied, 'failed-then-job-passed', tied.attribution.attemptFrom === 'artifact-name' ? 'medium' : 'low', tied.attribution.attemptFrom) });
      continue;
    }
    const unattributed = results.find((r) => r.failed && r.attribution.attempt === null);
    if (unattributed) findings.push({ test, occurrence: occurrence(unattributed, 'attempt-unknown', 'low', 'unknown') });
  }

  for (const u of attributions.filter((a) => a.attempt === null)) {
    notes.push(
      `artifact attempt unknown: "${u.artifact.name}" on run ${run.id} (uploaded ${u.artifact.created_at ?? 'at an unknown time'}) carries no attempt in its name and its upload time does not fall in one attempt; its failed tests are listed as attempt-unknown`,
    );
  }
  const failedAttempts = new Set(analysis.flips.map((f) => f.failed.attempt));
  if (attributions.length > 0 && !attributions.some((a) => a.attempt === null || failedAttempts.has(a.attempt))) {
    notes.push(`run ${run.id}: no test-results artifact could be tied to the failed attempt, only to later ones; a failed attempt's artifact may be gone after the re-run`);
  }
  return { findings, notes };
}
