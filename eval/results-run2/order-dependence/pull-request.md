## Fix flaky test

`demo/test/orders.test.ts :: orders > cancels a placed order`

**Before:** failed 15 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 15 of 50).

**Cause:** The cancel test depended on orders saved by earlier tests in a shared repo, so under shuffled order listByCustomer returned an empty list and order.id threw.

**Change:** In demo/test/orders.test.ts the cancel test now creates and saves its own order (customer 'cust-cancel') before cancelling it. Assertions are unchanged. 3 shuffled runs passed. (test code: demo/test/orders.test.ts)

**Pattern report it started from:**

demo/test/orders.test.ts :: orders > cancels a placed order failed 13 of 50 runs. Pattern found (tests-run-before, corrected p = 9.0e-4, 18 hypotheses tested): It fails more often when "demo/test/orders.test.ts :: orders > saves a new order with status placed" had not run earlier in the file: 13/24 of those runs failed, against 0/26 of the others. Reproduce the failure under that condition first, then without it.

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.04. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
