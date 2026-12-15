# Design

## The problem

A flaky test fails some of the time on the same code. Teams lose hours re-running CI jobs until they go green, and after a while they stop trusting red builds at all. Detection tools exist, and so do agents that try to fix flaky tests. flake-warden adds two things: a trust ladder, so a team decides how much the tool may do on its own, and a planted-flake eval that publishes how often the agent fixes each kind of cause.

## The trust ladder

Each repository picks a level, and it can step back down at any time.

| Level | What flake-warden does on its own |
|---|---|
| observe | Detects flaky tests and reports the hours they cost. Changes nothing. |
| quarantine | Opens a pull request that adds a test to `.flaky/quarantine.yml`. A human merges it. A quarantined test still runs, but it no longer blocks a merge. |
| investigate | An agent works on each flaky test and opens a draft fix pull request, or hands the test to a human. |

At no level does it merge, delete a test, change CI config, or turn off a check.

## The flow

1. **Detect, without AI.** A test is flaky when it fails several times mixed with passes on the same code, inside a time window. A test that fails every time is broken, not flaky, and gets reported as such.
2. **Mine patterns, without AI.** For each flaky test, plain code compares the runs that failed with the runs that passed. It checks which tests ran earlier, how long the test took against its timeout, where in the clock window it started, and which runner it ran on. The output is a short pattern report, or "no pattern found".
3. **Investigate, with the agent.** The agent starts from the pattern report.
   - If there is a pattern, it reproduces the failure under that condition and checks how the condition affects the test. One example: the test always fails after test X, so run it after X and then without X.
   - If there is no pattern, it works from the failure messages and stack traces.
4. **Fix or hand off.** A fix counts only when it is verified: the test passes every one of at least 50 re-runs after the fix, where it failed before, and passes them again in a fresh copy of the repository with only the patch applied. A verified fix becomes a draft pull request with the before and after numbers. If the agent can't verify a fix within its attempt cap or its budget, it hands the test to a human.
5. **A human decides.** They merge the fix, take over the handoff, or close it.

## Detection rules

The detector reads runs: one attempt of one CI job, with the commit it tested, its wall time, and every test result in it. Skipped results are ignored. Each test then gets one verdict.

| Verdict | Rule |
|---|---|
| flaky | At least 2 failures on commits where the same test also passed. Failures on commits where it never passed don't count, because a later commit may have fixed a real bug. |
| broken | Every run on the test's newest commit on the default branch failed, with at least 2 runs, and the test is not flaky. A flaky test is broken instead when that newest commit has at least 5 runs, all failed. A red pull request alone never makes a test broken. |
| watching | It failed, but neither rule holds yet: a lone failure, or failures that a later commit fixed. |
| stable | It never failed. |

Flaky wins over a short all-failed streak on purpose. A test that fails 30% of the time has about a 9% chance that its newest commit has exactly two runs and both failed, so 2 failed runs alone would throw away its flaky evidence. Five failed runs in a row happen to that test by luck about 0.2% of the time, so a flaky test whose newest commit has at least 5 runs, all failed, is broken (`--min-broken-runs-over-flaky`). A flaky test that breaks for real on a commit with fewer runs stays listed as flaky until that commit gets more runs or its old evidence leaves the window. On a default branch where each commit gets one run, which is common, the newest commit reaches 5 runs only through re-runs or scheduled or manual runs of that same commit, so this rule rarely fires there.

A pull request run tests a merge of its head with the base branch, not the head commit itself. Two runs on the same head can test different merges, so the GitHub reader treats each pull request run as its own code. Only re-run attempts of that run count as the same code.

Only push, scheduled and manual runs count as runs on a branch. Every other run gets a branch name no branch can have, such as `pr:main` for a pull request from a branch named `main`. Without that, a fork's pull request from its own `main` would count as the default branch and could make a test broken.

Mixed results count per commit and job. A test that always fails in one job and always passes in another on the same commit differs by environment, not by luck, so it is not flaky; the broken and watching rules decide it. The GitHub reader takes the job from the artifact name; census runs have none.

A re-run of the same job where the test changed result is a re-run flip, the strongest evidence of flakiness. It is reported but not required, because many teams push a new commit instead of re-running.

