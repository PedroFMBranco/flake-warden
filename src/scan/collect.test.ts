import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyse } from './analyze.ts';
import { scanClient } from './client.ts';
import { collect, DEFAULTS, type CollectOptions, type ScanProgress } from './collect.ts';
import { parseRepo } from './repo.ts';
import type { ApiJob, ApiRun } from './types.ts';

const BASE = 'https://api.test';
const TOKEN = 'ghp_test_token_value';
const NOW = new Date('2026-01-15T00:00:00Z');
const LIST = (day: string, page = 1) => `${BASE}/repos/o/r/actions/runs?status=completed&created=${day}&exclude_pull_requests=true&per_page=100&page=${page}`;
const TODAY = '2026-01-15';
const JOBS = (run: number, attempt: number) => `${BASE}/repos/o/r/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100&page=1`;

type Route = Response | (() => Response);

// A fetch that answers from a route table, counts the rate limit down, and records the headers of every request.
function fakeFetch(routes: Record<string, Route>, rate = { remaining: 4000, limit: 5000 }) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    requests.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    // Days with no route have no runs.
    const route = routes[url] ?? (url.includes('/actions/runs?status=completed&created=') ? json({ total_count: 0, workflow_runs: [] }) : undefined);
    if (!route) return new Response(`no route for ${url}`, { status: 404 });
    const response = typeof route === 'function' ? route() : route.clone();
    if (url.startsWith(BASE)) {
      rate.remaining--;
      response.headers.set('x-ratelimit-remaining', String(rate.remaining));
      response.headers.set('x-ratelimit-limit', String(rate.limit));
      response.headers.set('x-ratelimit-reset', '1768435200');
    }
    return response;
  }) as typeof fetch;
  return { fn, requests };
}

const json = (body: unknown) => () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });

function run(id: number, attempts: number, created = '2026-01-10T10:00:00Z'): ApiRun {
  return { id, name: 'CI', path: '.github/workflows/ci.yml', run_attempt: attempts, conclusion: 'success', event: 'push', head_sha: `sha${id}`, head_branch: 'main', html_url: `https://github.com/o/r/actions/runs/${id}`, created_at: created };
}

function job(id: number, attempt: number, conclusion: string, start: string, end: string): ApiJob {
  return { id, name: 'test', run_attempt: attempt, conclusion, started_at: `2026-01-10T${start}:00Z`, completed_at: `2026-01-10T${end}:00Z`, html_url: `https://github.com/o/r/actions/runs/1/job/${id}` };
}

function flippedRun(id: number): Record<string, Route> {
  return {
    [JOBS(id, 1)]: json({ total_count: 1, jobs: [job(id * 10 + 1, 1, 'failure', '10:00', '10:10')] }),
    [JOBS(id, 2)]: json({ total_count: 1, jobs: [job(id * 10 + 2, 2, 'success', '10:20', '10:30')] }),
  };
}

function options(extra: Partial<CollectOptions> = {}): CollectOptions {
  return { ...DEFAULTS, repo: parseRepo('o/r'), days: 14, now: NOW, artifacts: true, logs: true, ...extra };
}

function zip(files: Record<string, string>): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'fw-scan-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, 'src', path, '..'), { recursive: true });
      writeFileSync(join(dir, 'src', path), text);
    }
    execFileSync('zip', ['-q', '-r', '../a.zip', '.'], { cwd: join(dir, 'src') });
    return readFileSync(join(dir, 'a.zip'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('runs are listed one day per query, and a day past the 1000-run cap is noted', async () => {
  const routes: Record<string, Route> = {};
  for (let page = 1; page <= 10; page++) {
    routes[LIST('2026-01-14', page)] = json({ total_count: 1500, workflow_runs: Array.from({ length: 100 }, (_, i) => run(page * 1000 + i, 1, '2026-01-14T12:00:00Z')) });
  }
  routes[LIST('2026-01-01')] = json({ total_count: 2, workflow_runs: [run(1, 1, '2026-01-01T09:00:00Z'), run(2, 1, '2026-01-01T08:00:00Z')] });
  const fake = fakeFetch(routes);
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn }), options());
  assert.equal(input.window.since, '2026-01-01T00:00:00.000Z');
  assert.deepEqual([input.runs.length, input.runsReported, input.runs.at(-1)!.created_at], [1002, 1502, '2026-01-01T08:00:00Z']);
  assert.ok(!fake.requests.some((r) => r.url.includes('2026-01-14&exclude_pull_requests=true&per_page=100&page=11')), 'never asks for page 11');
  assert.equal(fake.requests.length, 15 + 9, 'one request for each of 15 days, and 9 more pages for the busy one');
  assert.deepEqual(input.notes, [
    'run list cap: the API lists at most 1000 runs for one query, and these days had more, so only the newest 1000 of each were read: 2026-01-14 (1500)',
  ]);
});

