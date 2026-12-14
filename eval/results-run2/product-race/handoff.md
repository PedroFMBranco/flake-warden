## Needs a human: `demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together`

flake-warden stopped: Root cause is a check-then-act race in product code. A correct fix needs a design decision (in-process lock vs atomic compare-and-set/transaction in Db vs all-or-nothing reserve with rollback), so I stopped without changing anything. The test is correct and was not weakened.

### Reproduce

```sh
npx vitest run demo/test/inventory.test.ts --sequence.shuffle
```

Failed 8 of 50 runs, each with a new random test order.

### Pattern report

demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together failed 5 of 50 runs. No pattern found: none of 14 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.256): Failed runs took 39.9 ms to 44.8 ms, passed runs 28.8 ms to 48.3 ms; 5 of 5 failures took 39.9 ms or more, and 32 of 45 passes took less. Work from the failure messages and stack traces.

### Attempts

1. Changed nothing. Root cause is a check-then-act race in product code. A correct fix needs a design decision (in-process lock vs atomic compare-and-set/transaction in Db vs all-or-nothing reserve with rollback), so I stopped without changing anything. The test is correct and was not weakened. Result: the agent handed off.

### Remaining hypotheses, most likely first

1. reserve() reads availability then writes the decremented value in separate awaited db calls; concurrent reserves interleave and both pass the stock check for MUG. (demo/src/inventory.ts:27, demo/src/inventory.ts:29)
2. Random db latency (1-4ms) in createDb determines whether the two reserves' MUG read/write overlap, making the race intermittent. (demo/src/db.ts:15, demo/src/db.ts:20, demo/src/db.ts:24)
3. reserve is also not atomic across lines: a failure on a later line leaves earlier lines already decremented (no rollback), so the fix should cover this together with the race. (demo/src/inventory.ts:26)

### Ruled out

- Test-order dependence: each test builds its own createDb()/inventory, so there is no shared state between tests
- Test bug: the assertion correctly expects exactly one of two reservations of the last mug to fulfil
- Timeout/duration cause: the test has no timing-dependent assertion; duration only reflects the random db latency

### Failures

```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```

Spent 0.4 min and $0.04 over 1 attempt(s).
