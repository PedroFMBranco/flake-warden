// What a finished investigation leaves on GitHub: a draft pull request for a verified fix, or a comment on
// the test's issue for a handoff. The writer decides whether that is GitHub or the dry run.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { testKey } from '../report.ts';
import type { FileContent, GitHubWriter } from '../sinks/github.ts';
import { openIssuesByKey } from '../sync.ts';
import type { Investigation } from './investigate.ts';
import { renderHandoff, renderPullRequest } from './render.ts';

export const NEEDS_HUMAN_LABEL = 'needs-human';

/** Reads a file as it is on the branch the pull request starts from; null when it does not exist there. */
export type ReadBase = (path: string) => Promise<string | null>;

export async function publishInvestigation(inv: Investigation, writer: GitHubWriter, readBase: ReadBase): Promise<string> {
  const key = testKey(inv.testId);
  if (inv.outcome === 'handoff') {
    const issue = (await openIssuesByKey(writer)).get(key);
    if (!issue) return `no open issue carries this test's marker, so the handoff was not posted; run report first`;
    await writer.comment(issue.number, renderHandoff(inv));
    await writer.addLabels(issue.number, [NEEDS_HUMAN_LABEL]);
    return `posted the handoff on issue #${issue.number} (${writer.describe}) and labelled it ${NEEDS_HUMAN_LABEL}`;
  }

  const patch = inv.patch!;
  const deleted = deletedPaths(patch);
  if (deleted.length) return `not published: the fix deletes or renames ${deleted.join(', ')}; open that pull request by hand`;
  const paths = inv.attempts.find((a) => a.verified)!.changedFiles;
  const base = new Map(await Promise.all(paths.map(async (path) => [path, await readBase(path)] as const)));
  const applied = applyPatch(patch, base);
  if ('refused' in applied) return `not published: ${applied.refused}`;
  const title = `flake-warden: fix flaky test ${inv.testId}`;
  // Named after the patch too, so a different fix never lands on the branch of an earlier, closed pull request.
  const pr = await writer.openPullRequest({
    branch: `flake-warden/fix-${key}-${createHash('sha1').update(patch).digest('hex').slice(0, 8)}`,
    files: applied.files,
    commitMessage: title,
    title,
    body: renderPullRequest(inv),
    draft: true,
  });
  return `${pr.created ? 'opened' : 'already open'}: draft pull request #${pr.number} (${writer.describe})`;
}

/** Paths the patch deletes. Patches are made without rename detection, so a rename is a delete and an add. */
export function deletedPaths(patch: string): string[] {
  return [...patch.matchAll(/^diff --git a\/(.+) b\/.+\ndeleted file mode/gm)].map((m) => m[1]);
}

/**
 * The patch applied to the files as they are on the default branch, not as they were in the checkout the agent
 * worked on, so a stale checkout cannot revert newer changes. Refused when the patch does not apply there.
 */
export function applyPatch(patch: string, base: Map<string, string | null>): { files: FileContent[] } | { refused: string } {
  const dir = mkdtempSync(join(tmpdir(), 'flake-warden-apply-'));
  try {
    for (const [path, content] of base) {
      if (content === null) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    try {
      execFileSync('git', ['apply', '--whitespace=nowarn'], { cwd: dir, input: patch, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      return { refused: `the fix does not apply to the default branch: ${String((error as { stderr?: Buffer }).stderr ?? error).trim()}` };
    }
    const missing = [...base.keys()].filter((path) => !existsSync(join(dir, path)));
    if (missing.length) return { refused: `the fix deletes or renames ${missing.join(', ')}; open that pull request by hand` };
    return { files: [...base.keys()].map((path) => ({ path, content: readFileSync(join(dir, path), 'utf8') })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
