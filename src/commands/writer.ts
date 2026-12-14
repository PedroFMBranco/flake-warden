import { join } from 'node:path';
import { dryRunWriter, githubWriter, type GitHubWriter } from '../sinks/github.ts';

/** Where a command's writes go when they go to GitHub. */
export interface WriteTarget {
  token: string;
  repo: string;
}

/**
 * The target of a real write: it needs GITHUB_TOKEN, a repository, and no --dry-run. Undefined for a dry run, which
 * says why. `dryRunReason` forces a dry run.
 */
export function writeTarget(values: { 'dry-run': boolean; repo?: string }, dryRunReason?: string): WriteTarget | undefined {
  const token = process.env.GITHUB_TOKEN;
  if (values['dry-run'] || !token || dryRunReason) {
    if (!values['dry-run']) console.log(`${!token ? 'no GITHUB_TOKEN' : dryRunReason}, so this is a dry run`);
    return undefined;
  }
  if (!values.repo) throw new Error('set --repo owner/repo to write to GitHub, or pass --dry-run');
  return { token, repo: values.repo };
}

export function writerFor(target: WriteTarget | undefined, out: string): GitHubWriter {
  return target ? githubWriter(target.token, target.repo) : dryRunWriter(join(out, 'github'));
}

export const writerOptions = {
  'repo-dir': { type: 'string', default: '.' },
  repo: { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  out: { type: 'string', default: 'out' },
} as const;

export const writerUsage = `  --repo-dir DIR        checkout that holds .flaky/ for a dry run with --history (default .)
  --repo owner/repo     repository to write to (default: the --github value)
  --dry-run             write every action under <out>/github/ instead of GitHub (default without GITHUB_TOKEN)
  --out DIR             local output directory (default out)`;
