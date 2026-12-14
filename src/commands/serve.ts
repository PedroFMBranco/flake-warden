import { parseArgs } from 'node:util';
import { CACHE_DIR } from '../scan/scan.ts';
import { DEFAULT_PORT, serve } from '../serve/server.ts';

export const summary = 'a local page to preview any public repository\'s re-run flips, on 127.0.0.1';

export const usage = `usage:
  flake-warden serve [--port N]

Serves a page on http://127.0.0.1:${DEFAULT_PORT}/ where you paste a GitHub repository and get the scan preview:
jobs that passed on a re-run, the hours lost, and the tests behind them. It listens on 127.0.0.1 only and
answers only requests addressed to 127.0.0.1 or localhost. GITHUB_TOKEN is read from the environment; without
it only job flips are found. Answers are cached in out/scan-cache/ under the working directory.

options:
  --port N    port to listen on (default ${DEFAULT_PORT})`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { port: { type: 'string', default: String(DEFAULT_PORT) } } });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port takes a port number, got ${values.port}`);
  const server = await serve({ port, token: process.env.GITHUB_TOKEN || undefined, cacheDir: CACHE_DIR });
  console.log(`flake-warden serve: http://127.0.0.1:${server.port}/ (${process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN set' : 'no GITHUB_TOKEN: job flips only, 60 requests an hour'}); Ctrl-C stops it`);
  await new Promise<void>((resolve) => process.once('SIGINT', resolve).once('SIGTERM', resolve));
  await server.close();
}
