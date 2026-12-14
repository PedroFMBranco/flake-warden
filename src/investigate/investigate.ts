import type { Failure } from '../observation.ts';
import type { AgentRunner, AgentTurn } from './agent.ts';
import { mergeRepro, type Repro, type ReproResult } from './repro.ts';
import { createWorkspace, type Workspace, type WorkspaceDiff } from './workspace.ts';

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
  /** Target failures and completed runs in the agent's workspace. */
  targetFailures: number | null;
  verifyRuns: number | null;
  /** Target failures and completed runs in a fresh copy with only the patch applied, after the workspace passed. */
  confirmFailures: number | null;
  confirmRuns: number | null;
  regressions: string[];
  /** Null when the agent turn ended without reporting its cost, for example on a timeout. */
  costUsd: number | null;
  deniedTools: string[];
  report: AgentReport | null;
}

export interface Investigation {
  testId: string;
  file: string;
  patternReport: string | null;
  /**
   * `runs` and `failures` are the baseline; `verifyRuns` is how many runs a fix had to pass. `verifyCapped` is true
   * when the cap of 500 cut that number, so a change that fixes nothing passes by luck more often than intended.
   */
  repro: { command: string; runs: number; failures: number; verifyRuns: number; verifyCapped: boolean; samples: Failure[] };
  outcome: Outcome;
  where: Where | null;
  /** Why the agent handed off, or why its fix did not count. Empty for a verified fix. */
  handoffReason: string;
  attempts: Attempt[];
  patch: string | null;
  /** Null when any attempt's cost is unknown. */
  costUsd: number | null;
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

/** A baseline needs this many failures before a fix can be told apart from luck. */
export const MIN_BASELINE_FAILURES = 3;
/** A baseline with fewer failures is extended to this many runs before giving up. */
export const MAX_BASELINE_RUNS = 200;
export const MAX_VERIFY_RUNS = 500;

/**
 * Runs a fix must pass so that a change that fixes nothing passes by luck less than 5% of the time over all
 * attempts: (1 - p)^n < 0.05 / attempts. p is a low estimate of the baseline fail rate, two standard deviations
 * under the count, so a lucky baseline cannot shorten verification. Never fewer than asked for, at most 500.
 */
export function verificationRuns(minimum: number, failures: number, runs: number, maxAttempts: number): { runs: number; capped: boolean } {
  const low = Math.max(failures - 2 * Math.sqrt(failures), 1) / runs;
  const needed = low >= 1 ? 0 : Math.ceil(Math.log(0.05 / maxAttempts) / Math.log(1 - low));
  const chosen = Math.max(minimum, Math.min(MAX_VERIFY_RUNS, needed));
  return { runs: chosen, capped: chosen < needed };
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
  let baseline = await options.repro.run(file, runs, ws.dir);
  if (baseline.ran.has(testId) && (baseline.failures.get(testId) ?? 0) < MIN_BASELINE_FAILURES && baseline.runs < MAX_BASELINE_RUNS) {
    baseline = mergeRepro(baseline, await options.repro.run(file, MAX_BASELINE_RUNS - baseline.runs, ws.dir));
  }
  const baseFailures = baseline.failures.get(testId) ?? 0;
  const { runs: verifyRuns, capped: verifyCapped } = verificationRuns(runs, baseFailures, Math.max(1, baseline.runs), options.maxAttempts);
  // A fix may not stop any test from running, not only the target: deleting a polluter would also "fix" it.
  const required = [...baseline.ran].filter(([, n]) => n === baseline.runs).map(([id]) => id);
  const attempts: Attempt[] = [];
  const result = (outcome: Outcome, where: Where | null, handoffReason: string, patch: string | null): Investigation => ({
    testId,
    file,
    patternReport: options.patternReport ?? null,
    repro: { command: options.repro.command(file), runs: baseline.runs, failures: baseFailures, verifyRuns, verifyCapped, samples: baseline.samples.get(testId) ?? [] },
    outcome,
    where,
    handoffReason,
    attempts,
    patch,
    costUsd: attempts.reduce<number | null>((sum, a) => (sum === null || a.costUsd === null ? null : sum + a.costUsd), 0),
    durationMs: Date.now() - started,
  });

  if (!baseline.ran.has(testId)) return result('handoff', null, `the test did not run in ${baseline.runs} runs of its file`, null);
  if (baseFailures === 0) return result('handoff', null, `could not reproduce: 0 failures in ${baseline.runs} runs of its file`, null);
  if (baseFailures < MIN_BASELINE_FAILURES) {
    return result('handoff', null, `could not reproduce reliably: ${baseFailures} failure(s) in ${baseline.runs} runs of its file, fewer than ${MIN_BASELINE_FAILURES}`, null);
  }

  let prompt = firstPrompt(testId, options.repro.command(file), baseline, baseFailures, options.patternReport);
  let session: string | undefined;
  for (let index = 1; index <= options.maxAttempts; index++) {
    const turn = await options.agent.run(prompt, { cwd: ws.dir, ...(session ? { resume: session } : {}) });
    session = turn.sessionId || session;
    const report = parseReport(turn.text);
    let changed: WorkspaceDiff;
    try {
      changed = ws.diff();
    } catch (error) {
      attempts.push({ ...blankAttempt(index, turn, report), reason: (error as Error).message });
      return result('handoff', null, (error as Error).message, null);
    }
    const { files: changedFiles, patch } = changed;
    const attempt: Attempt = { ...blankAttempt(index, turn, report), changedFiles };
    attempts.push(attempt);

    if (turn.error) {
      attempt.reason = `agent error: ${turn.error}`;
      return result('handoff', null, attempt.reason, patch || null);
    }
    if (report?.outcome === 'handoff') {
      attempt.reason = 'the agent handed off';
      return result('handoff', null, report.summary || attempt.reason, patch || null);
    }
    if (changedFiles.length === 0) {
      attempt.reason = 'the agent changed no files';
      prompt = feedback(attempt.reason);
      continue;
    }

    const weakened = weakening(patch);
    if (weakened.length) {
      attempt.reason = `the change weakens the test instead of fixing it: ${weakened.join('; ')}`;
      prompt = feedback(attempt.reason);
      continue;
    }

    const after = await options.repro.run(file, verifyRuns, ws.dir);
    const verdict = judge(testId, baseline, after, verifyRuns, required);
    attempt.targetFailures = verdict.targetFailures;
    attempt.regressions = verdict.regressions;
    attempt.verifyRuns = after.runs;
    if (verdict.reason !== null) {
      attempt.reason = verdict.reason;
      prompt = feedback(attempt.reason);
      continue;
    }

    // The agent's workspace may hold state the patch does not carry, such as edits to node_modules or ignored
    // files, so the fix counts only when the patch alone, applied to a fresh copy, passes the same runs.
    const confirmed = await inFreshCopy(options, patch, (dir) => options.repro.run(file, verifyRuns, dir));
    if ('error' in confirmed) {
      attempt.reason = `the change does not apply to a fresh copy of the repository: ${confirmed.error}`;
      prompt = feedback(attempt.reason);
      continue;
    }
    const confirm = judge(testId, baseline, confirmed.value, verifyRuns, required);
    attempt.confirmRuns = confirmed.value.runs;
    attempt.confirmFailures = confirm.targetFailures;
    attempt.regressions = [...new Set([...verdict.regressions, ...confirm.regressions])];
    if (confirm.reason === null) {
      attempt.verified = true;
      attempt.reason = `passed ${after.runs} of ${after.runs} runs, then ${confirmed.value.runs} of ${confirmed.value.runs} in a fresh copy (before: failed ${baseFailures} of ${baseline.runs})`;
      const where = whereOf(changedFiles);
      return result(where === 'test' ? 'fix-test' : 'fix-product', where, '', patch);
    }
    attempt.reason = `passed ${after.runs} of ${after.runs} runs in the workspace, but not in a fresh copy with only the patch applied: ${confirm.reason}`;
    prompt = feedback(attempt.reason);
  }
  const last = attempts.at(-1);
  return result('handoff', null, `no verified fix after ${options.maxAttempts} attempts; last: ${last?.reason ?? 'none'}`, lastPatch(ws));
}

interface Verdict {
  /** Why the runs do not count as a fix; null when they do. */
  reason: string | null;
  targetFailures: number;
  regressions: string[];
}

/** A fail rate that rose by more than this, in another test, counts as a regression if the rise is also significant. */
const REGRESSION_RISE = 0.1;
/** One-sided Fisher exact p-value below which a rise is not noise. Two flaky tests in one file move a lot between 50-run samples. */
const REGRESSION_ALPHA = 0.01;

const logFactorials: number[] = [0];
function logFactorial(n: number): number {
  for (let i = logFactorials.length; i <= n; i++) logFactorials.push(logFactorials[i - 1] + Math.log(i));
  return logFactorials[n];
}

/** P(at least `after` of the failures fall in the second sample), given both samples' totals: one-sided Fisher exact. */
export function riseP(before: number, beforeRuns: number, after: number, afterRuns: number): number {
  const failures = before + after;
  const total = beforeRuns + afterRuns;
  const logChoose = (n: number, k: number) => logFactorial(n) - logFactorial(k) - logFactorial(n - k);
  let p = 0;
  for (let k = after; k <= Math.min(failures, afterRuns); k++) {
    p += Math.exp(logChoose(afterRuns, k) + logChoose(beforeRuns, failures - k) - logChoose(total, failures));
  }
  return Math.min(1, p);
}

function judge(testId: string, baseline: ReproResult, after: ReproResult, asked: number, required: string[]): Verdict {
  const targetFailures = after.failures.get(testId) ?? 0;
  const ranIn = (id: string) => after.ran.get(id) ?? 0;
  const before = (id: string) => baseline.failures.get(id) ?? 0;
  const others = [...after.failures].filter(([id]) => id !== testId);
  const newlyFailing = others.filter(([id]) => before(id) === 0).map(([id]) => id);
  // Rates compared by cross-multiplying, so no rounding decides a borderline case.
  const worse = others
    .filter(
      ([id, n]) =>
        before(id) > 0 &&
        n * baseline.runs - before(id) * after.runs > REGRESSION_RISE * after.runs * baseline.runs &&
        riseP(before(id), baseline.runs, n, after.runs) < REGRESSION_ALPHA,
    )
    .map(([id]) => id);
  const verdict = (reason: string | null): Verdict => ({ reason, targetFailures, regressions: [...newlyFailing, ...worse] });
  const stopped = required.filter((id) => id !== testId && ranIn(id) < after.runs);

  if (after.crashed > 0) return verdict(`${after.crashed} of ${asked} runs crashed or hit the time cap`);
  if (ranIn(testId) < after.runs || after.runs === 0) return verdict(`the test ran in only ${ranIn(testId)} of ${after.runs} runs after the change`);
  if (stopped.length) return verdict(`tests that ran in every run before no longer do: ${stopped.map((id) => `${id} (${ranIn(id)} of ${after.runs})`).join(', ')}`);
  if (targetFailures > 0) return verdict(`the test still failed ${targetFailures} of ${after.runs} runs (before: ${before(testId)} of ${baseline.runs})`);
  if (newlyFailing.length) return verdict(`tests that never failed before now fail: ${newlyFailing.join(', ')}`);
  if (worse.length) {
    const rates = worse.map((id) => `${id} (${before(id)} of ${baseline.runs} before, ${after.failures.get(id)} of ${after.runs} after)`);
    return verdict(`tests fail more often than before: ${rates.join(', ')}`);
  }
  const moreUnhandled = baseline.unhandled === 0 ? after.unhandled > 0 : riseP(baseline.unhandled, baseline.runs, after.unhandled, after.runs) < REGRESSION_ALPHA;
  if (moreUnhandled) {
    return verdict(`the change introduced unhandled errors, in ${after.unhandled} of ${after.runs} runs (before: ${baseline.unhandled} of ${baseline.runs})`);
  }
  return verdict(null);
}

async function inFreshCopy<T>(options: InvestigateOptions, patch: string, use: (dir: string) => Promise<T>): Promise<{ value: T } | { error: string }> {
  const fresh = createWorkspace(options.repoDir, options.hide);
  try {
    try {
      fresh.apply(patch);
    } catch (error) {
      return { error: (error as Error).message };
    }
    return { value: await use(fresh.dir) };
  } finally {
    fresh.dispose();
  }
}

function lastPatch(ws: Workspace): string | null {
  try {
    return ws.diff().patch || null;
  } catch {
    return null;
  }
}

function blankAttempt(index: number, turn: AgentTurn, report: AgentReport | null): Attempt {
  return { index, verified: false, reason: '', changedFiles: [], targetFailures: null, verifyRuns: null, confirmFailures: null, confirmRuns: null, regressions: [], costUsd: turn.costUsd, deniedTools: turn.deniedTools, report };
}

const TEST_PATH = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

export function whereOf(files: string[]): Where {
  const test = files.some((f) => TEST_PATH.test(f));
  const product = files.some((f) => !TEST_PATH.test(f));
  return test && product ? 'both' : test ? 'test' : 'product';
}

const RUNNER_CONFIG = /(^|\/)((vite|vitest|jest)\.(config|workspace)\.[cm]?[jt]s|vitest\.workspace(\.json)?)$/;
const RUNNER_CONFIG_LABEL = 'changes test runner config';

// Test helpers live outside test files, and a catch there swallows test failures just as well.
const TEST_HELPER_PATH = /(^|\/)(test|tests|__tests__|spec|fixtures|helpers?)\//;

// Loosened assertions are not on these lists: no pattern tells them apart from a real fix, so the pull request
// asks the reviewer to read the assertion diff instead.
const WEAKENING_ANYWHERE: [RegExp, string][] = [
  [/\b(retry|repeats)\s*[:(]/, 'adds retries'],
  [/\bvi\.setConfig\b/, RUNNER_CONFIG_LABEL],
];
const WEAKENING_IN_TESTS: [RegExp, string][] = [
  [/\.(skip|only|todo|fails)\b/, 'skips or narrows tests'],
  [/\b(testTimeout|hookTimeout)\b|\{\s*timeout\s*:/, 'raises a timeout'],
  [/\}\s*,\s*\d[\d_]{2,}\s*\)/, 'raises a timeout'],
  // A line that closes a test callback and passes anything as the third argument: `}, 9e9)`, `}, TIMEOUT);`.
  [/^\s*\}\s*,\s*[^)\s][^)]*\)\s*;?\s*$/, 'raises a timeout'],
];
const CATCH: [RegExp, string] = [/\bcatch\b/, 'wraps test code in try/catch'];

export function weakening(patch: string): string[] {
  const found = new Set<string>();
  let inTestFile = false;
  let inTestCode = false;
  for (const line of patch.split('\n')) {
    const header = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (header) {
      if (RUNNER_CONFIG.test(header[1]) || RUNNER_CONFIG.test(header[2])) found.add(RUNNER_CONFIG_LABEL);
      inTestFile = TEST_PATH.test(header[2]);
      inTestCode = inTestFile || TEST_HELPER_PATH.test(header[2]);
    } else if (line.startsWith('+') && !line.startsWith('+++ ')) {
      const added = line.slice(1);
      const rules = [...WEAKENING_ANYWHERE, ...(inTestFile ? WEAKENING_IN_TESTS : []), ...(inTestCode ? [CATCH] : [])];
      for (const [pattern, label] of rules) if (pattern.test(added)) found.add(label);
    }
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
- Never make the test pass by weakening it: no skip, no retries, no longer timeouts, no try/catch around test code, no looser assertions, no deleting or skipping any test, no changes to the test runner config.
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
