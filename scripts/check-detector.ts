import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detect } from '../src/detect.ts';
import { readHistory, runsFromHistory, testIdOf } from '../src/sources/census.ts';

interface Manifest {
  planted: { file: string; name: string; cause: string }[];
  broken: { file: string; name: string }[];
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { window: { type: 'string', default: '10' } } });
const windowSize = Number(values.window);

const manifest = JSON.parse(readFileSync(join(root, 'eval', 'manifest.json'), 'utf8')) as Manifest;
const runs = runsFromHistory(readHistory(readFileSync(join(root, 'out', 'history.jsonl'), 'utf8')));
const planted = new Map(manifest.planted.map((t) => [testIdOf(t.file, t.name), t.cause]));
const broken = new Set(manifest.broken.map((t) => testIdOf(t.file, t.name)));

const problems: string[] = [];
const full = detect(runs);
const flagged = new Set(full.flaky.map((t) => t.testId));
const brokenFound = new Set(full.broken.map((t) => t.testId));

for (const id of planted.keys()) if (!flagged.has(id)) problems.push(`planted test not flagged flaky: ${id}`);
for (const id of flagged) if (!planted.has(id)) problems.push(`stable test flagged flaky: ${id}`);
if (!full.stable.length && !full.flaky.length) problems.push('history is empty');
const brokenRan = runs.some((r) => r.tests.some((t) => broken.has(t.testId)));
if (brokenRan) {
  for (const id of broken) if (!brokenFound.has(id)) problems.push(`broken test not flagged broken: ${id}`);
}
for (const id of brokenFound) if (!broken.has(id)) problems.push(`test wrongly flagged broken: ${id}`);
if (full.watching.length) problems.push(`tests left watching: ${full.watching.join(', ')}`);

console.log(`${full.runs} runs: ${full.flaky.length} flaky, ${full.broken.length} broken, ${full.stable.length} stable, ${full.watching.length} watching`);
if (!brokenRan) console.log('note: the always-failing test is not in this history; run census with --include-broken to check the broken path');

const windows = [];
for (let i = 0; i + windowSize <= runs.length; i += windowSize) windows.push(runs.slice(i, i + windowSize));
console.log(`\ndetected in ${windows.length} windows of ${windowSize} runs (default threshold: 2 failures)`);
for (const [id, cause] of planted) {
  const hits = windows.filter((w) => detect(w).flaky.some((t) => t.testId === id)).length;
  console.log(`  ${cause.padEnd(18)} ${hits}/${windows.length}`);
}
const falseFlags = windows.flatMap((w) => detect(w).flaky.filter((t) => !planted.has(t.testId)));
console.log(`  stable tests flagged in any window: ${falseFlags.length}`);
if (falseFlags.length) problems.push('a stable test was flagged in a window');

if (problems.length) {
  console.error(`\ndetector check failed:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
