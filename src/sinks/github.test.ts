import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dryRunWriter, githubWriter, type FilesPullRequest } from './github.ts';

interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

// Routes follow the GitHub REST docs for issues, pulls, git refs and repository contents.
function fakeFetch(routes: Record<string, { status?: number; json: unknown }>): typeof fetch & { calls: Call[] } {
  const calls: Call[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace('https://api.github.com', '');
    const method = init?.method ?? 'GET';
    calls.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const route = routes[`${method} ${path}`];
    if (!route) return new Response('{"message":"Not Found"}', { status: 404 });
    return new Response(JSON.stringify(route.json), { status: route.status ?? 200 });
  };
  return Object.assign(f, { calls }) as typeof fetch & { calls: Call[] };
}

const pr: FilesPullRequest = {
  branch: 'flake-warden/quarantine-abc',
  files: [{ path: '.flaky/quarantine.yml', content: '- test: a\n' }],
  commitMessage: 'flake-warden: quarantine 1 flaky test(s)',
  title: 'flake-warden: quarantine 1 flaky test(s)',
  body: 'why',
  draft: false,
};

test('a quarantine pull request cuts a branch from the default head, puts the file on it, and opens the PR', async () => {
  const f = fakeFetch({
    'GET /repos/o/r': { json: { default_branch: 'main' } },
    'GET /repos/o/r/pulls?state=open&head=o%3Aflake-warden%2Fquarantine-abc&base=main': { json: [] },
    'GET /repos/o/r/git/ref/heads/main': { json: { ref: 'refs/heads/main', object: { sha: 'base-sha', type: 'commit' } } },
    'POST /repos/o/r/git/refs': { status: 201, json: { ref: 'refs/heads/flake-warden/quarantine-abc', object: { sha: 'base-sha' } } },
    'GET /repos/o/r/contents/.flaky/quarantine.yml?ref=flake-warden%2Fquarantine-abc': { json: { sha: 'blob-sha', content: '', encoding: 'base64' } },
    'PUT /repos/o/r/contents/.flaky/quarantine.yml': { json: { content: { sha: 'new' } } },
    'POST /repos/o/r/pulls': { status: 201, json: { number: 42, html_url: 'https://github.com/o/r/pull/42' } },
  });
  const result = await githubWriter('t', 'o/r', { fetch: f }).openPullRequest(pr);

  assert.deepEqual(result, { number: 42, url: 'https://github.com/o/r/pull/42', created: true });
  const writes = f.calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes, [
    { method: 'POST', path: '/repos/o/r/git/refs', body: { ref: 'refs/heads/flake-warden/quarantine-abc', sha: 'base-sha' } },
    {
      method: 'PUT',
      path: '/repos/o/r/contents/.flaky/quarantine.yml',
      body: { message: pr.commitMessage, content: Buffer.from('- test: a\n').toString('base64'), branch: pr.branch, sha: 'blob-sha' },
    },
    { method: 'POST', path: '/repos/o/r/pulls', body: { title: pr.title, head: pr.branch, base: 'main', body: 'why', draft: false } },
  ]);
});

test('a draft pull request with several files puts each one on the branch in turn, never on the default branch', async () => {
  const f = fakeFetch({
    'GET /repos/o/r': { json: { default_branch: 'main' } },
    'GET /repos/o/r/pulls?state=open&head=o%3Aflake-warden%2Ffix-abc&base=main': { json: [] },
    'GET /repos/o/r/git/ref/heads/main': { json: { ref: 'refs/heads/main', object: { sha: 'base-sha', type: 'commit' } } },
    'POST /repos/o/r/git/refs': { status: 201, json: {} },
    'GET /repos/o/r/contents/src/a.ts?ref=flake-warden%2Ffix-abc': { json: { sha: 'a-sha' } },
    'PUT /repos/o/r/contents/src/a.ts': { json: {} },
    'PUT /repos/o/r/contents/test/a.test.ts': { status: 201, json: {} },
    'POST /repos/o/r/pulls': { status: 201, json: { number: 43, html_url: 'u' } },
  });
  const fix: FilesPullRequest = {
    branch: 'flake-warden/fix-abc',
    files: [
      { path: 'src/a.ts', content: 'A' },
      { path: 'test/a.test.ts', content: 'T' },
    ],
    commitMessage: 'fix',
    title: 'fix',
    body: 'b',
    draft: true,
  };
  await githubWriter('t', 'o/r', { fetch: f }).openPullRequest(fix);
  assert.deepEqual(
    f.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body?.branch ?? c.body?.draft ?? c.body?.ref]),
    [
      ['POST', '/repos/o/r/git/refs', 'refs/heads/flake-warden/fix-abc'],
      ['PUT', '/repos/o/r/contents/src/a.ts', 'flake-warden/fix-abc'],
      ['PUT', '/repos/o/r/contents/test/a.test.ts', 'flake-warden/fix-abc'],
      ['POST', '/repos/o/r/pulls', true],
    ],
  );
  assert.equal(f.calls.find((c) => c.path === '/repos/o/r/contents/src/a.ts' && c.method === 'PUT')?.body?.sha, 'a-sha');
  assert.equal(f.calls.find((c) => c.path === '/repos/o/r/contents/test/a.test.ts' && c.method === 'PUT')?.body?.sha, undefined, 'a new file has no sha');
  await assert.rejects(githubWriter('t', 'o/r', { fetch: f }).openPullRequest({ ...fix, branch: 'main' }), /refusing to write to the default branch/);
});

