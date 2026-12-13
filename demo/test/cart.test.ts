import { describe, expect, test } from 'vitest';
import { Cart, InvalidDiscountError } from '../src/cart.ts';
import { UnknownProductError } from '../src/catalog.ts';

describe('cart', () => {
  test('merges repeated adds of the same product into one line', () => {
    const cart = new Cart().add('MUG').add('MUG', 2).add('TEE');
    expect(cart.lines).toEqual([
      { sku: 'MUG', quantity: 3 },
      { sku: 'TEE', quantity: 1 },
    ]);
    expect(cart.subtotalCents()).toBe(3 * 1200 + 1800);
  });

  test('applies a percentage discount code to the total', () => {
    const cart = new Cart().add('TEE', 2).add('POSTER').applyDiscount('WELCOME10');
    expect(cart.totalCents()).toBe(4500 - 450);
    expect(() => cart.applyDiscount('NOPE')).toThrow(InvalidDiscountError);
  });

  test('rejects products that are not in the catalog', () => {
    expect(() => new Cart().add('SOFA')).toThrow(UnknownProductError);
  });
});
