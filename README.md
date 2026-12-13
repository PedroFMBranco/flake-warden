# flake-warden

flake-warden finds flaky tests in GitHub Actions and helps fix them. It earns trust one step at a time:

1. It observes and reports. No AI is involved.
2. It quarantines a test only through a pull request that a human merges.
3. An agent opens a draft fix pull request with evidence: re-runs before and after the fix.
4. It never merges anything.

## Status

Milestone M0 is done. It has two parts:

- `demo/` is a small shop backend with 20 tests. Six of them fail some of the time because of real bugs, one bug per cause. `eval/manifest.json` is the answer key.
- `npm run census` runs the suite many times with shuffled test order. It reports how often each test fails and checks the result against the answer key.

Nothing in this repo talks to GitHub yet. The full design is in [docs/design.md](docs/design.md).

## Run it

```sh
npm install
npm test          # run the demo suite once, in file order
npm run census    # run it 50 times with shuffled order
```

Census runs the suite with seeds 1 to 50. It writes JUnit XML to `reports/` and one line per test per run to `out/history.jsonl`. It exits non-zero if a stable test ever fails, or if a planted test fails in every run or in none. Use `--runs` and `--seed` to change the run count and the first seed:

```sh
npm run census -- --runs 100 --seed 51
```

With fewer runs, a planted test can miss every failure and census will report it. 50 runs is the default for that reason.

Each census run passes its seed to Vitest's shuffle and to `DEMO_SEED`, which drives the simulated delays in the demo. The same seed replays the same test order and the same delays.

One test in `demo/test/refunds.test.ts` fails every time on purpose. It is left out of the default suite. Run it with `DEMO_INCLUDE_PENDING=1 npm test`.

## License

MIT
