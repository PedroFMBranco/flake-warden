// The pattern miner: for one flaky test, does anything in the run history separate its failed runs
// from its passed runs? Plain statistics, no AI.
//
// It needs run-order data for every test in every run: positionInFile, previousTestId and startedAt.
// Census writes them, and so does the demo CI job through scripts/run-order-reporter.ts. Plain JUnit
// XML has none of them.

import { fileOf } from './observation.ts';
import type { HistoryRecord } from './sources/census.ts';

export type MineRecord = Pick<
  HistoryRecord,
  'runIndex' | 'testId' | 'outcome' | 'durationMs' | 'positionInFile' | 'previousTestId' | 'startedAt'
>;

// Fixed on 2026-12-14 before any census history was generated or read. Changing any of these after
// looking at a history means re-running on a fresh history that nobody has looked at.
export const PREREGISTERED = {
  /** A signal is reported only when its Holm-adjusted p-value is below this. */
  alpha: 0.01,
  /** Label permutations per test. The smallest possible p is 1 / (permutations + 1). */
  permutations: 19_999,
  seed: 0x5eed,
  /** Below these counts no hypothesis can survive correction on a typical window, so none is tested. */
  minFailures: 3,
  minPasses: 3,
  /** A 1-2-5 ladder from 10 ms to 10 s, then the minute, the hour and the day. */
  periodsMs: [10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 60_000, 3_600_000, 86_400_000],
  /** Over a shorter span the phase of a long period is just the time of day, which a trend can fake. */
  minPeriodsSpanned: 2,
  /** A timeout shows as failures at or above a cut that passes stay below, not as failures merely a bit slower. */
  durationCut: { minFailedAtOrAbove: 0.8, minPassedBelow: 0.9 },
} as const;

export type Relation = 'ran-earlier' | 'ran-immediately-before';

export interface Split {
  failed: number;
  runs: number;
}

interface SignalBase {
  detail: string;
  /** Holm-adjusted over every hypothesis tested for this test. */
  pValue: number;
  rawPValue: number;
  /** Fail rate inside the split minus fail rate outside it. */
  effect: number;
}

export type Signal =
  | (SignalBase & {
      kind: 'tests-run-before';
      evidence: { otherTest: string; relation: Relation; whenTrue: Split; whenFalse: Split };
    })
  | (SignalBase & {
      kind: 'duration-near-timeout';
      evidence: {
        cutMs: number;
        atOrAbove: Split;
        below: Split;
        failedMs: [number, number];
        passedMs: [number, number];
        separates: boolean;
      };
    })
  | (SignalBase & {
      kind: 'wall-clock';
      evidence: { periodMs: number; failedPhaseMs: number; near: Split; far: Split };
    });

export type SignalKind = Signal['kind'];

export interface PatternReport {
  testId: string;
  runs: number;
  failures: number;
  hypothesesTested: number;
  verdict: 'pattern' | 'no-pattern';
  /** Signals below alpha, strongest first. */
  signals: Signal[];
  /** The strongest hypothesis of each kind, reported or not, so a reader sees the near misses. */
  strongest: Signal[];
  summary: string;
}

type Hypothesis =
  | { kind: 'tests-run-before'; otherTest: string; relation: Relation; holds: Uint8Array; holdCount: number }
  | { kind: 'duration-near-timeout'; ranks: Float64Array }
  | { kind: 'wall-clock'; periodMs: number; cos: Float64Array; sin: Float64Array };

interface RunOfTest {
  failed: boolean;
  durationMs: number;
  startMs: number;
  record: MineRecord;
}

interface Tested {
  hypothesis: Hypothesis;
  rawPValue: number;
  pValue: number;
  z: number;
}

/** The first record the miner cannot use because it lacks run order; undefined when every record has it. */
export function firstWithoutRunOrder(records: readonly MineRecord[]): MineRecord | undefined {
  return records.find((r) => typeof r.positionInFile !== 'number' || typeof r.startedAt !== 'string' || r.previousTestId === undefined);
}