Hours lost come from re-runs only. A failed attempt that a later attempt of the same job followed was re-run, so its wall time is the cost. The cost is split equally among the flaky tests that failed in that attempt. An attempt where only broken tests failed costs flaky tests nothing. Census data has no re-runs, so it reports no hours lost.

The threshold assumes a window of a few weeks of CI, not 10 runs. On the demo suite, a window of 10 runs catches each planted test in 1 to 4 of 5 windows, and the count moves between censuses. In two censuses of 50 runs, the clock bug was caught in 4 windows and then in 1. Over 50 runs all six are caught and no stable test is flagged. `npm run check:detector` measures this.

### Reading GitHub Actions

The workflow uploads the JUnit report as an artifact named `flake-warden-<attempt>-<job>`, so the attempt number comes from the name. Job wall time comes from `GET /runs/{id}/attempts/{n}/jobs`. When the job has a display `name:`, the reader falls back to the span of all jobs in that attempt. Jobs in a matrix share one job id, so their artifact names collide. A matrix job needs its matrix values in the artifact name, which the reader does not parse yet.

Two assumptions about GitHub were open until `scan` (below) read live public repositories:

- A failed attempt's artifact is still listed on the run after a re-run. Re-run flips and hours lost depend on it. The REST docs don't say. On containerd/containerd the same artifact name is listed once per attempt, so the assumption holds.
- The artifact download works with a bearer token. The endpoint answers with a redirect to a short-lived URL. `scan` downloaded artifacts this way on containerd/containerd, sending the token to the API host only and nothing to the storage host.

Plain JUnit XML has no run order and no start times. The pattern miner in M4 needs both, so the demo workflow also runs `scripts/run-order-reporter.ts` and uploads its `order.json` next to the JUnit file. The detector does not read it.

The detector's own reader (`src/sources/github.ts`) has been tested only against responses shaped like the REST docs, and against a real Vitest report zipped locally. `scan` uses its own read-only client, so the two facts above come from that client, not from the reader. The reader and the writer have still never run against live GitHub. `.github/workflows/ci.yml` first ran on GitHub on 2026-12-15: the demo job uploaded its `flake-warden-1-demo` artifact and ran the gate, which failed the job as designed because the planted flakes are never quarantined.

## Configuration

`.flaky/config.yml` in the target repository holds the level and the kill switch:

```yaml
level: observe        # observe | quarantine | investigate
enabled: true
```

Whenever `report` or `quarantine` will write to GitHub, which takes a token and a target repository (and `--live` for `quarantine`), they read this file from the target repository's default branch through the contents API, whether the history came from `--history` or `--github`. The setting that a human merged decides, whatever the local checkout holds. A dry run with `--github` reads it from that repository's default branch too. Only a dry run on `--history` reads it from `--repo-dir`. `quarantine` reads `.flaky/quarantine.yml` from the same place, so a live proposal starts from the quarantine on the default branch and a stale checkout cannot feed it. `investigate --live` reads the config from the `--repo` default branch, and without `--live` from `--repo-dir`. A missing file means `observe`, enabled. An unknown level or an unknown key is an error, so a misspelled kill switch cannot leave the tool on. With `enabled: false`, `report` and `quarantine` write nothing and say so, and `gate` applies no quarantine, so every failure blocks. A command that needs a higher level than the file sets refuses and writes nothing.

## Issues and the weekly summary

`report` opens one issue per flaky test (label `flaky-test`) and one per broken test (label `broken-test`). Each body starts with `<!-- flake-warden:test=<first 12 hex chars of sha1(test id)> kind=flaky -->`, or `kind=broken`, and later runs find the issue by that marker among all open issues, whatever their labels, and update it. Running `report` twice in a row creates nothing the second time, even when GitHub dropped the labels because the token lacks push access. A test that moves between flaky and broken is detected by the kind in its issue's marker, not by the title. Its issue gets the new title, marker and label; other labels on it stay. While the kind stays the same, an update changes only the body, so a title that a human edited survives. A marker without a kind, written by an earlier version, is read as flaky. It never closes an issue; a test that stops being flaky shows up under "No longer flaky" in the summary instead.

`gate` prints a note for a failing check, with each failed test marked as a new failure, broken, known flaky or quarantined. New failures come first, because they are the ones to look at.