test('an open pull request from the same branch is returned without writing again', async () => {
  const f = fakeFetch({
    'GET /repos/o/r': { json: { default_branch: 'main' } },
    'GET /repos/o/r/pulls?state=open&head=o%3Aflake-warden%2Fquarantine-abc&base=main': { json: [{ number: 7, html_url: 'u' }] },
  });
  assert.deepEqual(await githubWriter('t', 'o/r', { fetch: f }).openPullRequest(pr), { number: 7, url: 'u', created: false });
  assert.deepEqual(f.calls.filter((c) => c.method !== 'GET'), []);
});

test('the writer refuses to put a file on the default branch', async () => {
  const f = fakeFetch({ 'GET /repos/o/r': { json: { default_branch: 'main' } } });
  await assert.rejects(githubWriter('t', 'o/r', { fetch: f }).openPullRequest({ ...pr, branch: 'main' }), /refusing to write to the default branch/);
  assert.deepEqual(f.calls.filter((c) => c.method !== 'GET'), []);
});

test('listing issues reads every open issue on every page, without a label filter, and drops pull requests', async () => {
  const page = (n: number) => Array.from({ length: 100 }, (_, i) => ({ number: n * 100 + i + 1, title: 't', body: null, html_url: '', labels: [] as unknown[] }));
  const routes: Record<string, { json: unknown }> = {};
  for (let n = 0; n < 11; n++) routes[`GET /repos/o/r/issues?state=open&per_page=100&page=${n + 1}`] = { json: page(n) };
  (routes['GET /repos/o/r/issues?state=open&per_page=100&page=1'].json as object[])[0] = { number: 1, title: 't', body: null, html_url: '', labels: [], pull_request: {} };
  routes['GET /repos/o/r/issues?state=open&per_page=100&page=12'] = { json: [{ number: 5000, title: 't', body: 'b', html_url: '', labels: ['flaky-test'] }] };
  const issues = await githubWriter('t', 'o/r', { fetch: fakeFetch(routes) }).listOpenIssues();
  assert.equal(issues.length, 1100);
  assert.ok(!issues.some((i) => i.number === 1));
  assert.deepEqual(issues.at(-1), { number: 5000, title: 't', body: 'b', labels: ['flaky-test'], url: '' });
  assert.equal(issues[0].body, '');
});

test('issue writes use the issues endpoints and send only the fields they change', async () => {
  const f = fakeFetch({
    'POST /repos/o/r/issues': { status: 201, json: { number: 3, title: 'T', body: 'B', html_url: 'u', labels: [{ name: 'flaky-test' }] } },
    'PATCH /repos/o/r/issues/3': { json: {} },
    'POST /repos/o/r/issues/3/comments': { status: 201, json: {} },
    'POST /repos/o/r/issues/3/labels': { json: [] },
  });
  const writer = githubWriter('t', 'o/r', { fetch: f });
  await writer.createIssue({ title: 'T', body: 'B', labels: ['flaky-test'] });
  await writer.updateIssue(3, { body: 'B2' });
  await writer.updateIssue(3, { title: 'T2', body: 'B3', labels: ['broken-test'] });
  await writer.comment(3, 'C');
  await writer.addLabels(3, ['needs-human']);
  assert.deepEqual(f.calls, [
    { method: 'POST', path: '/repos/o/r/issues', body: { title: 'T', body: 'B', labels: ['flaky-test'] } },
    { method: 'PATCH', path: '/repos/o/r/issues/3', body: { body: 'B2' } },
    { method: 'PATCH', path: '/repos/o/r/issues/3', body: { title: 'T2', body: 'B3', labels: ['broken-test'] } },
    { method: 'POST', path: '/repos/o/r/issues/3/comments', body: { body: 'C' } },
    { method: 'POST', path: '/repos/o/r/issues/3/labels', body: { labels: ['needs-human'] } },
  ]);
});

test('the dry run writes files and reads its own issues back on the next run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fw-dry-'));
  try {
    const first = dryRunWriter(dir);
    const issue = await first.createIssue({ title: 'Flaky test: a', body: 'body 1', labels: ['flaky-test'] });
    await first.comment(issue.number, 'a note');
    const opened = await first.openPullRequest(pr);

    const second = dryRunWriter(dir);
    assert.deepEqual((await second.listOpenIssues()).map((i) => [i.number, i.body]), [[1, 'body 1']]);
    await second.updateIssue(1, { body: 'body 2' });
    assert.equal((await second.listOpenIssues())[0].body, 'body 2');
    await second.updateIssue(1, { title: 'Broken test: a', labels: ['broken-test'] });
    assert.deepEqual((await dryRunWriter(dir).listOpenIssues()).map((i) => [i.title, i.labels, i.body]), [['Broken test: a', ['broken-test'], 'body 2']]);
    assert.deepEqual(await second.openPullRequest(pr), { ...opened, created: false });

    assert.deepEqual(readdirSync(dir).sort(), ['actions.jsonl', 'comment-1-1.md', 'issue-1.md', 'pr-2.md']);
    assert.match(readFileSync(join(dir, 'issue-1.md'), 'utf8'), /^# Broken test: a\n\nLabels: broken-test\n\n---\n\nbody 2$/);
    assert.match(readFileSync(join(dir, 'pr-2.md'), 'utf8'), /Branch: flake-warden\/quarantine-abc/);
    assert.equal(readFileSync(join(dir, 'actions.jsonl'), 'utf8').trim().split('\n').length, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
