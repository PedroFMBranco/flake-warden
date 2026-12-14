import type { Investigation } from './investigate.ts';

function minutes(ms: number): string {
  return `${(ms / 60_000).toFixed(1)} min`;
}

export function formatCost(usd: number | null): string {
  return usd === null ? 'an unknown amount' : `$${usd.toFixed(2)}`;
}

export function renderPullRequest(inv: Investigation): string {
  const fix = inv.attempts.find((a) => a.verified)!;
  return `## Fix flaky test

\`${inv.testId}\`

**Before:** failed ${inv.repro.failures} of ${inv.repro.runs} runs of \`${inv.repro.command}\`.
**After:** ${fix.reason}.
${inv.repro.verifyCapped ? `\n**Weaker guarantee:** the test failed so rarely that verification stopped at the cap of ${inv.repro.verifyRuns} runs, fewer than it takes to rule out luck at 5%. A change that fixes nothing could have passed them.\n` : ''}
**Cause:** ${fix.report?.cause || 'not stated by the agent'}

**Change:** ${fix.report?.summary || 'see the diff'} (${inv.where === 'test' ? 'test code' : inv.where === 'product' ? 'product code' : 'test and product code'}: ${fix.changedFiles.join(', ')})

${inv.patternReport ? `**Pattern report it started from:**\n\n${inv.patternReport}\n\n` : ''}Draft opened by flake-warden after ${inv.attempts.length} attempt(s), ${minutes(inv.durationMs)}, ${formatCost(inv.costUsd)}. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
`;
}

export function renderHandoff(inv: Investigation): string {
  const last = [...inv.attempts].reverse().find((a) => a.report)?.report;
  const lines = [
    `## Needs a human: \`${inv.testId}\``,
    '',
    `flake-warden stopped: ${inv.handoffReason.replace(/\.+$/, '')}.`,
    '',
    '### Reproduce',
    '',
    '```sh',
    inv.repro.command,
    '```',
    '',
    `Failed ${inv.repro.failures} of ${inv.repro.runs} runs, each with a new random test order.`,
    '',
    '### Pattern report',
    '',
    inv.patternReport?.trim() || 'Not available.',
    '',
    '### Attempts',
    '',
  ];
  if (inv.attempts.length === 0) lines.push('None: the agent did not run.');
  for (const a of inv.attempts) {
    const changed = a.changedFiles.length ? a.changedFiles.join(', ') : 'nothing';
    lines.push(`${a.index}. Changed ${changed}. ${a.report?.summary ? `${a.report.summary} ` : ''}Result: ${a.reason}.`);
  }
  lines.push('', '### Remaining hypotheses, most likely first', '');
  if (last?.hypotheses.length) last.hypotheses.forEach((h, i) => lines.push(`${i + 1}. ${h.text}${h.files.length ? ` (${h.files.join(', ')})` : ''}`));
  else lines.push('None given.');
  if (last?.ruledOut.length) lines.push('', '### Ruled out', '', ...last.ruledOut.map((r) => `- ${r}`));
  lines.push('', '### Failures', '');
  const distinct = [...new Map(inv.repro.samples.map((f) => [`${f.message}\n${f.stack.join('\n')}`, f])).values()];
  if (distinct.length === 0) lines.push('None captured.');
  for (const f of distinct) lines.push('```', f.message, ...f.stack, '```');
  if (inv.patch) lines.push('', '### Last attempted change (not verified)', '', '```diff', inv.patch.trim(), '```');
  lines.push('', `Spent ${minutes(inv.durationMs)} and ${formatCost(inv.costUsd)} over ${inv.attempts.length} attempt(s).`, '');
  return lines.join('\n');
}
