import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { CONFIG_PATH, readConfig } from '../config.ts';
import type { Detection } from '../detect.ts';
import { parseJUnit } from '../junit.ts';
import { testIdOf } from '../observation.ts';
import { gate } from '../quarantine.ts';
import { checkNote } from '../report.ts';
import { readQuarantine } from './quarantine.ts';

export const summary = 'fail the check only for failed tests that are not quarantined';

export const usage = `usage:
  flake-warden gate reports/junit.xml [more.xml...] [--note-file "$GITHUB_STEP_SUMMARY"]

Exits 1 when a test that is not in .flaky/quarantine.yml failed.

options:
  --repo-dir DIR      checkout that holds .flaky/ (default .)
  --note-file FILE    also append the note markdown to FILE
  --detection FILE    output of \`detect --json\`, to mark known flaky and broken tests`;

const EMPTY: Detection = { runs: 0, from: null, to: null, rerunAttempts: 0, flaky: [], broken: [], stable: [], watching: [] };

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'repo-dir': { type: 'string', default: '.' },
      'note-file': { type: 'string' },
      detection: { type: 'string' },
    },
  });
  if (positionals.length === 0) throw new UsageError();

  const failed = positionals.flatMap((file) =>
    parseJUnit(readFileSync(file, 'utf8'))
      .filter((c) => c.outcome === 'failed')
      .map((c) => testIdOf(c.file, c.name)),
  );

  // A human merged quarantine.yml, so it applies at every level. Switching the tool off gives back plain CI.
  const config = readConfig(values['repo-dir']);
  const honoured = config.enabled;
  const listed = readQuarantine(values['repo-dir']);
  const quarantine = honoured ? listed : [];
  const detection = values.detection ? (JSON.parse(readFileSync(values.detection, 'utf8')) as Detection) : EMPTY;

  let note = checkNote(failed, detection, quarantine);
  if (!honoured && listed.length > 0) {
    note += `\nThe quarantine is not applied because flake-warden is switched off in ${CONFIG_PATH}, so every failure blocks.\n`;
  }
  console.log(note);
  if (values['note-file']) appendFileSync(values['note-file'], note);

  const { blocking } = gate(failed, quarantine);
  if (blocking.length > 0) process.exitCode = 1;
}
