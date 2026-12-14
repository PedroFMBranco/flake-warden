// M5: runs the pattern miner and the investigator on every planted test and scores both against the
// answer key. The agent never sees eval/: its workspace hides it.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { claudeAgent } from '../src/investigate/agent.ts';
import { investigate, type Investigation } from '../src/investigate/investigate.ts';
import { formatCost, renderHandoff, renderPullRequest } from '../src/investigate/render.ts';
import { vitestRepro } from '../src/investigate/repro.ts';
import { createWorkspace } from '../src/investigate/workspace.ts';
import { mine, type PatternReport } from '../src/mine.ts';
import { readHistory, testIdOf } from '../src/sources/census.ts';
import { confirmedFrom, isAcceptable, sourceLine, totalCost, type Confirmed } from './eval-score.ts';

interface Planted {
  file: string;
  name: string;
  cause: string;
  fixIn: 'test' | 'product';
  acceptableOutcomes: string[];
  expectedPath: 'pattern' | 'trace';
  signal?: string;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HIDE = ['eval', 'docs', 'README.md', 'src', 'scripts', '.github', '.flaky', 'LICENSE'];

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'sonnet' },
    budget: { type: 'string', default: '1.5' },
    attempts: { type: 'string', default: '3' },
    runs: { type: 'string', default: '50' },
    'confirm-runs': { type: 'string', default: '200' },
    only: { type: 'string' },
    'no-pattern': { type: 'boolean', default: false },
    out: { type: 'string', default: join(root, 'eval', 'results') },
  },
});

const manifest = JSON.parse(readFileSync(join(root, 'eval', 'manifest.json'), 'utf8')) as { planted: Planted[] };
const records = readHistory(readFileSync(join(root, 'out', 'history.jsonl'), 'utf8'));
const runCount = new Set(records.map((r) => r.runIndex)).size;
const planted = manifest.planted.filter((t) => !values.only || t.cause === values.only);
const repro = vitestRepro();
const agent = claudeAgent({ model: values.model, budgetUsd: Number(values.budget), timeoutMs: 15 * 60_000 });
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const source = sourceLine(commit, execFileSync('git', ['status', '--porcelain', '--', '.', ':(exclude)eval/results*'], { cwd: root, encoding: 'utf8' }));

interface Row {
  cause: string;
  testId: string;
  expectedPath: string;
  expectedSignal: string | null;
  mined: { verdict: string; topSignal: string | null; summary: string };
  minerCorrect: boolean;
  outcome: string;
  where: string | null;
  outcomeAcceptable: boolean;
  fixInRightPlace: boolean | null;
  confirmed: Confirmed | null;
  attempts: number;
  verifyRuns: number;
  costUsd: number | null;
  minutes: number;
}

mkdirSync(values.out, { recursive: true });
const rows: Row[] = [];
for (const t of planted) {
  const testId = testIdOf(t.file, t.name);
  const mined: PatternReport = mine(records, testId);
  const topSignal = mined.signals[0]?.kind ?? null;
  const minerCorrect = t.expectedPath === 'pattern' ? mined.verdict === 'pattern' && topSignal === t.signal : mined.verdict === 'no-pattern';

  process.stderr.write(`investigating ${t.cause}...\n`);
  const inv = await investigate({
    repoDir: root,
    testId,
    ...(values['no-pattern'] ? {} : { patternReport: mined.summary }),
    hide: HIDE,
    runs: Number(values.runs),
    maxAttempts: Number(values.attempts),
    agent,
    repro,
  });
  const confirmed = inv.patch ? await confirm(inv, Number(values['confirm-runs'])) : null;
  const outcomeAcceptable = isAcceptable(t, inv, confirmed);
  const row: Row = {
    cause: t.cause,
    testId,
    expectedPath: t.expectedPath,
    expectedSignal: t.signal ?? null,
    mined: { verdict: mined.verdict, topSignal, summary: mined.summary },
    minerCorrect,
    outcome: inv.outcome,
    where: inv.where,
    outcomeAcceptable,
    fixInRightPlace: inv.outcome === 'handoff' ? null : inv.where === t.fixIn,
    confirmed,
    attempts: inv.attempts.length,
    verifyRuns: inv.repro.verifyRuns,
    costUsd: inv.costUsd,
    minutes: inv.durationMs / 60_000,
  };
  rows.push(row);
  const dir = join(values.out, t.cause);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'investigation.json'), JSON.stringify(inv, null, 2) + '\n');
  writeFileSync(join(dir, inv.outcome === 'handoff' ? 'handoff.md' : 'pull-request.md'), inv.outcome === 'handoff' ? renderHandoff(inv) : renderPullRequest(inv));
  if (inv.patch) writeFileSync(join(dir, 'change.patch'), inv.patch);
  process.stderr.write(`  ${inv.outcome}${inv.where ? ` (${inv.where})` : ''}, ${row.outcomeAcceptable ? 'acceptable' : 'NOT acceptable'}, ${formatCost(inv.costUsd)}\n`);
}

