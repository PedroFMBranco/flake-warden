import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { DEFAULT_OPTIONS, detect } from '../detect.ts';
import { readRepoFile, runsFromGitHub, unzip, type GitHubApi } from './github.ts';

function junit(cases: Record<string, 'passed' | 'failed'>): string {
  const body = Object.entries(cases)
    .map(([name, outcome]) =>
      outcome === 'failed'
        ? `<testcase classname="demo/test/a.test.ts" name="${name}" time="0.012"><failure message="expected 1 to be 2">AssertionError</failure></testcase>`
        : `<testcase classname="demo/test/a.test.ts" name="${name}" time="0.004"></testcase>`,
    )
    .join('');
  return `<?xml version="1.0"?><testsuites><testsuite name="demo/test/a.test.ts">${body}</testsuite></testsuites>`;
}

// Response shapes follow the GitHub REST docs for workflow runs, artifacts and jobs, cut to the fields read.
function fakeApi(): GitHubApi & { calls: string[] } {
  const routes: Record<string, unknown> = {
    '/repos/o/r/actions/runs?status=completed&created=>=2026-01-01&per_page=100&page=1': {
      workflow_runs: [
        { id: 11, head_sha: 'sha-a', head_branch: 'main', event: 'push' },
        { id: 12, head_sha: 'sha-a', head_branch: 'main', event: 'push' },
        { id: 13, head_sha: 'sha-b', head_branch: 'main', event: 'push' },
        { id: 14, head_sha: 'sha-a', head_branch: 'feature', event: 'pull_request' },
      ],
    },
    '/repos/o/r/actions/runs/11/artifacts?per_page=100': {
      artifacts: [
        { id: 101, name: 'flake-warden-1-test', expired: false, created_at: '2026-01-02T10:05:00Z' },
        { id: 102, name: 'flake-warden-2-test', expired: false, created_at: '2026-01-02T10:15:00Z' },
        { id: 103, name: 'coverage', expired: false, created_at: '2026-01-02T10:05:00Z' },
      ],
    },
    '/repos/o/r/actions/runs/11/attempts/1/jobs?per_page=100': {
      jobs: [
        { name: 'test', run_attempt: 1, started_at: '2026-01-02T10:00:00Z', completed_at: '2026-01-02T10:05:00Z' },
        { name: 'lint', run_attempt: 1, started_at: '2026-01-02T10:00:00Z', completed_at: '2026-01-02T10:01:00Z' },
      ],
    },
    '/repos/o/r/actions/runs/11/attempts/2/jobs?per_page=100': {
      jobs: [{ name: 'test', run_attempt: 2, started_at: '2026-01-02T10:10:00Z', completed_at: '2026-01-02T10:15:00Z' }],
    },
    '/repos/o/r/actions/runs/12/artifacts?per_page=100': {
      artifacts: [{ id: 201, name: 'flake-warden-1-test', expired: false, created_at: '2026-01-03T09:02:00Z' }],
    },
    '/repos/o/r/actions/runs/12/attempts/1/jobs?per_page=100': {
      jobs: [{ name: 'Unit tests (node 24)', run_attempt: 1, started_at: '2026-01-03T09:00:00Z', completed_at: '2026-01-03T09:02:00Z' }],
    },
    '/repos/o/r/actions/runs/13/artifacts?per_page=100': {
      artifacts: [{ id: 301, name: 'flake-warden-1-test', expired: true, created_at: '2026-01-04T09:00:00Z' }],
    },
    '/repos/o/r/actions/runs/14/artifacts?per_page=100': {
      artifacts: [{ id: 401, name: 'flake-warden-1-test', expired: false, created_at: '2026-01-05T09:01:00Z' }],
    },
    '/repos/o/r/actions/runs/14/attempts/1/jobs?per_page=100': {
      jobs: [{ name: 'test', run_attempt: 1, started_at: '2026-01-05T09:00:00Z', completed_at: '2026-01-05T09:01:00Z' }],
    },
  };
  const archives: Record<string, Record<string, string>> = {
    '/repos/o/r/actions/artifacts/101/zip': { 'reports/junit.xml': junit({ 'saves an order': 'failed', 'lists orders': 'passed' }) },
    '/repos/o/r/actions/artifacts/102/zip': { 'reports/junit.xml': junit({ 'saves an order': 'passed', 'lists orders': 'passed' }) },
    '/repos/o/r/actions/artifacts/201/zip': {
      'reports/junit.xml': junit({ 'saves an order': 'failed', 'lists orders': 'passed' }),
      'reports/order.json': '[]',
    },
    '/repos/o/r/actions/artifacts/401/zip': {
      'junit.xml': junit({ 'saves an order': 'passed', 'lists orders': 'passed' }).replace(
        '</testsuites>',
        '<testsuite name="vitest unhandled errors"><testcase classname="vitest unhandled errors" name="Unhandled rejection" time="0"><failure message="boom"/></testcase></testsuite></testsuites>',
      ),
    },
  };
  const calls: string[] = [];
  return {
    calls,
    async json<T>(path: string) {
      calls.push(path);
      if (!(path in routes)) throw new Error(`unexpected request ${path}`);
      return routes[path] as T;
    },
    async maybeJson<T>(path: string) {
      calls.push(path);
      return (routes[path] as T) ?? null;
    },
    async files(path) {
      calls.push(path);
      if (!(path in archives)) throw new Error(`unexpected download ${path}`);
      return new Map(Object.entries(archives[path]));
    },
  };
}

