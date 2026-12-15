import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { findStockDrift } from '../../src/db/count-drift.js';
import { cancelOrder, declineOrder, placeOrder } from '../../src/modules/orders/service.js';
import { createShelf, createUser, orderOf, testDb } from './helpers.js';

// SPEC section 14. Other test files leave their own rows in this database,
// so each test looks only at the rows it made.
const db = testDb();
afterAll(() => db.destroy());

const driftIds = async () => (await findStockDrift(db)).map((drift) => drift.id);

describe('stock check', () => {
  it('O3 the stock check passes when every product adds up', async () => {
    const { storeId, productId } = await createShelf(db, 10);
    const { productId: untouched } = await createShelf(db, 3);
    const contractor = await createUser(db);
    // Cancelled and declined orders hold nothing (R3).
    const [kept, cancelled, declined] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [kept, cancelled, declined]) await placeOrder(db, id, contractor, orderOf(storeId, productId, 2));
    await cancelOrder(db, cancelled, contractor);
    await declineOrder(db, declined);

    const drift = await driftIds();

    expect(drift).not.toContain(productId);
    expect(drift).not.toContain(untouched);
  });

  it('O3 the stock check names a product whose stock does not add up', async () => {
    const { storeId, productId } = await createShelf(db, 10);
    await placeOrder(db, randomUUID(), await createUser(db), orderOf(storeId, productId, 3));
    // A manual edit behind the order service: the alert's whole purpose.
    await db.updateTable('products').set({ stock: 8 }).where('id', '=', productId).execute();

    const drift = await findStockDrift(db);

    expect(drift.find((product) => product.id === productId)).toEqual({
      id: productId,
      name: 'Drywall screws',
      received: 10,
      stock: 8,
      held: 3,
    });
    await db.updateTable('products').set({ stock: 7 }).where('id', '=', productId).execute();
    expect(await driftIds()).not.toContain(productId);
  });
});
