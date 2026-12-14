import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { vitestRepro } from './repro.ts';
import { createWorkspace, scrubbedEnv } from './workspace.ts';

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

test('repro runs do not see secrets from the environment', async () => {
  const saved = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'leaked';
  try {
    const repro = vitestRepro(`printf '<testsuites><testsuite><testcase classname="{file}" name="token=%s"/></testsuite></testsuites>' "\${GITHUB_TOKEN:-none}" > {junit}`, { concurrency: 1 });
    const result = await repro.run('a.test.ts', 1, repo);
    assert.deepEqual([...result.ran.keys()], ['a.test.ts :: token=none']);
  } finally {
    if (saved === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved;
  }
});
