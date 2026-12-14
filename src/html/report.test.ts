import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomesByTest, type RunOutcome } from '../history.ts';
import type { Run } from '../observation.ts';
import { broken, detection, flaky } from '../test-support/detection.ts';
import { renderHtmlReport, STRIP_RUNS, type HtmlReportInput, type InvestigationEntry } from './report.ts';

const base = { repo: 'acme/shop', generatedAt: '2026-12-14T12:00:00.000Z' };

function section(page: string, id: string): string {
  const start = page.indexOf(`<section id="${id}"`);
  assert.ok(start >= 0, `section ${id} exists`);
  return page.slice(start, page.indexOf('</section>', start));
}

function testsIn(page: string, id: string): string[] {
  return [...section(page, id).matchAll(/data-test="([^"]*)"/g)].map((m) => m[1]);
}

test('test names, failure messages, file paths and links from data render inert', () => {
  const evil = `<script>alert("x")</script> & 'quoted' <img src=x onerror=alert(1)>`;
  const id = `demo/<b>bold</b>.test.ts :: ${evil}`;
  const page = renderHtmlReport({
    ...base,
    repo: `<script>repo</script>`,
    detection: detection({ flaky: [flaky(id, { lastFailure: { message: evil, stack: [`at ${evil}`] } })], broken: [broken(`b.test.ts :: ${evil}`)] }),
    issues: { [id]: { number: 7, url: 'javascript:alert(1)' } },
  });
  assert.equal(page.match(/<script/gi), null, 'no script element, from data or otherwise');
  assert.equal(page.match(/<img/gi), null);
  assert.equal(page.match(/<b>bold/g), null);
  assert.ok(page.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quoted&#39; &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(page.includes('demo/&lt;b&gt;bold&lt;/b&gt;.test.ts'));
  assert.doesNotMatch(page, /href="javascript:/i);
  assert.match(page, /issue <span>#7<\/span>/, 'an unsafe link stays text');
});

test('each test appears once in its section, flaky ordered by failures when there is no re-run data', () => {
  const few = 'demo/test/a.test.ts :: fails now and then';
  const many = 'demo/test/b.test.ts :: fails a lot';
  const red = 'demo/test/c.test.ts :: always red';
  const page = renderHtmlReport({
    ...base,
    detection: detection({
      rerunAttempts: 0,
      flaky: [flaky(few, { failures: 3, runs: 30, failRate: 0.1 }), flaky(many, { failures: 12, runs: 30, failRate: 0.4 })],
      broken: [broken(red)],
      watching: ['demo/test/d.test.ts :: once'],
      stable: ['demo/test/e.test.ts :: fine', 'demo/test/e.test.ts :: also fine'],
    }),
  });
  assert.deepEqual(testsIn(page, 'flaky'), [many, few]);
  assert.deepEqual(testsIn(page, 'broken'), [red]);
  assert.equal(page.split(`data-test="${red}"`).length - 1, 1);
  assert.match(page, /<dt>flaky<\/dt><dd>2<\/dd>.*<dt>broken<\/dt><dd>1<\/dd>.*<dt>watching<\/dt><dd>1<\/dd>.*<dt>stable<\/dt><dd>2<\/dd>/s);
  assert.match(page, /<dt>hours lost to re-runs<\/dt><dd class="quiet">no re-run data<\/dd>/);
  assert.match(section(page, 'flaky'), /40%<\/b> <span class="muted">12 of 30/);
});

test('with re-run data the most expensive flaky test comes first and hours lost are shown', () => {
  const cheap = 'a.test.ts :: fails often, cheap';
  const costly = 'a.test.ts :: fails less, costly';
  const page = renderHtmlReport({
    ...base,
    detection: detection({
      rerunAttempts: 3,
      flaky: [flaky(cheap, { failures: 9, rerunCostMs: 600_000 }), flaky(costly, { failures: 2, rerunCostMs: 5_400_000 })],
    }),
  });
  assert.deepEqual(testsIn(page, 'flaky'), [costly, cheap]);
  assert.match(page, /<dt>hours lost to re-runs<\/dt><dd>1\.7 h <span class="muted">over 3 re-run attempt\(s\)/);
  assert.match(section(page, 'flaky'), /1\.5 h lost/);
  assert.doesNotMatch(page, /no re-run data/);
});

test('the page loads nothing from elsewhere: no stylesheet link, no script, links only to data and local files', () => {
  const id = 'a.test.ts :: wobbles';
  const issueUrl = 'https://github.com/acme/shop/issues/12';
  const investigations: InvestigationEntry[] = [
    {
      result: { testId: id, outcome: 'fix-test', where: 'test', handoffReason: '', costUsd: 0.05 },
      patchHref: 'investigations/0123456789ab/change.patch',
      bodyHref: 'investigations/0123456789ab/pull-request.md',
    },
  ];
  const page = renderHtmlReport({
    ...base,
    detection: detection({ flaky: [flaky(id)], broken: [broken('b.test.ts :: red')] }),
    outcomes: { [id]: ['passed', 'failed', 'passed'] },
    issues: { [id]: { number: 12, url: issueUrl } },
    investigations,
    evalRows: [evalRow()],
  });
  assert.doesNotMatch(page, /<link\b/i);
  assert.doesNotMatch(page, /<script\b/i);
  assert.doesNotMatch(page, /@import|url\(/i);
  const targets = [...page.matchAll(/\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(targets, [issueUrl, investigations[0].bodyHref, investigations[0].patchHref].sort());
  assert.ok(page.startsWith('<!doctype html>'));
});

test('the strip shows each run in time order, newest runs only, and outcomes come from the runs in time order', () => {
  const id = 'a.test.ts :: wobbles';
  const run = (startedAt: string, outcome: 'passed' | 'failed' | 'skipped', attempt = 1): Run => ({
    runId: startedAt,
    attempt,
    commit: 'c1',
    startedAt,
    durationMs: 1,
    tests: [{ testId: id, outcome, durationMs: 1 }],
  });
  const outcomes = outcomesByTest([run('2026-01-03', 'passed'), run('2026-01-01', 'failed'), run('2026-01-02', 'skipped'), run('2026-01-01', 'passed', 2)]);
  assert.deepEqual(outcomes[id], ['failed', 'passed', 'passed']);

  const page = (o: HtmlReportInput['outcomes']) => section(renderHtmlReport({ ...base, detection: detection({ flaky: [flaky(id)] }), outcomes: o }), 'flaky');
  assert.deepEqual([...page(outcomes).matchAll(/<rect class="(f|p)"/g)].map((m) => m[1]), ['f', 'p', 'p']);
  assert.match(page(outcomes), /1 of the last 3 runs failed, oldest first/);
  const long = Array.from({ length: STRIP_RUNS + 10 }, (_, i): RunOutcome => (i < 10 ? 'failed' : 'passed'));
  assert.equal(page({ [id]: long }).match(/<rect /g)?.length, STRIP_RUNS);
  assert.match(page({ [id]: long }), /0 of the last 60 runs failed/);
  assert.match(page(undefined), /no per-run data/);
});

test('an investigation shows a verified fix with its files, or a handoff with its reason; no column without any', () => {
  const fixed = 'a.test.ts :: fixed';
  const handed = 'a.test.ts :: handed off';
  const plain = 'a.test.ts :: not investigated';
  const d = detection({ flaky: [flaky(fixed, { failures: 9 }), flaky(handed, { failures: 8 }), flaky(plain, { failures: 7 })] });
  const page = renderHtmlReport({
    ...base,
    detection: d,
    investigations: [
      { result: { testId: fixed, outcome: 'fix-product', where: 'product', handoffReason: '', costUsd: 0.31 }, patchHref: 'investigations/k1/change.patch', bodyHref: 'investigations/k1/pull-request.md' },
      { result: { testId: handed, outcome: 'handoff', where: null, handoffReason: 'the race is in product code', costUsd: null }, patchHref: 'investigations/k2/change.patch', bodyHref: 'investigations/k2/handoff.md' },
    ],
  });
  const row = (id: string) => page.slice(page.indexOf(`data-test="${id}"`), page.indexOf('</details>', page.indexOf(`data-test="${id}"`)));
  assert.match(row(fixed), /Verified fix in product code<\/span> <span class="muted num">\$0\.31<\/span>.*href="investigations\/k1\/change\.patch">patch<\/a>.*href="investigations\/k1\/pull-request\.md">PR body<\/a>/s);
  assert.match(row(handed), /Handed off<\/span> <span class="muted num">cost unknown<\/span><span class="reason">the race is in product code<\/span>/);
  assert.doesNotMatch(row(handed), /change\.patch/, 'an unverified patch is not offered as a fix');
  assert.match(row(plain), /none yet/);

  const none = renderHtmlReport({ ...base, detection: d });
  assert.doesNotMatch(none, /Investigation|none yet/);
  const stale = renderHtmlReport({ ...base, detection: d, investigations: [{ result: { testId: 'a.test.ts :: no longer flaky', outcome: 'handoff', where: null, handoffReason: 'x', costUsd: 0 } }] });
  assert.doesNotMatch(stale, /Investigation|none yet/, 'a result for a test that is no longer flaky adds no column');
});

test('the eval section lists each cause, and is left out without eval rows', () => {
  const page = renderHtmlReport({ ...base, detection: detection(), evalRows: [evalRow(), evalRow({ cause: 'product-race', outcome: 'handoff', where: null, costUsd: null })] });
  const evalPart = section(page, 'eval');
  assert.match(evalPart, /<td>missing-await<\/td><td>no pattern<\/td><td>no pattern<\/td><td>yes<\/td><td>fix-test \(test\)<\/td><td>yes<\/td><td>\$0\.04<\/td>/);
  assert.match(evalPart, /<td>product-race<\/td>.*<td>handoff<\/td><td>yes<\/td><td>unknown<\/td>/);
  assert.match(evalPart, /total cost at least \$0\.04/);
  assert.doesNotMatch(renderHtmlReport({ ...base, detection: detection() }), /id="eval"/);
});

function evalRow(over: Partial<NonNullable<HtmlReportInput['evalRows']>[number]> = {}): NonNullable<HtmlReportInput['evalRows']>[number] {
  return {
    cause: 'missing-await',
    testId: 'demo/test/orders.test.ts :: orders > finds an order',
    expectedPath: 'trace',
    expectedSignal: null,
    mined: { verdict: 'no-pattern', topSignal: null },
    minerCorrect: true,
    outcome: 'fix-test',
    where: 'test',
    outcomeAcceptable: true,
    costUsd: 0.0429,
    ...over,
  };
}
