import type { FilesPullRequest, GitHubWriter, Issue } from '../sinks/github.ts';

export interface FakeWriter extends GitHubWriter {
  issues: Issue[];
  writes: string[];
  pulls: FilesPullRequest[];
  comments: { number: number; body: string }[];
}

export function fakeWriter(seed: Issue[] = []): FakeWriter {
  const issues = seed.map((i) => ({ ...i }));
  const writes: string[] = [];
  const pulls: FilesPullRequest[] = [];
  const comments: { number: number; body: string }[] = [];
  return {
    describe: 'fake',
    issues,
    writes,
    pulls,
    comments,
    async listOpenIssues() {
      return issues.map((i) => ({ ...i }));
    },
    async createIssue(issue) {
      const created = { number: Math.max(0, ...issues.map((i) => i.number)) + 1, ...issue, url: '' };
      issues.push(created);
      writes.push(`create #${created.number}`);
      return created;
    },
    async updateIssue(number, change) {
      Object.assign(issues.find((i) => i.number === number)!, change);
      writes.push(`update #${number}`);
    },
    async comment(number, body) {
      comments.push({ number, body });
      writes.push(`comment #${number}`);
    },
    async addLabels(number, labels) {
      const issue = issues.find((i) => i.number === number)!;
      issue.labels = [...new Set([...issue.labels, ...labels])];
      writes.push(`label #${number} ${labels.join(',')}`);
    },
    async openPullRequest(pr) {
      pulls.push(pr);
      writes.push(`pr ${pr.branch}`);
      return { number: 99, url: '', created: true };
    },
  };
}