test('builds one run per job attempt from flake-warden artifacts', async () => {
  const api = fakeApi();
  const runs = await runsFromGitHub(api, { repo: 'o/r', since: new Date('2026-01-01T00:00:00Z') });

  assert.deepEqual(
    runs.map((r) => ({ runId: r.runId, attempt: r.attempt, commit: r.commit, job: r.job, branch: r.branch, durationMs: r.durationMs, tests: r.tests.length })),
    [
      { runId: '11/test', attempt: 1, commit: 'sha-a', job: 'test', branch: 'main', durationMs: 300_000, tests: 2 },
      { runId: '11/test', attempt: 2, commit: 'sha-a', job: 'test', branch: 'main', durationMs: 300_000, tests: 2 },
      { runId: '12/test', attempt: 1, commit: 'sha-a', job: 'test', branch: 'main', durationMs: 120_000, tests: 2 },
      { runId: '14/test', attempt: 1, commit: 'sha-a+merge-14', job: 'test', branch: 'pr:feature', durationMs: 60_000, tests: 2 },
    ],
  );
  assert.equal(runs[0].tests[0].testId, 'demo/test/a.test.ts :: saves an order');
  assert.equal(runs[0].tests[0].failure?.message, 'expected 1 to be 2');
  assert.ok(!api.calls.some((c) => c.includes('/artifacts/103/') || c.includes('/artifacts/301/')), 'foreign and expired artifacts are not downloaded');
  assert.ok(!api.calls.some((c) => c.startsWith('/repos/o/r/actions/runs/13/attempts')), 'runs without our artifacts cost no jobs call');
  assert.ok(!runs.some((r) => r.tests.some((t) => t.testId.startsWith('vitest unhandled errors'))), "Vitest's error suite is not a test");
});

test('the detector reads a re-run that flipped as flaky and charges it the failed attempt', async () => {
  const runs = await runsFromGitHub(fakeApi(), { repo: 'o/r', since: new Date('2026-01-01T00:00:00Z') });
  const d = detect(runs);
  assert.deepEqual(d.flaky.map((t) => [t.testId, t.failures, t.rerunFlips, t.rerunCostMs]), [
    ['demo/test/a.test.ts :: saves an order', 2, 1, 300_000],
  ]);
  assert.deepEqual(d.stable, ['demo/test/a.test.ts :: lists orders']);
});

