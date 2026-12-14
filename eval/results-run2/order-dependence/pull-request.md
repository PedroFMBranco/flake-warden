## Fix flaky test

`demo/test/orders.test.ts :: orders > cancels a placed order`

**Before:** failed 11 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs (before: failed 11 of 50).

**Cause:** The cancel test took the first of listByCustomer('cust-7') from a shared repo, which is empty when no earlier test has saved a cust-7 order, so under shuffle it got undefined.

**Change:** The cancel test now creates and saves its own order before cancelling it, with the assertion unchanged. The target test passed in the shuffled runs I did. A different test (finds an order by id right after saving it) is also flaky because repo.save at line 38 is not awaited; I did not change it. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > cancels a placed order failed 13 of 50 runs. Pattern found (tests-run-before, corrected p = 9.0e-4, 18 hypotheses tested): It fails more often when "demo/test/orders.test.ts :: orders > saves a new order with status placed" had not run earlier in the file: 13/24 of those runs failed, against 0/26 of the others. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. A human reviews and merges it.
