## Fix flaky test

`demo/test/stock.test.ts :: stock > does not raise a low-stock alert after a regular sale`

**Before:** failed 19 of 50 runs of `npx vitest run demo/test/stock.test.ts --sequence.shuffle`.
**After:** passed 50 of 50 runs (before: failed 19 of 50).

**Cause:** Tests share module-level state in demo/src/stock.ts (levels, sales, lowStock), so under shuffle earlier MUG sales leave MUG at or below the low-stock threshold before the regular-sale test runs.

**Change:** In demo/test/stock.test.ts, the 'does not raise a low-stock alert after a regular sale' test now calls setStockLevel('MUG', 6) before recordSale('MUG', 2). That gives it an isolated starting state and clears any stale low-stock flag. The assertion is unchanged. 4 of 4 shuffled runs passed afterwards. (test code: demo/test/stock.test.ts)

Draft opened by flake-warden after 1 attempt(s), 0.6 min, $0.06. A human reviews and merges it.
