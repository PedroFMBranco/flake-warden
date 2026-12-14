import type { Failure } from '../observation.ts';
import type { AgentRunner } from './agent.ts';
import type { Repro, ReproResult } from './repro.ts';
import { createWorkspace, type Workspace } from './workspace.ts';

export type Outcome = 'fix-test' | 'fix-product' | 'handoff';
export type Where = 'test' | 'product' | 'both';

export interface AgentReport {
  outcome: 'fix' | 'handoff';
  where: 'test' | 'product' | null;
  cause: string;
  summary: string;
  hypotheses: { text: string; files: string[] }[];
  ruledOut: string[];
}

export interface Attempt {
  index: number;
  verified: boolean;
  reason: string;
  changedFiles: string[];
  targetFailures: number | null;
  regressions: string[];
  costUsd: number;
  deniedTools: string[];
  report: AgentReport | null;
}

export interface Investigation {
  testId: string;
  file: string;
  patternReport: string | null;
  repro: { command: string; runs: number; failures: number; samples: Failure[] };
  outcome: Outcome;
  where: Where | null;
  /** Why the agent handed off, or why its fix did not count. Empty for a verified fix. */
  handoffReason: string;
  attempts: Attempt[];
  patch: string | null;
  costUsd: number;
  durationMs: number;
}

export interface InvestigateOptions {
  repoDir: string;
  testId: string;
  patternReport?: string;
  hide?: string[];
  runs: number;
  maxAttempts: number;
  agent: AgentRunner;
  repro: Repro;
}

export async function investigate(options: InvestigateOptions): Promise<Investigation> {
  const started = Date.now();
  const file = options.testId.split(' :: ')[0];
  const ws = createWorkspace(options.repoDir, options.hide);
  try {
    return await run(options, ws, file, started);
  } finally {
    ws.dispose();
  }
}

async function run(options: InvestigateOptions, ws: Workspace, file: string, started: number): Promise<Investigation> {
  const { testId, runs } = options;
  const baseline = await options.repro.run(file, runs, ws.dir);
  const baseFailures = baseline.failures.get(testId) ?? 0;
  const attempts: Attempt[] = [];
  const result = (outcome: Outcome, where: Where | null, handoffReason: string, patch: string | null): Investigation => ({
    testId,
    file,
    patternReport: options.patternReport ?? null,
    repro: { command: options.repro.command(file), runs: baseline.runs, failures: baseFailures, samples: baseline.samples.get(testId) ?? [] },
    outcome,
    where,
    handoffReason,
    attempts,
    patch,
    costUsd: attempts.reduce((sum, a) => sum + a.costUsd, 0),
    durationMs: Date.now() - started,
  });

  if (!baseline.ran.has(testId)) return result('handoff', null, `the test did not run in ${baseline.runs} runs of its file`, null);
  if (baseFailures === 0) return result('handoff', null, `could not reproduce: 0 failures in ${baseline.runs} runs of its file`, null);

  let prompt = firstPrompt(testId, options.repro.command(file), baseline, baseFailures, options.patternReport);
  let session: string | undefined;
  for (let index = 1; index <= options.maxAttempts; index++) {
    const turn = await options.agent.run(prompt, { cwd: ws.dir, ...(session ? { resume: session } : {}) });
    session = turn.sessionId || session;
    const report = parseReport(turn.text);
    const changedFiles = ws.changedFiles();
    const attempt: Attempt = {
      index,
      verified: false,
      reason: '',
      changedFiles,
      targetFailures: null,
      regressions: [],
      costUsd: turn.costUsd,
      deniedTools: turn.deniedTools,
      report,
    };
    attempts.push(attempt);

    if (turn.error) {
      attempt.reason = `agent error: ${turn.error}`;
      return result('handoff', null, attempt.reason, changedFiles.length ? ws.patch() : null);
    }
    if (report?.outcome === 'handoff') {
      attempt.reason = 'the agent handed off';
      return result('handoff', null, report.summary || attempt.reason, changedFiles.length ? ws.patch() : null);
    }
    if (changedFiles.length === 0) {
      attempt.reason = 'the agent changed no files';
      prompt = feedback(attempt.reason);
      continue;
    }

    const patch = ws.patch();
    const weakened = weakening(patch);
    if (weakened.length) {
      attempt.reason = `the change weakens the test instead of fixing it: ${weakened.join('; ')}`;
      prompt = feedback(attempt.reason);
      continue;
    }

    const after = await options.repro.run(file, runs, ws.dir);
    attempt.targetFailures = after.failures.get(testId) ?? 0;
    attempt.regressions = [...after.failures.keys()].filter((id) => id !== testId && (baseline.failures.get(id) ?? 0) === 0);
    const ranEveryRun = (after.ran.get(testId) ?? 0) === after.runs && after.runs > 0;

    if (!ranEveryRun) attempt.reason = `the test ran in only ${after.ran.get(testId) ?? 0} of ${after.runs} runs after the change`;
    else if (attempt.targetFailures > 0) attempt.reason = `the test still failed ${attempt.targetFailures} of ${after.runs} runs (before: ${baseFailures} of ${baseline.runs})`;
    else if (attempt.regressions.length) attempt.reason = `tests that never failed before now fail: ${attempt.regressions.join(', ')}`;
    else if (after.crashed > 0) attempt.reason = `${after.crashed} runs crashed before writing a report`;
    else {
      attempt.verified = true;
      attempt.reason = `passed ${after.runs} of ${after.runs} runs (before: failed ${baseFailures} of ${baseline.runs})`;
      const where = whereOf(changedFiles);
      return result(where === 'test' ? 'fix-test' : 'fix-product', where, '', patch);
    }
    prompt = feedback(attempt.reason);
  }
  const last = attempts.at(-1);
  return result('handoff', null, `no verified fix after ${options.maxAttempts} attempts; last: ${last?.reason ?? 'none'}`, ws.patch() || null);
}

