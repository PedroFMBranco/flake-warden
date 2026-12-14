## Needs a human: `demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together`

flake-warden stopped: No changes made. The test correctly asserts that only one of two concurrent checkouts gets the last mug; the race is in reserve(). Fixing it needs a design choice between an in-process lock, an atomic conditional decrement or transaction in the Db interface, and all-or-nothing semantics across lines..

### Reproduce

```sh
npx vitest run demo/test/inventory.test.ts --sequence.shuffle
```

Failed 13 of 50 runs, each with a new random test order.

### Pattern report

demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together failed 9 of 50 runs. No pattern found: none of 14 hypotheses (tests that ran before it in its file, its duration, the phase of its start time) separated failed from passed runs at corrected p < 0.01. The closest call (duration-near-timeout, corrected p = 0.092): Failed runs took 37.3 ms to 47.7 ms, passed runs 27 ms to 49.4 ms; 6 of 9 failures took 40.7 ms or more, and 33 of 41 passes took less. Work from the failure messages and stack traces.

### Attempts

1. Changed nothing. No changes made. The test correctly asserts that only one of two concurrent checkouts gets the last mug; the race is in reserve(). Fixing it needs a design choice between an in-process lock, an atomic conditional decrement or transaction in the Db interface, and all-or-nothing semantics across lines. Result: the agent handed off.

### Remaining hypotheses, most likely first

1. reserve() read-modify-write is not atomic; interleaving of the two concurrent reservations (random db latency) lets both see MUG=1 (demo/src/inventory.ts:27, demo/src/inventory.ts:29, demo/src/db.ts:15)
2. Related issue: a partially failed reservation leaves earlier lines already decremented (no rollback), which any fix should address (demo/src/inventory.ts:26)

### Ruled out

- Test order or shuffle dependence: each test builds its own createDb() and inventory, so there is no shared state
- Test timeout or duration: the failure is an assertion on the result count, not a timeout
- Test bug: the assertion correctly encodes the no-oversell requirement

### Failures

```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```
```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```
```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```

Spent 0.4 min and $0.04 over 1 attempt(s).
