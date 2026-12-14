// The preview page for one scan of a public repository: what re-runs cost, which jobs flipped, which tests the
// artifacts or logs name, and every limit the scan hit. Pure, like the report: the same data gives the same page.

import { duration } from '../format.ts';
import type { ScanOptions } from '../scan/scan.ts';
import type { Confidence, JobStat, ScanResult, TestCandidate, TestOccurrence } from '../scan/types.ts';
import { githubHref, html, htmlText, link, type Html } from './escape.ts';
import { STYLE } from './style.ts';

export interface ScanPageMeta {
  /** The window and caps the scan ran with. */
  options: ScanOptions;
  /** Whether a GitHub token was available: never the token itself. */
  token: boolean;
  /** False when the scan ignored the cache. */
  cache: boolean;
  cachedSince: string | null;
  generatedAt: string;
}

export function renderScanPage(result: ScanResult, meta: ScanPageMeta): string {
  return htmlText(page(result, meta));
}

const day = (iso: string) => iso.slice(0, 10);
const minute = (iso: string) => iso.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*$/, '$1 $2 UTC');
const mb = (bytes: number) => `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;

function page(r: ScanResult, meta: ScanPageMeta): Html {
  const t = r.totals;
  const short = r.window.oldestRunListed && day(r.window.oldestRunListed) > day(r.window.since) ? html`, runs read back to ${day(r.window.oldestRunListed)} only` : null;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Re-run flips: ${r.repo}</title>
${STYLE}
${SCAN_STYLE}
</head>
<body>
<main>
<header>
  <p class="eyebrow">flake-warden scan preview · <a href="/">scan another repository</a></p>
  <h1>${r.repo}</h1>
  <p class="muted num">Last ${r.window.days} days, ${day(r.window.since)} to ${day(r.window.until)}${short}</p>
  <dl class="stats num">
    <div><dt>runs read</dt><dd>${t.runsListed}</dd></div>
    <div><dt>re-run</dt><dd>${t.runsRerun} <span class="muted">${t.runsRerunExamined} examined</span></dd></div>
    <div><dt>job flips</dt><dd>${t.flips} <span class="muted">in ${t.runsWithFlips} runs</span></dd></div>
    <div><dt>requests</dt><dd>${t.apiCalls} <span class="muted">${t.cacheHits} from cache</span></dd></div>
    <div class="lost"><dt>hours lost to re-runs</dt><dd>${duration(t.rerunMs)} <span class="muted">${t.runsFailedNotRerun} failed runs never re-run</span></dd></div>
  </dl>
  <p class="muted num">${cacheLine(meta)}</p>
  ${meta.token ? null : html`<p class="warn">No GITHUB_TOKEN: only job flips are found, because GitHub refuses artifact and log downloads without a token, and it allows 60 requests an hour.</p>`}
</header>
${jobsSection(r.jobs)}
${testsSection(r.tests)}
<section id="notes">
  <h2>Notes <span class="muted num">${r.notes.length}</span></h2>
  <p class="muted">Limits the scan hit and what it could not know.</p>
  ${r.notes.length === 0 ? html`<p class="muted">None.</p>` : html`<ul class="notes">${r.notes.map((n) => html`<li>${n}</li>`)}</ul>`}
</section>
<footer class="muted">
  <p class="num">Generated ${minute(meta.generatedAt)}. ${capsLine(meta.options)}</p>
  <p><b>A job flip</b> is a job that failed in one attempt of a run and passed when the same run was re-run, on the same commit. <b>Hours lost</b> is the wall time of the failed executions a re-run repeated.</p>
  <p><b>High</b> confidence: JUnit shows the test failing in one attempt and passing in a later attempt of the same job, both named by their artifact. <b>Medium</b>: the test failed and its job passed on re-run, but the re-run's own result for the test is not known, or the attempt was told by upload time. <b>Low</b>: the results could not be tied to one job, the attempt was told only by upload time with no later result, or a log gave the name without its file.</p>
</footer>
</main>
</body>
</html>
`;
}

