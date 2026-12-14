## Needs a human: `demo/test/inventory.test.ts :: inventory > sells the last mug to only one of two customers checking out together`

flake-warden stopped: Test is correct; the race is in demo/src/inventory.ts reserve(). Fixing it needs a concurrency design decision (lock vs atomic or conditional DB update vs transaction) plus a decision on rollback of partially reserved lines, so I stopped without changes. I did not reproduce the failure: one shuffled run passed, so the cause comes from code reading.

### Reproduce

```sh
npx vitest run demo/test/inventory.test.ts --sequence.shuffle
```

Failed 11 of 50 runs, each with a new random test order.

### Pattern report

Not available.

### Attempts

1. Changed nothing. Test is correct; the race is in demo/src/inventory.ts reserve(). Fixing it needs a concurrency design decision (lock vs atomic or conditional DB update vs transaction) plus a decision on rollback of partially reserved lines, so I stopped without changes. I did not reproduce the failure: one shuffled run passed, so the cause comes from code reading. Result: the agent handed off.

### Remaining hypotheses, most likely first

1. Lost update: both reserves read MUG=1 before either writes 0, because reserve is read-check-write across awaits with random 1-4ms DB latency. (demo/src/inventory.ts:27, demo/src/inventory.ts:29, demo/src/db.ts:20)
2. Related defect: reserve is not atomic across lines, so a failed reservation leaves earlier lines decremented (no rollback). (demo/src/inventory.ts:26)
3. receive() has the same read-modify-write race if called concurrently. (demo/src/inventory.ts:22)

### Ruled out

- Test order/shuffle dependence: each test builds its own inventory and db
- Test assertion being wrong: expecting exactly one fulfilled reservation is the correct behavior
- Shared state between tests: createDb creates a fresh Map per call (the latency PRNG is shared but only affects timing)

### Failures

```
expected [ { status: 'fulfilled', …(1) }, …(1) ] to have a length of 1 but got 2
❯ demo/test/inventory.test.ts:41:61
```

Spent 0.4 min and $0.05 over 1 attempt(s).
