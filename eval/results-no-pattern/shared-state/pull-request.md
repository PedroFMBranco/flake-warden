## Fix flaky test

`demo/test/stock.test.ts :: stock > does not raise a low-stock alert after a regular sale`

**Before:** failed 14 of 50 runs of `npx vitest run demo/test/stock.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 14 of 50).

**Cause:** Tests share module-level stock state in stock.ts, so under shuffle earlier MUG sales pushed MUG to the low-stock threshold before the 'regular sale' test ran.

**Change:** Added a beforeEach in demo/test/stock.test.ts that resets MUG stock to 6 (which also clears its low-stock flag); assertions unchanged. Three shuffled runs passed. (test code: demo/test/stock.test.ts)

Draft opened by flake-warden after 1 attempt(s), 0.6 min, $0.05. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
