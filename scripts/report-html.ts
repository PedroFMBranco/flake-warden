// Builds out/report.html from the census history: every flaky test mined, any out/investigations/*/result.json,
// and the eval results in eval/results/results.json.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect } from '../src/detect.ts';
import { reportInput } from '../src/html/load.ts';
import { renderHtmlReport } from '../src/html/report.ts';
import { readHistory, runsFromHistory } from '../src/sources/census.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'out');
const records = readHistory(readFileSync(join(outDir, 'history.jsonl'), 'utf8'));
const runs = runsFromHistory(records);
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

const html = renderHtmlReport(
  reportInput({
    repo: 'flake-warden demo suite',
    runs,
    detection: detect(runs),
    records,
    outDir,
    evalFile: join(root, 'eval', 'results', 'results.json'),
    commit,
    generatedAt: new Date().toISOString(),
  }),
);
const file = join(outDir, 'report.html');
writeFileSync(file, html);
console.log(file);
