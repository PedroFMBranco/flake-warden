// One self-contained HTML page for a detection. Pure: no I/O, no clock, so any caller with the same plain
// data (a census, GitHub Actions, a preview of some public repository) gets the same page.

import type { BrokenTest, Detection, FlakyTest } from '../detect.ts';
import { hours, percent } from '../format.ts';
import type { RunOutcome } from '../history.ts';
import type { Investigation } from '../investigate/investigate.ts';
import type { PatternReport, Signal } from '../mine.ts';
import { splitTestId, type Failure } from '../observation.ts';
import { html, htmlText, link, safeHref, type Html, type Link } from './escape.ts';
import { STYLE } from './style.ts';

export interface InvestigationEntry {
  result: Pick<Investigation, 'testId' | 'outcome' | 'where' | 'handoffReason' | 'costUsd'>;
  /** Relative to the report: the patch, and the pull request body or the handoff. */
  patchHref?: string;
  bodyHref?: string;
}

/** The part of a row of eval/results*\/results.json that the report shows. */
export interface EvalRow {
  cause: string;
  testId: string;
  expectedPath: string;
  expectedSignal: string | null;
  mined: { verdict: string; topSignal: string | null };
  minerCorrect: boolean;
  outcome: string;
  where: string | null;
  outcomeAcceptable: boolean;
  costUsd: number | null;
}

export interface HtmlReportInput {
  repo: string;
  detection: Detection;
  generatedAt: string;
  commit?: string;
  /** Each test's results, oldest first. */
  outcomes?: Readonly<Record<string, readonly RunOutcome[]>>;
  patterns?: readonly PatternReport[];
  investigations?: readonly InvestigationEntry[];
  issues?: Readonly<Record<string, { number: number; url: string }>>;
  evalRows?: readonly EvalRow[];
}

/** The strip shows at most this many runs, the newest. */
export const STRIP_RUNS = 60;

export function renderHtmlReport(input: HtmlReportInput): string {
  return htmlText(page(reportView(input)));
}

type SignalView = { state: 'found'; label: string; text: string; p: string } | { state: 'none' } | { state: 'not-mined' };

type InvestigationView =
  | { state: 'fix'; text: string; cost: string; links: Link[] }
  | { state: 'handoff'; reason: string; cost: string; links: Link[] }
  | { state: 'none' };

interface FlakyRow {
  testId: string;
  name: string;
  file: string;
  failures: number;
  runs: number;
  rate: string;
  /** Null when the window has no re-run data. */
  lost: string | null;
  issue: Link | null;
  strip: { outcomes: readonly RunOutcome[]; failed: number } | null;
  signal: SignalView;
  investigation: InvestigationView;
  lastFailure: Failure | null;
  minerSummary: string | null;
}

interface BrokenRow {
  testId: string;
  name: string;
  file: string;
  runs: number;
  /** What the newest runs tested: a short commit, or the source's own name such as a census's working tree. */
  newest: string;
  issue: Link | null;
  lastFailure: Failure | null;
}

interface EvalView {
  rows: { cause: string; expected: string; found: string; minerRight: boolean; outcome: string; acceptable: boolean; cost: string }[];
  total: string;
}

interface ReportView {
  repo: string;
  window: string;
  counts: { flaky: number; broken: number; watching: number; stable: number };
  /** Null when the window has no re-run data. */
  lost: { hours: string; attempts: string } | null;
  flaky: FlakyRow[];
  /** False when no investigation result exists at all, so the column is left out instead of saying none in every row. */
  investigated: boolean;
  broken: BrokenRow[];
  eval: EvalView | null;
  generatedAt: string;
  commit: string | null;
}

