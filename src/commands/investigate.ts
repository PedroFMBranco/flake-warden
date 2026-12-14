import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { CONFIG_PATH, configFrom, localFile, mayWrite, readConfig, type Config } from '../config.ts';
import { claudeAgent } from '../investigate/agent.ts';
import { investigate } from '../investigate/investigate.ts';
import { publishInvestigation, type ReadBase } from '../investigate/publish.ts';
import { formatCost, renderHandoff, renderPullRequest } from '../investigate/render.ts';
import { DEFAULT_TEST_COMMAND, vitestRepro } from '../investigate/repro.ts';
import { testKey } from '../report.ts';
import { dryRunWriter, githubWriter, type GitHubWriter } from '../sinks/github.ts';
import { defaultBranch, githubApi, readRepoFile } from '../sources/github.ts';

export const summary = 'let an agent fix one flaky test, or hand it to a human';

export const usage = `usage:
  flake-warden investigate --test "<file> :: <name>" [options]
  GITHUB_TOKEN=... flake-warden investigate --test "<file> :: <name>" --repo owner/repo --live

Needs level investigate in .flaky/config.yml: with --live, as set on the --repo default branch;
otherwise in --repo-dir. A verified fix becomes a draft pull request, a handoff a comment on the
test's issue labelled needs-human. Without --live both are written under <out>/github/.

Run it in a disposable runner with no secrets: the test runner executes code the agent wrote.

options:
  --pattern-file F     pattern report for the agent to start from
  --runs N             runs of the test file before and after the fix, at least (default 50)
  --attempts N         fix attempts before handing off (default 3)
  --model M            model for the agent (default sonnet)
  --budget USD         spending cap per attempt (default 1.5)
  --timeout-min N      time cap per attempt (default 15)
  --hide PATH          keep a path out of the agent's copy of the repo (repeatable)
  --test-command CMD   template with {file}, {seed}, {junit} (default: Vitest)
  --repo-dir DIR       repository to investigate (default: current directory)
  --repo owner/repo    repository the pull request or comment goes to (needed with --live)
  --live               write to GitHub (needs GITHUB_TOKEN); otherwise a dry run
  --out DIR            results go to <out>/investigations/, the dry run to <out>/github/ (default out)`;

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
      repo: { type: 'string' },
      live: { type: 'boolean', default: false },
      out: { type: 'string', default: 'out' },
    },
  });
  if (!values.test?.includes(' :: ')) throw new UsageError();
  const repoDir = resolve(values['repo-dir']);

  let writer: GitHubWriter;
  let readBase: ReadBase;
  let config: Config;
  if (values.live) {
    const token = process.env.GITHUB_TOKEN;
    if (!token || !values.repo) throw new Error('--live needs GITHUB_TOKEN and --repo owner/repo');
    const api = githubApi(token);
    const repo = values.repo;
    const branch = await defaultBranch(api, repo);
    config = configFrom(await readRepoFile(api, repo, CONFIG_PATH, branch));
    writer = githubWriter(token, repo);
    readBase = (path) => readRepoFile(api, repo, path, branch);
  } else {
    config = readConfig(repoDir);
    writer = dryRunWriter(join(values.out, 'github'));
    readBase = async (path) => localFile(repoDir, path);
  }
  const decision = mayWrite(config, 'investigate', 'investigate');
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

  const dir = join(values.out, 'investigations', testKey(inv.testId));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'result.json'), JSON.stringify(inv, null, 2) + '\n');
  if (inv.patch) writeFileSync(join(dir, 'change.patch'), inv.patch);
  const handoff = inv.outcome === 'handoff';
  writeFileSync(join(dir, handoff ? 'handoff.md' : 'pull-request.md'), handoff ? renderHandoff(inv) : renderPullRequest(inv));

  console.log(`${inv.outcome}${inv.where ? ` (${inv.where})` : ''}: ${inv.testId}`);
  console.log(`  ${handoff ? inv.handoffReason : inv.attempts.at(-1)?.reason}`);
  console.log(`  ${inv.attempts.length} attempt(s), ${formatCost(inv.costUsd)}, ${(inv.durationMs / 60_000).toFixed(1)} min`);
  console.log(`  ${dir}`);
  console.log(`  ${await publishInvestigation(inv, writer, readBase)}`);
}
