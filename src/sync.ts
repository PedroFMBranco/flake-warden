// One open issue per flaky or broken test, found again by the marker at the top of its body.
// Never closes an issue: a test that stopped being flaky is reported in the summary instead.

import { BROKEN_LABEL, FLAKY_LABEL, markerKey, type IssueDraft } from './report.ts';
import type { GitHubWriter, Issue } from './sinks/github.ts';

export interface SyncResult {
  created: Issue[];
  updated: Issue[];
  unchanged: Issue[];
}

// Both labels are searched, so a flaky test that turns broken updates its issue instead of opening a second one.
export async function openIssuesByKey(writer: GitHubWriter): Promise<Map<string, Issue>> {
  const byKey = new Map<string, Issue>();
  for (const label of [FLAKY_LABEL, BROKEN_LABEL]) {
    for (const issue of await writer.listOpenIssues(label)) {
      const key = markerKey(issue.body);
      const known = key && byKey.get(key);
      if (key && (!known || issue.number < known.number)) byKey.set(key, issue);
    }
  }
  return byKey;
}

const normalise = (body: string): string => body.replace(/\r\n/g, '\n').trimEnd();

export async function syncIssues(drafts: readonly IssueDraft[], writer: GitHubWriter): Promise<SyncResult> {
  const open = await openIssuesByKey(writer);
  const result: SyncResult = { created: [], updated: [], unchanged: [] };
  for (const draft of drafts) {
    const existing = open.get(draft.key);
    if (!existing) {
      const created = await writer.createIssue({ title: draft.title, body: draft.body, labels: draft.labels });
      // GitHub drops labels silently without push access. The next run could not find this issue and would open it again.
      const dropped = draft.labels.filter((l) => !created.labels.includes(l));
      if (dropped.length > 0) throw new Error(`issue #${created.number} was created without label(s) ${dropped.join(', ')}; give the token push access before the next report`);
      result.created.push(created);
    } else if (normalise(existing.body) !== normalise(draft.body)) {
      await writer.updateIssueBody(existing.number, draft.body);
      result.updated.push({ ...existing, body: draft.body });
    } else {
      result.unchanged.push(existing);
    }
  }
  return result;
}
