// A local web page for scan: one scan at a time, on 127.0.0.1 only. The process holds the user's GitHub token,
// so every request must name this server by its loopback address (no DNS rebinding), a scan starts only from a
// same-origin JSON POST, no CORS header is ever sent, and the token is cut out of everything the server writes.

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { renderScanPage } from '../html/scan.ts';
import type { ScanProgress } from '../scan/collect.ts';
import { parseRepo } from '../scan/repo.ts';
import { runScan, type ScanOptions } from '../scan/scan.ts';
import { APP_JS, renderFormPage } from './form.ts';

/** Smaller than the CLI's defaults: a preview answers in a minute and leaves most of an hour's rate limit. */
export const PREVIEW: ScanOptions = {
  days: 14,
  maxCalls: 600,
  maxRuns: 3000,
  maxReruns: 150,
  artifacts: true,
  maxDownloads: 10,
  maxArtifactBytes: 10 * 1024 * 1024,
  logs: true,
  maxLogs: 20,
  maxLogBytes: 2 * 1024 * 1024,
};
export const MAX_DAYS = 30;
export const DEFAULT_PORT = 8792;

const MAX_BODY = 4096;
const KEPT_SCANS = 20;
// A scan served from the cache never waits on the network, so it yields now and then to answer progress polls.
const YIELD_EVERY_MS = 50;

type Scan = { id: string; repo: string } & (
  | { state: 'running'; progress: ScanProgress | null }
  | { state: 'done'; page: string }
  | { state: 'failed'; error: string }
);

