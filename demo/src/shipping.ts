import { fetchCarrierRate, type Parcel } from './carrier.ts';

export type RateSource = (parcel: Parcel) => Promise<number>;

export interface ShippingQuote {
  cents: number;
  source: 'carrier' | 'flat';
}

export const FLAT_RATE_CENTS = 795;

class TimeoutError extends Error {}

function withTimeout<T>(pending: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createShippingQuoter({
  rateSource = fetchCarrierRate,
  timeoutMs = 50,
}: { rateSource?: RateSource; timeoutMs?: number } = {}) {
  return {
    async quote(parcel: Parcel): Promise<ShippingQuote> {
      try {
        return { cents: await withTimeout(rateSource(parcel), timeoutMs), source: 'carrier' };
      } catch (error) {
        // Checkout must not stall on the carrier, so a slow answer gets the flat rate.
        if (error instanceof TimeoutError) return { cents: FLAT_RATE_CENTS, source: 'flat' };
        throw error;
      }
    },
  };
}
