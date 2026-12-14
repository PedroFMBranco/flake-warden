## Fix flaky test

`demo/test/shipping.test.ts :: shipping > quotes a domestic parcel by weight`

**Before:** failed 18 of 50 runs of `npx vitest run demo/test/shipping.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 18 of 50).

**Cause:** The test used the default simulated carrier, which sleeps 15-65 ms against a 50 ms default timeout, so about 20-25% of runs fell back to the flat rate.

**Change:** In demo/test/shipping.test.ts, the 'quotes a domestic parcel by weight' test now injects an immediate rateSource that returns carrierPrice(p). The assertion is unchanged. It passed in 3 of 3 shuffled runs after the change. (test code: demo/test/shipping.test.ts)

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.05. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