## Quarantine

`.flaky/quarantine.yml` is a list sorted by test id, so diffs stay small:

```yaml
# Managed by flake-warden. Change it only through a pull request that a human merges.
- test: "demo/test/orders.test.ts :: orders > finds an order by id right after saving it"
  reason: failed 9 of 30 runs (30%) on 1 commit(s) where it also passed
  issue: 1
  added: 2026-12-14
```

- A proposal adds flaky tests that are not yet quarantined and have at least 3 failures, most expensive first.
- It never adds a broken test.
- The quarantine holds at most 5% of all tests in the window, rounded down, and one proposal adds at most 3.
- It removes a quarantined test that passed each of at least 20 runs, and one that is now broken, so a real failure cannot hide there.
- Every change is a pull request from its own branch. flake-warden never writes to the default branch and never merges.
- `gate` applies a merged quarantine at every level. A quarantined test still runs; its failure is reported but does not block.
- On a pull request, `gate --quarantine-ref origin/<base>` reads `.flaky/` from the base branch instead of the working tree, so a pull request that adds its own failing test to the quarantine still blocks. The demo workflow does this; on a push it reads the working tree.
- That protects the quarantine file only. A pull request runs its own copy of the workflow, and of `gate` too when the workflow runs it from the checkout as the demo workflow does, so a pull request that edits either can still make its check pass. Review of those files has to cover that.
- A report with no test results fails the gate, so a test runner that crashed before writing results cannot pass.

## Pattern miner

The pattern miner reads run history with run order: each test's position in its file, the test that ran just before it, and its start time. Census and the run-order reporter in the demo workflow write this. Plain JUnit has none of it, so the GitHub reader cannot feed the miner yet.

For one flaky test it tests three kinds of hypothesis.

- **Tests run before.** For every other test in the same file, does the test fail more often when that test ran earlier, or ran immediately before? Both directions count, because a test can also fail when a setup test did not run.
- **Duration.** Are failed runs slower than passed runs? This is reported only when a cut exists that at least 80% of failures reach and at least 90% of passes stay below, which is what a timeout looks like.
- **Wall clock.** Do failures cluster at one phase of a clock period? The periods are a 1-2-5 ladder from 10 ms to 10 s plus the minute, the hour and the day, each kept only when the history spans at least two of them.

Every hypothesis gets a p-value from the same permutation test, which shuffles which runs failed 19,999 times. Holm's correction runs over every hypothesis tested for that test, and a signal is reported only below an adjusted 0.01. These thresholds were fixed in a commit before the miner saw any census data. With 50 runs the smallest possible adjusted p-value is about 1e-3, so a p-value at that level means "at or below". Order and start time are known before the test runs, but duration is measured after it, and failing can itself make a test slower. So an order or clock signal ranks above a duration signal; this one rule was added after looking at data, and fresh histories did not show that it helps.

On four censuses of 50 runs, the miner found the expected signal for both order-dependent tests and the network timeout every time. Both trace tests came out with no pattern every time. The clock test was found in 3 of 4: with 5 to 11 failures its phase signal sits close to the threshold. The duration signal also fires when failing just takes longer: about 1 ms extra on the shared-state test in all four censuses, and on the clock test in two. With random failure labels on the stable tests, 0.7% of reports had a signal. `npm run check:miner` reproduces these numbers.

## The investigator

`investigate` needs level `investigate` in `.flaky/config.yml`. It copies the repository into a throwaway workspace and hides the paths it is told to hide, such as the answer key. `node_modules` comes in as a copy-on-write clone (`cp -c` on macOS, `cp --reflink=auto` elsewhere) and is made read-only, except for the two cache folders Vite writes on every run (`.vite` and `.vite-temp`), which start empty. The harness keeps its git snapshot of the workspace in a separate temporary folder, so nothing inside the workspace leads to it.

The snapshot holds every file in the workspace except the root `node_modules`, `out` and `reports` folders; a folder of that name further down is included, and `.gitignore` files are not obeyed. The harness keeps the id of the baseline tree in memory. Each diff stages the workspace into a fresh temporary index and compares it with that tree, so a commit, a moved ref or an edited index in the git folder cannot hide an edit. If the git folder is damaged so that the diff fails, the investigation stops with that reason; it never reads a failed diff as "no change". Paths are listed as they are, non-ASCII included, and a rename is listed as a delete and an add.