test('unzip returns every file in the archive by its path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fw-test-'));
  try {
    mkdirSync(join(dir, 'src', 'reports'), { recursive: true });
    writeFileSync(join(dir, 'src', 'reports', 'junit.xml'), '<testsuites/>');
    writeFileSync(join(dir, 'src', 'order.json'), '[]');
    execFileSync('zip', ['-q', '-r', '../a.zip', '.'], { cwd: join(dir, 'src') });
    const files = unzip(readFileSync(join(dir, 'a.zip')));
    assert.deepEqual(Object.fromEntries(files), { 'order.json': '[]', 'reports/junit.xml': '<testsuites/>' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// What a streaming writer emits: deflate, with the sizes left zero in the local header and given after the data
// (general purpose flag bit 3) and in the central directory.
function streamedZip(name: string, text: string): Buffer {
  const data = deflateRawSync(text);
  const path = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(path.length, 26);
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(data.length, 8);
  descriptor.writeUInt32LE(Buffer.byteLength(text), 12);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(Buffer.byteLength(text), 24);
  central.writeUInt16LE(path.length, 28);
  const centralAt = local.length + path.length + data.length + descriptor.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + path.length, 12);
  end.writeUInt32LE(centralAt, 16);
  return Buffer.concat([local, path, data, descriptor, central, path, end]);
}

test('unzip stops inflating at its cap, counts only the files it keeps, and reads a streamed archive, whose local headers carry no sizes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fw-test-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'big.bin'), Buffer.alloc(3 * 1024 * 1024));
    writeFileSync(join(dir, 'src', 'junit.xml'), '<testsuites/>');
    execFileSync('zip', ['-q', '-r', '../a.zip', '.'], { cwd: join(dir, 'src') });
    const archive = readFileSync(join(dir, 'a.zip'));
    assert.ok(archive.length < 64 * 1024, 'three megabytes of zeros compress to a few kilobytes');
    assert.throws(() => unzip(archive, { maxBytes: 1024 * 1024 }), /inflates to more than 1\.0 MB/);
    assert.deepEqual(Object.fromEntries(unzip(archive, { maxBytes: 1024 * 1024, keep: (path) => path.endsWith('.xml') })), { 'junit.xml': '<testsuites/>' });
    assert.equal(unzip(archive, { maxBytes: 4 * 1024 * 1024 }).get('big.bin')?.length, 3 * 1024 * 1024);
    execFileSync('zip', ['-q', '-0', '../stored.zip', 'big.bin'], { cwd: join(dir, 'src') });
    assert.throws(() => unzip(readFileSync(join(dir, 'stored.zip')), { maxBytes: 1024 * 1024 }), /inflates to more than 1\.0 MB/, 'a stored file counts too');
    assert.deepEqual(Object.fromEntries(unzip(streamedZip('r/junit.xml', '<testsuites/>'))), { 'r/junit.xml': '<testsuites/>' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fork's pull request from its own main cannot make a test broken on the default branch", async () => {
  const run = (id: number, event: string, branch: string, sha: string) => ({ id, head_sha: sha, head_branch: branch, event });
  const attempt = (id: number, n: number, minute: number) => [
    `/repos/o/r/actions/runs/${id}/attempts/${n}/jobs?per_page=100`,
    { jobs: [{ name: 'test', run_attempt: n, started_at: `2026-01-0${minute}T09:00:00Z`, completed_at: `2026-01-0${minute}T09:01:00Z` }] },
  ];
  const artifacts = (id: number) => [`/repos/o/r/actions/runs/${id}/artifacts?per_page=100`, { artifacts: [1, 2].map((n) => ({ id: id * 10 + n, name: `flake-warden-${n}-test`, expired: false, created_at: '2026-01-02T00:00:00Z' })) }];
  const routes: Record<string, unknown> = Object.fromEntries([
    ['/repos/o/r/actions/runs?status=completed&created=>=2026-01-01&per_page=100&page=1', { workflow_runs: [run(21, 'push', 'main', 'sha-main'), run(22, 'pull_request', 'main', 'sha-fork')] }],
    artifacts(21),
    artifacts(22),
    attempt(21, 1, 2),
    attempt(21, 2, 3),
    attempt(22, 1, 4),
    attempt(22, 2, 5),
  ]);
  const api: GitHubApi = {
    json: async <T,>(path: string) => routes[path] as T,
    maybeJson: async <T,>(path: string) => (routes[path] as T) ?? null,
    files: async (path) => new Map([['junit.xml', junit({ 'saves an order': path.includes('/artifacts/22') ? 'failed' : 'passed' })]]),
  };
  const runs = await runsFromGitHub(api, { repo: 'o/r', since: new Date('2026-01-01T00:00:00Z') });
  assert.deepEqual(runs.map((r) => r.branch), ['main', 'main', 'pr:main', 'pr:main']);
  const d = detect(runs, { ...DEFAULT_OPTIONS, branch: 'main' });
  assert.deepEqual([d.broken, d.watching], [[], ['demo/test/a.test.ts :: saves an order']]);
});

test('readRepoFile decodes a file from the contents API and reads a missing one as null', async () => {
  const content = Buffer.from('level: quarantine\n').toString('base64');
  const api: GitHubApi = {
    json: async () => {
      throw new Error('not used');
    },
    maybeJson: async <T,>(path: string) => (path === '/repos/o/r/contents/.flaky/config.yml?ref=main' ? ({ content, encoding: 'base64', sha: 's' } as T) : null),
    files: async () => new Map(),
  };
  assert.equal(await readRepoFile(api, 'o/r', '.flaky/config.yml', 'main'), 'level: quarantine\n');
  assert.equal(await readRepoFile(api, 'o/r', '.flaky/quarantine.yml', 'main'), null);
});