test('--max-runs stops the listing and says how far back it got', async () => {
  const routes: Record<string, Route> = { [LIST(TODAY)]: json({ total_count: 3, workflow_runs: [run(1, 1), run(2, 1), run(3, 1)] }) };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: fakeFetch(routes).fn }), options({ maxRuns: 2 }));
  assert.equal(input.runs.length, 2);
  assert.deepEqual(input.notes, ['--max-runs: stopped listing at 2 runs, back to 2026-01-10T10:00:00Z; the window starts 2026-01-01T00:00:00.000Z']);
});

test('a rate limit down to its reserve stops cleanly with a partial result and a note', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 3, workflow_runs: [run(1, 2), run(2, 2), run(3, 2)] }),
    ...flippedRun(1),
    ...flippedRun(2),
    ...flippedRun(3),
  };
  // Seventeen requests take it to the reserve of 100: one list request per day of the window, then both attempts of run 1.
  const fake = fakeFetch(routes, { remaining: 117, limit: 5000 });
  const client = scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn });
  const input = await collect(client, options({ artifacts: false, logs: false }));
  assert.equal(fake.requests.length, 17);
  const result = analyse(input);
  assert.deepEqual([result.totals.runsRerun, result.totals.runsRerunExamined, result.totals.flips], [3, 1, 1]);
  assert.match(result.notes.at(-1)!, /^stopped early: rate limit down to 100 of 5000 requests after 17 calls .*Partial result: 3 runs listed, 1 of 3 re-run runs examined/);
});

test('a 403 rate-limit refusal also stops cleanly', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    [JOBS(1, 1)]: () => new Response('API rate limit exceeded', { status: 403, headers: { 'retry-after': '60' } }),
  };
  const fake = fakeFetch(routes);
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: fake.fn }), options());
  assert.equal(input.runs.length, 1);
  assert.match(input.notes.at(-1)!, /^stopped early: GitHub refused a request for its rate limit after 16 calls/);
});

