## Needs a human: `demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together`

flake-warden stopped: No changes made. The race is in product code and the right fix (per-SKU locking, atomic/compare-and-set db operation, or transactions, plus all-or-nothing handling of multi-line reservations) is a design decision. I did not reproduce the failure: my single run passed 3 of 3, so the diagnosis comes from reading the code.

### Reproduce

```sh
npx vitest run demo/test/inventory.test.ts --sequence.shuffle
```

Failed 9 of 50 runs, each with a new random test order.

### Pattern report

demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together failed 5 of 50 runs. No pattern found: none of 14 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.256): Failed runs took 39.9 ms to 44.8 ms, passed runs 28.8 ms to 48.3 ms; 5 of 5 failures took 39.9 ms or more, and 32 of 45 passes took less. Work from the failure messages and stack traces.

### Attempts

1. Changed nothing. No changes made. The race is in product code and the right fix (per-SKU locking, atomic/compare-and-set db operation, or transactions, plus all-or-nothing handling of multi-line reservations) is a design decision. I did not reproduce the failure: my single run passed 3 of 3, so the diagnosis comes from reading the code. Result: the agent handed off.

### Remaining hypotheses, most likely first

1. reserve() reads availability, checks it, then writes back across separate awaits; concurrent reserves interleave and oversell the last unit (demo/src/inventory.ts:27, demo/src/inventory.ts:29)
2. Db has no atomic update or compare-and-set and adds random 1-4ms latency per call, which makes the interleaving non-deterministic (demo/src/db.ts:15, demo/src/db.ts:20, demo/src/db.ts:24)
3. reserve is also not all-or-nothing: earlier lines stay deducted when a later line throws OutOfStockError (demo/src/inventory.ts:26)

### Ruled out

- Test-order dependence: each test builds its own createDb()/inventory, so no state is shared between tests
- Timeout or duration as a cause: the longer failing runs only reflect extra latency in the same race
- Test bug: the assertion correctly expects exactly one of the two reservations to succeed

### Failures

```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```

Spent 0.4 min and $0.04 over 1 attempt(s).
