import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { UsageError } from '../cli-error.ts';
import { CONFIG_PATH, configFrom, localFile } from '../config.ts';
import type { Detection } from '../detect.ts';
import { parseJUnit } from '../junit.ts';
import { testIdOf } from '../observation.ts';
import { gate, QUARANTINE_PATH } from '../quarantine.ts';
import { checkNote } from '../report.ts';
import { quarantineFrom } from './quarantine.ts';

export const summary = 'fail the check only for failed tests that are not quarantined';

export const usage = `usage:
  flake-warden gate reports/junit.xml [more.xml...] [--note-file "$GITHUB_STEP_SUMMARY"]

Exits 1 when a test that is not in .flaky/quarantine.yml failed, or when the reports hold no test results.

options:
  --repo-dir DIR      checkout that holds .flaky/ (default .)
  --quarantine-ref R  read .flaky/ as committed at git ref R instead of the working tree, so a
                      pull request cannot quarantine its own failures (for example origin/main)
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
      'quarantine-ref': { type: 'string' },
      detection: { type: 'string' },
    },
  });
  if (positionals.length === 0) throw new UsageError();

  const cases = positionals.flatMap((file) => parseJUnit(readFileSync(file, 'utf8')));
  if (cases.length === 0) throw new Error(`no test results found in ${positionals.join(', ')}`);
  const failed = cases.filter((c) => c.outcome === 'failed').map((c) => testIdOf(c.file, c.name));

  const repoDir = values['repo-dir'];
  const ref = values['quarantine-ref'];
  const read = (path: string) => (ref ? fileAtRef(repoDir, ref, path) : localFile(repoDir, path));
  // A human merged quarantine.yml, so it applies at every level. Switching the tool off gives back plain CI.
  const config = configFrom(read(CONFIG_PATH));
  const honoured = config.enabled;
  const listed = quarantineFrom(read(QUARANTINE_PATH));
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

/** The file as committed at `ref`, or null when it does not exist there. A ref that names no commit is an error. */
function fileAtRef(repoDir: string, ref: string, path: string): string | null {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  } catch {
    throw new Error(`--quarantine-ref ${ref} is not a commit in ${repoDir}`);
  }
  return git('ls-tree', '--name-only', ref, '--', path).trim() ? git('show', `${ref}:${path}`) : null;
}
