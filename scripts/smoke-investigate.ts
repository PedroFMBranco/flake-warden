// Runs the investigator end to end on the demo suite without the model: a scripted agent applies each fix that
// an earlier eval accepted. The real workspace, repro runs, verification, confirm step and dry-run publish run.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localFile } from '../src/config.ts';
import type { AgentRunner } from '../src/investigate/agent.ts';
import { investigate } from '../src/investigate/investigate.ts';
import { publishInvestigation } from '../src/investigate/publish.ts';
import { vitestRepro } from '../src/investigate/repro.ts';
import { createWorkspace } from '../src/investigate/workspace.ts';
import { testIdOf } from '../src/observation.ts';
import { dryRunWriter } from '../src/sinks/github.ts';

interface Planted {
  file: string;
  name: string;
  cause: string;
  fixIn: 'test' | 'product';
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HIDE = ['eval', 'docs', 'README.md', 'src', 'scripts', '.github', '.flaky', 'LICENSE'];
const manifest = JSON.parse(readFileSync(join(root, 'eval', 'manifest.json'), 'utf8')) as { planted: Planted[] };
// The first run handed the product race off, so its accepted product fix comes from the run without a pattern report.
const patchFor = (cause: string) => join(root, 'eval', cause === 'product-race' ? 'results-no-pattern' : 'results', cause, 'change.patch');

function replay(patch: string): AgentRunner {
  return {
    async run(_prompt, { cwd }) {
      assert.equal(existsSync(join(cwd, 'eval')), false, 'the answer key is hidden');
      assert.equal(existsSync(join(cwd, '.git')), false, 'no git repository in the workspace');
      assert.throws(() => writeFileSync(join(cwd, 'node_modules', 'vitest', 'package.json'), '{}'), { code: 'EACCES' });
      execFileSync('git', ['apply'], { cwd, input: patch });
      const report = { outcome: 'fix', where: null, cause: 'replayed', summary: 'replayed an accepted fix', hypotheses: [], ruledOut: [] };
      return { text: `\`\`\`json\n${JSON.stringify(report)}\n\`\`\``, sessionId: 'scripted', costUsd: 0, deniedTools: [] };
    },
  };
}

const repro = vitestRepro();
const started = Date.now();
const failures: string[] = [];
for (const t of manifest.planted) {
  const testId = testIdOf(t.file, t.name);
  const patch = readFileSync(patchFor(t.cause), 'utf8');
  const inv = await investigate({ repoDir: root, testId, hide: HIDE, runs: 50, maxAttempts: 1, agent: replay(patch), repro });
  const expected = t.fixIn === 'test' ? 'fix-test' : 'fix-product';
  let line = `${t.cause.padEnd(17)} ${inv.outcome} (${inv.where}), baseline ${inv.repro.failures}/${inv.repro.runs}, verified on ${inv.repro.verifyRuns}: ${inv.attempts[0]?.reason ?? inv.handoffReason}`;
  if (inv.outcome !== expected || inv.where !== t.fixIn) {
    failures.push(`${t.cause}: expected ${expected} (${t.fixIn})`);
    console.log(line);
    continue;
  }

  // The eval's confirm step: the patch applies to a fresh workspace, which has no .git, and keeps passing.
  const ws = createWorkspace(root, HIDE);
  try {
    execFileSync('git', ['apply'], { cwd: ws.dir, input: inv.patch! });
    const confirm = await repro.run(inv.file, 50, ws.dir);
    const failed = (confirm.failures.get(testId) ?? 0) + confirm.crashed;
    line += `; confirm ${confirm.runs - failed}/${confirm.runs + confirm.crashed}`;
    if (failed > 0) failures.push(`${t.cause}: failed ${failed} confirm runs`);
  } finally {
    ws.dispose();
  }

  const out = mkdtempSync(join(tmpdir(), 'flake-warden-smoke-'));
  try {
    await publishInvestigation(inv, dryRunWriter(out), async (path) => localFile(root, path));
    if (!/^Draft\. Branch: flake-warden\/fix-[0-9a-f]{12}$/m.test(readFileSync(join(out, 'pr-1.md'), 'utf8'))) failures.push(`${t.cause}: no draft pull request`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  console.log(line);
}

console.log(`${manifest.planted.length - failures.length} of ${manifest.planted.length} accepted fixes verified, in ${((Date.now() - started) / 1000).toFixed(0)} s`);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
