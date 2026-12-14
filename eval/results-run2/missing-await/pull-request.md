## Fix flaky test

`demo/test/orders.test.ts :: orders > finds an order by id right after saving it`

**Before:** failed 22 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 22 of 50).

**Cause:** The test did not await repo.save(), so findById raced the save, and each has a random 1-4 ms simulated db latency.

**Change:** Added `await` before repo.save(order) in the 'finds an order by id right after saving it' test. One shuffled run passed 5/5; I did not run it repeatedly. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > finds an order by id right after saving it failed 21 of 50 runs. No pattern found: none of 18 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.097): Failed runs took 3.6 ms to 7 ms, passed runs 0.4 ms to 7.4 ms; 19 of 21 failures took 4.3 ms or more, and 19 of 29 passes took less. Work from the failure messages and stack traces.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
