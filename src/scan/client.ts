// A read-only GitHub client for scan: GET only, an optional token, every body cached on disk, and a stop
// before the rate limit runs out.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubHeaders } from '../sources/github.ts';
import type { RepoRef } from './repo.ts';

/** Thrown instead of a request once the rate limit is down to its reserve or the call budget is spent. Cached answers are still served. */
export class RequestsStopped extends Error {}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, path: string, body: string) {
    super(`GitHub ${status} for ${path}: ${summary(body)}`);
    this.status = status;
  }
}

function summary(body: string): string {
  try {
    const message = (JSON.parse(body) as { message?: unknown }).message;
    if (typeof message === 'string') return message.slice(0, 200);
  } catch {}
  return body.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export interface ClientOptions {
  repo: RepoRef;
  base: string;
  token?: string;
  /** Root of the cache, such as out/scan-cache; null turns it off. */
  cacheDir: string | null;
  fetch?: typeof fetch;
  /** Requests to send at most, retries included; cached answers do not count. */
  maxCalls?: number;
  /** How to wait before a retry; tests pass one that does not. */
  wait?: (ms: number) => Promise<void>;
}

export interface ScanClient {
  /** `keep` cuts the body to the fields read before it is cached; a busy repository's run list is megabytes a page. */
  json<T>(path: string, keep?: (body: T) => T): Promise<T>;
  /** Follows the redirect these endpoints answer with and returns the body, turned into text by `toText`. */
  download(path: string, toText: (body: Buffer) => string, limit: { maxBytes: number; keep: 'tail' | 'refuse' }): Promise<string>;
  usage: { apiCalls: number; cacheHits: number };
  /** Why requests stopped, once they have. */
  stopped(): string | null;
  /** When the oldest cached answer served was written, as an ISO time; null when none was served. */
  cachedSince(): string | null;
}

const RESERVE = 100;
// GitHub answers heavy job lists with an occasional 502 or a dropped connection. Retries stay serial, as GitHub
// asks of API clients.
const RETRY_AFTER_MS = [1000, 3000];
const TRANSIENT = new Set([502, 503, 504]);

export function scanClient(options: ClientOptions): ScanClient {
  const doFetch = options.fetch ?? fetch;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const headers: Record<string, string> = options.token
    ? githubHeaders(options.token)
    : { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const dir = options.cacheDir && join(options.cacheDir, options.repo.owner, options.repo.name);
  const usage = { apiCalls: 0, cacheHits: 0 };
  let stop: string | null = null;
  let oldestHit = Infinity;

  function cacheFile(path: string): string {
    const slug = path.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
    return join(dir!, `${slug}-${createHash('sha1').update(path).digest('hex').slice(0, 12)}`);
  }

  async function cached(path: string, produce: () => Promise<string>): Promise<string> {
    if (dir) {
      try {
        const file = cacheFile(path);
        const text = readFileSync(file, 'utf8');
        oldestHit = Math.min(oldestHit, statSync(file).mtimeMs);
        usage.cacheHits++;
        return text;
      } catch {}
    }
    const text = await produce();
    if (dir) {
      mkdirSync(dir, { recursive: true });
      const file = cacheFile(path);
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    }
    return text;
  }

  async function request(path: string, redirect: RequestRedirect): Promise<Response> {
    if (stop) throw new RequestsStopped(stop);
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      if (options.maxCalls !== undefined && usage.apiCalls >= options.maxCalls) {
        stop = `the call budget of ${options.maxCalls} requests is spent (--max-calls)`;
        throw new RequestsStopped(stop);
      }
      usage.apiCalls++;
      try {
        response = await doFetch(`${options.base}${path}`, { headers, redirect });
      } catch (error) {
        // A dropped connection gets the same retries as a 502.
        if (attempt >= RETRY_AFTER_MS.length) throw error;
        await wait(RETRY_AFTER_MS[attempt]);
        continue;
      }
      if (!TRANSIENT.has(response.status) || attempt >= RETRY_AFTER_MS.length) break;
      await response.body?.cancel();
      await wait(RETRY_AFTER_MS[attempt]);
    }
    const remaining = Number(response.headers.get('x-ratelimit-remaining') ?? NaN);
    const limit = Number(response.headers.get('x-ratelimit-limit') ?? NaN);
    const reset = Number(response.headers.get('x-ratelimit-reset') ?? NaN);
    const resetAt = Number.isFinite(reset) ? ` (resets ${new Date(reset * 1000).toISOString()})` : '';
    const limited = (response.status === 403 || response.status === 429) && (remaining === 0 || response.headers.has('retry-after'));
    if (limited) {
      stop = `GitHub refused a request for its rate limit after ${usage.apiCalls} calls${resetAt}`;
      throw new RequestsStopped(stop);
    }
    if (Number.isFinite(remaining) && remaining <= Math.min(RESERVE, Math.floor((Number.isFinite(limit) ? limit : 5000) / 10))) {
      stop = `rate limit down to ${remaining} of ${Number.isFinite(limit) ? limit : '?'} requests after ${usage.apiCalls} calls${resetAt}; stopped to keep a reserve`;
    }
    return response;
  }

  async function ok(response: Response, path: string): Promise<Response> {
    if (!response.ok) throw new HttpError(response.status, path, await response.text());
    return response;
  }

  return {
    usage,
    stopped: () => stop,
    cachedSince: () => (Number.isFinite(oldestHit) ? new Date(oldestHit).toISOString() : null),
    async json<T>(path: string, keep: (body: T) => T = (body) => body): Promise<T> {
      return JSON.parse(await cached(path, async () => JSON.stringify(keep(await (await ok(await request(path, 'follow'), path)).json())))) as T;
    },
    async download(path, toText, limit) {
      return cached(path, async () => {
        const first = await request(path, 'manual');
        const location = first.headers.get('location');
        if (first.status < 300 || first.status >= 400 || !location) {
          await ok(first, path);
          throw new HttpError(first.status, path, 'expected a redirect');
        }
        await first.body?.cancel();
        // The redirect goes to short-lived storage on another host: it gets no headers, so the token stays with the API.
        const body = await ok(await doFetch(location), path);
        return toText(await readCapped(body, limit.maxBytes, limit.keep, path));
      });
    },
  };
}

async function readCapped(response: Response, maxBytes: number, keep: 'tail' | 'refuse', path: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    chunks.push(Buffer.from(chunk));
    size += chunk.length;
    if (size > maxBytes) {
      if (keep === 'refuse') throw new Error(`${path} is larger than ${maxBytes} bytes`);
      while (size - chunks[0].length >= maxBytes) size -= chunks.shift()!.length;
    }
  }
  const all = Buffer.concat(chunks);
  return all.length > maxBytes ? all.subarray(all.length - maxBytes) : all;
}
