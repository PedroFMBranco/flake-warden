// Simulated I/O delays come from a seeded xorshift32 stream so a run can be
// replayed with the same delays by setting DEMO_SEED.
let state = (Math.imul(Number(process.env.DEMO_SEED) || Date.now(), 0x9e3779b9) >>> 0) || 1;

function next(): number {
  state ^= state << 13;
  state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return state;
}

for (let i = 0; i < 8; i++) next();

export function pickDelay(minMs: number, maxMs: number): number {
  return minMs + (next() % (maxMs - minMs + 1));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
