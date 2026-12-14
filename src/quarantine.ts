// .flaky/quarantine.yml: tests whose failures are reported but do not block. Changed only by pull request.

import { parse, stringify } from 'yaml';
import type { Detection, FlakyTest } from './detect.ts';
import { hours, percent } from './format.ts';
import type { TestHistory } from './history.ts';

export interface QuarantineEntry {
  test: string;
  reason: string;
  issue?: number;
  /** YYYY-MM-DD */
  added: string;
}

export const QUARANTINE_PATH = '.flaky/quarantine.yml';

const HEADER = '# Managed by flake-warden. Change it only through a pull request that a human merges.\n';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = new Set(['test', 'reason', 'issue', 'added']);

function byTest(a: QuarantineEntry, b: QuarantineEntry): number {
  return a.test < b.test ? -1 : a.test > b.test ? 1 : 0;
}

export function parseQuarantine(text: string): QuarantineEntry[] {
  const raw: unknown = parse(text) ?? [];
  if (!Array.isArray(raw)) throw new Error(`${QUARANTINE_PATH}: expected a list of entries`);
  const seen = new Set<string>();
  const entries = raw.map((item: unknown, i): QuarantineEntry => {
    const where = `${QUARANTINE_PATH} entry ${i + 1}`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${where}: expected a mapping`);
    const { test, reason, issue, added } = item as Record<string, unknown>;
    const extra = Object.keys(item).filter((k) => !KEYS.has(k));
    if (extra.length > 0) throw new Error(`${where}: unknown key(s) ${extra.join(', ')}`);
    if (typeof test !== 'string' || test === '') throw new Error(`${where}: test must be a test id`);
    if (typeof reason !== 'string') throw new Error(`${where}: reason must be text`);
    if (issue !== undefined && !(Number.isInteger(issue) && (issue as number) > 0)) throw new Error(`${where}: issue must be an issue number`);
    if (typeof added !== 'string' || !DATE.test(added)) throw new Error(`${where}: added must be a YYYY-MM-DD date`);
    if (seen.has(test)) throw new Error(`${where}: ${test} is listed twice`);
    seen.add(test);
    return { test, reason, ...(issue !== undefined ? { issue: issue as number } : {}), added };
  });
  return entries.sort(byTest);
}

export function serialiseQuarantine(entries: readonly QuarantineEntry[]): string {
  const ordered = entries
    .toSorted(byTest)
    .map(({ test, reason, issue, added }) => ({ test, reason, ...(issue !== undefined ? { issue } : {}), added }));
  return HEADER + stringify(ordered, { lineWidth: 0 });
}

export interface GateResult {
  blocking: string[];
  ignored: string[];
}

/** A quarantined test still runs. Its failure is reported but does not block. */
export function gate(failedTestIds: readonly string[], quarantine: readonly QuarantineEntry[]): GateResult {
  const quarantined = new Set(quarantine.map((e) => e.test));
  const failed = [...new Set(failedTestIds)].sort();
  return { blocking: failed.filter((id) => !quarantined.has(id)), ignored: failed.filter((id) => quarantined.has(id)) };
}

export interface ProposeOptions {
  /** YYYY-MM-DD, written as `added` on new entries. */
  today: string;
  /** Per-test run counts. The detection only counts runs for flaky tests. */
  history: ReadonlyMap<string, TestHistory>;
  /** Open issue number per test id, when one exists. */
  issues?: ReadonlyMap<string, number>;
  minFailures?: number;
  maxShare?: number;
  maxPerProposal?: number;
  minRunsToRelease?: number;
}

export const PROPOSE_DEFAULTS = { minFailures: 3, maxShare: 0.05, maxPerProposal: 3, minRunsToRelease: 20 };

export interface Removal {
  entry: QuarantineEntry;
  why: string;
}

export interface Proposal {
  additions: { flaky: FlakyTest; entry: QuarantineEntry }[];
  removals: Removal[];
  /** Qualifying flaky tests left out because of the caps, most expensive first. */
  heldBack: FlakyTest[];
  capacity: number;
  totalTests: number;
  content: string;
  title: string;
  body: string;
}

export function proposeQuarantine(detection: Detection, current: readonly QuarantineEntry[], options: ProposeOptions): Proposal {
  const o = { ...PROPOSE_DEFAULTS, ...options };
  const quarantined = new Set(current.map((e) => e.test));
  const broken = new Set(detection.broken.map((b) => b.testId));
  const stable = new Set(detection.stable);

  const removals: Removal[] = current.flatMap((entry) => {
    if (broken.has(entry.test)) return [{ entry, why: 'it now fails every run on its newest commit, so it is broken and must block' }];
    const runs = o.history.get(entry.test)?.runs ?? 0;
    if (stable.has(entry.test) && runs >= o.minRunsToRelease) return [{ entry, why: `it passed all ${runs} runs in the window` }];
    return [];
  });

  const totalTests = detection.flaky.length + detection.broken.length + detection.stable.length + detection.watching.length;
  const capacity = Math.floor(totalTests * o.maxShare);
  const room = Math.max(0, Math.min(o.maxPerProposal, capacity - (current.length - removals.length)));
  const candidates = detection.flaky
    .filter((f) => !quarantined.has(f.testId) && !broken.has(f.testId) && f.failures >= o.minFailures)
    .toSorted((a, b) => b.rerunCostMs - a.rerunCostMs || b.failures - a.failures || (a.testId < b.testId ? -1 : 1));
  const additions = candidates.slice(0, room).map((flaky) => {
    const issue = o.issues?.get(flaky.testId);
    return {
      flaky,
      entry: { test: flaky.testId, reason: evidence(flaky, detection), ...(issue !== undefined ? { issue } : {}), added: o.today },
    };
  });

  const removed = new Set(removals.map((r) => r.entry.test));
  const next = [...current.filter((e) => !removed.has(e.test)), ...additions.map((a) => a.entry)];
  const proposal = { additions, removals, heldBack: candidates.slice(room), capacity, totalTests };
  return { ...proposal, content: serialiseQuarantine(next), title: titleOf(proposal), body: bodyOf(proposal, next.length, o.maxShare) };
}

function evidence(f: FlakyTest, d: Detection): string {
  const cost = d.rerunAttempts > 0 ? `, ${f.rerunFlips} re-run flip(s), ${hours(f.rerunCostMs)} lost to re-runs` : '';
  return `failed ${f.failures} of ${f.runs} runs (${percent(f.failRate)}) on ${f.mixedCommits} commit(s) where it also passed${cost}`;
}

type Summary = Pick<Proposal, 'additions' | 'removals' | 'heldBack' | 'capacity' | 'totalTests'>;

function titleOf(p: Summary): string {
  const parts = [
    p.additions.length > 0 ? `quarantine ${p.additions.length} flaky test(s)` : '',
    p.removals.length > 0 ? `release ${p.removals.length} test(s)` : '',
  ].filter(Boolean);
  return `flake-warden: ${parts.join(', ') || 'no change'}`;
}

function bodyOf(p: Summary, size: number, maxShare: number): string {
  const lines = ['This pull request changes `.flaky/quarantine.yml`. A quarantined test still runs. Its failure is reported but does not block a merge.', ''];
  if (p.additions.length > 0) {
    lines.push('## Added');
    for (const { entry } of p.additions) lines.push(`- \`${entry.test}\`: ${entry.reason}.${entry.issue ? ` Issue #${entry.issue}.` : ''}`);
    lines.push('');
  }
  if (p.removals.length > 0) {
    lines.push('## Removed');
    for (const { entry, why } of p.removals) lines.push(`- \`${entry.test}\`: ${why}. It was added on ${entry.added}.`);
    lines.push('');
  }
  lines.push('## Limits');
  lines.push(
    `The quarantine holds at most ${Math.round(maxShare * 100)}% of the ${p.totalTests} tests in the window, which is ${p.capacity}. After this change it holds ${size}.`,
  );
  if (p.heldBack.length > 0) {
    lines.push(`${p.heldBack.length} more flaky test(s) qualify but the limits hold them back: ${p.heldBack.map((f) => `\`${f.testId}\``).join(', ')}.`);
  }
  lines.push('', 'flake-warden never merges this. Merge it, change it, or close it.');
  return lines.join('\n') + '\n';
}
