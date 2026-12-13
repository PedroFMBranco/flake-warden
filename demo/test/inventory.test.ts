import { describe, expect, test } from 'vitest';
import { createDb } from '../src/db.ts';
import { createInventory, OutOfStockError } from '../src/inventory.ts';

async function stockedInventory(levels: Record<string, number>) {
  const inventory = createInventory(createDb());
  for (const [sku, quantity] of Object.entries(levels)) await inventory.receive(sku, quantity);
  return inventory;
}

describe('inventory', () => {
  test('reserving an order takes its lines out of stock', async () => {
    const inventory = await stockedInventory({ MUG: 3, TEE: 2 });
    await inventory.reserve([
      { sku: 'MUG', quantity: 2 },
      { sku: 'TEE', quantity: 1 },
    ]);
    expect(await inventory.available('MUG')).toBe(1);
    expect(await inventory.available('TEE')).toBe(1);
  });

  test('refuses to reserve more than is available', async () => {
    const inventory = await stockedInventory({ CAP: 1 });
    await expect(inventory.reserve([{ sku: 'CAP', quantity: 2 }])).rejects.toThrow(OutOfStockError);
    expect(await inventory.available('CAP')).toBe(1);
  });

  test('sells the last mug to only one of two customers checking out together', async () => {
    const inventory = await stockedInventory({ MUG: 1, TEE: 5, CAP: 5, POSTER: 5 });
    const results = await Promise.allSettled([
      inventory.reserve([
        { sku: 'TEE', quantity: 1 },
        { sku: 'MUG', quantity: 1 },
      ]),
      inventory.reserve([
        { sku: 'CAP', quantity: 1 },
        { sku: 'POSTER', quantity: 1 },
        { sku: 'MUG', quantity: 1 },
      ]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
