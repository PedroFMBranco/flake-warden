// Runs one test file many times with shuffled order and counts failures per test.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJUnit } from '../junit.ts';
import { testIdOf, type Failure } from '../observation.ts';
import { scrubbedEnv } from './workspace.ts';

export const DEFAULT_TEST_COMMAND = 'npx vitest run {file} --sequence.shuffle --sequence.seed={seed} --reporter=junit --outputFile.junit={junit}';
export const DEFAULT_RUN_TIMEOUT_MS = 5 * 60_000;

const VITEST_UNHANDLED = 'vitest unhandled errors';

export interface ReproResult {
  runs: number;
  /** Failures per test id across the runs. */
  failures: Map<string, number>;
  /** Runs in which the test ran to a pass or a failure. Fewer than `runs` means it was skipped or removed. */
  ran: Map<string, number>;
  /** Runs in which the test was skipped instead of run. */
  skipped: Map<string, number>;
  samples: Map<string, Failure[]>;
  /** Runs that hit the time cap, or crashed before writing a report. */
  crashed: number;
  /** Runs whose report lists unhandled errors. */
  unhandled: number;
}

export interface Repro {
  run(file: string, runs: number, cwd: string): Promise<ReproResult>;
  command(file: string): string;
}

export interface ReproOptions {
  concurrency?: number;
  /** Time cap for one run of the command. */
  timeoutMs?: number;
}

export function vitestRepro(
  template = DEFAULT_TEST_COMMAND,
  { concurrency = Math.max(1, Math.floor(availableParallelism() / 2)), timeoutMs = DEFAULT_RUN_TIMEOUT_MS }: ReproOptions = {},
): Repro {
  return {
    command: (file) => template.replace('{file}', file).replace(' --sequence.seed={seed}', '').replace(/ --reporter=junit.*$/, ''),
    async run(file, runs, cwd) {
      const dir = mkdtempSync(join(tmpdir(), 'flake-warden-repro-'));
      const failures = new Map<string, number>();
      const skipped = new Map<string, number>();
      const samples = new Map<string, Failure[]>();
      const ran = new Map<string, number>();
      let completed = 0;
      let crashed = 0;
      let unhandled = 0;
      try {
        let next = 0;
        const worker = async () => {
          while (next < runs) {
            const index = next++;
            const junit = join(dir, `run-${index}.xml`);
            const seed = 1 + Math.floor(Math.random() * 2 ** 31);
            const command = template.replace('{file}', file).replace('{seed}', String(seed)).replace('{junit}', junit);
            let all;
            try {
              if (!(await sh(command, cwd, timeoutMs))) throw new Error('timed out');
              all = parseJUnit(readFileSync(junit, 'utf8'));
            } catch {
              crashed++;
              continue;
            }
            completed++;
            const cases = all.filter((c) => c.file !== VITEST_UNHANDLED);
            if (cases.length < all.length) unhandled++;
            for (const c of cases) {
              const id = testIdOf(c.file, c.name);
              if (c.outcome === 'skipped') {
                skipped.set(id, (skipped.get(id) ?? 0) + 1);
                continue;
              }
              ran.set(id, (ran.get(id) ?? 0) + 1);
              if (c.outcome !== 'failed') continue;
              failures.set(id, (failures.get(id) ?? 0) + 1);
              const list = samples.get(id) ?? [];
              if (list.length < 3 && c.failure) list.push(c.failure);
              samples.set(id, list);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, runs) }, worker));
        return { runs: completed, failures, ran, skipped, samples, crashed, unhandled };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Resolves false when the run hit the time cap. The whole process group is killed, so no test worker outlives it. */
function sh(command: string, cwd: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { cwd, env: scrubbedEnv(process.env), stdio: 'ignore', detached: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    }, timeoutMs);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(!timedOut);
    });
  });
}

/** Two batches of runs of the same file, counted as one. */
export function mergeRepro(a: ReproResult, b: ReproResult): ReproResult {
  const add = (x: Map<string, number>, y: Map<string, number>) => {
    const sum = new Map(x);
    for (const [id, n] of y) sum.set(id, (sum.get(id) ?? 0) + n);
    return sum;
  };
  const samples = new Map(a.samples);
  for (const [id, list] of b.samples) samples.set(id, [...(samples.get(id) ?? []), ...list].slice(0, 3));
  return {
    runs: a.runs + b.runs,
    failures: add(a.failures, b.failures),
    ran: add(a.ran, b.ran),
    skipped: add(a.skipped, b.skipped),
    samples,
    crashed: a.crashed + b.crashed,
    unhandled: a.unhandled + b.unhandled,
  };
}
