// Everything flake-warden writes to GitHub goes through GitHubWriter. Two implementations: the REST client,
// and a dry run that writes each action as files under out/github/ instead.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiBase, encodePath, githubHeaders } from '../sources/github.ts';

export interface Issue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  url: string;
}

export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
}

/** Only the fields given change. `labels` replaces the whole set, as the REST API does. */
export type IssueChange = Partial<NewIssue>;

export interface FileContent {
  path: string;
  content: string;
}

/** A pull request that writes whole files, on its own branch cut from the default branch head. */
export interface FilesPullRequest {
  branch: string;
  files: FileContent[];
  commitMessage: string;
  title: string;
  body: string;
  draft: boolean;
}

export interface PullRequest {
  number: number;
  url: string;
  /** False when an open pull request from the same branch already existed. */
  created: boolean;
}

export interface GitHubWriter {
  describe: string;
  /** Every open issue, pull requests left out. */
  listOpenIssues(): Promise<Issue[]>;
  createIssue(issue: NewIssue): Promise<Issue>;
  updateIssue(number: number, change: IssueChange): Promise<void>;
  /** Pull requests are issues too, so this comments on either. */
  comment(number: number, body: string): Promise<void>;
  /** Adds to the labels already there. */
  addLabels(number: number, labels: string[]): Promise<void>;
  openPullRequest(pr: FilesPullRequest): Promise<PullRequest>;
}

interface RestIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  labels: (string | { name?: string })[];
  pull_request?: unknown;
}

const PAGE = 100;

export function githubWriter(token: string, repo: string, options: { base?: string; fetch?: typeof fetch } = {}): GitHubWriter {
  const base = options.base ?? apiBase();
  const doFetch = options.fetch ?? fetch;
  const headers = { ...githubHeaders(token), 'content-type': 'application/json' };
  const owner = repo.split('/')[0];

  async function call<T>(method: string, path: string, body?: unknown, allow404 = false): Promise<T | undefined> {
    const response = await doFetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    if (allow404 && response.status === 404) return undefined;
    if (!response.ok) throw new Error(`GitHub ${response.status} for ${method} ${path}: ${(await response.text()).slice(0, 200)}`);
    return (await response.json()) as T;
  }
  const must = async <T>(method: string, path: string, body?: unknown): Promise<T> => (await call<T>(method, path, body))!;

  const toIssue = (i: RestIssue): Issue => ({
    number: i.number,
    title: i.title,
    body: i.body ?? '',
    labels: i.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? ''))),
    url: i.html_url,
  });

  return {
    describe: `GitHub ${repo}`,

    // docs.github.com/en/rest/issues/issues#list-repository-issues: the list includes pull requests, marked by `pull_request`.
    // No label filter and no page cap: an issue whose labels were dropped, or that sits past page 10, must
    // still be found by its marker, or the next report would open a duplicate.
    async listOpenIssues() {
      const issues: Issue[] = [];
      for (let page = 1; ; page++) {
        const batch = await must<RestIssue[]>('GET', `/repos/${repo}/issues?state=open&per_page=${PAGE}&page=${page}`);
        issues.push(...batch.filter((i) => i.pull_request === undefined).map(toIssue));
        if (batch.length < PAGE) return issues;
      }
    },

    async createIssue(issue) {
      return toIssue(await must<RestIssue>('POST', `/repos/${repo}/issues`, { title: issue.title, body: issue.body, labels: issue.labels }));
    },

    async updateIssue(number, change) {
      await must('PATCH', `/repos/${repo}/issues/${number}`, change);
    },

    async comment(number, body) {
      await must('POST', `/repos/${repo}/issues/${number}/comments`, { body });
    },

    // docs.github.com/en/rest/issues/labels#add-labels-to-an-issue: appends; PUT would replace them all.
    async addLabels(number, labels) {
      await must('POST', `/repos/${repo}/issues/${number}/labels`, { labels });
    },

    async openPullRequest(pr) {
      const { default_branch: baseBranch } = await must<{ default_branch: string }>('GET', `/repos/${repo}`);
      if (pr.branch === baseBranch) throw new Error(`refusing to write to the default branch ${baseBranch}`);

      // docs.github.com/en/rest/pulls/pulls#list-pull-requests: `head` filters as owner:branch.
      const open = await must<{ number: number; html_url: string }[]>(
        'GET',
        `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${pr.branch}`)}&base=${encodeURIComponent(baseBranch)}`,
      );
      if (open.length > 0) return { number: open[0].number, url: open[0].html_url, created: false };

      // docs.github.com/en/rest/git/refs: GET takes heads/<branch> in the path, POST takes the full refs/heads/<branch>.
      const branchRef = await call('GET', `/repos/${repo}/git/ref/heads/${encodePath(pr.branch)}`, undefined, true);
      if (!branchRef) {
        const head = await must<{ object: { sha: string } }>('GET', `/repos/${repo}/git/ref/heads/${encodePath(baseBranch)}`);
        await must('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${pr.branch}`, sha: head.object.sha });
      }

      // docs.github.com/en/rest/repos/contents#create-or-update-file-contents: `sha` of the replaced blob is
      // required when the file exists; `branch` defaults to the default branch, so it is always sent.
      // One commit per file, in order: each PUT moves the branch head the next one builds on.
      for (const file of pr.files) {
        const existing = await call<{ sha: string }>('GET', `/repos/${repo}/contents/${encodePath(file.path)}?ref=${encodeURIComponent(pr.branch)}`, undefined, true);
        await must('PUT', `/repos/${repo}/contents/${encodePath(file.path)}`, {
          message: pr.commitMessage,
          content: Buffer.from(file.content, 'utf8').toString('base64'),
          branch: pr.branch,
          ...(existing ? { sha: existing.sha } : {}),
        });
      }

      // docs.github.com/en/rest/pulls/pulls#create-a-pull-request: `draft` marks a draft pull request.
      const created = await must<{ number: number; html_url: string }>('POST', `/repos/${repo}/pulls`, {
        title: pr.title,
        head: pr.branch,
        base: baseBranch,
        body: pr.body,
        draft: pr.draft,
      });
      return { number: created.number, url: created.html_url, created: true };
    },
  };
}

