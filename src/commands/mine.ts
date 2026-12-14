import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { detect } from '../detect.ts';
import { mine, PREREGISTERED, type PatternReport } from '../mine.ts';
import { readHistory, runsFromHistory } from '../sources/census.ts';

export const summary = 'compare failed and passed runs of flaky tests and report a pattern';

export const usage = `usage:
  flake-warden mine --history out/history.jsonl [--test <id>] [--json]

Without --test it runs detect first and mines every flaky test. The history needs run-order data
(positionInFile, previousTestId, startedAt), which census and the run-order reporter write.
A signal is reported at Holm-adjusted p < ${PREREGISTERED.alpha}.`;

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      history: { type: 'string' },
      test: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  if (!values.history) throw new UsageError();

  const records = readHistory(readFileSync(values.history, 'utf8'));
  const missing = records.find((r) => typeof r.positionInFile !== 'number' || typeof r.startedAt !== 'string' || r.previousTestId === undefined);
  if (missing) throw new Error(`${values.history} has no run-order data for ${missing.testId}; the miner needs positionInFile, previousTestId and startedAt`);

  const ids = values.test ? [values.test] : detect(runsFromHistory(records)).flaky.map((f) => f.testId);
  const reports = ids.map((id) => mine(records, id));
  if (values.json) console.log(JSON.stringify(reports, null, 2));
  else if (reports.length === 0) console.log('no flaky tests to mine');
  else for (const r of reports) print(r);
}

function print(r: PatternReport): void {
  console.log(`${r.testId}\n  ${r.verdict}, ${r.failures}/${r.runs} failed, ${r.hypothesesTested} hypotheses tested`);
  for (const s of r.signals) console.log(`  ${s.kind}  p=${s.pValue.toPrecision(2)}  ${s.detail}`);
  console.log(`  ${r.summary}\n`);
}
