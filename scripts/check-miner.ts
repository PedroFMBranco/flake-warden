import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detect } from '../src/detect.ts';
import { mine, PREREGISTERED, type PatternReport } from '../src/mine.ts';
import { readHistory, runsFromHistory, testIdOf } from '../src/sources/census.ts';

interface Manifest {
  planted: { file: string; name: string; cause: string; expectedPath: 'pattern' | 'trace'; signal?: string }[];
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    history: { type: 'string', default: join(root, 'out', 'history.jsonl') },
    'null-draws': { type: 'string', default: '20' },
  },
});
const nullDraws = Number(values['null-draws']);

const manifest = JSON.parse(readFileSync(join(root, 'eval', 'manifest.json'), 'utf8')) as Manifest;
const records = readHistory(readFileSync(values.history, 'utf8'));
const detection = detect(runsFromHistory(records));
const problems: string[] = [];

const found = (r: PatternReport) => (r.verdict === 'pattern' ? r.signals[0].kind : 'no-pattern');
const topP = (r: PatternReport) => (r.signals[0] ?? r.strongest.toSorted((a, b) => a.pValue - b.pValue)[0])?.pValue;
const pText = (p: number | undefined) => (p === undefined ? '-' : p < 0.001 ? p.toExponential(1) : p.toFixed(3));

console.log(`${values.history}: ${detection.runs} runs; signal reported at Holm-adjusted p < ${PREREGISTERED.alpha}\n`);
console.log(`${'cause'.padEnd(18)} ${'fails'.padStart(6)}  ${'expected'.padEnd(22)} ${'found'.padEnd(22)} ${'p'.padStart(7)}  result`);
const plantedRates: number[] = [];
const extraSignals: string[] = [];
for (const t of manifest.planted) {
  const id = testIdOf(t.file, t.name);
  const report = mine(records, id);
  plantedRates.push(report.failures / report.runs);
  const expected = t.expectedPath === 'pattern' ? t.signal! : 'no-pattern';
  const ok = found(report) === expected;
  if (!ok) problems.push(`${t.cause}: expected ${expected}, found ${found(report)}`);
  for (const s of report.signals) if (s.kind !== expected) extraSignals.push(`${t.cause} got ${s.kind}`);
  console.log(
    `${t.cause.padEnd(18)} ${`${report.failures}/${report.runs}`.padStart(6)}  ${expected.padEnd(22)} ${found(report).padEnd(22)} ${pText(topP(report)).padStart(7)}  ${ok ? 'ok' : 'MISS'}`,
  );
  for (const s of report.strongest) {
    const mark = report.signals.includes(s) ? 'reported' : '        ';
    console.log(`    ${mark} ${s.kind.padEnd(22)} p=${pText(s.pValue).padEnd(8)} raw=${pText(s.rawPValue).padEnd(8)} ${s.detail}`);
  }
}

console.log(`\nreported signals on planted tests other than the expected one: ${extraSignals.length ? extraSignals.join(', ') : 'none'}`);

const planted = new Set(manifest.planted.map((t) => testIdOf(t.file, t.name)));
const stable = detection.stable.filter((id) => !planted.has(id));
const stableFalse = stable.filter((id) => mine(records, id).verdict === 'pattern');
console.log(`stable tests mined as if flagged: ${stableFalse.length} of ${stable.length} got a signal (they never failed, so nothing can be compared)`);
if (stableFalse.length) problems.push(`stable tests with a signal: ${stableFalse.join(', ')}`);

// The null check: real order, durations and start times of each stable test, with failure labels
// drawn at random at the planted tests' fail rates. Any signal here is a false positive by construction.
let state = 0x0b5e55ed;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const falseByKind = new Map<string, number>();
let nullReports = 0;
let nullFalse = 0;
for (const id of stable) {
  const runIndexes = [...new Set(records.filter((r) => r.testId === id).map((r) => r.runIndex))];
  for (let draw = 0; draw < nullDraws; draw++) {
    const failCount = Math.round(plantedRates[draw % plantedRates.length] * runIndexes.length);
    const shuffled = [...runIndexes];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const failing = new Set(shuffled.slice(0, failCount));
    const relabeled = records.map((r) =>
      r.testId === id ? { ...r, outcome: failing.has(r.runIndex) ? ('failed' as const) : ('passed' as const) } : r,
    );
    const report = mine(relabeled, id);
    nullReports++;
    if (report.verdict === 'pattern') {
      nullFalse++;
      for (const s of report.signals) falseByKind.set(s.kind, (falseByKind.get(s.kind) ?? 0) + 1);
    }
  }
}
const nullRate = nullReports ? nullFalse / nullReports : 0;
const byKind = [...falseByKind].map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
console.log(`random failure labels on stable tests: ${nullFalse} of ${nullReports} reports had a signal (${(nullRate * 100).toFixed(1)}%; by kind: ${byKind})`);
if (nullRate > 2 * PREREGISTERED.alpha) problems.push(`false-signal rate on random labels is ${(nullRate * 100).toFixed(1)}%, above ${2 * PREREGISTERED.alpha * 100}%`);

if (problems.length) {
  console.error(`\nminer check failed:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
