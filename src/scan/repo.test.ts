import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRepo } from './repo.ts';

test('accepts owner/repo and github.com URLs of the repository', () => {
  for (const input of [
    'nodejs/node',
    ' nodejs/node ',
    'https://github.com/nodejs/node',
    'https://github.com/nodejs/node/',
    'https://github.com/nodejs/node.git',
    'https://www.github.com/nodejs/node/actions/runs/123',
    'github.com/nodejs/node',
    'http://github.com/nodejs/node',
  ]) {
    assert.deepEqual(parseRepo(input), { owner: 'nodejs', name: 'node', full: 'nodejs/node' }, input);
  }
  assert.equal(parseRepo('pytest-dev/pytest.py').full, 'pytest-dev/pytest.py');
});

test('rejects anything that is not a github.com owner/repo', () => {
  for (const input of [
    '',
    'nodejs',
    'nodejs/node/extra',
    'https://gitlab.com/nodejs/node',
    'https://github.com.evil.test/nodejs/node',
    'https://user:pw@github.com/nodejs/node',
    'https://github.com:8443/nodejs/node',
    'https://github.com/nodejs',
    'ftp://github.com/nodejs/node',
    'github.com/nodejs',
    '../etc/passwd',
    'nodejs/..',
    'nodejs/.',
    '-x/node',
    'node js/node',
    'nodejs/no de',
    'nodejs/node?x=1',
  ]) {
    assert.throws(() => parseRepo(input), /not a (github\.com repository|GitHub repository|GitHub owner\/repo)/, input);
  }
});
