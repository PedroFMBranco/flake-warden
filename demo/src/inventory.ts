import type { CartLine } from './cart.ts';
import type { Db } from './db.ts';

export class OutOfStockError extends Error {
  constructor(sku: string) {
    super(`out of stock: ${sku}`);
    this.name = 'OutOfStockError';
  }
}

export function createInventory(db: Db) {
  const key = (sku: string) => `stock:${sku}`;

  async function available(sku: string): Promise<number> {
    return (await db.get<number>(key(sku))) ?? 0;
  }

  return {
    available,

    async receive(sku: string, quantity: number): Promise<void> {
      await db.set(key(sku), (await available(sku)) + quantity);
    },

    async reserve(lines: CartLine[]): Promise<void> {
      for (const line of lines) {
        const onHand = await available(line.sku);
        if (onHand < line.quantity) throw new OutOfStockError(line.sku);
        await db.set(key(line.sku), onHand - line.quantity);
      }
    },
  };
}
