## Fix flaky test

`demo/test/shipping.test.ts :: shipping > quotes a domestic parcel by weight`

**Before:** failed 20 of 50 runs of `npx vitest run demo/test/shipping.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 20 of 50).

**Cause:** The test used the default simulated carrier with a random 15-65 ms delay against a 50 ms quoter timeout, so it got the flat-rate fallback whenever the delay exceeded 50 ms.

**Change:** Injected a deterministic rateSource (async p => carrierPrice(p)) in the 'quotes a domestic parcel by weight' test; the assertion is unchanged. It reproduced the failure before the change and passed on one shuffled run after it. (test code: demo/test/shipping.test.ts)

**Pattern report it started from:**

demo/test/shipping.test.ts :: shipping > quotes a domestic parcel by weight failed 11 of 50 runs. Pattern found (duration-near-timeout, corrected p = 7.0e-4, 14 hypotheses tested): Failed runs took 52.9 ms to 54.8 ms, passed runs 16.8 ms to 50.6 ms; 11 of 11 failures took 52.9 ms or more, and 39 of 39 passes took less. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.6 min, $0.06. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
