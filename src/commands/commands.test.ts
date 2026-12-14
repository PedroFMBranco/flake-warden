import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { HistoryRecord } from '../sources/census.ts';

const cli = join(import.meta.dirname, '..', 'cli.ts');
const root = mkdtempSync(join(tmpdir(), 'fw-cmd-'));
after(() => rmSync(root, { recursive: true, force: true }));

// 40 tests over 30 runs: one fails every third run, one fails every run, the rest always pass. 5% of 40 is 2.
function history(): string {
  const records: HistoryRecord[] = [];
  for (let run = 1; run <= 30; run++) {
    for (let t = 0; t < 40; t++) {
      const testId = t === 0 ? 'a.test.ts :: wobbles' : t === 1 ? 'a.test.ts :: always red' : `a.test.ts :: steady ${t}`;
      const failed = (t === 0 && run % 3 === 0) || t === 1;
      records.push({
        runIndex: run,
        seed: run,
        testId,
        outcome: failed ? 'failed' : 'passed',
        durationMs: 5,
        positionInFile: t,
        previousTestId: null,
        startedAt: new Date(Date.UTC(2026, 0, 1, 0, run)).toISOString(),
        ...(failed ? { failure: { message: 'nope', stack: [] } } : {}),
      });
    }
  }
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

function workspace(name: string, config?: string, quarantine?: string): { dir: string; out: string; historyFile: string } {
  const dir = join(root, name);
  mkdirSync(join(dir, '.flaky'), { recursive: true });
  if (config !== undefined) writeFileSync(join(dir, '.flaky', 'config.yml'), config);
  if (quarantine !== undefined) writeFileSync(join(dir, '.flaky', 'quarantine.yml'), quarantine);
  const historyFile = join(dir, 'history.jsonl');
  writeFileSync(historyFile, history());
  return { dir, out: join(dir, 'out'), historyFile };
}

function fw(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const env = { ...process.env };
  delete env.GITHUB_TOKEN;
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env });
}

