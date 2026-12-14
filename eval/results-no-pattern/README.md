# Eval results

Commit 8567ae0, model sonnet, 3 attempts and $1.5 per attempt at most. The agent got no pattern report (ablation); the miner columns still score the miner. Each fix was verified on at least 50 runs of its test file (more when the test failed rarely; see Verified on), then confirmed on 200 more in a fresh copy.

| Cause | Miner expected | Miner found | Miner right | Outcome | Acceptable | Fix in right place | Verified on | Confirmed | Attempts | Cost |
|---|---|---|---|---|---|---|---|---|---|---|
| missing-await | no pattern | no pattern | yes | fix-test (test) | yes | yes | 50 runs | 200/200 passed | 1 | $0.04 |
| shared-state | pattern: tests-run-before | pattern: tests-run-before | yes | fix-test (test) | yes | yes | 50 runs | 200/200 passed | 1 | $0.05 |
| order-dependence | pattern: tests-run-before | pattern: tests-run-before | yes | fix-test (test) | yes | yes | 50 runs | 200/200 passed | 1 | $0.03 |
| unmocked-clock | pattern: wall-clock | pattern: wall-clock | yes | fix-test (test) | yes | yes | 54 runs | 200/200 passed | 1 | $0.05 |
| unmocked-network | pattern: duration-near-timeout | pattern: duration-near-timeout | yes | fix-test (test) | yes | yes | 50 runs | 200/200 passed | 1 | $0.05 |
| product-race | no pattern | no pattern | yes | handoff | yes | n/a | n/a | n/a | 1 | $0.05 |

Miner right: 6 of 6. Acceptable outcome: 6 of 6. Total cost $0.28, 3.1 min.

Each cause has its own folder with the pull request body or the handoff, the patch, and the full investigation record.
