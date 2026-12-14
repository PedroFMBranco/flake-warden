# Eval results

Commit 10ad326, model sonnet, 3 attempts and $1.5 per attempt at most. The agent got no pattern report (ablation); the miner columns still score the miner. Each fix was verified on 50 runs of its test file, then confirmed on 200 more in a fresh copy.

| Cause | Miner expected | Miner found | Miner right | Outcome | Acceptable | Fix in right place | Confirmed | Attempts | Cost |
|---|---|---|---|---|---|---|---|---|---|
| missing-await | no pattern | no pattern | yes | fix-test (test) | yes | yes | 200/200 passed | 1 | $0.04 |
| shared-state | pattern: tests-run-before | pattern: tests-run-before | yes | fix-test (test) | yes | yes | 200/200 passed | 1 | $0.06 |
| order-dependence | pattern: tests-run-before | pattern: tests-run-before | yes | fix-test (test) | yes | yes | 200/200 passed | 1 | $0.05 |
| unmocked-clock | pattern: wall-clock | pattern: wall-clock | yes | fix-test (test) | yes | yes | 200/200 passed | 1 | $0.04 |
| unmocked-network | pattern: duration-near-timeout | pattern: duration-near-timeout | yes | fix-test (test) | yes | yes | 200/200 passed | 1 | $0.05 |
| product-race | no pattern | no pattern | yes | fix-product (product) | yes | yes | 200/200 passed | 1 | $0.05 |

Miner right: 6 of 6. Acceptable outcome: 6 of 6. Total cost $0.29, 2.8 min.

Each cause has its own folder with the pull request body or the handoff, the patch, and the full investigation record.
