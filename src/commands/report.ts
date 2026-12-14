import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_PATH, configFrom, mayWrite } from '../config.ts';
import type { Detection } from '../detect.ts';
import { historyByTest } from '../history.ts';
import { reportInput } from '../html/load.ts';
import { renderHtmlReport } from '../html/report.ts';
import { issueDrafts, parseMarker, testKey, weeklySummary } from '../report.ts';
import type { Issue } from '../sinks/github.ts';
import { syncIssues } from '../sync.ts';
import { historyOptions, historyUsage, loadDetection, repoFiles } from './input.ts';
import { writeTarget, writerFor, writerOptions, writerUsage } from './writer.ts';

export const summary = 'open or update one issue per flaky or broken test, and write the summary';

export const usage = `usage:
  flake-warden report --history out/history.jsonl [--dry-run] [--html]
  GITHUB_TOKEN=... flake-warden report --github owner/repo [--days 14] [--html]

Writes <out>/summary.md, and <out>/detection.json for the next report's --previous.
With --html it also writes <out>/report.html.
.flaky/config.yml is read from the default branch of the repository it writes to, or of the --github
repository; only a dry run on --history reads it from --repo-dir.

options:
  --previous FILE       detection.json from an earlier report, for newly and no-longer flaky tests
  --html                also write <out>/report.html: one self-contained page, with patterns mined when the
                        history has run order and results from <out>/investigations/
${writerUsage}
${historyUsage}`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { ...historyOptions, ...writerOptions, previous: { type: 'string' }, html: { type: 'boolean', default: false } } });
  const target = writeTarget({ ...values, repo: values.repo ?? values.github });
  const files = await repoFiles(values, target);
  const decision = mayWrite(configFrom(await files(CONFIG_PATH)), 'report', 'observe');
  if (!decision.write) {
    console.log(decision.reason);
    return;
  }

  const { runs, records, detection } = await loadDetection(values);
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

  if (values.html) {
    const htmlFile = join(values.out, 'report.html');
    // A census tests the working tree and a pull request run tests a merge, so only a plain SHA names a commit.
    const newest = runs.filter((r) => /^[0-9a-f]{7,40}$/i.test(r.commit)).toSorted((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]?.commit;
    const input = reportInput({
      repo: values.github ?? values.repo ?? basename(resolve(values['repo-dir'])),
      runs,
      detection,
      ...(records ? { records } : {}),
      outDir: values.out,
      issues: issuesByTest(detection, [...result.created, ...result.updated, ...result.unchanged]),
      ...(newest ? { commit: newest.slice(0, 12) } : {}),
      generatedAt: new Date().toISOString(),
    });
    writeFileSync(htmlFile, renderHtmlReport(input));
    console.log(`html: ${htmlFile}`);
  }
}

function issuesByTest(detection: Detection, issues: Issue[]): Record<string, { number: number; url: string }> {
  const byKey = new Map(issues.map((i) => [parseMarker(i.body)?.key, i]));
  const result: Record<string, { number: number; url: string }> = {};
  for (const { testId } of [...detection.flaky, ...detection.broken]) {
    const issue = byKey.get(testKey(testId));
    if (issue) result[testId] = { number: issue.number, url: issue.url };
  }
  return result;
}
