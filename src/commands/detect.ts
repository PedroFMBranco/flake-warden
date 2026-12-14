import { parseArgs } from 'node:util';
import type { Detection } from '../detect.ts';
import { hours, percent } from '../format.ts';
import { historyOptions, historyUsage, loadDetection } from './input.ts';

export const summary = 'sort tests into flaky, broken, watching and stable';

export const usage = `usage:
  flake-warden detect --history out/history.jsonl [--json]
  GITHUB_TOKEN=... flake-warden detect --github owner/repo [--days 14] [--json]

options:
${historyUsage}`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { ...historyOptions, json: { type: 'boolean', default: false } } });
  const { detection } = await loadDetection(values);
  if (values.json) console.log(JSON.stringify(detection, null, 2));
  else print(detection);
}

function print(d: Detection): void {
  console.log(`${d.runs} runs from ${d.from ?? '-'} to ${d.to ?? '-'}`);
  console.log(`${d.flaky.length} flaky, ${d.broken.length} broken, ${d.stable.length} stable, ${d.watching.length} watching\n`);
  if (d.flaky.length) {
    const hasReruns = d.rerunAttempts > 0;
    console.log(hasReruns ? 'flaky, most expensive first' : 'flaky, most failures first (no re-runs in this history, so no hours lost)');
    for (const f of d.flaky) {
      const cost = hasReruns ? `, ${f.rerunFlips} re-run flip(s), ${hours(f.rerunCostMs)} lost to re-runs` : '';
      console.log(`  ${f.testId}`);
      console.log(`    ${f.failures}/${f.runs} failed (${percent(f.failRate)}) on ${f.mixedCommits} commit(s)${cost}`);
      if (f.lastFailure) console.log(`    last: ${f.lastFailure.message.split('\n')[0].slice(0, 120)}`);
    }
  }
  if (d.broken.length) {
    console.log(`\nbroken: failed every run on its newest commit`);
    for (const b of d.broken) console.log(`  ${b.testId} (${b.runs} runs on ${b.commit.slice(0, 12)})`);
  }
  if (d.watching.length) {
    console.log(`\nwatching: failed, but not enough evidence yet`);
    for (const id of d.watching) console.log(`  ${id}`);
  }
}
