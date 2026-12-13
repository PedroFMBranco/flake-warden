import { expect, test } from 'vitest';
import { splitRefund } from '../src/refunds.ts';

test('refunds the full amount across three instalments', () => {
  const parts = splitRefund(1000, 3);
  expect(parts).toHaveLength(3);
  expect(parts.reduce((sum, p) => sum + p, 0)).toBe(1000);
});