export interface ServeOptions {
  /** 0 picks a free port. */
  port: number;
  token?: string;
  /** Where answers are cached, such as CACHE_DIR, unless a request asks to refresh; null turns the cache off. */
  cacheDir: string | null;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface Server {
  /** The address listened on: always the loopback address. */
  address: string;
  port: number;
  close(): Promise<void>;
}

export async function serve(options: ServeOptions): Promise<Server> {
  const { token } = options;
  const now = options.now ?? (() => new Date());
  const redact = (text: string) => (token ? text.replaceAll(token, '[token]') : text);
  const log = (line: string) => (options.log ?? console.log)(redact(line));
  const scans = new Map<string, Scan>();
  let port = 0;

  function send(res: ServerResponse, status: number, type: 'html' | 'json' | 'js' | 'text', body: string, extra: Record<string, string> = {}): void {
    const types = { html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8', js: 'text/javascript; charset=utf-8', text: 'text/plain; charset=utf-8' };
    res.writeHead(status, {
      'content-type': types[type],
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      ...extra,
    });
    res.end(redact(body));
  }
  const json = (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => send(res, status, 'json', JSON.stringify(body), extra);

  async function start(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
      return json(res, 403, { error: `refused: a scan starts only from this page, not from ${origin}` });
    }
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return json(res, 415, { error: 'send the scan request as application/json' });
    let body: { repo?: unknown; days?: unknown; refresh?: unknown };
    try {
      body = JSON.parse(await readBody(req));
    } catch (error) {
      return json(res, 400, { error: `could not read the request: ${(error as Error).message}` });
    }
    if (typeof body.repo !== 'string') return json(res, 400, { error: 'give a repository as owner/repo or https://github.com/owner/repo' });
    let repo;
    try {
      repo = parseRepo(body.repo);
    } catch (error) {
      return json(res, 400, { error: `${(error as Error).message}. Give owner/repo or https://github.com/owner/repo` });
    }
    const running = [...scans.values()].find((s) => s.state === 'running');
    if (running) return json(res, 409, { error: `a scan of ${running.repo} is still running; one scan runs at a time, so wait for it to finish`, running: running.id });

    const days = Number(body.days);
    const scanOptions: ScanOptions = { ...PREVIEW, days: Number.isFinite(days) ? Math.min(MAX_DAYS, Math.max(1, Math.round(days))) : PREVIEW.days };
    const cacheDir = body.refresh === true ? null : options.cacheDir;
    const cache = cacheDir !== null;
    const scan: Scan & { state: 'running' } = { id: randomUUID(), repo: repo.full, state: 'running', progress: null };
    scans.set(scan.id, scan);
    for (const id of [...scans.keys()].slice(0, Math.max(0, scans.size - KEPT_SCANS))) scans.delete(id);
    log(`scan ${repo.full} started: ${scanOptions.days} days${cache ? '' : ', cache ignored'}`);
    json(res, 202, { id: scan.id });

    let lastYield = Date.now();
    try {
      const outcome = await runScan(repo, scanOptions, {
        token,
        cacheDir,
        fetch: options.fetch,
        onProgress: (progress) => {
          scan.progress = progress;
          if (Date.now() - lastYield < YIELD_EVERY_MS) return;
          lastYield = Date.now();
          return new Promise((resolve) => setImmediate(resolve));
        },
      });
      const page = renderScanPage(outcome.result, { options: scanOptions, token: token !== undefined, cache, cachedSince: outcome.cachedSince, generatedAt: now().toISOString() });
      scans.set(scan.id, { id: scan.id, repo: scan.repo, state: 'done', page });
      const t = outcome.result.totals;
      log(`scan ${repo.full} done: ${t.runsListed} runs, ${t.flips} flips, ${t.apiCalls} requests, ${t.cacheHits} from cache`);
    } catch (error) {
      scans.set(scan.id, { id: scan.id, repo: scan.repo, state: 'failed', error: redact((error as Error).message) });
      log(`scan ${repo.full} failed: ${(error as Error).message}`);
    }
  }

  function status(res: ServerResponse, scan: Scan | undefined): void {
    if (!scan) return json(res, 404, { error: 'no such scan; it may have been dropped after newer ones' });
    const { id, repo, state } = scan;
    json(res, 200, { id, repo, state, progress: scan.state === 'running' ? scan.progress : null, error: scan.state === 'failed' ? scan.error : null });
  }

  function result(res: ServerResponse, scan: Scan | undefined): void {
    if (!scan) return send(res, 404, 'text', 'No such scan; it may have been dropped after newer ones.');
    if (scan.state === 'running') return send(res, 409, 'text', `The scan of ${scan.repo} is still running.`);
    if (scan.state === 'failed') return send(res, 500, 'text', `The scan of ${scan.repo} failed: ${scan.error}`);
    send(res, 200, 'html', scan.page);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return send(res, 403, 'text', `Refused: this server answers only to 127.0.0.1:${port} or localhost:${port}.`);
    }
    const path = new URL(req.url ?? '/', `http://${host}`).pathname;
    const scanId = path.match(/^\/(api\/scan|scan)\/([0-9a-f-]{36})$/);
    const route = path === '/' || path === '/app.js' || path === '/api/scan' ? path : scanId ? `/${scanId[1]}/:id` : null;
    if (route === null) return send(res, 404, 'text', 'Not found.');
    const method = route === '/api/scan' ? 'POST' : 'GET';
    if (req.method !== method) return send(res, 405, 'text', `Use ${method} here.`, { allow: method });
    if (route === '/') return send(res, 200, 'html', renderFormPage({ token: token !== undefined, defaults: PREVIEW, maxDays: MAX_DAYS }));
    if (route === '/app.js') return send(res, 200, 'js', APP_JS);
    if (route === '/api/scan') return start(req, res);
    const scan = scans.get(scanId![2]);
    return route === '/api/scan/:id' ? status(res, scan) : result(res, scan);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: Error) => {
      log(`request ${req.method} ${req.url} failed: ${error.message}`);
      if (!res.headersSent) send(res, 500, 'text', 'The server failed on this request.');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', resolve);
  });
  const bound = server.address() as AddressInfo;
  port = bound.port;
  return {
    address: bound.address,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error(`the body is larger than ${MAX_BODY} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
