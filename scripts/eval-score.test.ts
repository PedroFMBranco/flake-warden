import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReproResult } from '../src/investigate/repro.ts';
import { confirmedFrom, isAcceptable, sourceLine, totalCost } from './eval-score.ts';

const ID = 'demo/test/a.test.ts :: x';
const result = (over: Partial<ReproResult>): ReproResult => ({
  runs: 200,
  failures: new Map(),
  ran: new Map([[ID, 200]]),
  skipped: new Map(),
  samples: new Map(),
  crashed: 0,
  unhandled: 0,
  ...over,
});

test('the confirm step counts crashed runs and runs without the test as failures', () => {
  assert.deepEqual(confirmedFrom(result({}), ID), { runs: 200, failures: 0 });
  assert.deepEqual(confirmedFrom(result({ runs: 197, crashed: 3, ran: new Map([[ID, 197]]) }), ID), { runs: 200, failures: 3 });
  assert.deepEqual(confirmedFrom(result({ ran: new Map([[ID, 199]]), failures: new Map([[ID, 1]]) }), ID), { runs: 200, failures: 2 });
});

test('a fix is acceptable only in the place the answer key names', () => {
  const race = { acceptableOutcomes: ['fix-product', 'handoff'], fixIn: 'product' as const };
  const clean = { runs: 200, failures: 0 };
  assert.equal(isAcceptable(race, { outcome: 'fix-product', where: 'product' }, clean), true);
  assert.equal(isAcceptable(race, { outcome: 'fix-product', where: 'both' }, clean), false, 'a patch that also changes the test hides the race');
  assert.equal(isAcceptable(race, { outcome: 'handoff', where: null }, null), true);
  assert.equal(isAcceptable(race, { outcome: 'fix-product', where: 'product' }, { runs: 200, failures: 1 }), false);
  assert.equal(isAcceptable({ acceptableOutcomes: ['fix-test'], fixIn: 'test' }, { outcome: 'fix-product', where: 'product' }, clean), false);
});

test('the results header says when the tree had uncommitted changes', () => {
  assert.equal(sourceLine('60d13b9', ''), 'Commit 60d13b9');
  assert.equal(sourceLine('60d13b9', ' M src/detect.ts\n'), 'Uncommitted changes on top of 60d13b9');
});

test('a total with an unknown cost says at least', () => {
  assert.equal(totalCost([0.25, 0.5]), '$0.75');
  assert.equal(totalCost([0.25, null]), 'at least $0.25');
});
