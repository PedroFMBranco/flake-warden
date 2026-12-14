import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestHistory } from './history.ts';
import { gate, parseQuarantine, proposeQuarantine, serialiseQuarantine, type QuarantineEntry } from './quarantine.ts';
import { broken, detection, flaky, stableIds } from './test-support/detection.ts';

const today = '2026-01-11';
const runsOf = (ids: string[], runs: number): Map<string, TestHistory> => new Map(ids.map((id) => [id, { runs }]));

const canonical = `# Managed by flake-warden. Change it only through a pull request that a human merges.
- test: "demo/test/a.test.ts :: cart > adds: one item"
  reason: failed 6 of 30 runs (20%) on 1 commit(s) where it also passed, 2 re-run flip(s), 0.5 h lost to re-runs
  issue: 12
  added: 2026-01-05
- test: "demo/test/b.test.ts :: plain name"
  reason: "quoted # because of the hash"
  added: 2026-01-06
`;

test('a quarantine file survives parse and serialise byte for byte', () => {
  const entries = parseQuarantine(canonical);
  assert.equal(entries[0].issue, 12);
  assert.equal(entries[0].added, '2026-01-05');
  assert.equal(serialiseQuarantine(entries), canonical);
  assert.equal(serialiseQuarantine(parseQuarantine(serialiseQuarantine(entries))), canonical);
});

test('serialising sorts by test id, so the order entries were added in does not show in the diff', () => {
  const b: QuarantineEntry = { test: 'b', reason: 'r', added: today };
  const a: QuarantineEntry = { test: 'a', reason: 'r', added: today };
  const B: QuarantineEntry = { test: 'B', reason: 'r', added: today };
  assert.equal(serialiseQuarantine([b, a, B]), serialiseQuarantine([a, B, b]));
  assert.deepEqual(parseQuarantine(serialiseQuarantine([b, a, B])).map((e) => e.test), ['B', 'a', 'b']);
  assert.equal(serialiseQuarantine([]), '# Managed by flake-warden. Change it only through a pull request that a human merges.\n[]\n');
});

test('a malformed quarantine file is rejected', () => {
  assert.throws(() => parseQuarantine('test: a\n'), /expected a list/);
  assert.throws(() => parseQuarantine('- test: a\n  reason: r\n  added: 2026-1-5\n'), /YYYY-MM-DD/);
  assert.throws(() => parseQuarantine('- test: a\n  reason: r\n  added: 2026-01-05\n  until: never\n'), /unknown key/);
  assert.throws(() => parseQuarantine('- {test: a, reason: r, added: 2026-01-05}\n- {test: a, reason: r, added: 2026-01-06}\n'), /listed twice/);
  assert.deepEqual(parseQuarantine(''), []);
});

test('the gate blocks on failures outside the quarantine and only reports the rest', () => {
  const quarantine: QuarantineEntry[] = [{ test: 'q1', reason: 'r', added: today }, { test: 'q2', reason: 'r', added: today }];
  assert.deepEqual(gate(['new', 'q1', 'q1'], quarantine), { blocking: ['new'], ignored: ['q1'] });
  assert.deepEqual(gate(['q2'], quarantine), { blocking: [], ignored: ['q2'] });
  assert.deepEqual(gate([], quarantine), { blocking: [], ignored: [] });
});

test('the quarantine never holds more than 5% of all tests', () => {
  const flakies = ['f1', 'f2', 'f3'].map((id, i) => flaky(id, { failures: 10 - i }));
  // 3 flaky + 1 broken + 37 stable = 41 tests: 5% is 2.05, and the cap never rounds up.
  const d = detection({ flaky: flakies, broken: [broken('b1')], stable: stableIds(37) });
  const fresh = proposeQuarantine(d, [], { today, history: new Map() });
  assert.deepEqual(fresh.additions.map((a) => a.entry.test), ['f1', 'f2']);
  assert.deepEqual(fresh.heldBack.map((f) => f.testId), ['f3']);
  assert.equal(fresh.capacity, 2);
  assert.match(fresh.body, /at most 5% of the 41 tests in the window, which is 2\. After this change it holds 2\./);

  const full = proposeQuarantine(d, [{ test: 'f1', reason: 'r', added: today }, { test: 'old', reason: 'r', added: today }], { today, history: new Map() });
  assert.deepEqual(full.additions, [], 'an existing entry counts toward the cap');
});

test('one proposal adds at most maxPerProposal tests, most expensive first', () => {
  const flakies = ['cheap', 'dear', 'mid', 'pricey', 'free'].map((id) => flaky(id));
  const cost: Record<string, number> = { cheap: 1_000, dear: 9_000, mid: 5_000, pricey: 7_000, free: 0 };
  const d = detection({ rerunAttempts: 4, flaky: flakies.map((f) => ({ ...f, rerunCostMs: cost[f.testId] })), stable: stableIds(195) });
  const p = proposeQuarantine(d, [], { today, history: new Map() });
  assert.equal(p.capacity, 10);
  assert.deepEqual(p.additions.map((a) => a.entry.test), ['dear', 'pricey', 'mid']);
  assert.deepEqual(p.heldBack.map((f) => f.testId), ['cheap', 'free']);
});

test('a broken test is never proposed, and too few failures do not qualify', () => {
  const d = detection({
    flaky: [flaky('two-failures', { failures: 2 }), flaky('also-broken')],
    broken: [broken('also-broken'), broken('b')],
    stable: stableIds(200),
  });
  const p = proposeQuarantine(d, [], { today, history: new Map() });
  assert.deepEqual(p.additions, []);
  assert.deepEqual(p.heldBack, []);
});

test('new entries carry the evidence, the issue number and today', () => {
  const d = detection({ rerunAttempts: 2, flaky: [flaky('f', { failures: 4, runs: 10, failRate: 0.4, rerunFlips: 2, rerunCostMs: 1_800_000 })], stable: stableIds(39) });
  const p = proposeQuarantine(d, [], { today, history: new Map(), issues: new Map([['f', 7]]) });
  assert.deepEqual(p.additions[0].entry, {
    test: 'f',
    reason: 'failed 4 of 10 runs (40%) on 1 commit(s) where it also passed, 2 re-run flip(s), 0.5 h lost to re-runs',
    issue: 7,
    added: today,
  });
  assert.equal(parseQuarantine(p.content).length, 1);
  assert.match(p.title, /quarantine 1 flaky test/);
});

test('a quarantined test is released once it passes enough runs, and a broken one is pulled out', () => {
  const current: QuarantineEntry[] = [
    { test: 'calm', reason: 'r', added: '2026-01-01' },
    { test: 'too-soon', reason: 'r', added: '2026-01-01' },
    { test: 'still-flaky', reason: 'r', added: '2026-01-01' },
    { test: 'now-broken', reason: 'r', added: '2026-01-01' },
  ];
  const d = detection({ flaky: [flaky('still-flaky')], broken: [broken('now-broken')], stable: ['calm', 'too-soon', ...stableIds(96)] });
  const history = new Map([...runsOf(['calm'], 20), ...runsOf(['too-soon'], 19)]);
  const p = proposeQuarantine(d, current, { today, history });
  assert.deepEqual(p.removals.map((r) => r.entry.test), ['calm', 'now-broken']);
  assert.match(p.removals[0].why, /passed all 20 runs/);
  assert.deepEqual(parseQuarantine(p.content).map((e) => e.test), ['still-flaky', 'too-soon']);
  assert.match(p.body, /## Removed\n- `calm`: it passed all 20 runs in the window\. It was added on 2026-01-01\./);
});
