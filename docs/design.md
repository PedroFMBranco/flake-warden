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
| M1 | Detector: reads GitHub Actions runs and JUnit XML, flags flaky and broken tests, scores hours lost | next |
| M2 | Reporter: one issue per flaky test, weekly summary, a "known flaky" note on failing CI checks | |
| M3 | Quarantine through `.flaky/quarantine.yml`, changed only by pull request | |
| M4 | Pattern miner and investigator agent, with fix or handoff | |
| M5 | Eval run on the demo suite, results published per cause | |