It runs the test's file 50 times with a new random order each time, to measure the fail rate before any change. Fewer than 3 failures cannot tell a fix from luck, so a baseline with fewer is extended to 200 runs. A test that still fails fewer than 3 times is handed off without calling the agent. Each test run has a time cap of 5 minutes; a run that hits it is killed with its whole process group and counts as crashed.

The agent is a headless Claude Code run in restricted mode. Its file tools stay inside the workspace, the only command it can run is the test runner, and it has no web tool and no MCP server. It gets the test id, the fail rate, the repro command, the pattern report and the recent failures, and it ends with a JSON verdict: fix or handoff, where, the cause, and ranked hypotheses.

The harness, not the agent, decides whether a fix counts:

- The fix must pass every verification run. There are at least 50, and more when the test fails rarely: enough that a change that fixes nothing passes by luck less than 5% of the time over all attempts. That is `ln(0.05 / attempts) / ln(1 - p)` runs, where `p` is a low estimate of the baseline fail rate, `max(f - 2 sqrt(f), 1) / runs` for `f` failures, so a baseline that failed more than usual by luck cannot shorten verification. The count is capped at 500. When the cap cuts it, the result records it and the pull request says the guarantee is weaker.
- After the fix passes in the agent's workspace, the harness makes a brand-new workspace from the repository, applies the patch there and runs the same number of verification runs again, under the same rules. Only a fix that passes both counts, and the result records both run counts. Anything the patch does not carry, such as an edit to the cloned `node_modules` after a `chmod` or a file outside the snapshot, is left behind, and a patch that does not apply is rejected.
- Every test that ran in every baseline run must still run in every verification run. Deleting or skipping a polluter is rejected as surely as skipping the target.
- No test in the file that never failed before may start failing. No other test's fail rate may rise by more than 10 percentage points when the rise is also significant (one-sided Fisher exact test, p < 0.01). Without the significance test, a second flaky test in the same file moved enough between 50-run samples to reject correct fixes: 6 of 50 before and 15 of 50 after is p = 0.024. Unhandled errors may not appear when the baseline had none, or rise significantly when it had some. No verification run may crash or hit the time cap.
- A test file may not gain skips or longer timeouts: an option, a number of three digits or more, or any other value passed as the third argument on a line that closes a test callback, such as `}, 9e9)` or `}, TIMEOUT)`. Retry options (`retry`, `repeats`) and `vi.setConfig` are rejected in any file, and so is any change to a test runner config file. A `catch` is rejected in test files and in test helper folders (`test`, `tests`, `__tests__`, `spec`, `fixtures`, `helper`, `helpers`); product code may add one.
- A loosened assertion cannot be told apart from a real fix by a pattern, so the pull request asks the reviewer to read the assertion diff.

A rejected attempt resumes the same agent session with the reason, up to three attempts and a spending cap per attempt. Then it hands off. An attempt that ends without reporting its cost, such as one that hit its time cap, records the cost as unknown, and so does the total.

A verified fix that changes only test files is a test fix. Any other verified fix, including one that changes test and product code together, is recorded as a product fix with `where` set to `product` or `both`. The eval accepts a fix only when `where` matches the place the answer key names.

With `--live`, a token and `--repo`, a verified fix becomes a draft pull request from the branch `flake-warden/fix-<key>-<hash>`, where the key is the one in the issue marker and the hash is the first 8 hex characters of the patch's sha1. A different fix gets a different branch, so a new fix never lands on the branch of a closed pull request with its old commits. When that exact branch already has an open pull request, it says "already open" and writes nothing. A new branch is cut from the default branch head, and the patch is applied to the files there, so a stale checkout cannot revert newer changes. A fix that deletes or renames a file, or whose patch does not apply to the default branch, is not published: the command still writes its local result files, then says "not published" and why. A handoff becomes a comment on the test's issue, found by its marker, with the label `needs-human`. Without `--live`, both are written under `out/github/` by the dry-run writer.

## The handoff

When the agent gives up, `investigate --live` posts everything it learned on the test's issue, found by its marker, and labels it `needs-human`. With no open issue for the test it posts nothing and says so; `report` opens that issue. The person starts where the agent stopped. The handoff holds:

