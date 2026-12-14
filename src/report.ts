// Markdown for issues, the weekly summary and the note on a failing check. Pure: no I/O, no clock.

import { createHash } from 'node:crypto';
import type { BrokenTest, Detection, FlakyTest } from './detect.ts';
import type { Failure } from './observation.ts';
import { hours, percent } from './format.ts';
import type { TestHistory } from './history.ts';
import type { QuarantineEntry } from './quarantine.ts';

export const FLAKY_LABEL = 'flaky-test';
export const BROKEN_LABEL = 'broken-test';

export type IssueKind = 'flaky' | 'broken';

export interface IssueDraft {
  key: string;
  kind: IssueKind;
  title: string;
  body: string;
  labels: string[];
}

export interface IssueContext {
  detection: Detection;
  history: ReadonlyMap<string, TestHistory>;
}

// Markers written before the kind was recorded have none; those issues were opened as flaky.
const MARKER = /<!-- flake-warden:test=([0-9a-f]{12})(?: kind=(flaky|broken))? -->/;
const TOP_FLAKY = 10;

/** Depends only on the test id, so every report finds the same issue again. A renamed test gets a new issue. */
export function testKey(testId: string): string {
  return createHash('sha1').update(testId).digest('hex').slice(0, 12);
}

export function parseMarker(body: string): { key: string; kind: IssueKind } | undefined {
  const match = body.match(MARKER);
  return match ? { key: match[1], kind: (match[2] as IssueKind | undefined) ?? 'flaky' } : undefined;
}

function marker(testId: string, kind: IssueKind): string {
  return `<!-- flake-warden:test=${testKey(testId)} kind=${kind} -->`;
}

function splitTestId(testId: string): { file: string; name: string } {
  const at = testId.indexOf(' :: ');
  return at < 0 ? { file: '', name: testId } : { file: testId.slice(0, at), name: testId.slice(at + 4) };
}

// Failure text is test output: a fence longer than any backtick run in it keeps it from closing early.
function fenced(text: string, lang = 'text'): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

function code(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
}

// Inside a table a pipe would end the cell, even within a code span.
function row(key: string, value: string): string {
  return `| ${key} | ${value.replace(/\|/g, '\\|')} |`;
}

function title(prefix: string, testId: string): string {
  const { name } = splitTestId(testId);
  const full = `${prefix}: ${name}`;
  return full.length > 200 ? `${full.slice(0, 199)}…` : full;
}

function windowLine(d: Detection): string {
  return `${d.runs} runs from ${d.from ?? '-'} to ${d.to ?? '-'}`;
}

function failureSection(failure: Failure | undefined): string[] {
  if (!failure) return ['## Last failure', '', 'The CI report carried no failure message.'];
  return ['## Last failure', '', fenced([failure.message, ...failure.stack].join('\n'))];
}

function reproSection(testId: string): string[] {
  const { file, name } = splitTestId(testId);
  return ['## Reproduce', '', 'Run this one test many times, alone and inside its whole file:', '', fenced(`file: ${file}\ntest: ${name}`)];
}

export function issueFor(flaky: FlakyTest, context: IssueContext): IssueDraft {
  const { detection } = context;
  const hasReruns = detection.rerunAttempts > 0;
  const history = context.history.get(flaky.testId);
  const rows = [
    ['Test', code(flaky.testId)],
    ['Fail rate', `${percent(flaky.failRate)}: ${flaky.failures} of ${flaky.runs} runs failed`],
    ['Commits', `${flaky.mixedCommits} commit(s) where it both failed and passed`],
    ['Re-run flips', hasReruns ? String(flaky.rerunFlips) : 'no re-run data'],
    ['Hours lost to re-runs', hasReruns ? hours(flaky.rerunCostMs) : 'no re-run data'],
    ['First failure', history?.firstFailedAt ?? flaky.lastFailedAt],
    ['Last failure', flaky.lastFailedAt],
    ['Window', windowLine(detection)],
  ];
  const body = [
    marker(flaky.testId, 'flaky'),
    'flake-warden found this test flaky: it failed and passed on the same code.',
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => row(k, v)),
    '',
    ...failureSection(flaky.lastFailure),
    '',
    ...reproSection(flaky.testId),
    '',
    'flake-warden updates this issue on each report. It never closes it.',
  ];
  return { key: testKey(flaky.testId), kind: 'flaky', title: title('Flaky test', flaky.testId), body: body.join('\n') + '\n', labels: [FLAKY_LABEL] };
}

export function brokenIssueFor(broken: BrokenTest, context: IssueContext): IssueDraft {
  const history = context.history.get(broken.testId);
  const rows = [
    ['Test', code(broken.testId)],
    ['Failed', `every one of ${broken.runs} runs on commit ${code(broken.commit.slice(0, 12))}`],
    ['First failure', history?.firstFailedAt ?? '-'],
    ['Last failure', history?.lastFailedAt ?? '-'],
    ['Window', windowLine(context.detection)],
  ];
  const body = [
    marker(broken.testId, 'broken'),
    'flake-warden found this test broken: it failed every run on its newest commit. This is a real failure, not a flaky test.',
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([k, v]) => row(k, v)),
    '',
    ...failureSection(broken.lastFailure),
    '',
    ...reproSection(broken.testId),
    '',
    'flake-warden updates this issue on each report. It never closes it.',
  ];
  return { key: testKey(broken.testId), kind: 'broken', title: title('Broken test', broken.testId), body: body.join('\n') + '\n', labels: [BROKEN_LABEL] };
}

