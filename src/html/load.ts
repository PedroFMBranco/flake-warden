// Gathers what the HTML report shows from local files: the runs already loaded, the pattern miner when the
// history has run order, investigation results under <out>/investigations, and an eval results file.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Detection } from '../detect.ts';
import { outcomesByTest } from '../history.ts';
import type { Investigation } from '../investigate/investigate.ts';
import { firstWithoutRunOrder, mine, type MineRecord } from '../mine.ts';
import type { Run } from '../observation.ts';
import type { EvalRow, HtmlReportInput, InvestigationEntry } from './report.ts';

export interface ReportSources {
  repo: string;
  runs: readonly Run[];
  detection: Detection;
  /** Census records; the miner runs only when every one carries run order. */
  records?: readonly MineRecord[];
  /** The folder report.html goes to. Investigations are read from its investigations/ folder. */
  outDir: string;
  evalFile?: string;
  issues?: HtmlReportInput['issues'];
  commit?: string;
  generatedAt: string;
}

export function reportInput(s: ReportSources): HtmlReportInput {
  const minable = s.records && s.records.length > 0 && !firstWithoutRunOrder(s.records) ? [...s.records] : null;
  return {
    repo: s.repo,
    detection: s.detection,
    generatedAt: s.generatedAt,
    ...(s.commit ? { commit: s.commit } : {}),
    outcomes: outcomesByTest(s.runs),
    ...(minable ? { patterns: s.detection.flaky.map((f) => mine(minable, f.testId)) } : {}),
    investigations: readInvestigations(s.outDir),
    ...(s.issues ? { issues: s.issues } : {}),
    ...(s.evalFile && existsSync(s.evalFile) ? { evalRows: JSON.parse(readFileSync(s.evalFile, 'utf8')) as EvalRow[] } : {}),
  };
}

function readInvestigations(outDir: string): InvestigationEntry[] {
  const root = join(outDir, 'investigations');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, 'result.json')))
    .map((e) => {
      const result = JSON.parse(readFileSync(join(root, e.name, 'result.json'), 'utf8')) as Investigation;
      const relative = (file: string) => (existsSync(join(root, e.name, file)) ? `investigations/${e.name}/${file}` : undefined);
      const patchHref = relative('change.patch');
      const bodyHref = relative(result.outcome === 'handoff' ? 'handoff.md' : 'pull-request.md');
      return { result, ...(patchHref ? { patchHref } : {}), ...(bodyHref ? { bodyHref } : {}) };
    });
}