test('a second scan is served from the cache, and the cache holds no token or auth header', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'fw-cache-'));
  try {
    const log = '2026-01-10T10:09:00.0000000Z FAILED tests/test_api.py::test_health - assert 503 == 200\n';
    const routes: Record<string, Route> = {
      [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [{ ...run(1, 2), repository: { full_name: 'o/r' }, pull_requests: [] }] }),
      ...flippedRun(1),
      [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: 0, artifacts: [] }),
      [`${BASE}/repos/o/r/actions/jobs/11/logs`]: redirect('https://blob.test/log-11'),
      'https://blob.test/log-11': () => new Response(log),
    };
    const first = fakeFetch(routes);
    const scan = (f: typeof fetch) => collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir, fetch: f }), options());
    const a = await scan(first.fn);
    assert.equal(a.usage.apiCalls, 15 + 4, 'one list request per day, two attempts, the artifact list and the log');
    const second = fakeFetch(routes);
    const b = await scan(second.fn);
    assert.deepEqual([b.usage.apiCalls, b.usage.cacheHits, second.requests.length], [0, 19, 0]);
    assert.deepEqual(analyse({ ...b, usage: a.usage }), analyse(a));

    const files = readdirSync(join(cacheDir, 'o', 'r'));
    assert.equal(files.length, 19);
    for (const file of files) {
      const text = readFileSync(join(cacheDir, 'o', 'r', file), 'utf8');
      assert.ok(!text.includes(TOKEN) && !/authorization/i.test(text), `${file} holds no credentials`);
      assert.ok(!text.includes('full_name'), `${file} holds only the fields scan reads`);
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('progress names each stage in order with running counts, and a cached scan says how old its answers are', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'fw-cache-'));
  try {
    const routes: Record<string, Route> = {
      [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
      ...flippedRun(1),
      [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: 0, artifacts: [] }),
      [`${BASE}/repos/o/r/actions/jobs/11/logs`]: redirect('https://blob.test/log-11'),
      'https://blob.test/log-11': () => new Response('FAILED tests/test_api.py::test_health\n'),
    };
    const scan = async () => {
      const seen: ScanProgress[] = [];
      const client = scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir, fetch: fakeFetch(routes).fn });
      await collect(client, options({ onProgress: (p) => void seen.push(p) }));
      return { seen, client };
    };
    const first = await scan();
    assert.deepEqual([...new Set(first.seen.map((p) => p.phase))], ['listing runs', 'reading jobs', 'downloading artifacts', 'reading logs']);
    assert.deepEqual(first.seen.map((p) => p.apiCalls), Array.from({ length: 19 }, (_, i) => i + 1), 'one report per request, counting up');
    assert.deepEqual(first.seen.at(-1), { phase: 'reading logs', apiCalls: 19, cacheHits: 0, runsListed: 1 });
    assert.equal(first.client.cachedSince(), null);

    const before = Date.now();
    const second = await scan();
    assert.deepEqual(second.seen.at(-1), { phase: 'reading logs', apiCalls: 0, cacheHits: 19, runsListed: 1 });
    const since = Date.parse(second.client.cachedSince() ?? '');
    assert.ok(since <= before && before - since < 60_000, 'the age of the oldest cached answer used');
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('the token goes to the API only, never to the redirect target, and a long log keeps its tail', async () => {
  const log = `${'x'.repeat(5000)}\n2026-01-10T10:09:00.0000000Z --- FAIL: TestServer (5.01s)\n`;
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    ...flippedRun(1),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: 0, artifacts: [] }),
    [`${BASE}/repos/o/r/actions/jobs/11/logs`]: redirect('https://blob.test/log-11'),
    'https://blob.test/log-11': () => new Response(log),
  };
  const fake = fakeFetch(routes);
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn }), options({ maxLogBytes: 100 }));
  for (const r of fake.requests) {
    const auth = Object.entries(r.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
    assert.equal(auth, r.url.startsWith(BASE) ? `Bearer ${TOKEN}` : undefined, r.url);
  }
  assert.equal(input.logs['11'].length, 100);
  assert.ok(input.notes.includes('1 job log(s) were longer than 0.0 MB; only their end was read, so a failure printed earlier is missed'));
  assert.deepEqual(analyse(input).tests.map((t) => [t.test, t.source]), [['TestServer', 'log:go']]);
});

test('artifacts: test results are downloaded within the size and count caps, others are left alone', async () => {
  const xml = (outcome: string) => `<testsuite><testcase classname="tests.test_api" name="test_health">${outcome}</testcase></testsuite>`;
  const artifacts = [
    { id: 501, name: 'junit-attempt-1', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:09:00Z' },
    { id: 502, name: 'junit-attempt-2', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:29:00Z' },
    { id: 503, name: 'test-results-huge', size_in_bytes: 50_000_000, expired: false, created_at: '2026-01-10T10:29:00Z' },
    { id: 504, name: 'coverage', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:29:00Z' },
    { id: 505, name: 'junit-old', size_in_bytes: 900, expired: true, created_at: '2026-01-10T10:29:00Z' },
  ];
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    ...flippedRun(1),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: artifacts.length, artifacts }),
    [`${BASE}/repos/o/r/actions/artifacts/501/zip`]: redirect('https://blob.test/501'),
    [`${BASE}/repos/o/r/actions/artifacts/502/zip`]: redirect('https://blob.test/502'),
    'https://blob.test/501': () => new Response(new Uint8Array(zip({ 'junit.xml': xml('<failure message="503"/>'), 'trace.bin': 'x' }))),
    'https://blob.test/502': () => new Response(new Uint8Array(zip({ 'reports/junit.xml': xml('') }))),
  };
  const fake = fakeFetch(routes);
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn }), options());
  assert.deepEqual(Object.keys(input.artifactFiles), ['501', '502']);
  assert.deepEqual(Object.keys(input.artifactFiles['501']), ['junit.xml'], 'only XML files are kept');
  assert.ok(!fake.requests.some((r) => r.url.endsWith('/logs')), 'JUnit from the failed attempt covers the run, so its log is not read');
  const result = analyse(input);
  assert.deepEqual(result.tests.map((t) => [t.test, t.confidence, t.occurrences[0].evidence]), [['tests.test_api :: test_health', 'high', 'fail-then-pass']]);
  assert.ok(result.notes.some((n) => n.startsWith('artifact "test-results-huge" on run 1 is 47.7 MB, over the 20.0 MB cap')));
  assert.ok(result.notes.includes('1 test-results artifact(s) of flipped runs had expired'));

  const capped = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn }), options({ maxDownloads: 1 }));
  assert.deepEqual(Object.keys(capped.artifactFiles), ['501']);
  assert.ok(capped.notes.includes('--max-downloads: 1 more test-results artifact(s) were not downloaded after 1'));
});