export function issueDrafts(context: IssueContext): IssueDraft[] {
  return [...context.detection.flaky.map((f) => issueFor(f, context)), ...context.detection.broken.map((b) => brokenIssueFor(b, context))];
}

function verdictOf(d: Detection, testId: string): string {
  if (d.flaky.some((f) => f.testId === testId)) return 'flaky';
  if (d.broken.some((b) => b.testId === testId)) return 'broken';
  if (d.watching.includes(testId)) return 'watching';
  if (d.stable.includes(testId)) return 'stable';
  return 'not seen';
}

export function weeklySummary(detection: Detection, previous?: Detection): string {
  const d = detection;
  const hasReruns = d.rerunAttempts > 0;
  const lost = d.flaky.reduce((sum, f) => sum + f.rerunCostMs, 0);
  const lines = [
    '# flake-warden summary',
    '',
    `${windowLine(d)}.`,
    `${d.flaky.length} flaky, ${d.broken.length} broken, ${d.watching.length} watching, ${d.stable.length} stable.`,
    hasReruns ? `Hours lost to re-runs: ${hours(lost)} over ${d.rerunAttempts} re-run attempt(s).` : 'Hours lost to re-runs: no re-run data in this window.',
    '',
  ];

  if (d.flaky.length > 0) {
    const top = d.flaky.toSorted((a, b) => b.rerunCostMs - a.rerunCostMs || b.failures - a.failures || (a.testId < b.testId ? -1 : 1));
    lines.push(hasReruns ? '## Top flaky tests by cost' : '## Top flaky tests by failures', '');
    lines.push('| Test | Fail rate | Re-run flips | Hours lost |', '|---|---|---|---|');
    for (const f of top.slice(0, TOP_FLAKY)) {
      const flips = hasReruns ? String(f.rerunFlips) : 'no re-run data';
      const cost = hasReruns ? hours(f.rerunCostMs) : 'no re-run data';
      lines.push(`| ${code(f.testId).replace(/\|/g, '\\|')} | ${percent(f.failRate)} (${f.failures}/${f.runs}) | ${flips} | ${cost} |`);
    }
    if (top.length > TOP_FLAKY) lines.push('', `${top.length - TOP_FLAKY} more flaky test(s) not shown.`);
    lines.push('');
  }

  if (d.broken.length > 0) {
    lines.push('## Broken', '');
    for (const b of d.broken) lines.push(`- ${code(b.testId)}: failed all ${b.runs} runs on ${code(b.commit.slice(0, 12))}`);
    lines.push('');
  }

  if (previous) {
    const before = new Set(previous.flaky.map((f) => f.testId));
    const now = new Set(d.flaky.map((f) => f.testId));
    const newly = [...now].filter((id) => !before.has(id)).sort();
    const gone = [...before].filter((id) => !now.has(id)).sort();
    lines.push('## Newly flaky', '');
    lines.push(...(newly.length > 0 ? newly.map((id) => `- ${code(id)}`) : ['None since the previous report.']), '');
    lines.push('## No longer flaky', '');
    lines.push(
      ...(gone.length > 0 ? gone.map((id) => `- ${code(id)}: now ${verdictOf(d, id)}. Its issue stays open for a human to close.`) : ['None since the previous report.']),
      '',
    );
  }
  return lines.join('\n');
}

type NoteKind = 'new' | 'broken' | 'flaky' | 'quarantined';
const NOTE_ORDER: NoteKind[] = ['new', 'broken', 'flaky', 'quarantined'];

/** Markdown for a failing CI check. `issueLinks` maps a test id to a link or `#123`, when known. */
export function checkNote(
  failedTestIds: readonly string[],
  detection: Detection,
  quarantine: readonly QuarantineEntry[],
  issueLinks: ReadonlyMap<string, string> = new Map(),
): string {
  const failed = [...new Set(failedTestIds)].sort();
  if (failed.length === 0) return '### flake-warden\n\nNo test failed.\n';

  const quarantined = new Map(quarantine.map((e) => [e.test, e]));
  const broken = new Set(detection.broken.map((b) => b.testId));
  const flaky = new Set(detection.flaky.map((f) => f.testId));
  const linkOf = (id: string): string | undefined => issueLinks.get(id) ?? (quarantined.get(id)?.issue ? `#${quarantined.get(id)!.issue}` : undefined);
  const kindOf = (id: string): NoteKind => (quarantined.has(id) ? 'quarantined' : broken.has(id) ? 'broken' : flaky.has(id) ? 'flaky' : 'new');
  const describe: Record<NoteKind, (id: string) => string> = {
    new: () => 'new failure: look at this one',
    broken: (id) => `broken${linkOf(id) ? ` (${linkOf(id)})` : ''}: it fails every run on its newest commit`,
    flaky: (id) => `known flaky${linkOf(id) ? ` (${linkOf(id)})` : ''}`,
    quarantined: (id) =>
      `quarantined${linkOf(id) ? ` (${linkOf(id)})` : ''}: reported, does not block${broken.has(id) ? '. It is broken now, so take it out of the quarantine' : ''}`,
  };

  const sorted = failed.toSorted((a, b) => NOTE_ORDER.indexOf(kindOf(a)) - NOTE_ORDER.indexOf(kindOf(b)));
  const blocking = failed.filter((id) => !quarantined.has(id)).length;
  return [
    `### flake-warden: ${failed.length} failed test(s), ${blocking} blocking`,
    '',
    ...sorted.map((id) => `- ${code(id)}: ${describe[kindOf(id)](id)}`),
    '',
  ].join('\n');
}
