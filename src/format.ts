export function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

export function percent(rate: number): string {
  return `${(rate * 100).toFixed(0)}%`;
}

// Most re-runs cost minutes, which "0.0 h" would hide.
export function duration(ms: number): string {
  return ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`;
}