function reportView(input: HtmlReportInput): ReportView {
  const d = input.detection;
  const hasReruns = d.rerunAttempts > 0;
  const lostMs = d.flaky.reduce((sum, f) => sum + f.rerunCostMs, 0);
  const patterns = new Map((input.patterns ?? []).map((p) => [p.testId, p]));
  const investigations = new Map((input.investigations ?? []).map((i) => [i.result.testId, i]));
  const issueLink = (testId: string): Link | null => {
    const issue = input.issues?.[testId];
    return issue ? { label: `#${issue.number}`, href: safeHref(issue.url) } : null;
  };

  const flaky: FlakyRow[] = d.flaky.toSorted(byCost).map((f) => ({
    testId: f.testId,
    ...splitTestId(f.testId),
    failures: f.failures,
    runs: f.runs,
    rate: percent(f.failRate),
    lost: hasReruns ? hours(f.rerunCostMs) : null,
    issue: issueLink(f.testId),
    strip: stripOf(input.outcomes?.[f.testId]),
    signal: signalView(patterns.get(f.testId)),
    investigation: investigationView(investigations.get(f.testId)),
    lastFailure: f.lastFailure ?? null,
    minerSummary: patterns.get(f.testId)?.summary ?? null,
  }));

  return {
    repo: input.repo,
    window: `${d.runs} runs${d.from && d.to ? `, ${span(d.from, d.to)}` : ''}`,
    counts: { flaky: d.flaky.length, broken: d.broken.length, watching: d.watching.length, stable: d.stable.length },
    lost: hasReruns ? { hours: hours(lostMs), attempts: `over ${d.rerunAttempts} re-run attempt(s)` } : null,
    flaky,
    investigated: flaky.some((r) => r.investigation.state !== 'none'),
    broken: d.broken.toSorted((a, b) => a.testId.localeCompare(b.testId)).map((b: BrokenTest) => ({
      testId: b.testId,
      ...splitTestId(b.testId),
      runs: b.runs,
      newest: /^[0-9a-f]{7,}$/i.test(b.commit) ? `commit ${b.commit.slice(0, 12)}` : b.commit,
      issue: issueLink(b.testId),
      lastFailure: b.lastFailure ?? null,
    })),
    eval: input.evalRows?.length ? evalView(input.evalRows) : null,
    generatedAt: input.generatedAt.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*$/, '$1 $2 UTC'),
    commit: input.commit ?? null,
  };
}

function byCost(a: FlakyTest, b: FlakyTest): number {
  return b.rerunCostMs - a.rerunCostMs || b.failures - a.failures || a.testId.localeCompare(b.testId);
}

function stripOf(outcomes: readonly RunOutcome[] | undefined): FlakyRow['strip'] {
  if (!outcomes?.length) return null;
  const recent = outcomes.slice(-STRIP_RUNS);
  return { outcomes: recent, failed: recent.filter((o) => o === 'failed').length };
}

const SIGNAL_LABEL: Record<Signal['kind'], string> = {
  'tests-run-before': 'Order',
  'duration-near-timeout': 'Duration',
  'wall-clock': 'Clock',
};

function signalLabel(kind: string | null): string {
  return (kind && SIGNAL_LABEL[kind as Signal['kind']]) ?? kind ?? 'unknown';
}

function signalView(report: PatternReport | undefined): SignalView {
  if (!report) return { state: 'not-mined' };
  const top = report.signals[0];
  if (!top) return { state: 'none' };
  return { state: 'found', label: SIGNAL_LABEL[top.kind], text: signalText(top), p: pValue(top.pValue) };
}

function signalText(s: Signal): string {
  switch (s.kind) {
    case 'tests-run-before': {
      const { otherTest, relation, whenTrue, whenFalse } = s.evidence;
      const other = `"${splitTestId(otherTest).name}"`;
      const when = relation === 'ran-earlier' ? 'earlier' : 'just before';
      const [hit, miss] = s.effect >= 0 ? [whenTrue, whenFalse] : [whenFalse, whenTrue];
      const condition = s.effect >= 0 ? `after ${other} ran ${when}` : `when ${other} had not run ${when}`;
      return `Fails ${condition}: ${hit.failed}/${hit.runs} of those runs failed, ${miss.failed}/${miss.runs} of the rest.`;
    }
    case 'duration-near-timeout': {
      const { atOrAbove, below, cutMs } = s.evidence;
      const failures = atOrAbove.failed + below.failed;
      return `Slow when it fails: ${atOrAbove.failed} of ${failures} failures took ${ms(cutMs)} or more.`;
    }
    case 'wall-clock': {
      const { periodMs, near, far } = s.evidence;
      return `Failures bunch up at one point of a ${ms(periodMs)} clock cycle: ${near.failed}/${near.runs} near it failed, ${far.failed}/${far.runs} elsewhere.`;
    }
  }
}

const WHERE: Record<string, string> = { test: 'test code', product: 'product code', both: 'test and product code' };

function investigationView(entry: InvestigationEntry | undefined): InvestigationView {
  if (!entry) return { state: 'none' };
  const { result } = entry;
  const cost = result.costUsd === null ? 'cost unknown' : `$${result.costUsd.toFixed(2)}`;
  const patch = entry.patchHref ? [{ label: 'patch', href: safeHref(entry.patchHref) }] : [];
  if (result.outcome === 'handoff') {
    const body = entry.bodyHref ? [{ label: 'handoff', href: safeHref(entry.bodyHref) }] : [];
    return { state: 'handoff', reason: result.handoffReason, cost, links: body };
  }
  const body = entry.bodyHref ? [{ label: 'PR body', href: safeHref(entry.bodyHref) }] : [];
  return { state: 'fix', text: `Verified fix in ${WHERE[result.where ?? 'test'] ?? result.where}`, cost, links: [...patch, ...body] };
}

