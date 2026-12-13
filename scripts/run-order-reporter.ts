import { writeFileSync } from 'node:fs';
import type { Reporter, TestCase } from 'vitest/node';

export interface StartedTest {
  file: string;
  name: string;
  startTime: number;
}

// JUnit lists tests in definition order with no start times, so census needs
// this sidecar to know the shuffled order each run actually used.
// Start times have whole-millisecond resolution, so the order of
// onTestCaseResult calls, not startTime, is the source of truth for sequence.
export default class RunOrderReporter implements Reporter {
  private readonly finished: TestCase[] = [];

  onTestCaseResult(test: TestCase) {
    this.finished.push(test);
  }

  onTestRunEnd() {
    const outFile = process.env.RUN_ORDER_FILE;
    if (!outFile) return;
    const started: StartedTest[] = this.finished.map((test) => ({
      file: test.module.relativeModuleId,
      name: test.fullName,
      startTime: test.diagnostic()?.startTime ?? Number.NaN,
    }));
    writeFileSync(outFile, JSON.stringify(started, null, 2));
  }
}
