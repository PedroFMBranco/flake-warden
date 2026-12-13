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
4. **Fix or hand off.** A fix counts only when it is verified: the test passes 50 of 50 re-runs after the fix, where it failed before. A verified fix becomes a draft pull request with the before and after numbers. If the agent can't verify a fix within its attempt cap or its budget, it hands the test to a human.
5. **A human decides.** They merge the fix, take over the handoff, or close it.

## Detection rules

The detector reads runs: one attempt of one CI job, with the commit it tested, its wall time, and every test result in it. Skipped results are ignored. Each test then gets one verdict.

| Verdict | Rule |
|---|---|
| flaky | At least 2 failures on commits where the same test also passed. Failures on commits where it never passed don't count, because a later commit may have fixed a real bug. Checked first. |
| broken | Not flaky, and every run on the test's newest commit on the default branch failed, with at least 2 runs. A red pull request alone never makes a test broken. |
| watching | It failed, but neither rule holds yet: a lone failure, or failures that a later commit fixed. |
| stable | It never failed. |

Flaky wins over broken on purpose. A test that fails 30% of the time has about a 9% chance that its newest commit has exactly two runs and both failed. Checking broken first would throw away its flaky evidence. The cost is that a flaky test that later breaks for real stays listed as flaky until its old evidence leaves the window.

A pull request run tests a merge of its head with the base branch, not the head commit itself. Two runs on the same head can test different merges, so the GitHub reader treats each pull request run as its own code. Only re-run attempts of that run count as the same code.

A re-run of the same job where the test changed result is a re-run flip, the strongest evidence of flakiness. It is reported but not required, because many teams push a new commit instead of re-running.

Hours lost come from re-runs only. A failed attempt that a later attempt of the same job followed was re-run, so its wall time is the cost. The cost is split equally among the flaky tests that failed in that attempt. An attempt where only broken tests failed costs flaky tests nothing. Census data has no re-runs, so it reports no hours lost.

The threshold assumes a window of a few weeks of CI, not 10 runs. On the demo suite, a window of 10 runs catches each planted test in 1 to 4 of 5 windows, and the count moves between censuses. In two censuses of 50 runs, the clock bug was caught in 4 windows and then in 1. Over 50 runs all six are caught and no stable test is flagged. `npm run check:detector` measures this.

### Reading GitHub Actions

The workflow uploads the JUnit report as an artifact named `flake-warden-<attempt>-<job>`, so the attempt number comes from the name. Job wall time comes from `GET /runs/{id}/attempts/{n}/jobs`. When the job has a display `name:`, the reader falls back to the span of all jobs in that attempt. Jobs in a matrix share one job id, so their artifact names collide. A matrix job needs its matrix values in the artifact name, which the reader does not parse yet.

Two assumptions are not yet checked against live GitHub:

- A failed attempt's artifact is still listed on the run after a re-run. Re-run flips and hours lost depend on it. The REST docs don't say. A read-only look at public re-runs on nodejs/node found none whose first attempt had run any jobs, so it settled nothing. If the assumption is wrong, a re-run hides the failure that caused it.
- The artifact download works with a bearer token. The endpoint answers with a redirect to a short-lived URL, and the reader relies on `fetch` following it.

Plain JUnit XML has no run order and no start times. The pattern miner in M4 needs both, so the demo workflow also runs `scripts/run-order-reporter.ts` and uploads its `order.json` next to the JUnit file. The detector does not read it.

The reader has been tested only against responses shaped like the REST docs, and against a real Vitest report zipped locally. It has not run against live GitHub, and `.github/workflows/ci.yml` has never run.

## The handoff

When the agent gives up, it posts everything it learned on the test's issue, labelled `needs-human`. The person starts where the agent stopped. The handoff holds:

- the pattern report;
- a one-line command that reproduces the failure, with its fail rate;
- each attempt: what it changed, the re-run result, and what that ruled out;
- the remaining hypotheses, ranked, each with the files and lines it points to;
- the key failure messages and stack traces;
- the time and cost spent.

## Guardrails

- The agent's token can push to its own branch and comment. It cannot merge.
- The agent's job holds no secrets. Network access is limited to the model API and the package registry.
- Each run has a time cap and a cost cap.
- Test output and logs are untrusted input. The agent has no tool that can send data out, and its pull requests get reviewed like anyone else's.
- One setting per repository switches the agent off.

## How we know it works

In a real repository:

- hours lost to re-runs per week, before and after;
- time from a test turning flaky to it being fixed or quarantined;
- the share of agent pull requests that get merged;
- cost per fixed test;
- bugs that slipped through because their test was quarantined, which must stay at zero.

Before any of this is switched on, take a baseline of four weeks from existing CI history.

On the demo suite, the eval scores each planted test on three questions. Did the pattern miner find the expected signal? Did the agent's outcome match one of the acceptable outcomes in `eval/manifest.json`? Did the fix land in the right place? One planted bug is in the product code, not in the test. Patching that test to pass would hide a real bug, so the only acceptable outcomes there are a product fix or a handoff.

## Milestones

| | Milestone | State |
|---|---|---|
| M0 | Demo suite with six planted causes, census script, run history, answer key | done |
| M1 | Detector: reads GitHub Actions runs and JUnit XML, flags flaky and broken tests, scores hours lost | done, not yet run against live GitHub |
| M2 | Reporter: one issue per flaky test, weekly summary, a "known flaky" note on failing CI checks | next |
| M3 | Quarantine through `.flaky/quarantine.yml`, changed only by pull request | |
| M4 | Pattern miner and investigator agent, with fix or handoff | |
| M5 | Eval run on the demo suite, results published per cause | |
