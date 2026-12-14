## Fix flaky test

`demo/test/orders.test.ts :: orders > cancels a placed order`

**Before:** failed 12 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs (before: failed 12 of 50).

**Cause:** The cancel test relied on cust-7 orders saved by other tests in a shared repo, so under shuffle it could run first and find an empty list.

**Change:** Made 'cancels a placed order' create and save its own order (customer 'cust-cancel') before cancelling it, so it no longer depends on test order. The assertion is unchanged. Separately, 'finds an order by id right after saving it' has a missing await on repo.save (line 38) and flaked once in my runs. I left it alone as out of scope. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > cancels a placed order failed 13 of 50 runs. Pattern found (tests-run-before, corrected p = 9.0e-4, 18 hypotheses tested): It fails more often when "demo/test/orders.test.ts :: orders > stores the discounted total on the order" had not run earlier in the file: 13/18 of those runs failed, against 0/32 of the others. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.6 min, $0.05. A human reviews and merges it.