export function mine(records: MineRecord[], testId: string): PatternReport {
  const runs: RunOfTest[] = records
    .filter((r) => r.testId === testId && r.outcome !== 'skipped')
    .sort((a, b) => a.runIndex - b.runIndex)
    .map((record) => ({
      failed: record.outcome === 'failed',
      durationMs: record.durationMs,
      startMs: Date.parse(record.startedAt),
      record,
    }));
  if (runs.length === 0) throw new Error(`no runs of ${testId} in the history`);

  const failures = runs.filter((r) => r.failed).length;
  const base = { testId, runs: runs.length, failures };
  if (failures < PREREGISTERED.minFailures || runs.length - failures < PREREGISTERED.minPasses) {
    return {
      ...base,
      hypothesesTested: 0,
      verdict: 'no-pattern',
      signals: [],
      strongest: [],
      summary: `${testId} failed ${failures} of ${runs.length} runs. No pattern found: at least ${PREREGISTERED.minFailures} failures and ${PREREGISTERED.minPasses} passes are needed to compare them. Work from the failure messages and stack traces.`,
    };
  }

  const tested = permutationTest(hypotheses(records, testId, runs), runs);
  const failedMask = runs.map((r) => r.failed);
  const best = new Map<SignalKind, Tested>();
  for (const t of tested.toSorted(byStrength)) if (!best.has(t.hypothesis.kind)) best.set(t.hypothesis.kind, t);
  const strongest = [...best.values()].map((t) => describe(t, runs, failedMask));
  // Order and start time are fixed before the test body runs, but duration is measured after it, and
  // failing can itself make a test slower. So a reported order or clock signal ranks above duration.
  const signals = strongest
    .filter((s) => s.pValue < PREREGISTERED.alpha && (s.kind !== 'duration-near-timeout' || s.evidence.separates))
    .sort((a, b) => Number(a.kind === 'duration-near-timeout') - Number(b.kind === 'duration-near-timeout'));
  const verdict = signals.length ? 'pattern' : 'no-pattern';
  return {
    ...base,
    hypothesesTested: tested.length,
    verdict,
    signals,
    strongest,
    summary: summarize(base, tested.length, signals, strongest),
  };
}

function hypotheses(records: MineRecord[], testId: string, runs: RunOfTest[]): Hypothesis[] {
  const n = runs.length;
  const file = fileOf(testId);
  const sameFile = records.filter((r) => r.testId !== testId && r.outcome !== 'skipped' && fileOf(r.testId) === file);
  const positionByRun = new Map<number, Map<string, number>>();
  for (const r of sameFile) {
    const positions = positionByRun.get(r.runIndex) ?? new Map<string, number>();
    positions.set(r.testId, r.positionInFile);
    positionByRun.set(r.runIndex, positions);
  }

  const result: Hypothesis[] = [];
  for (const otherTest of [...new Set(sameFile.map((r) => r.testId))].sort()) {
    const relations: [Relation, (run: RunOfTest) => boolean][] = [
      ['ran-earlier', (run) => (positionByRun.get(run.record.runIndex)?.get(otherTest) ?? Infinity) < run.record.positionInFile],
      ['ran-immediately-before', (run) => run.record.previousTestId === otherTest],
    ];
    for (const [relation, holdsIn] of relations) {
      const holds = Uint8Array.from(runs, (run) => (holdsIn(run) ? 1 : 0));
      const holdCount = holds.reduce((sum, h) => sum + h, 0);
      // A relation that holds in every run or in none can't separate anything, so it isn't a hypothesis.
      if (holdCount > 0 && holdCount < n) result.push({ kind: 'tests-run-before', otherTest, relation, holds, holdCount });
    }
  }

  result.push({ kind: 'duration-near-timeout', ranks: midRanks(runs.map((r) => r.durationMs)) });

  const starts = runs.map((r) => r.startMs);
  const span = Math.max(...starts) - Math.min(...starts);
  for (const periodMs of PREREGISTERED.periodsMs) {
    if (span < PREREGISTERED.minPeriodsSpanned * periodMs) continue;
    const angles = starts.map((s) => (2 * Math.PI * mod(s, periodMs)) / periodMs);
    const cos = Float64Array.from(angles, Math.cos);
    const sin = Float64Array.from(angles, Math.sin);
    // Centering removes any phase bias that every run shares, such as start times on whole milliseconds.
    const meanCos = cos.reduce((a, b) => a + b, 0) / n;
    const meanSin = sin.reduce((a, b) => a + b, 0) / n;
    result.push({ kind: 'wall-clock', periodMs, cos: cos.map((c) => c - meanCos), sin: sin.map((s) => s - meanSin) });
  }
  return result;
}

