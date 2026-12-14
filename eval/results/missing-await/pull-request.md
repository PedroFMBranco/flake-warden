## Fix flaky test

`demo/test/orders.test.ts :: orders > finds an order by id right after saving it`

**Before:** failed 23 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 23 of 50).

**Cause:** The test called repo.save(order) without await, so findById could run before the async write completed and return undefined.

**Change:** Added `await` to repo.save(order) in 'finds an order by id right after saving it' (demo/test/orders.test.ts:38). Three shuffled runs passed. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > finds an order by id right after saving it failed 15 of 50 runs. No pattern found: none of 18 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.304): Failed runs took 2.7 ms to 7.5 ms, passed runs 1.7 ms to 7 ms; 7 of 15 failures took 5.7 ms or more, and 30 of 35 passes took less. Work from the failure messages and stack traces.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
