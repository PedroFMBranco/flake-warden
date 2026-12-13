import { describe, expect, test } from 'vitest';
import { Cart } from '../src/cart.ts';
import { createDb } from '../src/db.ts';
import { createOrderRepo, newOrder } from '../src/orders.ts';

const repo = createOrderRepo(createDb());

describe('orders', () => {
  test('saves a new order with status placed', async () => {
    const order = newOrder('cust-7', new Cart().add('MUG'));
    await repo.save(order);
    expect((await repo.findById(order.id))?.status).toBe('placed');
  });

  test('stores the discounted total on the order', async () => {
    const order = newOrder('cust-7', new Cart().add('TEE', 2).applyDiscount('WELCOME10'));
    await repo.save(order);
    expect((await repo.findById(order.id))?.totalCents).toBe(3240);
  });

  test('lists a customer\'s orders newest first', async () => {
    const older = newOrder('cust-7', new Cart().add('CAP'));
    const newer = newOrder('cust-7', new Cart().add('POSTER'));
    await repo.save(older);
    await repo.save(newer);
    const ids = (await repo.listByCustomer('cust-7')).map((o) => o.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
  });

  test('cancels a placed order', async () => {
    const [order] = await repo.listByCustomer('cust-7');
    await repo.cancel(order.id);
    expect((await repo.findById(order.id))?.status).toBe('cancelled');
  });

  test('finds an order by id right after saving it', async () => {
    const order = newOrder('cust-9', new Cart().add('MUG').add('CAP'));
    repo.save(order);
    expect(await repo.findById(order.id)).toEqual(order);
  });
});
