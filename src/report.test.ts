import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brokenIssueFor, checkNote, issueFor, parseMarker, testKey, weeklySummary } from './report.ts';
import { broken, detection, flaky } from './test-support/detection.ts';

const id = 'demo/test/orders.test.ts :: orders > finds an order by id';

test('an issue starts with a marker that maps back to its test', () => {
  const draft = issueFor(flaky(id), { detection: detection({ flaky: [flaky(id)] }), history: new Map() });
  assert.equal(draft.key, testKey(id));
  assert.match(draft.key, /^[0-9a-f]{12}$/);
  assert.ok(draft.body.startsWith(`<!-- flake-warden:test=${draft.key} kind=flaky -->\n`));
  assert.deepEqual(parseMarker(draft.body), { key: draft.key, kind: 'flaky' });
  const brokenDraft = brokenIssueFor(broken(id), { detection: detection({ broken: [broken(id)] }), history: new Map() });
  assert.deepEqual(parseMarker(brokenDraft.body), { key: draft.key, kind: 'broken' });
  assert.deepEqual(parseMarker(`<!-- flake-warden:test=${draft.key} -->\nwritten by an older version`), { key: draft.key, kind: 'flaky' });
  assert.deepEqual(draft.labels, ['flaky-test']);
  assert.equal(draft.title, 'Flaky test: orders > finds an order by id');
  assert.notEqual(testKey(`${id}!`), draft.key);
});

test('an issue holds the evidence, and says when there is no re-run data instead of 0.0 h', () => {
  const f = flaky(id, { failures: 6, runs: 30, failRate: 0.2, mixedCommits: 2 });
  const history = new Map([[id, { runs: 31, firstFailedAt: '2026-01-02T08:00:00.000Z', lastFailedAt: '2026-01-10T10:00:00.000Z' }]]);
  const body = issueFor(f, { detection: detection({ flaky: [f] }), history }).body;
  assert.match(body, /\| Fail rate \| 20%: 6 of 30 runs failed \|/);
  assert.match(body, /\| Commits \| 2 commit\(s\)/);
  assert.match(body, /\| Re-run flips \| no re-run data \|/);
  assert.match(body, /\| Hours lost to re-runs \| no re-run data \|/);
  assert.doesNotMatch(body, /0\.0 h/);
  assert.match(body, /\| First failure \| 2026-01-02T08:00:00\.000Z \|/);
  assert.match(body, /```text\nexpected 1 to be 2\n❯ demo\/test\/a\.test\.ts:3:5\n```/);
  assert.match(body, /```text\nfile: demo\/test\/orders\.test\.ts\ntest: orders > finds an order by id\n```/);

  const withReruns = issueFor(flaky(id, { rerunFlips: 3, rerunCostMs: 5_400_000 }), { detection: detection({ rerunAttempts: 4 }), history: new Map() }).body;
  assert.match(withReruns, /\| Re-run flips \| 3 \|/);
  assert.match(withReruns, /\| Hours lost to re-runs \| 1\.5 h \|/);
});

test('failure text cannot close the fence it sits in', () => {
  const f = flaky(id, { lastFailure: { message: 'saw ```js\nalert(1)\n```', stack: [] } });
  const body = issueFor(f, { detection: detection(), history: new Map() }).body;
  assert.match(body, /````text\nsaw ```js\nalert\(1\)\n```\n````/);
});

test('a broken test gets its own issue, labelled broken-test', () => {
  const draft = brokenIssueFor(broken(id), { detection: detection(), history: new Map() });
  assert.deepEqual(draft.labels, ['broken-test']);
  assert.equal(draft.key, testKey(id));
  assert.match(draft.title, /^Broken test: /);
  assert.match(draft.body, /real failure, not a flaky test/);
});

test('the summary lists the costliest flaky tests and what changed since the previous detection', () => {
  const before = detection({ flaky: [flaky('a'), flaky('gone')] });
  const now = detection({
    rerunAttempts: 3,
    flaky: [flaky('a', { rerunCostMs: 1_800_000 }), flaky('b', { rerunCostMs: 3_600_000 })],
    broken: [broken('c')],
    stable: ['gone'],
  });
  const md = weeklySummary(now, before);
  assert.match(md, /2 flaky, 1 broken, 0 watching, 1 stable\./);
  assert.match(md, /Hours lost to re-runs: 1\.5 h over 3 re-run attempt\(s\)\./);
  assert.ok(md.indexOf('| `b` |') < md.indexOf('| `a` |'), 'most expensive first');
  assert.match(md, /## Newly flaky\n\n- `b`\n/);
  assert.match(md, /## No longer flaky\n\n- `gone`: now stable\./);
  assert.match(weeklySummary(detection({ flaky: [flaky('a')] })), /no re-run data in this window/);
  assert.doesNotMatch(weeklySummary(now), /Newly flaky/);
});

test('the check note lists new failures first and marks every known one', () => {
  const d = detection({ flaky: [flaky('known')], broken: [broken('dead')] });
  const note = checkNote(['quiet', 'known', 'dead', 'zz-new', 'a-new'], d, [{ test: 'quiet', reason: 'r', issue: 4, added: '2026-01-01' }], new Map([['known', '#9']]));
  const lines = note.split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(lines, [
    '- `a-new`: new failure: look at this one',
    '- `zz-new`: new failure: look at this one',
    '- `dead`: broken: it fails every run on its newest commit',
    '- `known`: known flaky (#9)',
    '- `quiet`: quarantined (#4): reported, does not block',
  ]);
  assert.match(note, /5 failed test\(s\), 4 blocking/);
  assert.match(checkNote([], d, []), /No test failed/);
  assert.match(checkNote(['dead'], d, [{ test: 'dead', reason: 'r', added: '2026-01-01' }]), /does not block\. It is broken now, so take it out of the quarantine/);
});
