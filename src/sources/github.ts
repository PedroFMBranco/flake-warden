// Reads CI history from GitHub Actions: one Run per job attempt that uploaded a flake-warden artifact.
// The workflow names each artifact flake-warden-<attempt>-<job>, so a re-run never collides with the
// attempt before it, and the attempt number does not depend on how GitHub lists re-runs.

import { inflateRawSync } from 'node:zlib';
import { parseJUnit } from '../junit.ts';
import { testIdOf, type Run } from '../observation.ts';

export interface GitHubApi {
  json<T>(path: string): Promise<T>;
  /** Like json, but null when GitHub answers 404. */
  maybeJson<T>(path: string): Promise<T | null>;
  /** Downloads a zip archive and returns its text files by path. */
  files(path: string): Promise<Map<string, string>>;
}

export interface GitHubSourceOptions {
  repo: string;
  since: Date;
  artifactPrefix?: string;
}

interface WorkflowRun {
  id: number;
  head_sha: string;
  head_branch: string | null;
  event: string;
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  created_at: string;
}

interface Job {
  name: string;
  run_attempt: number;
  started_at: string;
  completed_at: string | null;
}

const PAGE = 100;
const MAX_PAGES = 10;
const VITEST_UNHANDLED = 'vitest unhandled errors';

export async function defaultBranch(api: GitHubApi, repo: string): Promise<string> {
  return (await api.json<{ default_branch: string }>(`/repos/${repo}`)).default_branch;
}

/** docs.github.com/en/rest/repos/contents#get-repository-content: a file comes back base64-encoded, a missing one as 404. */
export async function readRepoFile(api: GitHubApi, repo: string, path: string, ref: string): Promise<string | null> {
  const file = await api.maybeJson<{ content: string; encoding: string }>(`/repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`);
  if (!file) return null;
  if (file.encoding !== 'base64') throw new Error(`${path} on ${repo}@${ref}: unexpected encoding ${file.encoding}`);
  return Buffer.from(file.content, 'base64').toString('utf8');
}

export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** GitHub Actions sets GITHUB_API_URL, which also points at GitHub Enterprise Server. */
export function apiBase(): string {
  return process.env.GITHUB_API_URL ?? 'https://api.github.com';
}

// A pull_request run tests a merge of the head with the base, not head_sha, and two runs on one head can
// test different merges. Only attempts of the same run share that merge, so each run is its own code key.
function codeKey(run: WorkflowRun): string {
  return isPullRequest(run) ? `${run.head_sha}+merge-${run.id}` : run.head_sha;
}

function isPullRequest(run: WorkflowRun): boolean {
  return run.event === 'pull_request' || run.event === 'pull_request_target';
}

const BRANCH_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch']);

// Only these events test the branch itself. A pull request's head_branch is the contributor's branch, and a
// fork's own main must not pass for the default branch, so every other event gets a name no branch can have.
function branchOf(run: WorkflowRun): string | undefined {
  if (BRANCH_EVENTS.has(run.event)) return run.head_branch ?? undefined;
  return `${isPullRequest(run) ? 'pr' : run.event}:${run.head_branch ?? ''}`;
}

export async function runsFromGitHub(api: GitHubApi, options: GitHubSourceOptions): Promise<Run[]> {
  const prefix = options.artifactPrefix ?? 'flake-warden';
  const artifactName = new RegExp(`^${prefix}-(\\d+)-(.+)$`);
  const created = options.since.toISOString().slice(0, 10);
  const runs: Run[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const { workflow_runs } = await api.json<{ workflow_runs: WorkflowRun[] }>(
      `/repos/${options.repo}/actions/runs?status=completed&created=>=${created}&per_page=${PAGE}&page=${page}`,
    );
    for (const workflowRun of workflow_runs) {
      const { artifacts } = await api.json<{ artifacts: Artifact[] }>(
        `/repos/${options.repo}/actions/runs/${workflowRun.id}/artifacts?per_page=${PAGE}`,
      );
      const ours = artifacts.flatMap((a) => {
        const match = !a.expired && a.name.match(artifactName);
        return match ? [{ artifact: a, attempt: Number(match[1]), job: match[2] }] : [];
      });
      if (ours.length === 0) continue;

      const jobsByAttempt = new Map<number, Job[]>();
      for (const attempt of new Set(ours.map((o) => o.attempt))) {
        const { jobs } = await api.json<{ jobs: Job[] }>(
          `/repos/${options.repo}/actions/runs/${workflowRun.id}/attempts/${attempt}/jobs?per_page=${PAGE}`,
        );
        jobsByAttempt.set(attempt, jobs);
      }
      for (const { artifact, attempt, job } of ours) {
        const files = await api.files(`/repos/${options.repo}/actions/artifacts/${artifact.id}/zip`);
        const tests = [...files]
          .filter(([path]) => path.endsWith('.xml'))
          .flatMap(([, xml]) => parseJUnit(xml))
          .filter((c) => c.file !== VITEST_UNHANDLED)
          .map(({ file, name, ...rest }) => ({ testId: testIdOf(file, name), ...rest }));
        const branch = branchOf(workflowRun);
        runs.push({
          runId: `${workflowRun.id}/${job}`,
          attempt,
          commit: codeKey(workflowRun),
          job,
          ...(branch ? { branch } : {}),
          ...timing(jobsByAttempt.get(attempt)!, job, artifact.created_at),
          tests,
        });
      }
    }
    if (workflow_runs.length < PAGE) break;
    if (page === MAX_PAGES) console.warn(`stopped at ${MAX_PAGES * PAGE} workflow runs, the API's limit for one query; use fewer days`);
  }
  return runs;
}

