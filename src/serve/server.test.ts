import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serve, type ServeOptions } from './server.ts';

const TOKEN = 'ghp_FAKE_serve_token_0123456789';

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

// Every reply in these tests is checked for the token and for CORS headers, whatever the test is about.
function request(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path ?? '/', headers: { host: `127.0.0.1:${port}`, ...options.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const reply = { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') };
        try {
          assert.ok(!reply.body.includes(TOKEN), `the token is not in the reply to ${options.method ?? 'GET'} ${options.path ?? '/'}`);
          assert.ok(!Object.keys(reply.headers).some((h) => h.startsWith('access-control-')), 'no CORS header');
          resolve(reply);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

const post = (port: number, body: unknown, headers: Record<string, string> = {}) =>
  request(port, { method: 'POST', path: '/api/scan', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, ...headers }, body: JSON.stringify(body) });

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

// One re-run run whose job failed in attempt 1 and passed in attempt 2, listed on every day of the window.
function github(gate?: Promise<void>, seen: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    seen.push(url);
    await gate;
    if (url.includes('/actions/runs?status=completed')) {
      const runs = url.endsWith('&page=1')
        ? [{ id: 1, name: 'CI', path: '.github/workflows/ci.yml', run_attempt: 2, conclusion: 'success', event: 'push', head_sha: 'abc', head_branch: 'main', html_url: 'https://github.com/o/r/actions/runs/1', created_at: new Date().toISOString() }]
        : [];
      return json({ total_count: runs.length, workflow_runs: runs });
    }
    const attempt = url.match(/\/runs\/1\/attempts\/(\d)\/jobs/);
    if (attempt) {
      const n = Number(attempt[1]);
      const at = (m: number) => new Date(Date.now() - (60 - m) * 60_000).toISOString();
      return json({ total_count: 1, jobs: [{ id: 10 + n, name: 'test <img src=x onerror=alert(1)>', run_attempt: n, conclusion: n === 1 ? 'failure' : 'success', started_at: at(n * 20), completed_at: at(n * 20 + 10), html_url: `https://github.com/o/r/actions/runs/1/job/${10 + n}` }] });
    }
    if (url.endsWith('/runs/1/artifacts?per_page=100')) return json({ total_count: 0, artifacts: [] });
    if (url.endsWith('/jobs/11/logs')) return new Response(null, { status: 302, headers: { location: 'https://blob.test/log' } });
    if (url === 'https://blob.test/log') return new Response(' FAIL  test/a.test.ts > saves an order\n');
    return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  }) as typeof fetch;
}

async function withServer(options: Partial<ServeOptions>, body: (port: number, logs: string[]) => Promise<void>): Promise<void> {
  const logs: string[] = [];
  const server = await serve({ port: 0, token: TOKEN, cacheDir: null, fetch: github(), log: (line) => logs.push(line), ...options });
  try {
    await body(server.port, logs);
  } finally {
    await server.close();
  }
  assert.ok(!logs.some((l) => l.includes(TOKEN)), 'the token is in no log line');
}

async function finished(port: number, id: string): Promise<{ state: string; error: string | null }> {
  for (let i = 0; i < 200; i++) {
    const status = JSON.parse((await request(port, { path: `/api/scan/${id}` })).body);
    if (status.state !== 'running') return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the scan did not finish');
}

test('the server listens on the loopback address only', async () => {
  const server = await serve({ port: 0, cacheDir: null, log: () => {} });
  try {
    assert.equal(server.address, '127.0.0.1');
  } finally {
    await server.close();
  }
});

test('a scan reuses cached answers, and refresh asks GitHub again', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'fw-serve-cache-'));
  const seen: string[] = [];
  try {
    await withServer({ cacheDir, fetch: github(undefined, seen) }, async (port) => {
      const scan = async (body: object) => {
        const before = seen.length;
        const { id } = JSON.parse((await post(port, { repo: 'o/r', days: 2, ...body })).body);
        assert.equal((await finished(port, id)).state, 'done');
        return { requests: seen.length - before, page: (await request(port, { path: `/scan/${id}` })).body };
      };
      const first = await scan({});
      assert.ok(first.requests > 0);
      const cached = await scan({});
      assert.equal(cached.requests, 0, 'the second scan is served from the cache');
      assert.ok(cached.page.includes('Cached answers date from'));
      const fresh = await scan({ refresh: true });
      assert.equal(fresh.requests, first.requests, 'refresh fetches everything again');
      assert.ok(fresh.page.includes('The cache was ignored'));
    });
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('a request addressed to any host but 127.0.0.1 or localhost on this port is refused', async () => {
  await withServer({}, async (port) => {
    for (const host of ['evil.test', `evil.test:${port}`, `127.0.0.1:${port + 1}`, `localhost.evil.test:${port}`]) {
      const reply = await request(port, { headers: { host } });
      assert.equal(reply.status, 403, host);
      assert.match(reply.body, /^Refused: this server answers only to 127\.0\.0\.1:\d+ or localhost:\d+\.$/);
    }
    const bad = await post(port, { repo: 'o/r' }, { host: `rebound.test:${port}` });
    assert.equal(bad.status, 403, 'a POST to a rebound name is refused before any scan starts');
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const reply = await request(port, { headers: { host } });
      assert.equal(reply.status, 200, host);
      assert.match(reply.body, /<form id="scan">/);
    }
  });
});

test('a scan starts only from a same-origin JSON POST', async () => {
  await withServer({}, async (port) => {
    for (const origin of ['https://evil.test', 'null', `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`]) {
      const reply = await post(port, { repo: 'o/r' }, { origin });
      assert.equal(reply.status, 403, origin);
      assert.equal(JSON.parse(reply.body).error, `refused: a scan starts only from this page, not from ${origin}`);
    }
    const form = await request(port, { method: 'POST', path: '/api/scan', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'repo=o/r' });
    assert.equal(form.status, 415, 'a form post, which any site can send, is refused');
    assert.equal((await request(port, { method: 'GET', path: '/api/scan' })).status, 405);

    const reply = await post(port, { repo: 'https://github.com/o/r', days: 9 });
    assert.equal(reply.status, 202);
    assert.equal((await finished(port, JSON.parse(reply.body).id)).state, 'done');
  });
});

test('a repository that is not on github.com is refused with a message that says what to give', async () => {
  await withServer({}, async (port) => {
    const reply = await post(port, { repo: 'https://gitlab.com/o/r' });
    assert.equal(reply.status, 400);
    assert.equal(JSON.parse(reply.body).error, 'not a github.com repository: https://gitlab.com/o/r. Give owner/repo or https://github.com/owner/repo');
    assert.equal((await post(port, { repo: '../../etc' })).status, 400);
  });
});

test('a second scan while one runs gets a 409 that names the running scan, and the first still finishes into a page', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await withServer({ fetch: github(gate) }, async (port) => {
    const first = await post(port, { repo: 'o/r', days: 2 });
    assert.equal(first.status, 202);
    const { id } = JSON.parse(first.body);
    const second = await post(port, { repo: 'other/repo' });
    assert.equal(second.status, 409);
    assert.deepEqual(JSON.parse(second.body), { error: 'a scan of o/r is still running; one scan runs at a time, so wait for it to finish', running: id });
    assert.equal((await request(port, { path: `/scan/${id}` })).status, 409);

    release();
    assert.equal((await finished(port, id)).state, 'done');
    const page = await request(port, { path: `/scan/${id}` });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'] as string, /^text\/html/);
    assert.ok(page.body.includes('test &lt;img src=x onerror=alert(1)&gt;'), 'the job name from GitHub is escaped');
    assert.ok(page.body.includes('Caps used: 2 days, 600 requests'), 'the caps used are on the page');
    assert.ok(page.body.includes('test/a.test.ts &gt; saves an order'), 'the token reached the scan, so the log was read');
    assert.equal((await post(port, { repo: 'other/repo' })).status, 202, 'a new scan may start once the first is done');
  });
});

