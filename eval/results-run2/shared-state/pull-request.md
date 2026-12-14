## Fix flaky test

`demo/test/stock.test.ts :: stock > does not raise a low-stock alert after a regular sale`

**Before:** failed 19 of 50 runs of `npx vitest run demo/test/stock.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs (before: failed 19 of 50).

**Cause:** Tests share module-level stock levels and low-stock flags in demo/src/stock.ts, so earlier MUG sales (e.g. the daily-report test) push MUG to the low-stock threshold before the no-alert test runs.

**Change:** Added a beforeEach in demo/test/stock.test.ts that resets MUG to 6 and CAP to 8 via setStockLevel, which also clears low-stock flags; assertions unchanged. Four shuffled runs, including seeds 1 and 2, all passed. (test code: demo/test/stock.test.ts)

**Pattern report it started from:**

demo/test/stock.test.ts :: stock > does not raise a low-stock alert after a regular sale failed 19 of 50 runs. Pattern found (tests-run-before, corrected p = 8.0e-4, 16 hypotheses tested): It fails more often when "demo/test/stock.test.ts :: stock > keeps a record of each sale for the daily report" ran earlier in the file: 19/27 of those runs failed, against 0/23 of the others. Also (duration-near-timeout, corrected p = 8.0e-4): Failed runs took 1.5 ms to 8.8 ms, passed runs 0.1 ms to 1.8 ms; 19 of 19 failures took 1.5 ms or more, and 30 of 31 passes took less. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.05. A human reviews and merges it.
