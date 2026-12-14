// A throwaway copy of the repository for one investigation. The harness diffs what the agent changed
// against a git snapshot kept in a separate directory, so nothing inside the workspace leads to it.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';

const ALWAYS_SKIP = new Set(['.git', '.claude', 'node_modules', 'out', 'reports']);

// Vite writes its bundled config and its caches under node_modules on every run.
const VITE_CACHES = ['.vite', '.vite-temp'];

// Root-anchored pathspecs: a node_modules, out or reports folder further down is still part of the snapshot.
const SNAPSHOT_EXCLUDES = [':(top,exclude)node_modules', ':(top,exclude)out', ':(top,exclude)reports'];

const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|^AWS_|^GH_|^GITHUB_/i;

export interface WorkspaceDiff {
  files: string[];
  patch: string;
}

export interface Workspace {
  dir: string;
  /** The separate git directory that holds the baseline snapshot. */
  gitDir: string;
  /** What changed since the snapshot. Throws when the snapshot can no longer be read. */
  diff(): WorkspaceDiff;
  /** Applies a patch made by diff() to the files in the workspace. Throws when it does not apply. */
  apply(patch: string): void;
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
  const settings = [
    'user.name=flake-warden',
    'user.email=flake-warden@localhost',
    'diff.noprefix=false',
    'diff.mnemonicPrefix=false',
    'color.ui=false',
    'core.quotePath=false',
    'core.excludesFile=/dev/null',
  ];
  const git = (env: NodeJS.ProcessEnv, args: string[], input?: string) =>
    execFileSync('git', ['--git-dir', gitDir, '--work-tree', dir, ...settings.flatMap((s) => ['-c', s]), ...args], {
      cwd: dir,
      encoding: 'utf8',
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(input !== undefined ? { input } : {}),
    });
  // Each snapshot starts from an empty index of its own and stages every file in the workspace, ignored or not, so
  // neither the index, a commit in the git dir, nor a .gitignore written by the agent can hide an edit.
  const withFreshIndex = <T>(use: (env: NodeJS.ProcessEnv) => T): T => {
    const indexDir = mkdtempSync(join(tmpdir(), 'flake-warden-index-'));
    try {
      const env = { ...process.env, GIT_INDEX_FILE: join(indexDir, 'index') };
      git(env, ['add', '-A', '--force', '--', '.', ...SNAPSHOT_EXCLUDES]);
      return use(env);
    } finally {
      rmSync(indexDir, { recursive: true, force: true });
    }
  };
  git(process.env, ['init', '-q']);
  const baseline = withFreshIndex((env) => git(env, ['write-tree']).trim());

  return {
    dir,
    gitDir,
    diff: () => {
      try {
        return withFreshIndex((env) => {
          const diff = (...args: string[]) => git(env, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', ...args, baseline]);
          return { files: diff('--name-only', '-z').split('\0').filter(Boolean), patch: diff() };
        });
      } catch (error) {
        throw new Error(`could not diff the workspace against its baseline snapshot: ${stderrOf(error)}`);
      }
    },
    apply: (patch) => {
      try {
        git(process.env, ['apply', '--whitespace=nowarn'], patch);
      } catch (error) {
        throw new Error(stderrOf(error));
      }
    },
    dispose: () => {
      if (existsSync(nodeModules)) execFileSync('chmod', ['-R', 'u+w', nodeModules]);
      rmSync(dir, { recursive: true, force: true });
      rmSync(gitDir, { recursive: true, force: true });
    },
  };
}

function stderrOf(error: unknown): string {
  return String((error as { stderr?: string }).stderr || (error as Error).message).trim();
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
