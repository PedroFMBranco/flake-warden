import { pickDelay, sleep } from './latency.ts';

export interface Parcel {
  weightGrams: number;
  country: string;
}

const baseCentsByCountry: Record<string, number> = { PT: 450, ES: 690, FR: 890 };
const CENTS_PER_100G = 35;

export function carrierPrice(parcel: Parcel): number {
  const base = baseCentsByCountry[parcel.country] ?? 1490;
  return base + Math.ceil(parcel.weightGrams / 100) * CENTS_PER_100G;
}

// Stands in for the carrier's HTTP rate API, response times included.
export async function fetchCarrierRate(parcel: Parcel): Promise<number> {
  await sleep(pickDelay(15, 65));
  return carrierPrice(parcel);
}
