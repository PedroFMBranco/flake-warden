import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { mayWrite, readConfig } from '../config.ts';
import { claudeAgent } from '../investigate/agent.ts';
import { investigate } from '../investigate/investigate.ts';
import { formatCost, renderHandoff, renderPullRequest } from '../investigate/render.ts';
import { DEFAULT_TEST_COMMAND, vitestRepro } from '../investigate/repro.ts';

export const summary = 'let an agent fix one flaky test, or hand it to a human';

export const usage = `usage:
  flake-warden investigate --test "<file> :: <name>" [options]

Needs level investigate in .flaky/config.yml.

options:
  --pattern-file F     pattern report for the agent to start from
  --runs N             runs of the test file before and after the fix (default 50)
  --attempts N         fix attempts before handing off (default 3)
  --model M            model for the agent (default sonnet)
  --budget USD         spending cap per attempt (default 1.5)
  --timeout-min N      time cap per attempt (default 15)
  --hide PATH          keep a path out of the agent's copy of the repo (repeatable)
  --test-command CMD   template with {file}, {seed}, {junit} (default: Vitest)
  --repo-dir DIR       repository to investigate (default: current directory)
  --out DIR            where results go (default: out/investigations)`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      test: { type: 'string' },
      'pattern-file': { type: 'string' },
      runs: { type: 'string', default: '50' },
      attempts: { type: 'string', default: '3' },
      model: { type: 'string', default: 'sonnet' },
      budget: { type: 'string', default: '1.5' },
      'timeout-min': { type: 'string', default: '15' },
      hide: { type: 'string', multiple: true, default: [] },
      'test-command': { type: 'string', default: DEFAULT_TEST_COMMAND },
      'repo-dir': { type: 'string', default: '.' },
      out: { type: 'string', default: 'out/investigations' },
    },
  });
  if (!values.test?.includes(' :: ')) throw new UsageError();
  const repoDir = resolve(values['repo-dir']);
  const decision = mayWrite(readConfig(repoDir), 'investigate', 'investigate');
  if (!decision.write) {
    console.log(decision.reason);
    return;
  }

  const inv = await investigate({
    repoDir,
    testId: values.test,
    ...(values['pattern-file'] ? { patternReport: readFileSync(values['pattern-file'], 'utf8') } : {}),
    hide: values.hide,
    runs: Number(values.runs),
    maxAttempts: Number(values.attempts),
    agent: claudeAgent({ model: values.model, budgetUsd: Number(values.budget), timeoutMs: Number(values['timeout-min']) * 60_000 }),
    repro: vitestRepro(values['test-command']),
  });

  const dir = join(values.out, createHash('sha1').update(inv.testId).digest('hex').slice(0, 12));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'result.json'), JSON.stringify(inv, null, 2) + '\n');
  if (inv.patch) writeFileSync(join(dir, 'change.patch'), inv.patch);
  const handoff = inv.outcome === 'handoff';
  writeFileSync(join(dir, handoff ? 'handoff.md' : 'pull-request.md'), handoff ? renderHandoff(inv) : renderPullRequest(inv));

  console.log(`${inv.outcome}${inv.where ? ` (${inv.where})` : ''}: ${inv.testId}`);
  console.log(`  ${handoff ? inv.handoffReason : inv.attempts.at(-1)?.reason}`);
  console.log(`  ${inv.attempts.length} attempt(s), ${formatCost(inv.costUsd)}, ${(inv.durationMs / 60_000).toFixed(1)} min`);
  console.log(`  ${dir}`);
}