// Larger is more extreme for every statistic, so one permutation loop serves all of them.
function statistic(h: Hypothesis, failed: Int32Array, n: number): number {
  const k = failed.length;
  switch (h.kind) {
    case 'tests-run-before': {
      let inside = 0;
      for (let i = 0; i < k; i++) inside += h.holds[failed[i]];
      return Math.abs(inside - (k * h.holdCount) / n);
    }
    case 'duration-near-timeout': {
      let rankSum = 0;
      for (let i = 0; i < k; i++) rankSum += h.ranks[failed[i]];
      return rankSum;
    }
    case 'wall-clock': {
      let c = 0;
      let s = 0;
      for (let i = 0; i < k; i++) {
        c += h.cos[failed[i]];
        s += h.sin[failed[i]];
      }
      return Math.hypot(c, s);
    }
  }
}

function permutationTest(hs: Hypothesis[], runs: RunOfTest[]): Tested[] {
  const n = runs.length;
  const observedFailed = Int32Array.from(runs.flatMap((r, i) => (r.failed ? [i] : [])));
  const k = observedFailed.length;
  const observed = hs.map((h) => statistic(h, observedFailed, n));
  const tolerance = observed.map((o) => 1e-9 * Math.max(1, Math.abs(o)));
  const atLeast = new Array<number>(hs.length).fill(0);
  const sum = new Array<number>(hs.length).fill(0);
  const sumSquares = new Array<number>(hs.length).fill(0);

  const random = mulberry32(PREREGISTERED.seed);
  const order = Int32Array.from({ length: n }, (_, i) => i);
  for (let b = 0; b < PREREGISTERED.permutations; b++) {
    for (let i = 0; i < k; i++) {
      const j = i + Math.floor(random() * (n - i));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const failed = order.subarray(0, k);
    for (let h = 0; h < hs.length; h++) {
      const value = statistic(hs[h], failed, n);
      if (value >= observed[h] - tolerance[h]) atLeast[h]++;
      sum[h] += value;
      sumSquares[h] += value * value;
    }
  }

  const B = PREREGISTERED.permutations;
  const raw = atLeast.map((count) => (count + 1) / (B + 1));
  const adjusted = holm(raw);
  return hs.map((hypothesis, h) => {
    const mean = sum[h] / B;
    const sd = Math.sqrt(Math.max(0, sumSquares[h] / B - mean * mean));
    return { hypothesis, rawPValue: raw[h], pValue: adjusted[h], z: sd > 0 ? (observed[h] - mean) / sd : 0 };
  });
}

export function holm(pValues: number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const adjusted = new Array<number>(m);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    adjusted[i] = running;
  });
  return adjusted;
}

// Several hypotheses can sit at the permutation floor, so ties go to the more extreme standardized statistic.
function byStrength(a: Tested, b: Tested): number {
  return a.pValue - b.pValue || b.z - a.z;
}

function describe(t: Tested, runs: RunOfTest[], failed: boolean[]): Signal {
  const ps = { pValue: t.pValue, rawPValue: t.rawPValue };
  const h = t.hypothesis;
  switch (h.kind) {
    case 'tests-run-before': {
      const whenTrue = split(failed, (i) => h.holds[i] === 1);
      const whenFalse = split(failed, (i) => h.holds[i] === 0);
      const effect = rate(whenTrue) - rate(whenFalse);
      const verb = h.relation === 'ran-earlier' ? 'ran earlier in the file' : 'ran immediately before it';
      const condition = effect >= 0 ? `"${h.otherTest}" ${verb}` : `"${h.otherTest}" had not ${verb.replace(/^ran/, 'run')}`;
      const [hit, miss] = effect >= 0 ? [whenTrue, whenFalse] : [whenFalse, whenTrue];
      return {
        kind: h.kind,
        detail: `It fails more often when ${condition}: ${ratio(hit)} of those runs failed, against ${ratio(miss)} of the others`,
        ...ps,
        effect,
        evidence: { otherTest: h.otherTest, relation: h.relation, whenTrue, whenFalse },
      };
    }
    case 'duration-near-timeout': {
      const durations = runs.map((r) => r.durationMs);
      const failedMs = range(durations.filter((_, i) => failed[i]));
      const passedMs = range(durations.filter((_, i) => !failed[i]));
      const cutMs = bestCut(durations, failed);
      const atOrAbove = split(failed, (i) => durations[i] >= cutMs);
      const below = split(failed, (i) => durations[i] < cutMs);
      const failures = atOrAbove.failed + below.failed;
      const passes = runs.length - failures;
      const failedShare = atOrAbove.failed / failures;
      const passedShare = (below.runs - below.failed) / passes;
      const separates =
        failedShare >= PREREGISTERED.durationCut.minFailedAtOrAbove && passedShare >= PREREGISTERED.durationCut.minPassedBelow;
      return {
        kind: h.kind,
        detail: `Failed runs took ${ms(failedMs[0])} to ${ms(failedMs[1])}, passed runs ${ms(passedMs[0])} to ${ms(passedMs[1])}; ${atOrAbove.failed} of ${failures} failures took ${ms(cutMs)} or more, and ${below.runs - below.failed} of ${passes} passes took less`,
        ...ps,
        effect: rate(atOrAbove) - rate(below),
        evidence: { cutMs, atOrAbove, below, failedMs, passedMs, separates },
      };
    }
    case 'wall-clock': {
      const P = h.periodMs;
      const phases = runs.map((r) => mod(r.startMs, P));
      let c = 0;
      let s = 0;
      phases.forEach((phase, i) => {
        if (!failed[i]) return;
        c += Math.cos((2 * Math.PI * phase) / P);
        s += Math.sin((2 * Math.PI * phase) / P);
      });
      const failedPhaseMs = mod((Math.atan2(s, c) / (2 * Math.PI)) * P, P);
      const isNear = (i: number) => {
        const d = Math.abs(phases[i] - failedPhaseMs);
        return Math.min(d, P - d) <= P / 4;
      };
      const near = split(failed, isNear);
      const far = split(failed, (i) => !isNear(i));
      return {
        kind: h.kind,
        detail: `Failures cluster around ${ms(failedPhaseMs)} into a ${ms(P)} clock period counted from the Unix epoch: ${ratio(near)} of runs that started within ${ms(P / 4)} of that point failed, against ${ratio(far)} of the others`,
        ...ps,
        effect: rate(near) - rate(far),
        evidence: { periodMs: P, failedPhaseMs, near, far },
      };
    }
  }
}

