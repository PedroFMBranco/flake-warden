## Fix flaky test

`demo/test/orders.test.ts :: orders > finds an order by id right after saving it`

**Before:** failed 21 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 21 of 50).

**Cause:** The test called repo.save(order) without awaiting it, so findById could read before the db's randomly delayed (1-4ms) write completed.

**Change:** Added the missing `await` to `repo.save(order)` in demo/test/orders.test.ts (line 38). One shuffled run passed 5/5 afterwards. (test code: demo/test/orders.test.ts)

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