function evalView(rows: readonly EvalRow[]): EvalView {
  const known = rows.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  const unknown = rows.some((r) => r.costUsd === null);
  return {
    rows: rows.map((r) => ({
      cause: r.cause,
      expected: r.expectedPath === 'pattern' ? signalLabel(r.expectedSignal) : 'no pattern',
      found: r.mined.verdict === 'pattern' ? signalLabel(r.mined.topSignal) : 'no pattern',
      minerRight: r.minerCorrect,
      outcome: r.outcome + (r.where ? ` (${r.where})` : ''),
      acceptable: r.outcomeAcceptable,
      cost: r.costUsd === null ? 'unknown' : `$${r.costUsd.toFixed(2)}`,
    })),
    total: `Miner right ${rows.filter((r) => r.minerCorrect).length} of ${rows.length}, outcome acceptable ${rows.filter((r) => r.outcomeAcceptable).length} of ${rows.length}, total cost ${unknown ? 'at least ' : ''}$${known.toFixed(2)}.`,
  };
}

// A census spans minutes, so one day shows its times; CI windows of weeks show dates.
function span(from: string, to: string): string {
  const [fromDay, toDay] = [from.slice(0, 10), to.slice(0, 10)];
  return fromDay === toDay ? `${fromDay} ${from.slice(11, 19)} to ${to.slice(11, 19)} UTC` : `${fromDay} to ${toDay}`;
}

const ms = (x: number) => (x >= 60_000 ? `${Number((x / 60_000).toFixed(1))} min` : x >= 1_000 ? `${Number((x / 1_000).toFixed(1))} s` : `${Number(x.toFixed(1))} ms`);
const pValue = (x: number) => (x < 0.001 ? x.toExponential(1) : x.toFixed(3));

