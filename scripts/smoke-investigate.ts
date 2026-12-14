// Runs the investigator end to end on the demo suite without the model: a scripted agent applies the known
// fix for the missing await. The real workspace, repro runs, verification, patch and dry-run publish all run.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRunner } from '../src/investigate/agent.ts';
import { investigate } from '../src/investigate/investigate.ts';
import { publishInvestigation } from '../src/investigate/publish.ts';
import { vitestRepro } from '../src/investigate/repro.ts';
import { createWorkspace } from '../src/investigate/workspace.ts';
import { localFile } from '../src/config.ts';
import { dryRunWriter } from '../src/sinks/github.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HIDE = ['eval', 'docs', 'README.md', 'src', 'scripts', '.github', '.flaky', 'LICENSE'];
const FILE = 'demo/test/orders.test.ts';
const TEST = `${FILE} :: orders > finds an order by id right after saving it`;

const agent: AgentRunner = {
  async run(_prompt, { cwd }) {
    assert.equal(existsSync(join(cwd, 'eval')), false, 'the answer key is hidden');
    assert.equal(existsSync(join(cwd, '.git')), false, 'no git repository in the workspace');
    assert.throws(() => writeFileSync(join(cwd, 'node_modules', 'vitest', 'package.json'), '{}'), { code: 'EACCES' });
    const path = join(cwd, FILE);
    writeFileSync(path, readFileSync(path, 'utf8').replace('    repo.save(order);\n    expect(await repo.findById', '    await repo.save(order);\n    expect(await repo.findById'));
    const report = { outcome: 'fix', where: 'test', cause: 'save is not awaited', summary: 'await the save', hypotheses: [], ruledOut: [] };
    return { text: `\`\`\`json\n${JSON.stringify(report)}\n\`\`\``, sessionId: 'scripted', costUsd: 0, deniedTools: [] };
  },
};

const repro = vitestRepro();
const started = Date.now();
const inv = await investigate({ repoDir: root, testId: TEST, hide: HIDE, runs: 50, maxAttempts: 1, agent, repro });
console.log(`outcome ${inv.outcome} (${inv.where}), baseline failed ${inv.repro.failures} of ${inv.repro.runs}, verified on ${inv.repro.verifyRuns}`);
console.log(`attempt: ${inv.attempts[0]?.reason ?? inv.handoffReason}`);
assert.equal(inv.outcome, 'fix-test', inv.handoffReason);
assert.match(inv.patch ?? '', /^\+    await repo\.save\(order\);$/m);

// The same check the eval's confirm step makes: the patch applies to a fresh workspace, which has no .git.
const ws = createWorkspace(root, HIDE);
try {
  execFileSync('git', ['apply'], { cwd: ws.dir, input: inv.patch! });
  const confirm = await repro.run(FILE, 50, ws.dir);
  console.log(`confirm in a fresh copy: ${confirm.runs - (confirm.failures.get(TEST) ?? 0)}/${confirm.runs} passed, ${confirm.crashed} crashed`);
  assert.equal(confirm.failures.get(TEST) ?? 0, 0);
} finally {
  ws.dispose();
}

const out = mkdtempSync(join(tmpdir(), 'flake-warden-smoke-'));
try {
  console.log(await publishInvestigation(inv, dryRunWriter(out), async (path) => localFile(root, path)));
  const pr = readFileSync(join(out, 'pr-1.md'), 'utf8');
  assert.match(pr, /^Draft\. Branch: flake-warden\/fix-[0-9a-f]{12}$/m);
  assert.match(pr, /    await repo\.save\(order\);/);
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log(`smoke run passed in ${((Date.now() - started) / 1000).toFixed(0)} s`);
