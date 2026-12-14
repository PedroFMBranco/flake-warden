## Needs a human: `demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together`

flake-warden stopped: No changes made. The test is correct; the race is in reserve() in demo/src/inventory.ts. A fix needs a design choice (in-process lock vs atomic/conditional db operation or transaction, plus all-or-nothing handling of partial reservations), so I'm handing off. I ran the test once and it passed, so I did not reproduce the failure.

### Reproduce

```sh
npx vitest run demo/test/inventory.test.ts --sequence.shuffle
```

Failed 14 of 50 runs, each with a new random test order.

### Pattern report

demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together failed 9 of 50 runs. No pattern found: none of 14 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.092): Failed runs took 37.3 ms to 47.7 ms, passed runs 27 ms to 49.4 ms; 6 of 9 failures took 40.7 ms or more, and 33 of 41 passes took less. Work from the failure messages and stack traces.

### Attempts

1. Changed nothing. No changes made. The test is correct; the race is in reserve() in demo/src/inventory.ts. A fix needs a design choice (in-process lock vs atomic/conditional db operation or transaction, plus all-or-nothing handling of partial reservations), so I'm handing off. I ran the test once and it passed, so I did not reproduce the failure. Result: the agent handed off.

### Remaining hypotheses, most likely first

1. Read-modify-write race in reserve(): available() then db.set() with awaits between them lets concurrent reservations oversell the same SKU (demo/src/inventory.ts:27, demo/src/inventory.ts:29)
2. Random db latency (1-4ms) in createDb changes interleaving of the two reservations, which explains the intermittent failures and the absence of any pattern (demo/src/db.ts:15, demo/src/db.ts:17)
3. reserve() is not all-or-nothing: earlier lines stay decremented when a later line throws OutOfStockError (demo/src/inventory.ts:26)

### Ruled out

- Test-side bug: the test setup and assertion correctly express the required behaviour (only one of two checkouts gets the last mug)
- Test order or duration dependence: each test builds its own createDb()/inventory, so no state is shared between tests
- Reproduction: one shuffled run passed, so the failure was not reproduced locally

### Failures

```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```

Spent 0.4 min and $0.04 over 1 attempt(s).