- the pattern report;
- a one-line command that reproduces the failure, with its fail rate;
- each attempt: what it changed, the re-run result, and what that ruled out;
- the remaining hypotheses, ranked, each with the files and lines it points to;
- the key failure messages and stack traces;
- the time and cost spent.

## Guardrails

- The token that `investigate --live` uses can push to its own branch and comment. It cannot merge.
- Each attempt has a time cap and a cost cap, and each test run has a time cap.
- Test output and logs are untrusted input. The agent's own tools cannot reach the network, but test code it writes can, so the runner's network access is what limits what leaves it. Its pull requests get reviewed like anyone else's.
- One setting per repository switches the agent off.

What the workspace does and does not protect:

- The agent's file tools stay inside the workspace, so the hidden paths and the real `node_modules` are out of their reach. That rule holds against the file tools only.
- The test runner executes code the agent wrote, with the user's permissions. That code can read any file by its absolute path, open network connections, and see the environment it runs in. The workspace is not a sandbox.
- The external snapshot and the fresh-copy confirmation stop that code from hiding an edit from the diff, and from passing because of state the patch does not carry, such as an edited `node_modules`. They cannot stop it from reading the disk or reaching the network.
- A fix pull request runs on its own copy of the workflow, and of `gate` when the workflow runs it from the checkout. Review a change to either as closely as any other.
- The harness drops every environment variable whose name looks like a secret (`TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `CREDENTIAL`, `AWS_*`, `GH_*`, `GITHUB_*`) before it starts the agent and before each test run. The agent process keeps `ANTHROPIC_API_KEY`, so the test runner the agent starts itself inherits it too. Secrets in files on disk are not covered.
- With `--live`, the harness process itself holds `GITHUB_TOKEN`. The scrub keeps it out of the agent's and the test runs' environments, but code running as the same user could still read it from that process, so give `--live` a token that can only push branches and comment.
- Run as root, which is the default in many containers, the read-only clone of `node_modules` protects nothing. Run as an unprivileged user.
- So `investigate` must run in a disposable runner with no secrets: a CI job or a container that holds only the checkout, the model key and, with `--live`, that narrow token. Run locally, it is a convenience for trying the tool, not a sandbox.

## How we know it works

In a real repository:

- hours lost to re-runs per week, before and after;
- time from a test turning flaky to it being fixed or quarantined;
- the share of agent pull requests that get merged;
- cost per fixed test;
- bugs that slipped through because their test was quarantined, which must stay at zero.

Before any of this is switched on, take a baseline of four weeks from existing CI history.

On the demo suite, the eval scores each planted test on three questions. Did the pattern miner find the expected signal? Did the agent's outcome match one of the acceptable outcomes in `eval/manifest.json`? Did the fix land in the right place? One planted bug is in the product code, not in the test. Patching that test to pass would hide a real bug, so the only acceptable outcomes there are a product fix or a handoff.

## Scanning any repository

`scan` previews what flake-warden would find on a repository that has not installed it. It reads only what GitHub Actions keeps for every run, and it sends only GET requests. It cannot run the pattern miner, which needs run order, or the investigator, which would run someone else's code.

**Job flips.** The run list is read one UTC day per query, because the API returns at most 1000 runs for one query. A day with more runs is read only for its newest 1000, and a note says so. `total_count` never reads above 2500, which the docs do not say. For each run with `run_attempt` above 1, scan lists the jobs of every attempt. "Re-run failed jobs" lists every job in the new attempt with a new id, but a job that did not run again keeps the start and end times of the attempt it came from, so only a job with new timestamps counts as run in that attempt. A job flipped when it failed (`failure` or `timed_out`, not `cancelled`) in one attempt and succeeded in a later attempt of the same run. Re-run time is the job's own wall time for each failed execution that a later attempt ran again, so fail, fail, pass is one flip that charges both failures.

An attempt that lists no jobs gets one more request for its conclusion. `action_required` means a fork's pull request waited for a maintainer's approval, which is not a re-run, so it is counted apart and does not use up `--max-reruns`. On apache/airflow 204 of 214 re-run runs examined were such waits, and on nodejs/node 81 of 84. Any other empty attempt counts as missing data. Jobs are fetched only for re-run runs, so a job's failure count covers those runs, not the whole window.

**Tests, best effort.** For each run with a flip, scan lists the artifacts whose name suggests test results (junit, test-results, test-report, surefire, xunit). An artifact's attempt comes from its name when the name carries it, else from its upload time when that falls inside one attempt's jobs; otherwise it is not downloaded and a note counts it. Its job is the one job whose name holds every non-generic word of the artifact's name, or the one job running at upload time. A test that failed in one attempt and passed in a later attempt of the same job is a candidate: high confidence when both attempts came from names, medium when they came from upload times, low when either result has no job.

For a flipped job that no JUnit from the same job covers, scan reads the end of the failed job's log and looks for one runner's failed-test lines: Vitest, Jest, pytest, Go and gotestsum, Ginkgo, and Maven surefire. A log match is at most medium confidence, because the log shows the test failed and the job passed later, not the re-run's own result for that test.

**Limits.** Requests are serial, as GitHub's REST best practices ask. A 502, 503, 504 or dropped connection is retried twice. The client stops at the call budget (`--max-calls`, default 1500), when `x-ratelimit-remaining` falls to a reserve, or when GitHub refuses for its rate limit, and the scan ends with what it has and a note. Without a token GitHub allows 60 requests an hour and refuses log and artifact downloads, so only job flips are found. Every response body is cached under `out/scan-cache/<owner>/<repo>/`, cut to the fields scan reads; the cache is a snapshot until `--no-cache` or the folder is deleted.

**What it found.** Read-only runs over 14 days, measured from an empty cache on 2026-12-14:

| Repository | Runs read | Job flips | Lost to re-runs | Requests |
|---|---|---|---|---|
| vitejs/vite | 2741 | 21 in 19 runs | 1.3 h | 125 |
| containerd/containerd | 1598 | 131 in 50 runs | 39.0 h | 233 |
| apache/airflow | 3000 (back to Dec 11 only) | 6 in 2 runs | 3.6 h | about 700 |
| home-assistant/core | 3000 (back to Dec 11 only) | 0 | 0 | 33 |

On vite, seven of the Windows job's flips trace to one HMR test, found in the job logs. On airflow the flipped jobs' logs end with a lost EC2 spot instance, so scan names no test, which is the right answer. A gate job that only reports other jobs' results, such as airflow's "CI passed", still counts as a flip.

### The preview server

`serve` puts `scan` behind a page on 127.0.0.1, and the process holds the user's GitHub token, so the server trusts no request by default. It answers only requests whose Host is 127.0.0.1 or localhost on its own port, which defeats DNS rebinding. A scan starts only from a JSON POST whose Origin, if sent, is the server itself, so a plain form post from another site is refused. It sends no CORS headers, and every page carries a content security policy that allows only its own script. The token is cut out of every reply and log line before it leaves the process. Results are rendered on the server through the same escaping tag as the HTML report, links go only to github.com, and the page script polls for status and writes text, never markup. The CLI and the server call one function, `runScan`, so they cannot drift apart.

An artifact is capped twice: the download by `--max-artifact-mb`, and what it inflates to at ten times that, because a small zip can expand without limit. The unzip runs in process and keeps only `.xml` files.

## Milestones

| | Milestone | State |
|---|---|---|
| M0 | Demo suite with six planted causes, census script, run history, answer key | done |
| M1 | Detector: reads GitHub Actions runs and JUnit XML, flags flaky and broken tests, scores hours lost | done, not yet run against live GitHub |
| M2 | Reporter: one issue per flaky test, weekly summary, a "known flaky" note on failing CI checks | done, dry runs only |
| M3 | Quarantine through `.flaky/quarantine.yml`, changed only by pull request | done, dry runs only |
| M4 | Pattern miner and investigator agent, with fix or handoff | done |
| M5 | Eval run on the demo suite, results published per cause | done, see [eval/results](../eval/results/README.md) |
| M6 | `scan`: preview re-run flips and flaky test candidates on any public repository | done, run read-only on six public repositories |
| M7 | `serve`: a local page that runs `scan` for a pasted repository URL | done, checked in a browser on vitejs/vite from the cache |
