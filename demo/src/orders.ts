import type { Cart, CartLine } from './cart.ts';
import type { Db } from './db.ts';

export type OrderStatus = 'placed' | 'cancelled';

export interface Order {
  id: string;
  customerId: string;
  lines: CartLine[];
  totalCents: number;
  status: OrderStatus;
  placedAt: string;
}

export class OrderNotFoundError extends Error {
  constructor(id: string) {
    super(`order not found: ${id}`);
    this.name = 'OrderNotFoundError';
  }
}

let sequence = 1;

export function newOrder(customerId: string, cart: Cart): Order {
  return {
    id: `ord-${String(sequence++).padStart(6, '0')}`,
    customerId,
    lines: cart.lines.map((l) => ({ ...l })),
    totalCents: cart.totalCents(),
    status: 'placed',
    placedAt: new Date().toISOString(),
  };
}

export function createOrderRepo(db: Db) {
  const key = (id: string) => `order:${id}`;

  return {
    save(order: Order): Promise<void> {
      return db.set(key(order.id), order);
    },

    findById(id: string): Promise<Order | undefined> {
      return db.get<Order>(key(id));
    },

    async listByCustomer(customerId: string): Promise<Order[]> {
      const all = await db.list<Order>('order:');
      return all
        .filter((o) => o.customerId === customerId)
        .sort((a, b) => b.placedAt.localeCompare(a.placedAt) || b.id.localeCompare(a.id));
    },

    async cancel(id: string): Promise<Order> {
      const order = await db.get<Order>(key(id));
      if (!order) throw new OrderNotFoundError(id);
      const cancelled: Order = { ...order, status: 'cancelled' };
      await db.set(key(id), cancelled);
      return cancelled;
    },
  };
}

export type OrderRepo = ReturnType<typeof createOrderRepo>;