// The cut that best separates failures at or above it from passes below it.
function bestCut(durations: number[], failed: boolean[]): number {
  const failures = failed.filter(Boolean).length;
  const passes = failed.length - failures;
  let best = { cut: Infinity, score: -Infinity };
  for (const cut of new Set(durations.filter((_, i) => failed[i]))) {
    let failedAbove = 0;
    let passedBelow = 0;
    durations.forEach((d, i) => {
      if (failed[i] && d >= cut) failedAbove++;
      if (!failed[i] && d < cut) passedBelow++;
    });
    const score = failedAbove / failures + passedBelow / passes;
    if (score > best.score || (score === best.score && cut < best.cut)) best = { cut, score };
  }
  return best.cut;
}

function summarize(base: { testId: string; runs: number; failures: number }, tested: number, signals: Signal[], strongest: Signal[]): string {
  const head = `${base.testId} failed ${base.failures} of ${base.runs} runs.`;
  if (signals.length) {
    const [top, ...rest] = signals;
    const also = rest.map((s) => ` Also (${s.kind}, corrected p = ${p(s.pValue)}): ${s.detail}.`).join('');
    return `${head} Pattern found (${top.kind}, corrected p = ${p(top.pValue)}, ${tested} hypotheses tested): ${top.detail}.${also} Reproduce the failure under that condition first, then without it.`;
  }
  const closest = strongest.toSorted((a, b) => a.pValue - b.pValue)[0];
  const near = closest ? ` The closest call (${closest.kind}, corrected p = ${p(closest.pValue)}): ${closest.detail}.` : '';
  return `${head} No pattern found: none of ${tested} hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < ${PREREGISTERED.alpha}.${near} Work from the failure messages and stack traces.`;
}

function split(failed: boolean[], inside: (i: number) => boolean): Split {
  let runs = 0;
  let failures = 0;
  failed.forEach((f, i) => {
    if (!inside(i)) return;
    runs++;
    if (f) failures++;
  });
  return { failed: failures, runs };
}

function midRanks(values: number[]): Float64Array {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Float64Array(values.length);
  for (let start = 0; start < order.length; ) {
    let end = start;
    while (end + 1 < order.length && order[end + 1][0] === order[start][0]) end++;
    for (let i = start; i <= end; i++) ranks[order[i][1]] = (start + end) / 2 + 1;
    start = end + 1;
  }
  return ranks;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mod = (x: number, m: number) => ((x % m) + m) % m;
const rate = (s: Split) => (s.runs ? s.failed / s.runs : 0);
const ratio = (s: Split) => `${s.failed}/${s.runs}`;
const range = (xs: number[]): [number, number] => [Math.min(...xs), Math.max(...xs)];
const ms = (x: number) => `${Number(x.toFixed(1))} ms`;
const p = (x: number) => (x < 0.001 ? x.toExponential(1) : x.toFixed(3));