// The job's own wall time when its display name is its id (no `name:` in the workflow), otherwise the
// span of every job in that attempt, otherwise nothing better than the artifact's upload time.
function timing(jobs: Job[], job: string, uploadedAt: string): { startedAt: string; durationMs: number } {
  const inAttempt = jobs.filter((j) => j.completed_at);
  const own = inAttempt.filter((j) => j.name === job);
  const span = own.length > 0 ? own : inAttempt;
  if (span.length === 0) return { startedAt: uploadedAt, durationMs: 0 };
  const start = Math.min(...span.map((j) => Date.parse(j.started_at)));
  const end = Math.max(...span.map((j) => Date.parse(j.completed_at!)));
  return { startedAt: new Date(start).toISOString(), durationMs: end - start };
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
}

export function githubApi(token: string, base = apiBase()): GitHubApi {
  const headers = githubHeaders(token);
  async function get(path: string, allow404 = false): Promise<Response | null> {
    const response = await fetch(`${base}${path}`, { headers });
    if (allow404 && response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub ${response.status} for ${path}: ${(await response.text()).slice(0, 200)}`);
    return response;
  }
  return {
    json: async (path) => (await get(path))!.json(),
    maybeJson: async (path) => (await (await get(path, true))?.json()) ?? null,
    files: async (path) => unzip(Buffer.from(await (await get(path))!.arrayBuffer())),
  };
}

/** What unzip inflates at most, over all the files it keeps, unless told otherwise. */
export const UNZIP_MAX_BYTES = 256 * 1024 * 1024;

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const FULL32 = 0xffffffff;

/**
 * The files of a zip archive by path, inflated in memory. A download cap bounds only the compressed bytes, so
 * inflating stops at maxBytes over all kept files: a small archive cannot expand without limit.
 * Sizes and offsets come from the central directory, since a streamed archive leaves them zero in each local header.
 */
export function unzip(archive: Buffer, options: { maxBytes?: number; keep?: (path: string) => boolean } = {}): Map<string, string> {
  const { maxBytes = UNZIP_MAX_BYTES, keep = () => true } = options;
  const end = archive.lastIndexOf(signature(END));
  if (end < 0 || end + 22 > archive.length) throw new Error('not a zip archive');
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  // Zip64 is needed only past 4 GB or 65535 files, far beyond any test-results download cap.
  if (count === 0xffff || at === FULL32) throw new Error('zip64 archives are not read');
  const files = new Map<string, string>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (archive.readUInt32LE(at) !== CENTRAL) throw new Error('not a zip archive: bad central directory');
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const compressed = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const extraLength = archive.readUInt16LE(at + 30);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + archive.readUInt16LE(at + 32);
    if (name.endsWith('/') || !keep(name)) continue;
    if (flags & 1) throw new Error(`${name} in the archive is encrypted`);
    if (compressed === FULL32 || local === FULL32) throw new Error('zip64 archives are not read');
    if (archive.readUInt32LE(local) !== LOCAL) throw new Error(`not a zip archive: bad local header for ${name}`);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = archive.subarray(start, start + compressed);
    const room = maxBytes - total;
    const tooBig = () => new Error(`the archive inflates to more than ${(maxBytes / 1024 / 1024).toFixed(1)} MB; not read`);
    let body: Buffer;
    if (method === 0) {
      body = data;
    } else if (method === 8) {
      try {
        body = inflateRawSync(data, { maxOutputLength: Math.max(room, 1) });
      } catch (error) {
        if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooBig();
        throw error;
      }
    } else {
      throw new Error(`${name} in the archive uses compression method ${method}, which is not read`);
    }
    if (body.length > room) throw tooBig();
    total += body.length;
    files.set(name, body.toString('utf8'));
  }
  return files;
}

function signature(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value);
  return b;
}