function page(v: ReportView): Html {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Flaky tests: ${v.repo}</title>
${STYLE}
</head>
<body>
<main>
<header>
  <p class="eyebrow">flake-warden report</p>
  <h1>${v.repo}</h1>
  <p class="muted">${v.window}</p>
  <dl class="stats num">
    <div><dt>flaky</dt><dd>${v.counts.flaky}</dd></div>
    <div><dt>broken</dt><dd>${v.counts.broken}</dd></div>
    <div><dt>watching</dt><dd>${v.counts.watching}</dd></div>
    <div><dt>stable</dt><dd>${v.counts.stable}</dd></div>
    <div class="lost"><dt>hours lost to re-runs</dt>${
      v.lost ? html`<dd>${v.lost.hours} <span class="muted">${v.lost.attempts}</span></dd>` : html`<dd class="quiet">no re-run data</dd>`
    }</div>
  </dl>
</header>
${flakySection(v.flaky, v.investigated)}
${brokenSection(v.broken)}
${v.eval ? evalSection(v.eval) : null}
<footer class="muted">
  <p class="num">Generated ${v.generatedAt}${v.commit ? html` at commit <code>${v.commit}</code>` : null}.</p>
  <p><b>Flaky</b> failed and passed on the same code. <b>Broken</b> failed every run on its newest commit. <b>Watching</b> failed, but not often enough to say yet. <b>Stable</b> never failed.</p>
</footer>
</main>
</body>
</html>
`;
}

function flakySection(rows: FlakyRow[], investigated: boolean): Html {
  return html`<section id="flaky"${investigated ? html` class="investigated"` : null}>
  <h2>Flaky tests <span class="muted num">${rows.length}</span></h2>
  ${
    rows.length === 0
      ? html`<p class="muted">No flaky tests in this window.</p>`
      : html`<div class="grid head" aria-hidden="true"><span>Test</span><span>Fail rate</span><span>Recent runs</span><span>Top signal</span>${investigated ? html`<span>Investigation</span>` : null}</div>
  ${rows.map((r) => flakyRow(r, investigated))}`
  }
</section>`;
}

function flakyRow(r: FlakyRow, investigated: boolean): Html {
  return html`<details class="row" data-test="${r.testId}">
  <summary class="grid">
    <span class="test"><span class="name">${r.name}</span><span class="file">${r.file}${r.issue ? html` · issue ${link(r.issue)}` : null}</span></span>
    <span class="rate num" data-label="Fail rate"><b>${r.rate}</b> <span class="muted">${r.failures} of ${r.runs}</span>${r.lost ? html`<span class="muted lost-row">${r.lost} lost</span>` : null}</span>
    <span class="strip" data-label="Recent runs">${r.strip ? strip(r.strip) : html`<span class="muted">no per-run data</span>`}</span>
    <span class="signal" data-label="Top signal">${signalCell(r.signal)}</span>
    ${investigated ? html`<span class="inv" data-label="Investigation">${investigationCell(r.investigation)}</span>` : null}
  </summary>
  <div class="detail">
    <h3>Last failure</h3>
    ${failureBlock(r.lastFailure)}
    <h3>Pattern miner</h3>
    <p>${r.minerSummary ?? 'Not mined: the history has no run-order data, or the miner was not run.'}</p>
    ${r.investigation.state === 'handoff' ? html`<h3>Handoff</h3><p>${r.investigation.reason}</p>` : null}
  </div>
</details>`;
}

function strip(s: NonNullable<FlakyRow['strip']>): Html {
  const cell = 4;
  const gap = 1;
  const width = s.outcomes.length * (cell + gap) - gap;
  return html`<svg viewBox="0 0 ${width} 16" width="${width}" height="16" preserveAspectRatio="none" role="img" aria-label="${s.failed} of the last ${s.outcomes.length} runs failed, oldest first"><title>${s.failed} of the last ${s.outcomes.length} runs failed, oldest first</title>${s.outcomes.map((o, i) =>
    o === 'failed'
      ? html`<rect class="f" x="${i * (cell + gap)}" y="0" width="${cell}" height="16" rx="1"/>`
      : html`<rect class="p" x="${i * (cell + gap)}" y="10" width="${cell}" height="6" rx="1"/>`,
  )}</svg>`;
}

function signalCell(s: SignalView): Html {
  if (s.state === 'not-mined') return html`<span class="muted">not mined</span>`;
  if (s.state === 'none') return html`<span class="muted">No pattern: work from the failure</span>`;
  return html`<span class="tag">${s.label}</span> <span class="muted num">corrected p = ${s.p}</span><span class="said">${s.text}</span>`;
}

function investigationCell(i: InvestigationView): Html {
  if (i.state === 'none') return html`<span class="muted">none yet</span>`;
  const links = i.links.length ? html`<span class="links">${i.links.map((l, n) => html`${n ? ' · ' : ''}${link(l)}`)}</span>` : null;
  if (i.state === 'fix') return html`<span class="tag">${i.text}</span> <span class="muted num">${i.cost}</span>${links}`;
  return html`<span class="tag">Handed off</span> <span class="muted num">${i.cost}</span><span class="reason">${i.reason}</span>${links}`;
}

function failureBlock(f: Failure | null): Html {
  if (!f) return html`<p class="muted">The CI report carried no failure message.</p>`;
  return html`<pre>${[f.message, ...f.stack].join('\n')}</pre>`;
}

function brokenSection(rows: BrokenRow[]): Html {
  return html`<section id="broken">
  <h2>Broken tests <span class="muted num">${rows.length}</span></h2>
  ${
    rows.length === 0
      ? html`<p class="muted">No broken tests in this window.</p>`
      : html`<ul class="broken">${rows.map(
          (r) => html`<li data-test="${r.testId}"><details>
    <summary><span class="name">${r.name}</span><span class="file">${r.file}${r.issue ? html` · issue ${link(r.issue)}` : null}</span><span class="muted num">Failed all ${r.runs} runs on <code>${r.newest}</code></span></summary>
    <div class="detail">${failureBlock(r.lastFailure)}</div>
  </details></li>`,
        )}</ul>`
  }
</section>`;
}

function evalSection(e: EvalView): Html {
  const yes = (b: boolean) => (b ? 'yes' : 'no');
  return html`<section id="eval">
  <h2>Eval on planted causes</h2>
  <p class="muted">From a separate eval run, which scores the miner and the agent against an answer key.</p>
  <div class="table-wrap"><table class="num">
    <thead><tr><th>Cause</th><th>Miner expected</th><th>Miner found</th><th>Miner right</th><th>Outcome</th><th>Acceptable</th><th>Cost</th></tr></thead>
    <tbody>${e.rows.map(
      (r) => html`<tr><td>${r.cause}</td><td>${r.expected}</td><td>${r.found}</td><td>${yes(r.minerRight)}</td><td>${r.outcome}</td><td>${yes(r.acceptable)}</td><td>${r.cost}</td></tr>`,
    )}</tbody>
  </table></div>
  <p class="muted">${e.total}</p>
</section>`;
}

