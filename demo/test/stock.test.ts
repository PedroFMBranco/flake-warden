import { describe, expect, test } from 'vitest';
import {
  InsufficientStockError,
  lowStockAlerts,
  recordSale,
  salesToday,
  setStockLevel,
  stockLevel,
} from '../src/stock.ts';

describe('stock', () => {
  test('lowers the stock level after a sale', () => {
    const before = stockLevel('MUG');
    recordSale('MUG', 1);
    expect(stockLevel('MUG')).toBe(before - 1);
  });

  test('does not raise a low-stock alert after a regular sale', () => {
    recordSale('MUG', 2);
    expect(lowStockAlerts()).not.toContain('MUG');
  });

  test('keeps a record of each sale for the daily report', () => {
    recordSale('MUG', 1);
    expect(salesToday()).toContainEqual({ sku: 'MUG', quantity: 1 });
  });

  test('raises a low-stock alert once a product runs low', () => {
    setStockLevel('CAP', 3);
    recordSale('CAP', 1);
    expect(lowStockAlerts()).toContain('CAP');
    expect(() => recordSale('CAP', 5)).toThrow(InsufficientStockError);
  });
});