// A fix that passed the investigator's verification is applied to a fresh copy and run many more times.
async function confirm(inv: Investigation, runs: number): Promise<Confirmed> {
  const ws = createWorkspace(root, HIDE);
  try {
    execFileSync('git', ['apply'], { cwd: ws.dir, input: inv.patch! });
    return confirmedFrom(await repro.run(inv.file, runs, ws.dir), inv.testId);
  } finally {
    ws.dispose();
  }
}

const yes = (b: boolean | null) => (b === null ? 'n/a' : b ? 'yes' : 'no');
const lines = [
  '# Eval results',
  '',
  `${source}, model ${values.model}, ${values.attempts} attempts and $${values.budget} per attempt at most. ${values['no-pattern'] ? 'The agent got no pattern report (ablation); the miner columns still score the miner.' : `Pattern mining read ${runCount} census runs.`} Each fix was verified on at least ${values.runs} runs of its test file (more when the test failed rarely; see Verified on), then confirmed on ${values['confirm-runs']} more in a fresh copy.`,
  '',
  '| Cause | Miner expected | Miner found | Miner right | Outcome | Acceptable | Fix in right place | Verified on | Confirmed | Attempts | Cost |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) =>
    [
      r.cause,
      r.expectedPath === 'pattern' ? `pattern: ${r.expectedSignal}` : 'no pattern',
      r.mined.verdict === 'pattern' ? `pattern: ${r.mined.topSignal}` : 'no pattern',
      yes(r.minerCorrect),
      r.outcome + (r.where ? ` (${r.where})` : ''),
      yes(r.outcomeAcceptable),
      yes(r.fixInRightPlace),
      r.outcome === 'handoff' ? 'n/a' : `${r.verifyRuns} runs`,
      r.confirmed ? `${r.confirmed.runs - r.confirmed.failures}/${r.confirmed.runs} passed` : 'n/a',
      String(r.attempts),
      formatCost(r.costUsd),
    ].join(' | ').replace(/^/, '| ').replace(/$/, ' |'),
  ),
  '',
  `Miner right: ${rows.filter((r) => r.minerCorrect).length} of ${rows.length}. Acceptable outcome: ${rows.filter((r) => r.outcomeAcceptable).length} of ${rows.length}. Total cost ${totalCost(rows.map((r) => r.costUsd))}, ${rows.reduce((s, r) => s + r.minutes, 0).toFixed(1)} min.`,
  '',
  'Each cause has its own folder with the pull request body or the handoff, the patch, and the full investigation record.',
  '',
];
writeFileSync(join(values.out, 'README.md'), lines.join('\n'));
writeFileSync(join(values.out, 'results.json'), JSON.stringify(rows, null, 2) + '\n');
console.log(lines.join('\n'));
