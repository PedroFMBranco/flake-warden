import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subjectProblem } from './commit-subject.ts';

test('accepts type, optional scope, optional bang and a summary', () => {
  for (const subject of [
    'feat(scan): add the scan command',
    'fix: retry a dropped connection',
    'refactor(html)!: share escaping',
    'ci(site): publish the docs',
  ]) {
    assert.equal(subjectProblem(subject), undefined, subject);
  }
});

test('accepts the merge and revert subjects GitHub writes', () => {
  assert.equal(subjectProblem('Merge pull request #12 from someone/branch'), undefined);
  assert.equal(subjectProblem('Revert "feat(scan): add the scan command"'), undefined);
});

test('rejects plain sentences, unknown types, bad scopes and a missing space', () => {
  for (const subject of [
    'Add the scan command',
    'feature(scan): add the scan command',
    'feat(Scan): add the scan command',
    'feat(scan):add the scan command',
    'feat(scan): ',
    'Merge remote-tracking branch origin/main',
  ]) {
    assert.match(subjectProblem(subject) ?? '', /type\(scope\)/, subject);
  }
});

test('rejects a subject over 72 characters and accepts one at 72', () => {
  const at = `fix: ${'a'.repeat(67)}`;
  assert.equal(at.length, 72);
  assert.equal(subjectProblem(at), undefined);
  assert.equal(subjectProblem(`${at}a`), '73 characters, over 72');
});
