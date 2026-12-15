# flake-warden

flake-warden finds flaky tests in GitHub Actions and helps fix them. It earns trust one step at a time, and each repository picks how far it goes:

1. **observe.** It finds flaky and broken tests, opens one issue per test and reports the hours lost to re-runs. No AI is involved.
2. **quarantine.** It proposes quarantining a flaky test through a pull request that a human merges. A quarantined test still runs, but its failure no longer blocks.
3. **investigate.** An agent looks for the cause and opens a draft fix pull request, verified by at least 50 passing runs, or comments on the test's issue to hand it to a human with everything it learned.

It never merges anything, never deletes or skips a test, and never touches CI config.

The docs are at [flake-warden.coldlabs.app](https://flake-warden.coldlabs.app), with a [sample report on the demo suite](https://flake-warden.coldlabs.app/report.html).

## Results

Three eval runs on the demo suite at the same commit, model Sonnet. Each fix had to pass at least 50 runs of its test file in the agent's workspace and again in a fresh copy, and was then confirmed on 200 more:

| Run | Miner found the expected signal | Agent outcome acceptable | Attempts | Cost | Time |
|---|---|---|---|---|---|
| [1](eval/results/README.md): census seeds 1-50 | 6 of 6 | 6 of 6: five test fixes, one handoff | 1 each | $0.29 | 3.5 min |
| [2](eval/results-run2/README.md): fresh census, seeds 101-150 | 6 of 6 | 6 of 6: five test fixes, one handoff | 1 each | $0.27 | 3.4 min |
| [3](eval/results-no-pattern/README.md): run 2's history, no pattern report given to the agent | 6 of 6 | 6 of 6: five test fixes, one handoff | 1 each | $0.28 | 3.1 min |

What these numbers say and what they don't:

- Every test fix matches the answer key's expected fix: an await, a reset in `beforeEach`, a test that builds its own order, a frozen `Date`, an injected carrier stub.
- The race in product code was handed off in all three runs, with the right diagnosis and the ways to fix it. In earlier runs on earlier code the agent twice fixed it in product code with a lock instead, which is also acceptable. Patching the test would not have been.
- Run 3 shows the pattern report did not change the outcome or the cost here. The planted bugs are small enough to find by reading the code. Whether the miner saves an agent time on a real codebase is not measured yet.
- Six textbook bugs in a 20-test suite are an easy eval. Treat this as proof that the loop works end to end, not as a fix rate for real projects.
- The miner's own numbers over four censuses are in [docs/design.md](docs/design.md#pattern-miner): it misses the clock signal about one time in four.

## Commands

```sh
npm install
npm test                 # the tool's own tests
npm run census -- --include-broken   # build a 50-run history from the demo suite
```

Each command reads history from a census (`--history out/history.jsonl`) or from GitHub Actions (`--github owner/repo`, with `GITHUB_TOKEN`).

| Command | What it does | Level |
|---|---|---|
| `flake-warden detect` | Sorts every test into flaky, broken, watching or stable, with fail rates and hours lost | observe |
| `flake-warden report` | Opens or updates one issue per flaky or broken test and writes a weekly summary | observe |
| `flake-warden gate <junit.xml>` | Prints a note for a failing check; exits 1 if a test outside the quarantine failed or the report holds no results | observe |
| `flake-warden quarantine` | Proposes quarantine additions and removals as a pull request | quarantine |
| `flake-warden mine` | Compares failed and passed runs of each flaky test and reports what separates them | observe |
| `flake-warden investigate --test "<id>"` | Lets an agent fix one test, verified by re-runs, and opens a draft pull request, or hands it off on the test's issue | investigate |
| `flake-warden scan owner/repo` | Previews re-run flips, the hours they cost and the tests behind them on any public repository, read-only, with nothing installed there | observe |
| `flake-warden serve [--port N]` | Serves a page on 127.0.0.1 where you paste a public GitHub repository and get its scan preview | observe |

Run `node src/cli.ts <command>` with no options to see its flags. `report` is a dry run unless given a token, and `quarantine` and `investigate` unless also given `--live`; a dry run writes every action as files under `out/github/`. `investigate` runs code the agent wrote, so run it in a disposable runner with no secrets, such as a CI job or a container.

`scan` needs nothing in the target repository. It reads the last `--days` (default 30) of GitHub Actions history and finds jobs that failed and then passed on a re-run of the same run, which tests the same commit. It reports the hours those re-runs cost and, where a JUnit artifact or the failed job's log names them, the tests behind each flip. Each test says how it was found (`junit` or `log:<runner>`) and how sure that is. It sends only GET requests, at most `--max-calls` (default 1500). Without `GITHUB_TOKEN`, GitHub allows 60 requests an hour and refuses artifact and log downloads, so only job flips are found. Responses are cached under `out/scan-cache/`; use `--no-cache` to see runs that finished since. `--json` prints the full result. On vitejs/vite over 14 days it found 21 job flips costing 1.3 hours, most of them one HMR test on Windows.

The level and the kill switch live in `.flaky/config.yml` in the target repository. The demo workflow in `.github/workflows/ci.yml` shows the setup: it uploads JUnit and run-order reports as `flake-warden-<attempt>-<job>` artifacts and runs `gate` after the tests.

## HTML report

`flake-warden report --html` also writes `<out>/report.html` next to `summary.md`, from the same history, in a dry run too. `npm run report:html` builds `out/report.html` from the census history: it mines every flaky test, picks up any `out/investigations/*/result.json`, and adds the eval table from `eval/results/results.json`. The page is one file with no scripts and no external requests, and it follows the system's light or dark setting.

```sh
npm run census -- --include-broken
npm run report:html
open out/report.html
```

![The HTML report for a 50-run census of the demo suite](docs/report-screenshot.png)

## Scan preview page

`flake-warden serve` serves http://127.0.0.1:8792/. Paste `owner/repo` or a github.com URL, pick the days, and the page shows what `scan` finds: the hours lost to re-runs, the jobs that failed and then passed on a re-run, the tests that JUnit artifacts or job logs name, with where each was found and how sure that is, and every limit the scan hit. One scan runs at a time. Answers are cached in `out/scan-cache/`; tick "refresh (ignore cache)" to ask GitHub again.

```sh
GITHUB_TOKEN=... node src/cli.ts serve
open http://127.0.0.1:8792/
```

A preview reads less than the CLI: 14 days by default and at most 30, 600 requests, 3000 runs, 150 re-run runs, 10 artifacts and 20 logs. The result page lists the caps it used. Without `GITHUB_TOKEN` only job flips are found.

## The demo suite

`demo/` is a small shop backend with 20 tests. Six fail some of the time because of real bugs, one bug per cause: a missing await, shared module state, test-order dependence, an unmocked clock, a stubbed network racing a timeout, and a race in product code. One more test fails every time; it is left out unless `DEMO_INCLUDE_PENDING=1` or `--include-broken` is set. `eval/manifest.json` is the answer key, and no name or comment in `demo/` gives a cause away (`npm run check:demo`).

- `npm run census` runs the suite 50 times in shuffled order and writes `out/history.jsonl`, one line per test per run, with its position in the file and its start time.
- `npm run check:detector` checks that the detector flags exactly the planted tests.
- `npm run check:miner` checks the pattern miner against the expected signal for each planted test, and measures its false-signal rate on stable tests.
- `npm run smoke:investigate` runs the investigator on every planted test with a scripted agent that replays the fix an earlier eval accepted, instead of the model, so the workspace, the repro runs, verification, the confirm step and the dry-run pull request run for real at no cost.
- `npm run eval` runs the miner and the investigator on every planted test and writes [eval/results](eval/results/README.md). It calls Claude Code headless and costs money; each attempt is capped at $1.50.

## Status

Every milestone in [docs/design.md](docs/design.md) is built. `scan` has run read-only against six public repositories. The detector's GitHub reader and the writer were tested only against responses shaped like the REST docs. `.github/workflows/ci.yml` first ran on GitHub on 2026-12-15: the tool job passed, and the demo job uploaded its results and ran the gate, which failed it as designed because the planted flakes are never quarantined.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately from the repository's Security tab.

## License

MIT