test('report with the kill switch off writes nothing and says so', () => {
  const w = workspace('report-off', 'enabled: false\n');
  const r = fw(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--html']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /switched off .* report wrote nothing/);
  assert.equal(existsSync(w.out), false);
});

test('report opens one issue per flaky and broken test, and a second report adds none', () => {
  const w = workspace('report-twice');
  const first = fw(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /no GITHUB_TOKEN, so this is a dry run/);
  assert.match(first.stdout, /2 created, 0 updated, 0 unchanged/);
  const second = fw(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--previous', join(w.out, 'detection.json')]);
  assert.match(second.stdout, /0 created, 0 updated, 2 unchanged/);
  assert.deepEqual(readdirSync(join(w.out, 'github')).sort(), ['actions.jsonl', 'issue-1.md', 'issue-2.md']);
  assert.match(readFileSync(join(w.out, 'summary.md'), 'utf8'), /## No longer flaky\n\nNone since the previous report\./);
});

test('report --html writes report.html next to summary.md in a dry run, with patterns and issue numbers', () => {
  const w = workspace('report-html');
  const r = fw(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--html']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no GITHUB_TOKEN, so this is a dry run/);
  assert.ok(existsSync(join(w.out, 'summary.md')));
  const page = readFileSync(join(w.out, 'report.html'), 'utf8');
  assert.ok(page.startsWith('<!doctype html>'));
  assert.match(page, /<details class="row" data-test="a\.test\.ts :: wobbles">/);
  assert.match(page, /<li data-test="a\.test\.ts :: always red">/);
  assert.match(page, /wobbles failed 10 of 30 runs\./, 'the miner ran on the census history');
  assert.match(page, /issue <span>#\d+<\/span>/, 'a dry-run issue is named but not linked');
  assert.doesNotMatch(page, /at commit/, 'a census names no commit');
});

test('quarantine refuses below level quarantine, and does nothing when switched off', () => {
  const low = workspace('q-observe');
  const refused = fw(['quarantine', '--history', low.historyFile, '--repo-dir', low.dir, '--out', low.out]);
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /needs level quarantine or higher, but .flaky\/config.yml sets level observe/);
  assert.equal(existsSync(low.out), false);

  const off = workspace('q-off', 'level: quarantine\nenabled: false\n');
  assert.match(fw(['quarantine', '--history', off.historyFile, '--repo-dir', off.dir, '--out', off.out]).stdout, /switched off/);
  assert.equal(existsSync(off.out), false);
});

test('quarantine stays a dry run without --live, even with a token', () => {
  const w = workspace('q-token', 'level: quarantine\n');
  const r = spawnSync(process.execPath, [cli, 'quarantine', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--repo', 'o/r'], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_TOKEN: 'not-a-real-token' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no --live, so this is a dry run/);
  assert.ok(existsSync(join(w.out, 'github', 'pr-1.md')));
});

test('quarantine proposes the flaky test, never the broken one, as a pull request', () => {
  const w = workspace('q-on', 'level: quarantine\n');
  const r = fw(['quarantine', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /opened pull request #1/);
  const pr = readFileSync(join(w.out, 'github', 'pr-1.md'), 'utf8');
  assert.match(pr, /- test: "a\.test\.ts :: wobbles"/);
  assert.doesNotMatch(pr, /- test: "a\.test\.ts :: always red"/);
  assert.match(fw(['quarantine', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--dry-run']).stdout, /already open pull request #1/);
});

const junit = `<?xml version="1.0"?><testsuites><testsuite name="a.test.ts">
<testcase classname="a.test.ts" name="wobbles" time="0.01"><failure message="nope">x</failure></testcase>
<testcase classname="a.test.ts" name="steady 2" time="0.01"></testcase>
</testsuite></testsuites>`;

test('gate exits 1 for a failure outside the quarantine and 0 once that test is quarantined', () => {
  const quarantined = '- test: "a.test.ts :: wobbles"\n  reason: r\n  added: 2026-01-01\n';
  const plain = workspace('gate-plain', 'level: quarantine\n');
  writeFileSync(join(plain.dir, 'junit.xml'), junit);
  const blocked = fw(['gate', join(plain.dir, 'junit.xml'), '--repo-dir', plain.dir, '--note-file', join(plain.dir, 'note.md')]);
  assert.equal(blocked.status, 1);
  assert.match(readFileSync(join(plain.dir, 'note.md'), 'utf8'), /`a\.test\.ts :: wobbles`: new failure: look at this one/);

  const q = workspace('gate-q', 'level: quarantine\n', quarantined);
  writeFileSync(join(q.dir, 'junit.xml'), junit);
  const passed = fw(['gate', join(q.dir, 'junit.xml'), '--repo-dir', q.dir]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /quarantined: reported, does not block/);

  const observe = workspace('gate-observe', undefined, quarantined);
  writeFileSync(join(observe.dir, 'junit.xml'), junit);
  assert.equal(fw(['gate', join(observe.dir, 'junit.xml'), '--repo-dir', observe.dir]).status, 0, 'a merged quarantine applies without a config file');

  const off = workspace('gate-off', 'level: quarantine\nenabled: false\n', quarantined);
  writeFileSync(join(off.dir, 'junit.xml'), junit);
  const offRun = fw(['gate', join(off.dir, 'junit.xml'), '--repo-dir', off.dir]);
  assert.equal(offRun.status, 1, 'switched off gives back plain CI: every failure blocks');
  assert.match(offRun.stdout, /quarantine is not applied because flake-warden is switched off/);
});

test('investigate refuses below level investigate, and does nothing when switched off', () => {
  const low = workspace('inv-quarantine', 'level: quarantine\n');
  const refused = fw(['investigate', '--test', 'a.test.ts :: wobbles', '--repo-dir', low.dir, '--out', low.out]);
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /investigate needs level investigate or higher, but .flaky\/config.yml sets level quarantine/);
  assert.equal(existsSync(low.out), false);

  const off = workspace('inv-off', 'level: investigate\nenabled: false\n');
  assert.match(fw(['investigate', '--test', 'a.test.ts :: wobbles', '--repo-dir', off.dir, '--out', off.out]).stdout, /switched off/);
  assert.equal(existsSync(off.out), false);
});

test('gate with --quarantine-ref reads the quarantine from that ref, so a pull request cannot quarantine its own failure', () => {
  const w = workspace('gate-ref', 'level: quarantine\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: w.dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('add', '.flaky');
  git('commit', '-q', '-m', 'base');
  writeFileSync(join(w.dir, '.flaky', 'quarantine.yml'), '- test: "a.test.ts :: wobbles"\n  reason: r\n  added: 2026-01-01\n');
  writeFileSync(join(w.dir, 'junit.xml'), junit);

  assert.equal(fw(['gate', join(w.dir, 'junit.xml'), '--repo-dir', w.dir]).status, 0, 'the working tree quarantines it');
  const fromBase = fw(['gate', join(w.dir, 'junit.xml'), '--repo-dir', w.dir, '--quarantine-ref', 'main']);
  assert.equal(fromBase.status, 1, fromBase.stderr);
  assert.match(fromBase.stdout, /`a\.test\.ts :: wobbles`: new failure/);

  const badRef = fw(['gate', join(w.dir, 'junit.xml'), '--repo-dir', w.dir, '--quarantine-ref', 'no-such-branch']);
  assert.equal(badRef.status, 1);
  assert.match(badRef.stderr, /--quarantine-ref no-such-branch is not a commit/);
});

test('gate fails when the report holds no test results', () => {
  const w = workspace('gate-empty');
  writeFileSync(join(w.dir, 'junit.xml'), '<?xml version="1.0"?><testsuites></testsuites>');
  const r = fw(['gate', join(w.dir, 'junit.xml'), '--repo-dir', w.dir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no test results found/);
});

// A stand-in for api.github.com that serves the repository, the given files on its default branch and an empty issue
// list, and answers 404 to everything else. `requests` records each one as "METHOD path".
async function fakeGitHub(files: Record<string, string>): Promise<{ url: string; requests: string[]; close(): void }> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    requests.push(`${req.method} ${url}`);
    const file = Object.entries(files).find(([path]) => url === `/repos/o/r/contents/${path}?ref=main`)?.[1];
    const body =
      req.method !== 'GET' ? null
      : url === '/repos/o/r' ? { default_branch: 'main' }
      : url.startsWith('/repos/o/r/issues?') ? []
      : file !== undefined ? { content: Buffer.from(file).toString('base64'), encoding: 'base64' }
      : null;
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { message: 'Not Found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => server.close() };
}

function fwAsync(args: string[], env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('with --github, report and quarantine obey the config on the default branch, not the local checkout', async () => {
  const off = await fakeGitHub({ '.flaky/config.yml': 'enabled: false\n' });
  try {
    const w = workspace('github-config-off', 'level: investigate\n');
    const r = await fwAsync(['report', '--github', 'o/r', '--repo-dir', w.dir, '--out', w.out], { GITHUB_TOKEN: 'x', GITHUB_API_URL: off.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /switched off .* report wrote nothing/);
    assert.equal(existsSync(w.out), false);
    assert.ok(!off.requests.some((r) => r.includes('/actions/')), 'no runs read once switched off');
  } finally {
    off.close();
  }

  const missing = await fakeGitHub({});
  try {
    const w = workspace('github-config-missing', 'level: quarantine\n');
    const r = await fwAsync(['quarantine', '--github', 'o/r', '--repo-dir', w.dir, '--out', w.out], { GITHUB_TOKEN: 'x', GITHUB_API_URL: missing.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /quarantine needs level quarantine or higher, but .flaky\/config.yml sets level observe/);
  } finally {
    missing.close();
  }
});

test('a report that writes to GitHub obeys the config on the default branch, even with history from --history', async () => {
  const off = await fakeGitHub({ '.flaky/config.yml': 'enabled: false\n' });
  try {
    const w = workspace('history-write-off', 'level: observe\n');
    const r = await fwAsync(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--repo', 'o/r'], { GITHUB_TOKEN: 'x', GITHUB_API_URL: off.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /switched off .* report wrote nothing/);
    assert.equal(existsSync(w.out), false);
    assert.deepEqual(off.requests.filter((req) => !req.startsWith('GET ')), []);
  } finally {
    off.close();
  }
});

test('a live quarantine proposal starts from the quarantine on the default branch, not the local checkout', async () => {
  const remote = await fakeGitHub({
    '.flaky/config.yml': 'level: quarantine\n',
    '.flaky/quarantine.yml': '- test: "a.test.ts :: wobbles"\n  reason: r\n  added: 2026-01-01\n',
  });
  try {
    const w = workspace('q-live-remote', 'level: quarantine\n');
    const r = await fwAsync(['quarantine', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out, '--repo', 'o/r', '--live'], { GITHUB_TOKEN: 'x', GITHUB_API_URL: remote.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /nothing to propose: 1 quarantined/);
    assert.deepEqual(remote.requests.filter((req) => !req.startsWith('GET ')), []);
  } finally {
    remote.close();
  }
});

test('investigate --live obeys the config on the default branch, and needs a token and a repository', async () => {
  const w = workspace('inv-live', 'level: investigate\n');
  const noToken = fw(['investigate', '--test', 'a.test.ts :: wobbles', '--repo-dir', w.dir, '--out', w.out, '--live', '--repo', 'o/r']);
  assert.equal(noToken.status, 1);
  assert.match(noToken.stderr, /--live needs GITHUB_TOKEN and --repo owner\/repo/);

  const remote = await fakeGitHub({ '.flaky/config.yml': 'level: quarantine\n' });
  try {
    const r = await fwAsync(['investigate', '--test', 'a.test.ts :: wobbles', '--repo-dir', w.dir, '--out', w.out, '--live', '--repo', 'o/r'], { GITHUB_TOKEN: 'x', GITHUB_API_URL: remote.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /investigate needs level investigate or higher, but .flaky\/config.yml sets level quarantine/);
    assert.equal(existsSync(w.out), false);
  } finally {
    remote.close();
  }
});

test('investigate without --live writes a handoff as a comment and label on the issue that report opened', () => {
  const w = workspace('inv-dry', 'level: investigate\n');
  assert.equal(fw(['report', '--history', w.historyFile, '--repo-dir', w.dir, '--out', w.out]).status, 0);
  const neverFails = `printf '<testsuites><testsuite><testcase classname="{file}" name="wobbles"/></testsuite></testsuites>' > {junit}`;
  const r = fw(['investigate', '--test', 'a.test.ts :: wobbles', '--repo-dir', w.dir, '--out', w.out, '--test-command', neverFails]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /handoff: a\.test\.ts :: wobbles\n {2}could not reproduce: 0 failures in 200 runs/);
  assert.match(r.stdout, /posted the handoff on issue #\d+ \(dry run/);
  const actions = readFileSync(join(w.out, 'github', 'actions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; labels?: string[] });
  assert.deepEqual(actions.slice(-2).map((a) => [a.action, a.labels ?? null]), [['comment', null], ['addLabels', ['needs-human']]]);
});
