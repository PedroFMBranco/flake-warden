// One scan, from a parsed repository to a ScanResult: the client, the fetch within its caps, the analysis.
// The CLI and the local server both call this, so they read the same data the same way.

import { apiBase } from '../sources/github.ts';
import { analyse } from './analyze.ts';
import { scanClient } from './client.ts';
import { collect, DEFAULTS, type ScanProgress } from './collect.ts';
import type { RepoRef } from './repo.ts';
import type { ScanResult } from './types.ts';

export const CACHE_DIR = 'out/scan-cache';

export type ScanCaps = Omit<typeof DEFAULTS, 'days'>;

export interface ScanOptions extends ScanCaps {
  days: number;
  artifacts: boolean;
  logs: boolean;
}

export interface ScanEnvironment {
  token?: string;
  /** Where answers are cached, such as CACHE_DIR; null neither reads nor writes a cache. */
  cacheDir: string | null;
  onProgress?: (progress: ScanProgress) => void | Promise<void>;
  fetch?: typeof fetch;
}

export interface ScanOutcome {
  result: ScanResult;
  /** When the oldest cached answer used was fetched; null when nothing came from the cache. */
  cachedSince: string | null;
}

export async function runScan(repo: RepoRef, options: ScanOptions, env: ScanEnvironment): Promise<ScanOutcome> {
  const { token } = env;
  const client = scanClient({ repo, base: apiBase(), token, cacheDir: env.cacheDir, maxCalls: options.maxCalls, fetch: env.fetch });
  const input = await collect(client, {
    ...options,
    repo,
    now: new Date(),
    // Without a token GitHub answers 401 for artifact downloads and 403 for job logs, even on public repositories.
    artifacts: options.artifacts && token !== undefined,
    logs: options.logs && token !== undefined,
    onProgress: env.onProgress,
  });
  if (!token) {
    input.notes.unshift('no GITHUB_TOKEN: GitHub allows 60 unauthenticated requests an hour and refuses artifact and log downloads, so the scan stops early and finds no test names');
  }
  return { result: analyse(input), cachedSince: client.cachedSince() };
}