function cacheLine(meta: ScanPageMeta): string {
  if (!meta.cache) return 'The cache was ignored: every answer is fresh from GitHub.';
  if (!meta.cachedSince) return 'Nothing came from the cache.';
  const minutes = Math.max(0, Math.round((Date.parse(meta.generatedAt) - Date.parse(meta.cachedSince)) / 60_000));
  const age = minutes < 120 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`;
  return `Cached answers date from ${minute(meta.cachedSince)}, ${age} before this page; runs since then are missing unless you refresh.`;
}

function capsLine(o: ScanOptions): string {
  const downloads = o.artifacts ? `${o.maxDownloads} test-results artifacts of up to ${mb(o.maxArtifactBytes)}` : 'no artifacts';
  const logs = o.logs ? `${o.maxLogs} job logs, the last ${mb(o.maxLogBytes)} of each` : 'no logs';
  return `Caps used: ${o.days} days, ${o.maxCalls} requests, ${o.maxRuns} runs, ${o.maxReruns} re-run runs, ${downloads}, ${logs}.`;
}

function jobsSection(jobs: JobStat[]): Html {
  return html`<section id="jobs">
  <h2>Jobs by hours lost to re-runs <span class="muted num">${jobs.length}</span></h2>
  ${
    jobs.length === 0
      ? html`<p class="muted">No job failed and then passed on a re-run in the runs examined.</p>`
      : html`<div class="table-wrap"><table class="num">
    <thead><tr><th>Lost</th><th>Workflow / job</th><th>Flips</th><th>Re-run runs</th><th>Failed</th><th>Last flip</th><th>Flip examples</th></tr></thead>
    <tbody>${jobs.map(
      (j) => html`<tr><td>${duration(j.rerunMs)}</td><td class="wrap">${j.workflow} / ${j.job}</td><td>${j.flips}</td><td>${j.rerunRuns}</td><td>${j.failedExecutions}</td><td>${j.lastFlipAt ? day(j.lastFlipAt) : ''}</td><td class="seen">${j.flipLinks.map(
        (f, i) => html`${i ? ' · ' : ''}${link({ label: `run ${f.runId}, attempt ${f.failedAttempt}`, href: githubHref(f.failedJobUrl ?? f.runUrl) })}`,
      )}</td></tr>`,
    )}</tbody>
  </table></div>`
  }
</section>`;
}

const RUNNER: Record<string, string> = { vitest: 'Vitest', jest: 'Jest', 'jest-vitest': 'Jest or Vitest', pytest: 'pytest', go: 'Go', ginkgo: 'Ginkgo', maven: 'Maven surefire' };

function sourceText(c: TestCandidate): string {
  return c.source === 'junit' ? 'JUnit report' : `job log, ${RUNNER[c.source.slice(4)] ?? c.source.slice(4)} output`;
}

const EVIDENCE: Record<TestOccurrence['evidence'], string> = {
  'fail-then-pass': 'failed, then passed in a later attempt',
  'failed-then-job-passed': 'failed, then its job passed on re-run',
};

function best(c: TestCandidate): TestOccurrence | undefined {
  const rank: Record<Confidence, number> = { high: 2, medium: 1, low: 0 };
  return c.occurrences.toSorted((a, b) => rank[b.confidence] - rank[a.confidence])[0];
}

function testsSection(tests: TestCandidate[]): Html {
  return html`<section id="tests">
  <h2>Flaky test candidates <span class="muted num">${tests.length}</span></h2>
  <p class="muted">Best effort, from JUnit artifacts and failed job logs of flipped runs. Each says where it was found and how sure that is.</p>
  ${
    tests.length === 0
      ? html`<p class="muted">None found in JUnit artifacts or job logs.</p>`
      : html`<div class="table-wrap"><table class="num">
    <thead><tr><th>Flips</th><th>Test</th><th>Found in</th><th>Confidence</th><th>Seen in</th></tr></thead>
    <tbody>${tests.map((c) => {
      const top = best(c);
      return html`<tr data-test="${c.test}"><td>${c.flips}</td><td class="wrap test-name">${c.test}${c.jobs.length ? html`<span class="file">${c.jobs.join('; ')}</span>` : null}</td><td>${sourceText(c)}</td><td><b>${c.confidence}</b>${top ? html`<span class="file">${EVIDENCE[top.evidence]}</span>` : null}</td><td class="seen">${c.occurrences.map(
        (o, i) => html`${i ? ' · ' : ''}${link({ label: `run ${o.runId}`, href: o.link ? githubHref(o.link) : githubHref(o.runUrl) })}`,
      )}</td></tr>`;
    })}</tbody>
  </table></div>`
  }
</section>`;
}

const SCAN_STYLE = html`<style>
header > p.muted { margin: 10px 0 0; font-size: 14px; }
.stats dd .muted { font-size: 14px; font-weight: 400; }
.warn { margin: 14px 0 0; padding: 10px 14px; border: 1px solid var(--fail); border-radius: 6px; max-width: 80ch; }
td.wrap { white-space: normal; overflow-wrap: anywhere; min-width: 16rem; }
td .file { display: block; }
td.seen { white-space: normal; min-width: 14rem; font-size: 13px; }
.test-name { font-family: var(--mono); font-size: 13px; }
.notes { margin: 0; padding-left: 20px; max-width: 100ch; }
.notes li { margin: 0 0 6px; overflow-wrap: anywhere; }
footer p { max-width: 110ch; }
</style>`;
