# flake-warden

flake-warden finds flaky tests in GitHub Actions and helps fix them. It earns trust one step at a time:

1. It observes and reports. No AI is involved.
2. It quarantines a test only through a pull request that a human merges.
3. An agent opens a draft fix pull request with evidence: re-runs before and after the fix.
4. It never merges anything.

## Status

Milestones M0 and M1 are done.

- `demo/` is a small shop backend with 20 tests. Six of them fail some of the time because of real bugs, one bug per cause. `eval/manifest.json` is the answer key.
- `npm run census` runs the suite many times with shuffled test order. It reports how often each test fails and checks the result against the answer key.
- `npm run detect` reads CI history, from a census or from GitHub Actions, and sorts every test into flaky, broken, watching or stable. For flaky tests it reports the hours lost to re-runs.

The GitHub Actions reader has only run against recorded responses so far. The full design, including the detection rules, is in [docs/design.md](docs/design.md).

## Run it

```sh
npm install
npm test          # the tool's own tests
npm run demo      # run the demo suite once, in file order
npm run census    # run it 50 times with shuffled order
npm run detect -- --history out/history.jsonl
```

To read a GitHub repository whose workflow uploads `flake-warden-<attempt>-<job>` artifacts, as `.github/workflows/ci.yml` does:

```sh
GITHUB_TOKEN=... npm run detect -- --github owner/repo --days 14
```

Census runs the suite with seeds 1 to 50. It writes JUnit XML to `reports/` and one line per test per run to `out/history.jsonl`. It exits non-zero if a stable test ever fails, or if a planted test fails in every run or in none. Use `--runs` and `--seed` to change the run count and the first seed:

```sh
npm run census -- --runs 100 --seed 51
```

With fewer runs, a planted test can miss every failure and census will report it. 50 runs is the default for that reason.

Each census run passes its seed to Vitest's shuffle and to `DEMO_SEED`, which drives the simulated delays in the demo. The same seed replays the same test order and the same delays.

One test in `demo/test/refunds.test.ts` fails every time on purpose. It is left out of the default suite. Run it with `DEMO_INCLUDE_PENDING=1 npm run demo`, or add it to a census with `--include-broken`. Then `npm run check:detector` checks that the detector finds exactly the planted flaky tests and the broken one, and how often a 10-run window catches each.

## License

MIT