type Action =
  | { action: 'createIssue'; number: number; title: string; labels: string[]; body: string; file: string }
  | { action: 'updateIssue'; number: number; change: IssueChange; file: string }
  | { action: 'comment'; number: number; body: string; file: string }
  | { action: 'addLabels'; number: number; labels: string[]; file: string }
  | { action: 'openPullRequest'; number: number; branch: string; paths: string[]; draft: boolean; title: string; body: string; file: string };

/**
 * Writes every action under `dir` and reads its own earlier issues back as open issues, so a second dry run
 * sees what the first one "created", the same way a second real run would.
 */
export function dryRunWriter(dir: string): GitHubWriter {
  const log = join(dir, 'actions.jsonl');
  const actions = (): Action[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Action) : []);
  const record = (action: Action, file: string, text: string): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), text);
    appendFileSync(log, JSON.stringify(action) + '\n');
  };
  const nextNumber = (): number => Math.max(0, ...actions().map((a) => a.number)) + 1;
  const issues = (): Map<number, Issue> => {
    const byNumber = new Map<number, Issue>();
    for (const a of actions()) {
      if (a.action === 'createIssue') byNumber.set(a.number, { number: a.number, title: a.title, body: a.body, labels: a.labels, url: `dry-run#${a.number}` });
      if (a.action === 'updateIssue') Object.assign(byNumber.get(a.number)!, a.change);
      if (a.action === 'addLabels') {
        const issue = byNumber.get(a.number)!;
        issue.labels = [...new Set([...issue.labels, ...a.labels])];
      }
    }
    return byNumber;
  };
  const issueFile = (issue: Issue): string => `# ${issue.title}\n\nLabels: ${issue.labels.join(', ')}\n\n---\n\n${issue.body}`;

  return {
    describe: `dry run, writing to ${dir}`,

    async listOpenIssues() {
      return [...issues().values()];
    },

    async createIssue(issue) {
      const number = nextNumber();
      const file = `issue-${number}.md`;
      const created = { number, ...issue, url: `dry-run#${number}` };
      record({ action: 'createIssue', number, title: issue.title, labels: issue.labels, body: issue.body, file }, file, issueFile(created));
      return created;
    },

    async updateIssue(number, change) {
      const issue = issues().get(number);
      if (!issue) throw new Error(`dry run has no issue #${number}`);
      const file = `issue-${number}.md`;
      record({ action: 'updateIssue', number, change, file }, file, issueFile({ ...issue, ...change }));
    },

    async comment(number, body) {
      const count = actions().filter((a) => a.action === 'comment' && a.number === number).length;
      const file = `comment-${number}-${count + 1}.md`;
      record({ action: 'comment', number, body, file }, file, body);
    },

    async addLabels(number, labels) {
      const issue = issues().get(number);
      if (!issue) throw new Error(`dry run has no issue #${number}`);
      const file = `issue-${number}.md`;
      record({ action: 'addLabels', number, labels, file }, file, issueFile({ ...issue, labels: [...new Set([...issue.labels, ...labels])] }));
    },

    async openPullRequest(pr) {
      const existing = actions().find((a) => a.action === 'openPullRequest' && a.branch === pr.branch);
      if (existing) return { number: existing.number, url: `dry-run#${existing.number}`, created: false };
      const number = nextNumber();
      const file = `pr-${number}.md`;
      const paths = pr.files.map((f) => f.path);
      const contents = pr.files.map((f) => `## New ${f.path}\n\n\`\`\`\n${f.content}\`\`\`\n`).join('\n');
      const text = `# ${pr.title}\n\n${pr.draft ? 'Draft. ' : ''}Branch: ${pr.branch}\nChanges: ${paths.join(', ')}\nCommit: ${pr.commitMessage}\n\n---\n\n${pr.body}\n${contents}`;
      record({ action: 'openPullRequest', number, branch: pr.branch, paths, draft: pr.draft, title: pr.title, body: pr.body, file }, file, text);
      return { number, url: `dry-run#${number}`, created: true };
    },
  };
}
