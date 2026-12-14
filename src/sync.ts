// One open issue per flaky or broken test, found again by the marker at the top of its body.
// Never closes an issue: a test that stopped being flaky is reported in the summary instead.

import { BROKEN_LABEL, FLAKY_LABEL, parseMarker, type IssueDraft } from './report.ts';
import type { GitHubWriter, Issue } from './sinks/github.ts';

export interface SyncResult {
  created: Issue[];
  updated: Issue[];
  unchanged: Issue[];
}

// Every open issue is searched, not only labelled ones: GitHub drops labels when the token lacks push access,
// and a flaky test that turns broken must update its issue instead of opening a second one.
export async function openIssuesByKey(writer: GitHubWriter): Promise<Map<string, Issue>> {
  const byKey = new Map<string, Issue>();
  for (const issue of await writer.listOpenIssues()) {
    const key = parseMarker(issue.body)?.key;
    const known = key && byKey.get(key);
    if (key && (!known || issue.number < known.number)) byKey.set(key, issue);
  }
  return byKey;
}

const CATEGORY_LABELS = [FLAKY_LABEL, BROKEN_LABEL];

const normalise = (body: string): string => body.replace(/\r\n/g, '\n').trimEnd();

export async function syncIssues(drafts: readonly IssueDraft[], writer: GitHubWriter): Promise<SyncResult> {
  const open = await openIssuesByKey(writer);
  const result: SyncResult = { created: [], updated: [], unchanged: [] };
  for (const draft of drafts) {
    const existing = open.get(draft.key);
    if (!existing) {
      result.created.push(await writer.createIssue({ title: draft.title, body: draft.body, labels: draft.labels }));
    } else if (parseMarker(existing.body)?.kind !== draft.kind) {
      // The category changed (flaky to broken or back). Swap only our label: a human's labels stay.
      const labels = [...existing.labels.filter((l) => !CATEGORY_LABELS.includes(l)), ...draft.labels];
      await writer.updateIssue(existing.number, { title: draft.title, body: draft.body, labels });
      result.updated.push({ ...existing, title: draft.title, body: draft.body, labels });
    } else if (normalise(existing.body) !== normalise(draft.body)) {
      // The title is left alone, so a human's edit to it survives.
      await writer.updateIssue(existing.number, { body: draft.body });
      result.updated.push({ ...existing, body: draft.body });
    } else {
      result.unchanged.push(existing);
    }
  }
  return result;
}
