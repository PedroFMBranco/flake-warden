import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createWorkspace, scrubbedEnv, type Workspace } from './workspace.ts';
import { weakening } from './investigate.ts';

let repo: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'fw-ws-'));
  mkdirSync(join(repo, 'test'));
  mkdirSync(join(repo, 'node_modules', 'lib'), { recursive: true });
  writeFileSync(join(repo, 'test', 'a.test.ts'), 'it("x", () => {})\n');
  writeFileSync(join(repo, 'node_modules', 'lib', 'index.js'), 'export default 1;\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('the git snapshot is outside the workspace, so code run there finds no repository', () => {
  const ws = createWorkspace(repo);
  try {
    assert.equal(existsSync(join(ws.dir, '.git')), false);
    assert.notEqual(spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ws.dir }).status, 0);
    writeFileSync(join(ws.dir, 'test', 'a.test.ts'), 'it("x", async () => {})\n');
    const { files, patch } = ws.diff();
    assert.deepEqual(files, ['test/a.test.ts']);
    assert.match(patch, /\+it\("x", async/);
  } finally {
    ws.dispose();
  }
  assert.equal(existsSync(ws.dir), false);
});

test('node_modules is a read-only clone: the real one cannot be reached, and only Vite caches are writable', () => {
  const ws = createWorkspace(repo);
  try {
    const nodeModules = join(ws.dir, 'node_modules');
    assert.equal(lstatSync(nodeModules).isSymbolicLink(), false);
    assert.throws(() => writeFileSync(join(nodeModules, 'lib', 'index.js'), 'export default 2;\n'), { code: 'EACCES' });
    assert.throws(() => writeFileSync(join(nodeModules, 'planted.js'), ''), { code: 'EACCES' });
    assert.equal(readFileSync(join(repo, 'node_modules', 'lib', 'index.js'), 'utf8'), 'export default 1;\n');
    writeFileSync(join(nodeModules, '.vite-temp', 'config.mjs'), '');
    writeFileSync(join(nodeModules, '.vite', 'results.json'), '{}');
    assert.deepEqual(ws.diff().files, [], 'node_modules stays out of the snapshot');
  } finally {
    ws.dispose();
  }
  assert.equal(existsSync(ws.dir), false);
});

test('scrubbedEnv drops names that look like secrets and keeps only what it is told to', () => {
  const env = {
    PATH: '/bin',
    HOME: '/home/me',
    GITHUB_TOKEN: 'x',
    GH_HOST: 'x',
    AWS_REGION: 'x',
    NPM_TOKEN: 'x',
    DB_PASSWORD: 'x',
    client_secret: 'x',
    ANTHROPIC_API_KEY: 'x',
    GOOGLE_APPLICATION_CREDENTIALS: 'x',
  };
  assert.deepEqual(Object.keys(scrubbedEnv(env)).sort(), ['HOME', 'PATH']);
  assert.deepEqual(Object.keys(scrubbedEnv(env, ['ANTHROPIC_API_KEY'])).sort(), ['ANTHROPIC_API_KEY', 'HOME', 'PATH']);
});

test('a symlinked node_modules is cloned from its target, and the target stays writable', () => {
  const shared = mkdtempSync(join(tmpdir(), 'fw-shared-'));
  renameSync(join(repo, 'node_modules'), join(shared, 'node_modules'));
  symlinkSync(join(shared, 'node_modules'), join(repo, 'node_modules'));
  const ws = createWorkspace(repo);
  try {
    assert.equal(lstatSync(join(ws.dir, 'node_modules')).isSymbolicLink(), false);
    assert.equal(readFileSync(join(ws.dir, 'node_modules', 'lib', 'index.js'), 'utf8'), 'export default 1;\n');
    writeFileSync(join(shared, 'node_modules', 'lib', 'index.js'), 'export default 3;\n');
  } finally {
    ws.dispose();
    rmSync(shared, { recursive: true, force: true });
  }
});

test("the user's git diff settings cannot hide a weakened test from the check", () => {
  const config = join(repo, 'gitconfig');
  writeFileSync(config, '[diff]\n\tnoprefix = true\n\tmnemonicPrefix = true\n[color]\n\tui = always\n');
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  const ws = createWorkspace(repo);
  try {
    writeFileSync(join(ws.dir, 'test', 'a.test.ts'), 'it.skip("x", () => {})\n');
    assert.deepEqual(weakening(ws.diff().patch), ['skips or narrows tests']);
  } finally {
    ws.dispose();
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
  }
});

function withWorkspace(use: (ws: Workspace) => void): void {
  const ws = createWorkspace(repo);
  try {
    use(ws);
  } finally {
    ws.dispose();
  }
}

test('only the root node_modules, out and reports stay out of the snapshot, whatever .gitignore says', () => {
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\nreports/\nout/\n');
  for (const path of ['src/reports/x.ts', 'test/out/y.ts', 'test/node_modules/z/index.js']) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), 'export const v = 1;\n');
  }
  withWorkspace((ws) => {
    for (const path of ['src/reports/x.ts', 'test/out/y.ts', 'test/node_modules/z/index.js']) writeFileSync(join(ws.dir, path), 'export const v = 2;\n');
    mkdirSync(join(ws.dir, 'out'));
    writeFileSync(join(ws.dir, 'out', 'run.json'), '{}');
    const { files, patch } = ws.diff();
    assert.deepEqual(files, ['src/reports/x.ts', 'test/node_modules/z/index.js', 'test/out/y.ts']);
    for (const path of files) assert.match(patch, new RegExp(`^diff --git a/${path} b/${path}$`, 'm'));
  });
});

test('a commit inside the snapshot git dir cannot hide an edit, and a damaged snapshot is an error, not "no change"', () => {
  withWorkspace((ws) => {
    writeFileSync(join(ws.dir, 'test', 'a.test.ts'), 'it("x", async () => {})\n');
    const git = (...args: string[]) =>
      spawnSync('git', ['--git-dir', ws.gitDir, '--work-tree', ws.dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: ws.dir, encoding: 'utf8' });
    assert.equal(git('add', '-A').status, 0);
    assert.equal(git('commit', '-q', '-m', 'hide it').status, 0);
    assert.deepEqual(ws.diff().files, ['test/a.test.ts']);

    rmSync(join(ws.gitDir, 'objects'), { recursive: true, force: true });
    assert.throws(() => ws.diff(), /could not diff the workspace against its baseline snapshot/);
  });
});

test('non-ASCII names are listed as plain paths, and a rename is a delete and an add', () => {
  withWorkspace((ws) => {
    writeFileSync(join(ws.dir, 'test', 'café.test.ts'), 'it("y", () => {})\n');
    renameSync(join(ws.dir, 'test', 'a.test.ts'), join(ws.dir, 'test', 'b.test.ts'));
    const { files, patch } = ws.diff();
    assert.deepEqual(files, ['test/a.test.ts', 'test/b.test.ts', 'test/café.test.ts']);
    assert.match(patch, /^diff --git a\/test\/café\.test\.ts b\/test\/café\.test\.ts$/m);
    assert.match(patch, /^diff --git a\/test\/a\.test\.ts b\/test\/a\.test\.ts\ndeleted file mode/m);
    assert.match(patch, /^diff --git a\/test\/b\.test\.ts b\/test\/b\.test\.ts\nnew file mode/m);
    assert.doesNotMatch(patch, /^rename from/m);
  });
});
