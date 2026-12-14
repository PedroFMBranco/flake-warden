import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { localFile, mayWrite } from '../config.ts';
import { historyByTest } from '../history.ts';
import { PROPOSE_DEFAULTS, proposeQuarantine, parseQuarantine, QUARANTINE_PATH, type QuarantineEntry } from '../quarantine.ts';
import { testKey } from '../report.ts';
import { openIssuesByKey } from '../sync.ts';
import { historyOptions, historyUsage, loadConfig, loadDetection } from './input.ts';
import { chooseWriter, writerOptions, writerUsage } from './writer.ts';

export const summary = 'propose quarantine additions and removals as a pull request';

export const usage = `usage:
  flake-warden quarantine --history out/history.jsonl [--dry-run]
  GITHUB_TOKEN=... flake-warden quarantine --github owner/repo --live

Needs level quarantine or higher in .flaky/config.yml, read from the --github repository's default branch,
or from --repo-dir with --history. A dry run unless --live is given. Never writes to the default branch.

options:
  --live                       open a real pull request (needs GITHUB_TOKEN)
  --min-quarantine-failures N  failures before a flaky test may be quarantined (default ${PROPOSE_DEFAULTS.minFailures})
  --max-share X                most of all tests the quarantine may hold (default ${PROPOSE_DEFAULTS.maxShare})
  --max-per-proposal N         most additions in one pull request (default ${PROPOSE_DEFAULTS.maxPerProposal})
  --min-runs-to-release N      stable runs before a quarantined test is released (default ${PROPOSE_DEFAULTS.minRunsToRelease})
${writerUsage}
${historyUsage}`;

export function quarantineFrom(text: string | null): QuarantineEntry[] {
  return text === null ? [] : parseQuarantine(text);
}

export function readQuarantine(repoDir: string): QuarantineEntry[] {
  return quarantineFrom(localFile(repoDir, QUARANTINE_PATH));
}

export async function run(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...historyOptions,
      ...writerOptions,
      live: { type: 'boolean', default: false },
      'min-quarantine-failures': { type: 'string', default: String(PROPOSE_DEFAULTS.minFailures) },
      'max-share': { type: 'string', default: String(PROPOSE_DEFAULTS.maxShare) },
      'max-per-proposal': { type: 'string', default: String(PROPOSE_DEFAULTS.maxPerProposal) },
      'min-runs-to-release': { type: 'string', default: String(PROPOSE_DEFAULTS.minRunsToRelease) },
    },
  });
  const decision = mayWrite(await loadConfig(values), 'quarantine', 'quarantine');
  if (!decision.write) {
    console.log(decision.reason);
    return;
  }

  const current = readQuarantine(values['repo-dir']);
  const { runs, detection } = await loadDetection(values);
  const writer = chooseWriter({ ...values, repo: values.repo ?? values.github }, values.live ? undefined : 'no --live');
  const openIssues = await openIssuesByKey(writer);
  const issues = new Map(
    detection.flaky.flatMap((f) => {
      const issue = openIssues.get(testKey(f.testId));
      return issue ? [[f.testId, issue.number] as const] : [];
    }),
  );

  const proposal = proposeQuarantine(detection, current, {
    today: new Date().toISOString().slice(0, 10),
    history: historyByTest(runs),
    issues,
    minFailures: Number(values['min-quarantine-failures']),
    maxShare: Number(values['max-share']),
    maxPerProposal: Number(values['max-per-proposal']),
    minRunsToRelease: Number(values['min-runs-to-release']),
  });
  if (proposal.additions.length === 0 && proposal.removals.length === 0) {
    console.log(`nothing to propose: ${current.length} quarantined, limit ${proposal.capacity} of ${proposal.totalTests} tests, ${proposal.heldBack.length} held back`);
    return;
  }

  // Named after the change, not the date, so re-running an unmerged proposal finds its open pull request.
  const change = [...proposal.additions.map((a) => `+${a.entry.test}`), ...proposal.removals.map((r) => `-${r.entry.test}`)].sort().join('\n');
  const pr = await writer.openPullRequest({
    branch: `flake-warden/quarantine-${createHash('sha1').update(change).digest('hex').slice(0, 8)}`,
    files: [{ path: QUARANTINE_PATH, content: proposal.content }],
    commitMessage: proposal.title,
    title: proposal.title,
    body: proposal.body,
    draft: false,
  });
  console.log(`${pr.created ? 'opened' : 'already open'} pull request #${pr.number} (${writer.describe}): ${proposal.title}`);
}
