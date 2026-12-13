import { describe, expect, test } from 'vitest';
import { carrierPrice } from '../src/carrier.ts';
import { sleep } from '../src/latency.ts';
import { createShippingQuoter, FLAT_RATE_CENTS } from '../src/shipping.ts';

describe('shipping', () => {
  test('uses the carrier price when the carrier answers', async () => {
    const quoter = createShippingQuoter({ rateSource: async () => 1234 });
    expect(await quoter.quote({ weightGrams: 500, country: 'ES' })).toEqual({
      cents: 1234,
      source: 'carrier',
    });
  });

  test('falls back to the flat rate when the carrier is slow', async () => {
    const quoter = createShippingQuoter({
      timeoutMs: 10,
      rateSource: async () => {
        await sleep(60);
        return 1234;
      },
    });
    expect(await quoter.quote({ weightGrams: 500, country: 'ES' })).toEqual({
      cents: FLAT_RATE_CENTS,
      source: 'flat',
    });
  });

  test('quotes a domestic parcel by weight', async () => {
    const parcel = { weightGrams: 470, country: 'PT' };
    expect(await createShippingQuoter().quote(parcel)).toEqual({
      cents: carrierPrice(parcel),
      source: 'carrier',
    });
  });
});