const TEST_PATH = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

export function whereOf(files: string[]): Where {
  const test = files.some((f) => TEST_PATH.test(f));
  const product = files.some((f) => !TEST_PATH.test(f));
  return test && product ? 'both' : test ? 'test' : 'product';
}

const WEAKENING: [RegExp, string][] = [
  [/\.(skip|only|todo|fails)\b/, 'skips or narrows tests'],
  [/\b(retry|repeats)\s*[:(]/, 'adds retries'],
  [/\b(testTimeout|hookTimeout)\b|\{\s*timeout\s*:/, 'raises a timeout'],
];

export function weakening(patch: string): string[] {
  const found = new Set<string>();
  let inTestFile = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ')) inTestFile = TEST_PATH.test(line.slice(4)) || /vitest\.config|jest\.config/.test(line);
    else if (inTestFile && line.startsWith('+')) for (const [pattern, label] of WEAKENING) if (pattern.test(line)) found.add(label);
  }
  return [...found];
}

export function parseReport(text: string): AgentReport | null {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  const raw = blocks.at(-1)?.[1];
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<AgentReport>;
    if (value.outcome !== 'fix' && value.outcome !== 'handoff') return null;
    return {
      outcome: value.outcome,
      where: value.where === 'test' || value.where === 'product' ? value.where : null,
      cause: String(value.cause ?? ''),
      summary: String(value.summary ?? ''),
      hypotheses: Array.isArray(value.hypotheses) ? value.hypotheses.map((h) => ({ text: String(h.text ?? ''), files: Array.isArray(h.files) ? h.files.map(String) : [] })) : [],
      ruledOut: Array.isArray(value.ruledOut) ? value.ruledOut.map(String) : [],
    };
  } catch {
    return null;
  }
}

function firstPrompt(testId: string, command: string, baseline: ReproResult, failures: number, pattern?: string): string {
  const samples = (baseline.samples.get(testId) ?? [])
    .map((f, i) => `Failure ${i + 1}: ${f.message}\n${f.stack.map((s) => `    ${s}`).join('\n')}`)
    .join('\n\n');
  return `You are fixing one flaky test in this repository.

Test: ${testId}
It failed ${failures} of ${baseline.runs} runs of: ${command}
(each run uses a new random test order)

Pattern report, computed from CI history without AI:
${pattern?.trim() || 'not available'}

Recent failures:
${samples || 'none captured'}

How to work:
- Find the root cause before changing anything. If the pattern report names a condition, reproduce the failure under that condition first and check how it affects the test. If it found no pattern, work from the failure messages and stack traces.
- Fix the cause where it is, in the test or in the product code.
- Never make the test pass by weakening it: no skip, no retries, no longer timeouts, no looser assertions, no deleting the test.
- If the cause is in product code and the right fix needs a design decision, or you cannot prove a cause, stop and hand off. A clear handoff is a good result.
- The only command you can run is the test runner: npx vitest run <file> [options]. You cannot use git or the network.

Finish your reply with one JSON block in a \`\`\`json fence:
{"outcome": "fix" or "handoff", "where": "test" or "product" or null, "cause": "one sentence", "summary": "what you changed or why you stopped", "hypotheses": [{"text": "...", "files": ["path:line"]}], "ruledOut": ["what you checked and excluded"]}
For a handoff, rank hypotheses most likely first.`;
}

function feedback(reason: string): string {
  return `Verification did not accept your change: ${reason}.

Your edits are still in place. Continue: revise the fix, or hand off if you cannot prove a cause. Finish with the same JSON block.`;
}
