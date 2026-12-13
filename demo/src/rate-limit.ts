export class RateLimitError extends Error {
  constructor(key: string) {
    super(`too many requests: ${key}`);
    this.name = 'RateLimitError';
  }
}

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

// Fixed windows aligned to the epoch, so every instance agrees on boundaries.
export function createRateLimiter({ limit, windowMs }: RateLimitOptions) {
  const counts = new Map<string, { window: number; count: number }>();

  return {
    take(key: string): void {
      const window = Math.floor(Date.now() / windowMs);
      const entry = counts.get(key);
      const count = entry?.window === window ? entry.count : 0;
      if (count >= limit) throw new RateLimitError(key);
      counts.set(key, { window, count: count + 1 });
    },
  };
}
