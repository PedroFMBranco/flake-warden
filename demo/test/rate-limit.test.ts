import { afterEach, describe, expect, test, vi } from 'vitest';
import { createDb } from '../src/db.ts';
import { createRateLimiter, RateLimitError } from '../src/rate-limit.ts';

const db = createDb();

// Tests use a short window so they do not have to wait out a real one.
function limitedLookup(limit: number, windowMs: number) {
  const limiter = createRateLimiter({ limit, windowMs });
  return async (customerId: string, sku: string) => {
    limiter.take(customerId);
    return db.get(`product:${sku}`);
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('rate limit', () => {
  test('rejects the fourth request from a customer within one window', async () => {
    const lookup = limitedLookup(3, 50);
    for (const sku of ['MUG', 'TEE', 'CAP']) await lookup('cust-1', sku);
    await expect(lookup('cust-1', 'POSTER')).rejects.toThrow(RateLimitError);
  });

  test('lets a customer back in once the window has passed', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T10:00:00.000Z'));
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000 });

    limiter.take('cust-2');
    expect(() => limiter.take('cust-2')).toThrow(RateLimitError);

    vi.setSystemTime(new Date('2026-03-01T10:00:01.000Z'));
    expect(() => limiter.take('cust-2')).not.toThrow();
  });
});