test('an archive that inflates past ten times the download cap becomes a note, and the scan goes on', async () => {
  const xml = (outcome: string, padding = '') => `<testsuite><testcase classname="c" name="n">${outcome}</testcase>${padding}</testsuite>`;
  const artifacts = [
    { id: 501, name: 'junit-attempt-1', size_in_bytes: 9_000, expired: false, created_at: '2026-01-10T10:09:00Z' },
    { id: 502, name: 'junit-attempt-2', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:29:00Z' },
  ];
  const bomb = zip({ 'junit.xml': xml('<failure/>', `<!--${' '.repeat(2_000_000)}-->`) });
  assert.ok(bomb.length < 100_000, 'the archive itself is within the download cap');
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    ...flippedRun(1),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: 2, artifacts }),
    [`${BASE}/repos/o/r/actions/artifacts/501/zip`]: redirect('https://blob.test/501'),
    [`${BASE}/repos/o/r/actions/artifacts/502/zip`]: redirect('https://blob.test/502'),
    'https://blob.test/501': () => new Response(new Uint8Array(bomb)),
    'https://blob.test/502': () => new Response(new Uint8Array(zip({ 'junit.xml': xml('') }))),
    [`${BASE}/repos/o/r/actions/jobs/11/logs`]: redirect('https://blob.test/log11'),
    'https://blob.test/log11': () => new Response('FAIL  test/a.test.ts > n'),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn }), options({ maxArtifactBytes: 100_000 }));
  assert.deepEqual(Object.keys(input.artifactFiles), ['502']);
  assert.ok(input.notes.includes('artifact "junit-attempt-1" on run 1: the archive inflates to more than 1.0 MB; not read'), input.notes.join('\n'));
  assert.equal(analyse(input).totals.flips, 1);
});

test('an expired log is a note, not a crash', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    ...flippedRun(1),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({ total_count: 0, artifacts: [] }),
    [`${BASE}/repos/o/r/actions/jobs/11/logs`]: () => new Response('Gone', { status: 410 }),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: fakeFetch(routes).fn }), options());
  assert.deepEqual(input.notes, ['log of job 11 (run 1): GitHub 410 for /repos/o/r/actions/jobs/11/logs: Gone']);
});

test('a 502 is retried after a pause, and one that persists becomes a short note', async () => {
  let calls = 0;
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 2, workflow_runs: [run(1, 2), run(2, 2)] }),
    [JOBS(1, 1)]: () => (++calls === 1 ? new Response('{\n  "message": "Server Error"\n}', { status: 502 }) : json({ total_count: 1, jobs: [job(11, 1, 'failure', '10:00', '10:10')] })()),
    [JOBS(1, 2)]: json({ total_count: 1, jobs: [job(12, 2, 'success', '10:20', '10:30')] }),
    [JOBS(2, 1)]: () => new Response('{\n  "message": "Server Error",\n  "documentation_url": "https://docs.github.com"\n}', { status: 502 }),
  };
  const waits: number[] = [];
  const client = scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn, wait: async (ms) => void waits.push(ms) });
  const input = await collect(client, options({ artifacts: false, logs: false }));
  assert.deepEqual(waits, [1000, 1000, 3000], 'one retry for run 1, two for run 2');
  assert.deepEqual(analyse(input).totals.runsRerunExamined, 1);
  assert.deepEqual(input.notes, ['jobs of run 2 attempt 1: GitHub 502 for /repos/o/r/actions/runs/2/attempts/1/jobs?per_page=100&page=1: Server Error']);
});

