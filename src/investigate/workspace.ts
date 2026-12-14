// A throwaway copy of the repository for one investigation. The harness diffs what the agent changed
// against a git snapshot kept in a separate directory, so nothing inside the workspace leads to it.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';

const ALWAYS_SKIP = new Set(['.git', '.claude', 'node_modules', 'out', 'reports']);

// Vite writes its bundled config and its caches under node_modules on every run.
const VITE_CACHES = ['.vite', '.vite-temp'];

const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|^AWS_|^GH_|^GITHUB_/i;

export interface Workspace {
  dir: string;
  changedFiles(): string[];
  patch(): string;
  dispose(): void;
}

/** The environment without anything that looks like a secret, except the names in `keep`. */
export function scrubbedEnv(env: NodeJS.ProcessEnv, keep: readonly string[] = []): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => keep.includes(name) || !SECRET_NAME.test(name)));
}

export function createWorkspace(repoDir: string, hide: string[] = []): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'flake-warden-ws-'));
  const gitDir = mkdtempSync(join(tmpdir(), 'flake-warden-git-'));
  const hidden = new Set(hide.map((p) => p.replace(/\/$/, '')));
  cpSync(repoDir, dir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(repoDir, src);
      if (rel === '') return true;
      return !ALWAYS_SKIP.has(rel.split('/')[0]) && !hidden.has(rel) && basename(src) !== '.DS_Store';
    },
  });
  const nodeModules = join(dir, 'node_modules');
  if (existsSync(join(repoDir, 'node_modules'))) cloneReadOnly(realpathSync(join(repoDir, 'node_modules')), nodeModules);

  // weakening() reads the a/ and b/ prefixes of the diff, so the user's git config may not change them.
  const settings = ['user.name=flake-warden', 'user.email=flake-warden@localhost', 'diff.noprefix=false', 'diff.mnemonicPrefix=false', 'color.ui=false'];
  const git = (...args: string[]) =>
    execFileSync('git', ['--git-dir', gitDir, '--work-tree', dir, ...settings.flatMap((s) => ['-c', s]), ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  git('init', '-q');
  mkdirSync(join(gitDir, 'info'), { recursive: true });
  writeFileSync(join(gitDir, 'info', 'exclude'), 'node_modules\nout/\nreports/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'baseline');

  return {
    dir,
    changedFiles: () => {
      git('add', '-A');
      return git('diff', '--cached', '--no-ext-diff', '--name-only').split('\n').filter(Boolean);
    },
    patch: () => {
      git('add', '-A');
      return git('diff', '--cached', '--no-ext-diff');
    },
    dispose: () => {
      if (existsSync(nodeModules)) execFileSync('chmod', ['-R', 'u+w', nodeModules]);
      rmSync(dir, { recursive: true, force: true });
      rmSync(gitDir, { recursive: true, force: true });
    },
  };
}

// A copy-on-write clone costs no disk where the filesystem supports it, and unlike a symlink the agent's
// writes cannot reach the real node_modules. Read-only, so its file tools cannot change installed code.
function cloneReadOnly(from: string, to: string): void {
  execFileSync('cp', process.platform === 'darwin' ? ['-cR', from, to] : ['-R', '--reflink=auto', from, to]);
  for (const cache of VITE_CACHES) {
    rmSync(join(to, cache), { recursive: true, force: true });
    mkdirSync(join(to, cache));
  }
  execFileSync('chmod', ['-R', 'a-w', to]);
  execFileSync('chmod', ['u+w', ...VITE_CACHES.map((cache) => join(to, cache))]);
}
