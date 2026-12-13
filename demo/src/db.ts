import { pickDelay, sleep } from './latency.ts';

export interface Db {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  list<T>(prefix: string): Promise<T[]>;
}

export interface DbOptions {
  minLatencyMs?: number;
  maxLatencyMs?: number;
}

// In-memory stand-in for the real database, with its round-trip latency.
export function createDb({ minLatencyMs = 1, maxLatencyMs = 4 }: DbOptions = {}): Db {
  const rows = new Map<string, unknown>();
  const roundTrip = () => sleep(pickDelay(minLatencyMs, maxLatencyMs));

  return {
    async get<T>(key: string) {
      await roundTrip();
      return structuredClone(rows.get(key)) as T | undefined;
    },
    async set<T>(key: string, value: T) {
      await roundTrip();
      rows.set(key, structuredClone(value));
    },
    async list<T>(prefix: string) {
      await roundTrip();
      return [...rows]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, value]) => structuredClone(value) as T);
    },
  };
}