test('a missing repository fails the scan, while a later run-list error stops the listing with a note', async () => {
  const missing = scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: fakeFetch({ [LIST(TODAY)]: () => new Response('{"message":"Not Found"}', { status: 404 }) }).fn });
  await assert.rejects(collect(missing, options()), /GitHub 404 .*: Not Found/);

  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 1)] }),
    [LIST('2026-01-14')]: () => new Response('{"message":"Server Error"}', { status: 500 }),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: fakeFetch(routes).fn }), options());
  assert.equal(input.runs.length, 1);
  assert.deepEqual(input.notes, [
    `run list for 2026-01-14 page 1: GitHub 500 for /repos/o/r/actions/runs?status=completed&created=2026-01-14&exclude_pull_requests=true&per_page=100&page=1: Server Error`,
    'the run list stopped at 1 runs, back to 2026-01-10T10:00:00Z; the window starts 2026-01-01T00:00:00.000Z',
  ]);
});

test('with downloads to spare for only one, an artifact tied to the flipped job by name goes before one of unknown job', async () => {
  const unit = (n: number, conclusion: string, start: string, end: string): ApiJob => ({ ...job(100 + n, n, conclusion, start, end), name: 'unit (linux)' });
  const lint: ApiJob = { ...job(200, 1, 'success', '10:00', '10:15'), name: 'lint' };
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    [JOBS(1, 1)]: json({ total_count: 2, jobs: [unit(1, 'failure', '10:00', '10:10'), lint] }),
    [JOBS(1, 2)]: json({ total_count: 2, jobs: [unit(2, 'success', '10:20', '10:30'), { ...lint, id: 201, run_attempt: 2 }] }),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({
      total_count: 2,
      artifacts: [
        { id: 601, name: 'test-results', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:09:00Z' },
        { id: 602, name: 'test-results linux', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:09:00Z' },
      ],
    }),
    [`${BASE}/repos/o/r/actions/artifacts/602/zip`]: redirect('https://blob.test/602'),
    'https://blob.test/602': () => new Response(new Uint8Array(zip({ 'junit.xml': '<testsuite><testcase classname="c" name="n"><failure/></testcase></testsuite>' }))),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn }), options({ maxDownloads: 1, logs: false }));
  assert.deepEqual(Object.keys(input.artifactFiles), ['602']);
});

test('an attempt that lists no jobs gets one more request, for its conclusion', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    [JOBS(1, 1)]: json({ total_count: 0, jobs: [] }),
    [JOBS(1, 2)]: json({ total_count: 1, jobs: [job(12, 2, 'success', '10:20', '10:30')] }),
    [`${BASE}/repos/o/r/actions/runs/1/attempts/1`]: json({ id: 1, run_attempt: 1, conclusion: 'action_required', status: 'completed' }),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn }), options());
  assert.deepEqual(input.attemptConclusions, { '1/1': 'action_required' });
  assert.equal(analyse(input).totals.approvalWaits, 1);
});

