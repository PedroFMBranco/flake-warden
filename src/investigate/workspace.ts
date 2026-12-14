// A throwaway copy of the repository for one investigation. It is its own git repo so the harness can
// diff what the agent changed; the agent itself cannot run git.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';

const ALWAYS_SKIP = new Set(['.git', '.claude', 'node_modules', 'out', 'reports']);

export interface Workspace {
  dir: string;
  changedFiles(): string[];
  patch(): string;
  dispose(): void;
}

export function createWorkspace(repoDir: string, hide: string[] = []): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'flake-warden-ws-'));
  const hidden = new Set(hide.map((p) => p.replace(/\/$/, '')));
  cpSync(repoDir, dir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(repoDir, src);
      if (rel === '') return true;
      return !ALWAYS_SKIP.has(rel.split('/')[0]) && !hidden.has(rel) && basename(src) !== '.DS_Store';
    },
  });
  if (existsSync(join(repoDir, 'node_modules'))) symlinkSync(join(repoDir, 'node_modules'), join(dir, 'node_modules'));

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=flake-warden', '-c', 'user.email=flake-warden@localhost', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  execFileSync('sh', ['-c', 'printf "node_modules\\nout/\\nreports/\\n" > .git/info/exclude'], { cwd: dir });
  git('add', '-A');
  git('commit', '-q', '-m', 'baseline');

  return {
    dir,
    changedFiles: () => {
      git('add', '-A');
      return git('diff', '--cached', '--name-only').split('\n').filter(Boolean);
    },
    patch: () => {
      git('add', '-A');
      return git('diff', '--cached');
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
