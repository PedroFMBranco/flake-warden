// Runs one test file many times with shuffled order and counts failures per test.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJUnit } from '../junit.ts';
import { testIdOf, type Failure } from '../observation.ts';
import { scrubbedEnv } from './workspace.ts';

export const DEFAULT_TEST_COMMAND = 'npx vitest run {file} --sequence.shuffle --sequence.seed={seed} --reporter=junit --outputFile.junit={junit}';

export interface ReproResult {
  runs: number;
  /** Failures per test id across the runs. */
  failures: Map<string, number>;
  /** Runs in which the test ran to a pass or a failure. Fewer than `runs` means it was skipped or removed. */
  ran: Map<string, number>;
  /** Runs in which the test was skipped instead of run. */
  skipped: Map<string, number>;
  samples: Map<string, Failure[]>;
  /** Runs whose report could not be read: the command crashed before writing it. */
  crashed: number;
}

export interface Repro {
  run(file: string, runs: number, cwd: string): Promise<ReproResult>;
  command(file: string): string;
}

export interface ReproOptions {
  concurrency?: number;
}

export function vitestRepro(template = DEFAULT_TEST_COMMAND, { concurrency = Math.max(1, Math.floor(availableParallelism() / 2)) }: ReproOptions = {}): Repro {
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
      try {
        let next = 0;
        const worker = async () => {
          while (next < runs) {
            const index = next++;
            const junit = join(dir, `run-${index}.xml`);
            const seed = 1 + Math.floor(Math.random() * 2 ** 31);
            const command = template.replace('{file}', file).replace('{seed}', String(seed)).replace('{junit}', junit);
            await sh(command, cwd);
            let cases;
            try {
              cases = parseJUnit(readFileSync(junit, 'utf8')).filter((c) => c.file !== 'vitest unhandled errors');
            } catch {
              crashed++;
              continue;
            }
            completed++;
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
        return { runs: completed, failures, ran, skipped, samples, crashed };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

function sh(command: string, cwd: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { cwd, env: scrubbedEnv(process.env), stdio: 'ignore' });
    child.on('close', () => resolve());
  });
}
