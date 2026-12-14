import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holm, mine, type MineRecord, type Signal } from './mine.ts';

const FILE = 'test/subject.test.ts';
const id = (name: string) => `${FILE} :: ${name}`;
const TARGET = id('target');

interface RunContext {
  order: string[];
  startMs: number;
  random: () => number;
}

interface Plan {
  runs: number;
  others: number;
  seed: number;
  fails: (run: RunContext) => boolean;
  durationMs?: (failed: boolean, random: () => number) => number;
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Every run shuffles the file, starts at a random moment, and only the target can fail.
function history(plan: Plan): MineRecord[] {
  const random = seeded(plan.seed);
  const names = ['target', ...Array.from({ length: plan.others }, (_, i) => `other ${i}`)];
  const duration = plan.durationMs ?? ((_, r) => 5 + r() * 10);
  const records: MineRecord[] = [];
  for (let runIndex = 1; runIndex <= plan.runs; runIndex++) {
    const order = [...names];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const startMs = Date.UTC(2026, 0, 1) + runIndex * 2_000 + Math.floor(random() * 1_000);
    order.forEach((name, positionInFile) => {
      const failed = name === 'target' && plan.fails({ order, startMs, random });
      records.push({
        runIndex,
        testId: id(name),
        outcome: failed ? 'failed' : 'passed',
        durationMs: name === 'target' ? duration(failed, random) : 5,
        positionInFile,
        previousTestId: positionInFile ? id(order[positionInFile - 1]) : null,
        startedAt: new Date(startMs + positionInFile).toISOString(),
      });
    });
  }
  return records;
}

const ranBefore = (run: RunContext, name: string) => run.order.indexOf(name) < run.order.indexOf('target');
const kinds = (signals: Signal[]) => signals.map((s) => s.kind);

test('a test that fails only after another test in its file ran gets a tests-run-before pattern naming that test', () => {
  const report = mine(history({ runs: 60, others: 4, seed: 1, fails: (run) => ranBefore(run, 'other 2') }), TARGET);
  assert.equal(report.verdict, 'pattern');
  const top = report.signals[0];
  assert.equal(top.kind, 'tests-run-before');
  assert.equal(top.evidence.otherTest, id('other 2'));
  assert.equal(top.evidence.relation, 'ran-earlier');
  assert.equal(top.evidence.whenFalse.failed, 0);
  assert.equal(top.evidence.whenTrue.failed, top.evidence.whenTrue.runs);
  assert.ok(top.effect > 0.9);
  assert.match(report.summary, /Pattern found \(tests-run-before, .*\): It fails more often when ".*other 2" ran earlier in the file/);
});

test('a test that fails when another test has not run before it reports the negative direction', () => {
  const report = mine(history({ runs: 60, others: 4, seed: 2, fails: (run) => !ranBefore(run, 'other 0') }), TARGET);
  const top = report.signals[0];
  assert.equal(top.kind, 'tests-run-before');
  assert.equal(top.evidence.otherTest, id('other 0'));
  assert.ok(top.effect < -0.9);
  assert.equal(top.evidence.whenTrue.failed, 0);
  assert.match(top.detail, /had not run earlier in the file/);
});

test('failures that run into a timeout get a duration signal with the separating cut', () => {
  const report = mine(
    history({
      runs: 60,
      others: 3,
      seed: 3,
      fails: (run) => run.random() < 0.25,
      durationMs: (failed, r) => (failed ? 50 + r() * 2 : 3 + r() * 17),
    }),
    TARGET,
  );
  assert.equal(report.verdict, 'pattern');
  assert.deepEqual(kinds(report.signals), ['duration-near-timeout']);
  const top = report.signals[0];
  assert.equal(top.kind, 'duration-near-timeout');
  assert.ok(top.evidence.separates);
  assert.ok(top.evidence.cutMs >= 50 && top.evidence.cutMs <= 52);
  assert.ok(top.evidence.passedMs[1] < 20);
});

test('failures that are only somewhat slower are significant but not reported, because no cut separates them', () => {
  const report = mine(
    history({
      runs: 120,
      others: 3,
      seed: 4,
      fails: (run) => run.random() < 0.3,
      durationMs: (failed, r) => (failed ? 10 + r() * 20 : 5 + r() * 20),
    }),
    TARGET,
  );
  const duration = report.strongest.find((s) => s.kind === 'duration-near-timeout');
  assert.ok(duration && duration.pValue < 0.01, 'the rank test alone would have reported it');
  assert.equal(duration.kind === 'duration-near-timeout' && duration.evidence.separates, false);
  assert.equal(report.verdict, 'no-pattern');
});

test('failures around the edge of a 50 ms clock window get a wall-clock signal for that period', () => {
  const nearEdge = (startMs: number) => startMs % 50 >= 44 || startMs % 50 < 6;
  const report = mine(history({ runs: 80, others: 3, seed: 5, fails: (run) => nearEdge(run.startMs) }), TARGET);
  assert.equal(report.verdict, 'pattern');
  const top = report.signals[0];
  assert.equal(top.kind, 'wall-clock');
  assert.equal(top.evidence.periodMs, 50);
  const phase = top.evidence.failedPhaseMs;
  assert.ok(Math.min(phase, 50 - phase) < 3, `phase ${phase} should sit at the window edge`);
});

test('failures independent of order, duration and clock give no pattern and no signal', () => {
  for (const seed of [6, 7, 8]) {
    const report = mine(history({ runs: 60, others: 4, seed, fails: (run) => run.random() < 0.25 }), TARGET);
    assert.equal(report.verdict, 'no-pattern', `seed ${seed}`);
    assert.deepEqual(report.signals, []);
    assert.match(report.summary, /No pattern found/);
  }
});

test('with forty candidate tests, the correction is what keeps a chance association from being reported', () => {
  const report = mine(history({ runs: 50, others: 40, seed: 9, fails: (run) => run.random() < 0.25 }), TARGET);
  const order = report.strongest.find((s) => s.kind === 'tests-run-before');
  assert.ok(order && order.rawPValue < 0.01, 'some candidate passes uncorrected');
  assert.ok(report.hypothesesTested > 80);
  assert.equal(report.verdict, 'no-pattern');
  assert.deepEqual(report.signals, []);
});

test('too few failures to compare gives no pattern without testing anything', () => {
  let failuresLeft = 2;
  const report = mine(history({ runs: 40, others: 2, seed: 10, fails: () => failuresLeft-- > 0 }), TARGET);
  assert.equal(report.failures, 2);
  assert.equal(report.hypothesesTested, 0);
  assert.equal(report.verdict, 'no-pattern');
});

test('holm adjusts each p-value by its rank and keeps the adjusted values monotone', () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03, 0.005]), [0.03, 0.06, 0.06, 0.02]);
});

test('when clock-dependent failures also run longer, the clock signal ranks above the duration it causes', () => {
  const report = mine(
    history({
      runs: 60,
      others: 2,
      seed: 14,
      fails: (run) => run.startMs % 50 >= 40 && run.random() < 0.8,
      durationMs: (failed, r) => (failed ? 16 + r() * 4 : 4 + r() * 10),
    }),
    TARGET,
  );
  assert.deepEqual(kinds(report.signals), ['wall-clock', 'duration-near-timeout']);
});
