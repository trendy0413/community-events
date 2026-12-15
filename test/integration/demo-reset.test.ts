import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { findStockDrift } from '../../src/db/count-drift.js';
import { loadSeedData, resetDemo, seedPeople, seedStores } from '../../src/db/seed.js';
import { cancelOrder, placeOrder } from '../../src/modules/orders/service.js';
import { createProduct, createShelf, createUser, orderOf, testDb } from './helpers.js';

const db = testDb();

// The reset only runs on a database that holds nothing but seed people, and
// other test files leave their own people behind. These tests empty every
// table, before each test and once more at the end, so no seed rows are left
// for other files (files run one at a time, see vitest.config.ts).
const emptyAllTables = () => sql`TRUNCATE order_lines, orders, products, stores, users`.execute(db);
beforeEach(async () => {
  await emptyAllTables();
});
afterAll(async () => {
  await emptyAllTables();
  await db.destroy();
});

const data = loadSeedData();

describe('demo reset', () => {
  it('W5 demo reset refuses a database with people outside the seed file', async () => {
    const { storeId, productId } = await createShelf(db);
    const stranger = await createUser(db);
    await placeOrder(db, randomUUID(), stranger, orderOf(storeId, productId));

    await expect(resetDemo(db)).rejects.toThrow('not in seed/personas.json');

    const kept = await db.selectFrom('users').select('id').where('id', '=', stranger).executeTakeFirst();
    expect(kept).toEqual({ id: stranger });
    expect(await db.selectFrom('orders').select('id').execute()).toHaveLength(1);
  });

  it('W5 demo reset wipes the data and seeds it again', async () => {
    await resetDemo(db);
    // What visitors leave behind: an order, a cancelled one, and a proof run's product.
    const [firstStore] = data.stores;
    const [crew] = data.proof.crowd;
    const product = firstStore?.products[0];
    if (!firstStore || !crew || !product) throw new Error('seed file changed: update this test');
    const left = randomUUID();
    await placeOrder(db, left, crew.id, orderOf(firstStore.id, product.id, 3));
    await placeOrder(db, randomUUID(), crew.id, orderOf(firstStore.id, product.id));
    await cancelOrder(db, left, crew.id);
    await createProduct(db, data.proof.store.id, { stock: 10 });

    const result = await resetDemo(db);

    const users = await db.selectFrom('users').select('id').execute();
    expect(users.map((user) => user.id).sort()).toEqual(seedPeople(data).map((person) => person.id).sort());
    const stores = await db.selectFrom('stores').select('id').execute();
    expect(stores.map((store) => store.id).sort()).toEqual(seedStores(data).map((store) => store.id).sort());
    expect(await db.selectFrom('products').select('id').execute()).toHaveLength(result.products);

    const orders = await db.selectFrom('orders').select(['id', 'status', 'driver_id']).orderBy('id').execute();
    expect(orders).toEqual(
      [...data.orders]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((order) => ({ id: order.id, status: order.step, driver_id: order.driverId ?? null })),
    );
    expect(await findStockDrift(db)).toEqual([]);
  });
});
