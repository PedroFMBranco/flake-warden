import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { testIdOf, type HistoryRecord } from '../src/sources/census.ts';
import { parseJUnit } from '../src/junit.ts';
import type { StartedTest } from './run-order-reporter.ts';

interface PlantedTest {
  file: string;
  name: string;
  cause: string;
}

interface Manifest {
  planted: PlantedTest[];
  broken: { file: string; name: string }[];
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const reportsDir = join(root, 'reports');
const historyFile = join(root, 'out', 'history.jsonl');
const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const UNHANDLED_SUITE = 'vitest unhandled errors';
const TARGET_BAND = { min: 0.1, max: 0.4 };

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '50' },
    seed: { type: 'string', default: '1' },
    'include-broken': { type: 'boolean', default: false },
  },
});
const runs = Number(values.runs);
const firstSeed = Number(values.seed);

const manifest = JSON.parse(readFileSync(join(root, 'eval', 'manifest.json'), 'utf8')) as Manifest;
const includeBroken = values['include-broken'];
const causeById = new Map(manifest.planted.map((t) => [testIdOf(t.file, t.name), t.cause]));
const brokenIds = new Set(includeBroken ? manifest.broken.map((t) => testIdOf(t.file, t.name)) : []);

rmSync(reportsDir, { recursive: true, force: true });
mkdirSync(reportsDir, { recursive: true });
mkdirSync(dirname(historyFile), { recursive: true });
writeFileSync(historyFile, '');

const failCounts = new Map<string, number>();
const seenCounts = new Map<string, number>();
const problems: string[] = [];

function runOnce(runIndex: number, seed: number): HistoryRecord[] {
  const junitFile = join(reportsDir, `run-${runIndex}.junit.xml`);
  const orderFile = join(reportsDir, `run-${runIndex}.order.json`);
  const env: NodeJS.ProcessEnv = { ...process.env, DEMO_SEED: String(seed), RUN_ORDER_FILE: orderFile };
  if (includeBroken) env.DEMO_INCLUDE_PENDING = '1';
  else delete env.DEMO_INCLUDE_PENDING;
  const result = spawnSync(
    process.execPath,
    [
      vitestBin,
      'run',
      '--sequence.shuffle',
      `--sequence.seed=${seed}`,
      '--reporter=junit',
      '--reporter=./scripts/run-order-reporter.ts',
      `--outputFile.junit=${junitFile}`,
    ],
    { cwd: root, env, encoding: 'utf8' },
  );
  if (!existsSync(junitFile) || !existsSync(orderFile)) {
    throw new Error(`run ${runIndex} (seed ${seed}) wrote no report:\n${result.stderr}`);
  }

  const cases = parseJUnit(readFileSync(junitFile, 'utf8'));
  const unhandled = cases.filter((c) => c.file === UNHANDLED_SUITE);
  for (const c of unhandled) problems.push(`run ${runIndex} (seed ${seed}): ${c.name}`);
  const tests = cases.filter((c) => c.file !== UNHANDLED_SUITE);
  if (result.status !== 0 && !tests.some((c) => c.outcome === 'failed') && unhandled.length === 0) {
    problems.push(`run ${runIndex} (seed ${seed}): vitest exited ${result.status} with no failed test`);
  }

  const order = JSON.parse(readFileSync(orderFile, 'utf8')) as StartedTest[];
  const placeById = new Map<string, { positionInFile: number; previousTestId: string | null; startTime: number }>();
  const lastIdByFile = new Map<string, string>();
  for (const started of order) {
    const id = testIdOf(started.file, started.name);
    const previousTestId = lastIdByFile.get(started.file) ?? null;
    const positionInFile = order.filter((o) => o.file === started.file).indexOf(started);
    placeById.set(id, { positionInFile, previousTestId, startTime: started.startTime });
    lastIdByFile.set(started.file, id);
  }

  return tests.map((c) => {
    const testId = testIdOf(c.file, c.name);
    const place = placeById.get(testId);
    if (!place) throw new Error(`run ${runIndex}: ${testId} is in JUnit but not in the run order`);
    return {
      runIndex,
      seed,
      testId,
      outcome: c.outcome,
      durationMs: Math.round(c.durationMs * 100) / 100,
      positionInFile: place.positionInFile,
      previousTestId: place.previousTestId,
      startedAt: new Date(place.startTime).toISOString(),
      ...(c.failure ? { failure: c.failure } : {}),
    };
  });
}

const startedAt = Date.now();
for (let runIndex = 1; runIndex <= runs; runIndex++) {
  const records = runOnce(runIndex, firstSeed + runIndex - 1);
  writeFileSync(historyFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', { flag: 'a' });
  for (const r of records) {
    seenCounts.set(r.testId, (seenCounts.get(r.testId) ?? 0) + 1);
    failCounts.set(r.testId, (failCounts.get(r.testId) ?? 0) + (r.outcome === 'failed' ? 1 : 0));
  }
  if (process.stderr.isTTY) process.stderr.write(`\rrun ${runIndex}/${runs}`);
}
process.stderr.write(`${process.stderr.isTTY ? '\r' : ''}${runs} runs in ${((Date.now() - startedAt) / 1000).toFixed(1)} s\n\n`);

for (const id of causeById.keys()) {
  if (!seenCounts.has(id)) problems.push(`manifest test never ran: ${id}`);
}
for (const id of brokenIds) {
  if (!seenCounts.has(id)) problems.push(`manifest test never ran: ${id}`);
}

const rows = [...seenCounts.keys()]
  .map((id) => {
    const fails = failCounts.get(id) ?? 0;
    const seen = seenCounts.get(id) ?? 0;
    const cause = brokenIds.has(id) ? 'broken' : causeById.get(id);
    const rate = fails / seen;
    let verdict = 'ok';
    if (seen !== runs) verdict = `FAIL (ran ${seen}/${runs})`;
    else if (cause === 'broken') verdict = fails === runs ? 'ok' : 'FAIL (broken test passed)';
    else if (!cause && fails > 0) verdict = 'FAIL (stable test failed)';
    else if (cause && (fails === 0 || fails === runs)) verdict = 'FAIL (not intermittent)';
    else if (cause && (rate < TARGET_BAND.min || rate > TARGET_BAND.max)) verdict = 'warn (outside 10-40%)';
    if (verdict.startsWith('FAIL')) problems.push(`${id}: ${verdict}`);
    return { id, cause: cause ?? 'stable', fails, seen, rate, verdict };
  })
  .sort((a, b) => Number(b.cause !== 'stable') - Number(a.cause !== 'stable') || a.id.localeCompare(b.id));

const idWidth = Math.max(...rows.map((r) => r.id.length));
const causeWidth = Math.max(...rows.map((r) => r.cause.length));
console.log(`${'test'.padEnd(idWidth)}  ${'cause'.padEnd(causeWidth)}  fails/N   fail %  verdict`);
for (const r of rows) {
  const ratio = `${r.fails}/${r.seen}`.padStart(7);
  const percent = `${(r.rate * 100).toFixed(0)}%`.padStart(6);
  console.log(`${r.id.padEnd(idWidth)}  ${r.cause.padEnd(causeWidth)}  ${ratio}  ${percent}  ${r.verdict}`);
}
console.log(`\nhistory: ${historyFile}`);

if (problems.length > 0) {
  console.error(`\ncensus failed:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
