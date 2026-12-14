import type { GitHubWriter, Issue } from '../sinks/github.ts';

export interface FakeWriter extends GitHubWriter {
  issues: Issue[];
  writes: string[];
}

export function fakeWriter(seed: Issue[] = []): FakeWriter {
  const issues = seed.map((i) => ({ ...i }));
  const writes: string[] = [];
  return {
    describe: 'fake',
    issues,
    writes,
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
    async comment(number) {
      writes.push(`comment #${number}`);
    },
    async openFilePullRequest(pr) {
      writes.push(`pr ${pr.branch}`);
      return { number: 99, url: '', created: true };
    },
  };
}