test('the token is cut out of a failed scan, its status and the log, even when GitHub echoes it', async () => {
  const echo = (async () => new Response(JSON.stringify({ message: `Bad credentials for ${TOKEN}` }), { status: 401 })) as typeof fetch;
  await withServer({ fetch: echo }, async (port, logs) => {
    const { id } = JSON.parse((await post(port, { repo: 'o/r' })).body);
    const status = await finished(port, id);
    assert.equal(status.state, 'failed');
    assert.match(status.error ?? '', /^GitHub 401 for \/repos\/o\/r\/actions\/runs\?.*: Bad credentials for \[token\]$/);
    assert.equal((await request(port, { path: `/scan/${id}` })).status, 500);
    assert.ok(logs.some((l) => l.endsWith('Bad credentials for [token]')), logs.join('\n'));
  });
});

test('without a token the form says only job flips are found and the limit is 60 requests an hour', async () => {
  await withServer({ token: undefined }, async (port) => {
    const page = (await request(port, {})).body;
    assert.ok(page.includes('No GITHUB_TOKEN in the environment: only job flips are found'));
    assert.ok(page.includes('60 requests an hour'));
  });
});

test('days are clamped to the preview window', async () => {
  await withServer({}, async (port) => {
    const { id } = JSON.parse((await post(port, { repo: 'o/r', days: 400 })).body);
    await finished(port, id);
    assert.ok((await request(port, { path: `/scan/${id}` })).body.includes('Caps used: 30 days'));
  });
});
