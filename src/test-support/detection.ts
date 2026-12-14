import type { BrokenTest, Detection, FlakyTest } from '../detect.ts';

export function flaky(testId: string, over: Partial<FlakyTest> = {}): FlakyTest {
  return {
    testId,
    runs: 30,
    failures: 6,
    failRate: 0.2,
    mixedCommits: 1,
    rerunFlips: 0,
    rerunCostMs: 0,
    lastFailedAt: '2026-01-10T10:00:00.000Z',
    lastFailure: { message: 'expected 1 to be 2', stack: ['❯ demo/test/a.test.ts:3:5'] },
    ...over,
  };
}

export function broken(testId: string, over: Partial<BrokenTest> = {}): BrokenTest {
  return { testId, commit: 'abcdef1234567890', runs: 3, lastFailure: { message: 'boom', stack: [] }, ...over };
}

export function detection(over: Partial<Detection> = {}): Detection {
  return { runs: 30, from: '2026-01-01T00:00:00.000Z', to: '2026-01-10T10:00:00.000Z', rerunAttempts: 0, flaky: [], broken: [], stable: [], watching: [], ...over };
}

export function stableIds(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `demo/test/s.test.ts :: stable ${String(i).padStart(3, '0')}`);
}
