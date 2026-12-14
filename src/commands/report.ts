import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_PATH, configFrom, mayWrite } from '../config.ts';
import type { Detection } from '../detect.ts';
import { historyByTest } from '../history.ts';
import { issueDrafts, weeklySummary } from '../report.ts';
import { syncIssues } from '../sync.ts';
import { historyOptions, historyUsage, loadDetection, repoFiles } from './input.ts';
import { writeTarget, writerFor, writerOptions, writerUsage } from './writer.ts';

export const summary = 'open or update one issue per flaky or broken test, and write the summary';

export const usage = `usage:
  flake-warden report --history out/history.jsonl [--dry-run]
  GITHUB_TOKEN=... flake-warden report --github owner/repo [--days 14]

Writes <out>/summary.md, and <out>/detection.json for the next report's --previous.
.flaky/config.yml is read from the default branch of the repository it writes to, or of the --github
repository; only a dry run on --history reads it from --repo-dir.

options:
  --previous FILE       detection.json from an earlier report, for newly and no-longer flaky tests
${writerUsage}
${historyUsage}`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { ...historyOptions, ...writerOptions, previous: { type: 'string' } } });
  const target = writeTarget({ ...values, repo: values.repo ?? values.github });
  const files = await repoFiles(values, target);
  const decision = mayWrite(configFrom(await files(CONFIG_PATH)), 'report', 'observe');
  if (!decision.write) {
    console.log(decision.reason);
    return;
  }

  const { runs, detection } = await loadDetection(values);
  const previous = values.previous && existsSync(values.previous) ? (JSON.parse(readFileSync(values.previous, 'utf8')) as Detection) : undefined;
  const writer = writerFor(target, values.out);

  const result = await syncIssues(issueDrafts({ detection, history: historyByTest(runs) }), writer);
  console.log(`issues (${writer.describe}): ${result.created.length} created, ${result.updated.length} updated, ${result.unchanged.length} unchanged`);
  for (const issue of [...result.created, ...result.updated]) console.log(`  #${issue.number} ${issue.title}`);

  mkdirSync(values.out, { recursive: true });
  const summaryFile = join(values.out, 'summary.md');
  writeFileSync(summaryFile, weeklySummary(detection, previous));
  writeFileSync(join(values.out, 'detection.json'), JSON.stringify(detection, null, 2) + '\n');
  console.log(`summary: ${summaryFile}`);
}