test('a flipped job gets its log read unless JUnit tied to that same job names its failure', async () => {
  const named = (name: string, n: number, conclusion: string, start: string, end: string): ApiJob => ({ ...job(n * 100 + (name === 'unit (a)' ? 1 : 2), n, conclusion, start, end), name });
  const xml = (failure: string) => `<testsuite><testcase classname="c" name="t">${failure}</testcase></testsuite>`;
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 2)] }),
    [JOBS(1, 1)]: json({ total_count: 2, jobs: [named('unit (a)', 1, 'failure', '10:00', '10:10'), named('unit (b)', 1, 'failure', '10:00', '10:10')] }),
    [JOBS(1, 2)]: json({ total_count: 2, jobs: [named('unit (a)', 2, 'success', '10:20', '10:30'), named('unit (b)', 2, 'success', '10:20', '10:30')] }),
    [`${BASE}/repos/o/r/actions/runs/1/artifacts?per_page=100`]: json({
      total_count: 2,
      artifacts: [
        { id: 701, name: 'test-results a', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:09:00Z' },
        { id: 702, name: 'test-results a', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:29:00Z' },
        // Uploaded between the attempts: its attempt cannot be told, so it is not downloaded.
        { id: 703, name: 'test-results b', size_in_bytes: 900, expired: false, created_at: '2026-01-10T10:15:00Z' },
      ],
    }),
    [`${BASE}/repos/o/r/actions/artifacts/701/zip`]: redirect('https://blob.test/701'),
    [`${BASE}/repos/o/r/actions/artifacts/702/zip`]: redirect('https://blob.test/702'),
    'https://blob.test/701': () => new Response(new Uint8Array(zip({ 'junit.xml': xml('<failure/>') }))),
    'https://blob.test/702': () => new Response(new Uint8Array(zip({ 'junit.xml': xml('') }))),
    [`${BASE}/repos/o/r/actions/jobs/102/logs`]: redirect('https://blob.test/log-102'),
    'https://blob.test/log-102': () => new Response('2026-01-10T10:09:00.0000000Z --- FAIL: TestB (1.00s)\n'),
  };
  const fake = fakeFetch(routes);
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn }), options());
  assert.deepEqual(fake.requests.filter((r) => r.url.endsWith('/logs')).map((r) => r.url), [`${BASE}/repos/o/r/actions/jobs/102/logs`], 'only unit (b) needs its log');
  assert.ok(!fake.requests.some((r) => r.url.includes('/artifacts/703/')));
  assert.ok(input.notes.some((n) => n.startsWith('artifact attempt unknown: 1 test-results artifact(s) of flipped runs')));
  assert.deepEqual(analyse(input).tests.map((t) => [t.test, t.source, t.jobs]), [
    ['c :: t', 'junit', ['CI / unit (a)']],
    ['TestB', 'log:go', ['CI / unit (b)']],
  ]);
});

test('the call budget stops the scan cleanly, retries included', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 3, workflow_runs: [run(1, 2), run(2, 2), run(3, 2)] }),
    ...flippedRun(1),
    ...flippedRun(2),
    ...flippedRun(3),
  };
  const fake = fakeFetch(routes);
  // Two days in the window, then both attempts of run 1.
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fake.fn, maxCalls: 4 }), options({ days: 1 }));
  assert.equal(fake.requests.length, 4);
  assert.equal(analyse(input).totals.flips, 1);
  assert.equal(input.notes.at(-1), 'stopped early: the call budget of 4 requests is spent (--max-calls). Partial result: 3 runs listed, 1 of 3 re-run runs examined; run again later and the cache picks up where this stopped');
});

test('a run that only waited for approval does not use up --max-reruns', async () => {
  const routes: Record<string, Route> = {
    [LIST(TODAY)]: json({ total_count: 2, workflow_runs: [run(1, 2), run(2, 2)] }),
    [JOBS(1, 1)]: json({ total_count: 0, jobs: [] }),
    [`${BASE}/repos/o/r/actions/runs/1/attempts/1`]: json({ conclusion: 'action_required' }),
    [JOBS(1, 2)]: json({ total_count: 1, jobs: [job(12, 2, 'success', '10:20', '10:30')] }),
    ...flippedRun(2),
  };
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, token: TOKEN, cacheDir: null, fetch: fakeFetch(routes).fn }), options({ maxReruns: 1, artifacts: false, logs: false }));
  const r = analyse(input);
  assert.deepEqual([r.totals.runsRerunExamined, r.totals.approvalWaits, r.totals.flips], [2, 1, 1]);
  assert.ok(!input.notes.some((n) => n.startsWith('--max-reruns')));
});

test('a dropped connection is retried like a 502', async () => {
  let calls = 0;
  const routes: Record<string, Route> = { [LIST(TODAY)]: json({ total_count: 1, workflow_runs: [run(1, 1)] }) };
  const inner = fakeFetch(routes).fn;
  const flaky = (async (url: string, init?: RequestInit) => {
    if (url === LIST(TODAY) && ++calls === 1) throw new TypeError('terminated');
    return inner(url, init);
  }) as typeof fetch;
  const input = await collect(scanClient({ repo: parseRepo('o/r'), base: BASE, cacheDir: null, fetch: flaky, wait: async () => {} }), options());
  assert.deepEqual([input.runs.length, input.notes], [1, []]);
});
