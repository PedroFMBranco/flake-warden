import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attribute, showsFlip } from './artifacts.ts';
import { analyseRun } from './jobs.ts';
import type { ApiArtifact, ApiJob, ApiRun } from './types.ts';

const RUN: ApiRun = {
  id: 5,
  name: 'CI',
  path: '.github/workflows/ci.yml',
  run_attempt: 2,
  conclusion: 'success',
  event: 'push',
  head_sha: 'abc',
  head_branch: 'main',
  html_url: 'https://github.com/o/r/actions/runs/5',
  created_at: '2026-01-02T10:00:00Z',
};

let id = 1;
function job(name: string, attempt: number, conclusion: string, start: string, end: string): ApiJob {
  return { id: id++, name, run_attempt: attempt, conclusion, started_at: `2026-01-02T${start}:00Z`, completed_at: `2026-01-02T${end}:00Z`, html_url: null };
}

// A matrix as containerd names it: three jobs run at once, only the plain v2 one fails and passes on the re-run.
const V2 = 'Linux Integration (io.containerd.runc.v2, runc, ubuntu-24.04, systemd)';
const RS = 'Linux Integration (io.containerd.runc.v2-rs, runc, ubuntu-24.04, systemd)';
const WIN = 'Windows Integration (windows-2022, cgroupfs)';
const analysis = analyseRun(RUN, [
  [job(V2, 1, 'failure', '10:00', '10:30'), job(RS, 1, 'success', '10:00', '10:31'), job(WIN, 1, 'success', '10:00', '10:40')],
  [job(V2, 2, 'success', '10:50', '11:20'), job(RS, 2, 'success', '10:00', '10:31'), job(WIN, 2, 'success', '10:00', '10:40')],
]);

function artifact(name: string, at: string): ApiArtifact {
  return { id: id++, name, size_in_bytes: 100, expired: false, created_at: `2026-01-02T${at}:00Z` };
}

test('the matrix words in an artifact name pick its job, even while other jobs run at the same time', () => {
  const cases: [string, string, number | null, string | null][] = [
    ['TestResults io.containerd.runc.v2 runc ubuntu-24.04 systemd', '10:29', 1, V2],
    ['TestResults io.containerd.runc.v2-rs runc ubuntu-24.04 systemd', '10:30', 1, RS],
    ['TestResults windows-2022 cgroupfs', '10:29', 1, WIN],
    ['TestResults io.containerd.runc.v2 runc ubuntu-24.04 systemd', '11:19', 2, V2],
    // A generic name says nothing about the job, and three jobs were running.
    ['test-results', '10:29', 1, null],
    ['junit', '11:19', 2, V2],
  ];
  for (const [name, at, attempt, expectedJob] of cases) {
    const a = attribute(artifact(name, at), analysis);
    assert.deepEqual([a.attempt, a.job], [attempt, expectedJob], `${name} at ${at}`);
  }
});

test('only artifacts from the flipped job, or an unknown job, in the failed or passing attempt are worth downloading', () => {
  const worth = (name: string, at: string) => showsFlip(attribute(artifact(name, at), analysis), analysis);
  assert.equal(worth('TestResults io.containerd.runc.v2 runc ubuntu-24.04 systemd', '10:29'), true);
  assert.equal(worth('TestResults io.containerd.runc.v2 runc ubuntu-24.04 systemd', '11:19'), true);
  assert.equal(worth('TestResults io.containerd.runc.v2-rs runc ubuntu-24.04 systemd', '10:30'), false, 'a job that did not flip');
  assert.equal(worth('TestResults windows-2022 cgroupfs', '10:29'), false, 'a job that did not flip');
  assert.equal(worth('test-results', '10:29'), true, 'job unknown, attempt known');
  assert.equal(worth('test-results', '10:45'), false, 'uploaded between the attempts: attempt unknown');
});
