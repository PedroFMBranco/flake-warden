## Fix flaky test

`demo/test/orders.test.ts :: orders > cancels a placed order`

**Before:** failed 10 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 54 of 54 runs, then 54 of 54 in a fresh copy (before: failed 10 of 50).

**Cause:** The cancel test depended on orders saved by other tests in the shared repo, so under shuffled order it could find no orders and read .id of undefined.

**Change:** In demo/test/orders.test.ts, the 'cancels a placed order' test now creates and saves its own order before cancelling it, instead of picking the first cust-7 order left behind by other tests. The assertion is unchanged. 3 shuffled runs passed after the change. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > cancels a placed order failed 13 of 50 runs. Pattern found (tests-run-before, corrected p = 9.0e-4, 18 hypotheses tested): It fails more often when "demo/test/orders.test.ts :: orders > stores the discounted total on the order" had not run earlier in the file: 13/18 of those runs failed, against 0/32 of the others. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
