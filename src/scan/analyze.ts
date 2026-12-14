// The whole scan as one pure function of what was fetched, so a saved ScanInput gives the same ScanResult.

import { junitFindings } from './artifacts.ts';
import { analyseRuns, jobKey, jobStats, type RunAnalysis } from './jobs.ts';
import { failingTestsInLog } from './logs.ts';
import type { Confidence, ScanInput, ScanResult, TestCandidate, TestOccurrence, TestSource } from './types.ts';

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

export function analyse(input: ScanInput): ScanResult {
  const analyses = analyseRuns(input);
  const notes = [...input.notes];
  const found: { test: string; source: TestSource; occurrence: TestOccurrence }[] = [];
  let logsRead = 0;
  let logsWithoutMatch = 0;

  for (const a of analyses) {
    if (a.duplicateNames.length > 0) {
      notes.push(`run ${a.run.id} has several jobs named ${a.duplicateNames.map((n) => `"${n}"`).join(', ')} in one attempt; they are counted as one job, so a flip there may be overcounted`);
    }
    const artifacts = input.artifacts[String(a.run.id)];
    if (artifacts) {
      const junit = junitFindings(a, artifacts, input.artifactFiles);
      notes.push(...junit.notes);
      for (const f of junit.findings) found.push({ test: f.test, source: 'junit', occurrence: f.occurrence });
    }
    for (const flip of a.flips) {
      const log = input.logs[String(flip.failed.job.id)];
      if (log === undefined) continue;
      logsRead++;
      const matches = failingTestsInLog(log);
      if (matches.length === 0) logsWithoutMatch++;
      for (const m of matches) {
        found.push({
          test: m.test,
          source: `log:${m.runner}`,
          occurrence: {
            runId: a.run.id,
            runUrl: a.run.html_url,
            job: jobKey(flip.workflow, flip.job),
            failedAttempt: flip.failed.attempt,
            evidence: 'failed-then-job-passed',
            confidence: m.confidence,
            attemptFrom: 'job-log',
            link: flip.failed.job.html_url,
          },
        });
      }
    }
  }
  const missing = analyses.filter((a) => a.missingAttempts.length > 0);
  if (missing.length > 0) {
    notes.push(`attempt data missing: ${missing.length} re-run run(s) had an attempt that listed no jobs and did not wait for approval, so a flip there cannot be seen: ${examples(missing.map((a) => a.run.html_url))}`);
  }
  const waited = analyses.filter((a) => a.approvalWaits.length > 0);
  if (waited.length > 0) {
    notes.push(`${waited.length} run(s) counted as re-run only waited for a maintainer's approval in an earlier attempt (action_required, no jobs); that is not a re-run: ${examples(waited.map((a) => a.run.html_url))}`);
  }
  if (logsRead > 0) notes.push(`${logsRead} failed job log(s) read; ${logsWithoutMatch} had no failing-test line the patterns recognise (Vitest, Jest, pytest, Go, Ginkgo, Maven surefire)`);

  const flips = analyses.reduce((n, a) => n + a.flips.length, 0);
  return {
    repo: input.repo,
    window: { ...input.window, oldestRunListed: input.runs.at(-1)?.created_at ?? null },
    totals: {
      runsReported: input.runsReported,
      runsListed: input.runs.length,
      runsRerun: input.runs.filter((r) => r.run_attempt > 1).length,
      runsRerunExamined: analyses.length,
      runsFailedNotRerun: input.runs.filter((r) => r.run_attempt === 1 && r.conclusion === 'failure').length,
      attemptsMissing: analyses.reduce((n, a) => n + a.missingAttempts.length, 0),
      approvalWaits: analyses.reduce((n, a) => n + a.approvalWaits.length, 0),
      flips,
      runsWithFlips: analyses.filter((a) => a.flips.length > 0).length,
      rerunMs: rerunMs(analyses),
      apiCalls: input.usage.apiCalls,
      cacheHits: input.usage.cacheHits,
    },
    jobs: jobStats(input.runs, analyses),
    tests: candidates(found),
    notes,
  };
}

function examples(urls: string[]): string {
  return urls.length > 3 ? `${urls.slice(0, 3).join(', ')} and ${urls.length - 3} more` : urls.join(', ');
}

function rerunMs(analyses: RunAnalysis[]): number {
  return analyses.reduce((sum, a) => sum + a.rerun.reduce((s, e) => s + e.ms, 0), 0);
}

function candidates(found: { test: string; source: TestSource; occurrence: TestOccurrence }[]): TestCandidate[] {
  const groups = Map.groupBy(found, (f) => `${f.source}\0${f.test}`);
  return [...groups.values()]
    .map((group) => {
      const occurrences = group.map((g) => g.occurrence);
      const best = occurrences.reduce((b, o) => (RANK[o.confidence] > RANK[b] ? o.confidence : b), 'low' as Confidence);
      return {
        test: group[0].test,
        source: group[0].source,
        confidence: best,
        flips: new Set(occurrences.map((o) => `${o.runId}\0${o.job ?? ''}`)).size,
        jobs: [...new Set(occurrences.flatMap((o) => (o.job ? [o.job] : [])))].sort(),
        occurrences,
      };
    })
    .sort((a, b) => b.flips - a.flips || RANK[b.confidence] - RANK[a.confidence] || a.test.localeCompare(b.test));
}
