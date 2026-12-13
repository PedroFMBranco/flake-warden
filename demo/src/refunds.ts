export function splitRefund(totalCents: number, instalments: number): number[] {
  const each = Math.floor(totalCents / instalments);
  return Array.from({ length: instalments }, () => each);
}
