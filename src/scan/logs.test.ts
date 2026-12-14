import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { failingTestsInLog } from './logs.ts';

// Every line of a real job log carries the Actions timestamp, as these do.
function log(lines: string[]): string {
  return lines.map((l, i) => `2026-12-14T10:00:${String(i).padStart(2, '0')}.1234567Z ${l}`).join('\r\n');
}

const names = (text: string) => failingTestsInLog(text).map((m) => [m.runner, m.test, m.confidence]);

test('vitest: the FAIL summary line of a recorded job log, through its colours and project label', () => {
  const recorded = readFileSync(new URL('./fixtures/vite-windows-job.log', import.meta.url), 'utf8');
  assert.deepEqual(names(recorded), [['vitest', 'playground/hmr-ssr/__tests__/hmr-ssr.spec.ts > hmr works correctly > nested dep propagation', 'medium']]);
});

test('vitest: a passing file line and the run summary are not failures', () => {
  const text = log([' ✓ src/orders.test.ts (12 tests) 340ms', ' Test Files  1 failed | 97 passed (98)', '      Tests  1 failed | 1328 passed (1329)', 'FAIL rate is 3%']);
  assert.deepEqual(names(text), []);
});

test('jest: the file line and one heading per failed test', () => {
  const text = log([
    'FAIL src/orders.test.js (5.21 s)',
    '  ● Orders › saves an order',
    '',
    '    expect(received).toBe(expected) // Object.is equality',
    '  ● Console',
    '    console.log',
    'PASS src/users.test.js',
  ]);
  assert.deepEqual(names(text), [['jest', 'src/orders.test.js > Orders > saves an order', 'medium']]);
});

test('jest and vitest: cross lines are used only without a better line, and ranked low', () => {
  const text = log(['  Orders', '    ✓ lists orders (3 ms)', '    ✕ saves an order (12 ms)', '   × applies a discount 8ms']);
  assert.deepEqual(names(text), [
    ['jest-vitest', 'saves an order', 'low'],
    ['jest-vitest', 'applies a discount', 'low'],
  ]);
  const vitest = log([' ❯ src/cart.test.ts (3 tests | 1 failed) 20ms', '   × cart > applies a discount 8ms', ' FAIL  src/cart.test.ts > cart > applies a discount']);
  assert.deepEqual(names(vitest), [['vitest', 'src/cart.test.ts > cart > applies a discount', 'medium']]);
});

test('jest and vitest: a multiplication sign in a size is not a failed test', () => {
  assert.deepEqual(names(log(['× 3', 'viewport 1280 × 720', '  ×  12ms'])), []);
});

test('pytest: the short summary line, with parameters and the reason cut off', () => {
  const text = log([
    '=========================== short test summary info ============================',
    'FAILED tests/test_client.py::TestRetry::test_backoff[http 1.1] - AssertionError: assert 2 == 3',
    'FAILED tests/test_io.py::test_read_timeout',
    '=================== 2 failed, 1203 passed, 12 skipped in 81.03s ===================',
  ]);
  assert.deepEqual(names(text), [
    ['pytest', 'tests/test_client.py::TestRetry::test_backoff[http 1.1]', 'medium'],
    ['pytest', 'tests/test_io.py::test_read_timeout', 'medium'],
  ]);
});

test('pytest: unittest output and verbose progress lines are not summary lines', () => {
  const text = log([
    'FAILED (failures=2, errors=1)',
    'tests/test_io.py::test_read_timeout FAILED                [ 50%]',
    // pytest's own suite prints inner runs inside assertion output.
    'E       FAILED test_inner.py::test_fails - assert 0',
  ]);
  assert.deepEqual(names(text), []);
});

test('go: --- FAIL lines with subtests, and gotestsum lines with the package', () => {
  const text = log([
    '=== RUN   TestServer/graceful_shutdown',
    '    server_test.go:88: timed out waiting for drain',
    '    --- FAIL: TestServer/graceful_shutdown (5.01s)',
    '--- FAIL: TestServer (5.02s)',
    '=== FAIL: internal/cache TestEviction (0.31s)',
    'FAIL\tgithub.com/acme/app/server\t5.120s',
  ]);
  assert.deepEqual(names(text), [
    ['go', 'TestServer/graceful_shutdown', 'medium'],
    ['go', 'TestServer', 'medium'],
    ['go', 'internal/cache.TestEviction', 'medium'],
  ]);
});

test('go: a package FAIL line and a passing test are not failed tests', () => {
  assert.deepEqual(names(log(['FAIL\tgithub.com/acme/app/server\t5.120s', '--- PASS: TestServer (0.02s)', '--- FAIL: see above'])), []);
});

test('maven surefire: per-test lines in both formats, after a failing Tests run line', () => {
  const text = log([
    '[INFO] Running com.acme.OrderServiceTest',
    '[ERROR] Tests run: 4, Failures: 1, Errors: 1, Skipped: 0, Time elapsed: 2.1 s <<< FAILURE! -- in com.acme.OrderServiceTest',
    '[ERROR] com.acme.OrderServiceTest.savesOrder -- Time elapsed: 0.52 s <<< FAILURE!',
    '[ERROR] listsOrders(com.acme.OrderServiceTest)  Time elapsed: 0.11 s  <<< ERROR!',
  ]);
  assert.deepEqual(names(text), [
    ['maven', 'com.acme.OrderServiceTest.savesOrder', 'medium'],
    ['maven', 'com.acme.OrderServiceTest.listsOrders', 'medium'],
  ]);
});

test('maven: the same per-test shape without a failing Tests run line is not trusted', () => {
  const text = log(['[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0', '[ERROR] com.acme.Build.compile -- Time elapsed: 0.52 s <<< FAILURE!']);
  assert.deepEqual(names(text), []);
});

test('control characters in a log cannot reach a test name', () => {
  const [match] = failingTestsInLog(log(['FAILED tests/test_x.py::test_\x07bell\x1b]0;title\x07']));
  assert.ok(match && !/[\x00-\x1f]/.test(match.test), JSON.stringify(match));
});

test('ginkgo: [FAIL] lines in the closing summary, as a Kubernetes node e2e job prints them', () => {
  const spec = '[sig-node] CRIContainerMetrics [LinuxOnly] when querying /metrics/cadvisor [It] should report container metrics from CRI [NodeConformance]';
  const text = log([
    `  [FAIL] ${spec}`,
    '------------------------------',
    '••S••••S',
    '',
    'Summarizing 1 Failure:',
    `  [FAIL] ${spec}`,
    '  k8s.io/kubernetes/test/e2e_node/cri_container_metrics_test.go:163',
    '',
    'Ran 542 of 1396 Specs in 1669.531 seconds',
    'FAIL! -- 541 Passed | 1 Failed | 0 Pending | 854 Skipped',
    '  [FAIL] printed by a later step',
  ]);
  assert.deepEqual(names(text), [['ginkgo', spec, 'medium']]);
});

test('ginkgo: a [FAIL] line outside the summary is not trusted', () => {
  assert.deepEqual(names(log(['  [FAIL] [sig-node] Pods should be updated', 'Ran 1 of 1 Specs in 3.2 seconds'])), []);
});
