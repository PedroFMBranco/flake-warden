import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createWorkspace, scrubbedEnv } from './workspace.ts';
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
    assert.deepEqual(ws.changedFiles(), ['test/a.test.ts']);
    assert.match(ws.patch(), /\+it\("x", async/);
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
    assert.deepEqual(ws.changedFiles(), [], 'node_modules stays out of the snapshot');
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
    assert.deepEqual(weakening(ws.patch()), ['skips or narrows tests']);
  } finally {
    ws.dispose();
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
  }
});
