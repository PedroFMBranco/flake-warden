## Fix flaky test

`demo/test/orders.test.ts :: orders > cancels a placed order`

**Before:** failed 15 of 50 runs of `npx vitest run demo/test/orders.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs, then 50 of 50 in a fresh copy (before: failed 15 of 50).

**Cause:** The cancel test depended on orders saved by other tests via the shared repo, so under shuffle it sometimes ran first, got an empty list, and read .id of undefined.

**Change:** The cancel test now creates and saves its own order before cancelling it, with assertions unchanged. One shuffled run passed 5/5. (test code: demo/test/orders.test.ts)

Draft opened by flake-warden after 1 attempt(s), 0.5 min, $0.03. It rejects skips, retries, longer timeouts, try/catch and test runner config changes, but it cannot tell a real fix from a loosened assertion, so review the assertion diff. A human reviews and merges it.
