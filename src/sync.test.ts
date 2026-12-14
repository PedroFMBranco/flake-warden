import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueDrafts, testKey } from './report.ts';
import { syncIssues } from './sync.ts';
import { broken, detection, flaky } from './test-support/detection.ts';
import { fakeWriter } from './test-support/writer.ts';

const context = (d = detection({ flaky: [flaky('a'), flaky('b')], broken: [broken('c')] })) => ({ detection: d, history: new Map() });

test('a second sync of the same detection creates and updates nothing', async () => {
  const writer = fakeWriter();
  const first = await syncIssues(issueDrafts(context()), writer);
  assert.equal(first.created.length, 3);
  const writesAfterFirst = writer.writes.length;

  const second = await syncIssues(issueDrafts(context()), writer);
  assert.deepEqual([second.created.length, second.updated.length, second.unchanged.length], [0, 0, 3]);
  assert.equal(writer.writes.length, writesAfterFirst, 'no write on the second run');
  assert.equal(writer.issues.length, 3);
});

test('the marker finds the issue to update, among unrelated issues and later copies', async () => {
  const keyA = testKey('a');
  const writer = fakeWriter([
    { number: 3, title: 'someone else', body: 'mentions a but has no marker', labels: ['flaky-test'], url: '' },
    { number: 5, title: 'Flaky test: a', body: `<!-- flake-warden:test=${keyA} -->\nold numbers`, labels: ['flaky-test'], url: '' },
    { number: 8, title: 'a later copy', body: `<!-- flake-warden:test=${keyA} -->\nold numbers`, labels: ['bug'], url: '' },
  ]);
  const result = await syncIssues(issueDrafts(context(detection({ flaky: [flaky('a')] }))), writer);
  assert.deepEqual(writer.writes, ['update #5']);
  assert.deepEqual(result.updated.map((i) => i.number), [5]);
  assert.match(writer.issues.find((i) => i.number === 5)!.body, /Fail rate/);
  assert.equal(writer.issues.find((i) => i.number === 3)!.body, 'mentions a but has no marker');
});

test('a flaky test that turns broken gets the broken title and label on its issue, and keeps a human label', async () => {
  const writer = fakeWriter();
  await syncIssues(issueDrafts(context(detection({ flaky: [flaky('a')] }))), writer);
  writer.issues[0].labels.push('needs-human');
  await syncIssues(issueDrafts(context(detection({ broken: [broken('a')] }))), writer);
  assert.deepEqual(writer.writes, ['create #1', 'update #1']);
  assert.match(writer.issues[0].title, /^Broken test: a/);
  assert.deepEqual(writer.issues[0].labels, ['needs-human', 'broken-test']);
  await syncIssues(issueDrafts(context(detection({ flaky: [flaky('a')] }))), writer);
  assert.match(writer.issues[0].title, /^Flaky test: a/);
  assert.deepEqual(writer.issues[0].labels, ['needs-human', 'flaky-test']);
});

test('a test that is no longer flaky keeps its issue open', async () => {
  const writer = fakeWriter();
  await syncIssues(issueDrafts(context(detection({ flaky: [flaky('a')] }))), writer);
  await syncIssues(issueDrafts(context(detection({ stable: ['a'] }))), writer);
  assert.deepEqual(writer.writes, ['create #1']);
});

test('issues whose labels GitHub dropped are found again by their marker, so no duplicates open', async () => {
  const writer = fakeWriter();
  const create = writer.createIssue;
  writer.createIssue = async (issue) => create({ ...issue, labels: [] });
  assert.equal((await syncIssues(issueDrafts(context()), writer)).created.length, 3);
  const second = await syncIssues(issueDrafts(context()), writer);
  assert.deepEqual([second.created.length, second.unchanged.length], [0, 3]);
  assert.equal(writer.issues.length, 3);
});
