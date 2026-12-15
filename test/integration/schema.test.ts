import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { placeOrder } from '../../src/modules/orders/service.js';
import { createShelf, createUser, orderOf, testDb } from './helpers.js';

const db = testDb();
afterAll(() => db.destroy());

// PostgreSQL error codes the schema relies on.
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const RESTRICT_VIOLATION = '23001';

// These tests prove the database itself refuses bad states, so a bug in the
// application code cannot store them (SPEC sections 5 and 8). Each one names
// the constraint that must fire, so a different constraint cannot pass it.

/** A placed order for one box, and its product. */
async function placedOrder() {
  const { storeId, productId } = await createShelf(db, 2);
  const contractor = await createUser(db);
  const id = randomUUID();
  await placeOrder(db, id, contractor, orderOf(storeId, productId));
  return { id, productId, storeId };
}

describe('schema', () => {
  it('never sells stock that is not on the shelf (stock CHECK)', async () => {
    const { productId } = await createShelf(db, 2);
    const violation = { code: CHECK_VIOLATION, constraint: 'products_stock_within_received' };

    await expect(db.updateTable('products').set({ stock: -1 }).where('id', '=', productId).execute()).rejects.toMatchObject(violation);
    await expect(db.updateTable('products').set({ stock: 3 }).where('id', '=', productId).execute()).rejects.toMatchObject(violation);
  });

  it('rejects a negative price, a location off the map and a quantity out of range', async () => {
    const { productId } = await createShelf(db);
    await expect(db.updateTable('products').set({ price_cents: -1 }).where('id', '=', productId).execute()).rejects.toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'products_price_not_negative',
    });
    const supplier = await createUser(db, ['supplier']);
    await expect(
      db.insertInto('stores').values({ supplier_id: supplier, name: 'Yard', address: 'x', lat: 91, lng: 0 }).execute(),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION, constraint: 'stores_lat_range' });
    const { id } = await placedOrder();
    await expect(db.updateTable('order_lines').set({ quantity: 0 }).where('order_id', '=', id).execute()).rejects.toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'order_lines_quantity_range',
    });
  });

  it('gives a job a driver exactly when a driver has taken it', async () => {
    const { id } = await placedOrder();
    const driver = await createUser(db, ['driver']);
    const violation = { code: CHECK_VIOLATION, constraint: 'orders_driver_matches_status' };

    await expect(db.updateTable('orders').set({ driver_id: driver }).where('id', '=', id).execute()).rejects.toMatchObject(violation);
    await expect(db.updateTable('orders').set({ status: 'claimed' }).where('id', '=', id).execute()).rejects.toMatchObject(violation);
  });

  it('rejects an unknown order status and a status without its time', async () => {
    const { id } = await placedOrder();
    await expect(db.updateTable('orders').set({ status: 'lost' as 'placed' }).where('id', '=', id).execute()).rejects.toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'orders_status_valid',
    });
    for (const [status, constraint] of [
      ['cancelled', 'orders_cancelled_at_matches_status'],
      ['declined', 'orders_declined_at_matches_status'],
    ] as const) {
      await expect(db.updateTable('orders').set({ status }).where('id', '=', id).execute()).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint,
      });
    }
    const driver = await createUser(db, ['driver']);
    await expect(
      db.updateTable('orders').set({ status: 'delivered', driver_id: driver }).where('id', '=', id).execute(),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION, constraint: 'orders_delivered_at_matches_status' });
  });

  it('never deletes an order or its lines', async () => {
    const { id } = await placedOrder();
    await expect(db.deleteFrom('order_lines').where('order_id', '=', id).execute()).rejects.toMatchObject({ code: RESTRICT_VIOLATION });
    await expect(db.deleteFrom('orders').where('id', '=', id).execute()).rejects.toMatchObject({ code: RESTRICT_VIOLATION });
  });

  it('refuses to delete a product, a store or a user that orders point to (ON DELETE RESTRICT)', async () => {
    const { productId, storeId } = await placedOrder();
    await expect(db.deleteFrom('products').where('id', '=', productId).execute()).rejects.toMatchObject({
      constraint: 'order_lines_product_id_fkey',
    });
    await expect(db.deleteFrom('stores').where('id', '=', storeId).execute()).rejects.toMatchObject({
      constraint: 'products_store_id_fkey',
    });

    // Every foreign key in the schema restricts deletes, so none can bypass the order service.
    const { rows } = await sql<{ name: string; on_delete: string }>`
      SELECT conname AS name, confdeltype AS on_delete FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace ORDER BY conname`.execute(db);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row, row.name).toMatchObject({ on_delete: 'r' });
  });

  it('treats emails that differ only by case as the same person', async () => {
    const email = `Case-${String(Date.now())}@Example.com`;
    await db.insertInto('users').values({ email, name: 'A', roles: ['contractor'] }).execute();

    await expect(
      db.insertInto('users').values({ email: email.toLowerCase(), name: 'B', roles: ['contractor'] }).execute(),
    ).rejects.toMatchObject({ code: UNIQUE_VIOLATION, constraint: 'users_email_lower_key' });
  });

  it('accepts only known roles, and at least one', async () => {
    const violation = { code: CHECK_VIOLATION, constraint: 'users_roles_valid' };
    for (const roles of [sql`ARRAY['root']`, sql`ARRAY['organizer']`, sql`ARRAY[]::text[]`]) {
      await expect(
        sql`INSERT INTO users (email, name, roles) VALUES (${`${randomUUID()}@example.com`}, 'X', ${roles})`.execute(db),
      ).rejects.toMatchObject(violation);
    }
  });
});
