export function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

export function percent(rate: number): string {
  return `${(rate * 100).toFixed(0)}%`;
}
