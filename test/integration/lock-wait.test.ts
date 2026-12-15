import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { DomainError } from '../../src/http/errors.js';
import { insertLines, insertOrder, takeStock } from '../../src/modules/orders/repository.js';
import { placeOrder } from '../../src/modules/orders/service.js';
import { createShelf, createUser, orderOf, stockCounts, testDb } from './helpers.js';

// How the last box stays safe (SPEC section 8), shown step by step: order A
// takes the last box and holds its transaction open; order B must wait on
// the product row, and only then learn whether the box is still there. The
// race tests show the totals; these show the wait itself.

const db = testDb();
afterAll(() => db.destroy());

const WAIT_LIMIT_MS = 15_000;

/**
 * Order A: the same first steps as the order service, on one connection,
 * left uncommitted until `finish` is called.
 */
async function holdLastBox(storeId: string, productId: string, contractorId: string) {
  let finish: (commit: boolean) => void = () => undefined;
  const decided = new Promise<boolean>((resolve) => (finish = resolve));
  let pid = 0;
  let ready: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => (ready = resolve));

  const done = db
    .transaction()
    .execute(async (trx) => {
      pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)).rows[0]?.pid ?? 0;
      const orderId = randomUUID();
      await insertOrder(trx, orderId, contractorId, orderOf(storeId, productId), 3500);
      const price = await takeStock(trx, storeId, productId, 1);
      expect(price).not.toBeNull();
      await insertLines(trx, orderId, [{ order_id: orderId, product_id: productId, quantity: 1, unit_price_cents: price ?? 0 }]);
      ready();
      // Throwing rolls the transaction back.
      if (!(await decided)) throw new RolledBack();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RolledBack)) throw error;
    });
  // If order A fails before it holds the box, fail now instead of waiting.
  await Promise.race([holding, done]);
  return { pid: () => pid, finish, done };
}

class RolledBack extends Error {}

/** Waits until some other connection is blocked by the given backend. */
async function waitUntilBlockedBy(pid: number): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    const { rows } = await sql<{ waiting: number }>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid} = ANY (pg_blocking_pids(pid))`.execute(db);
    if ((rows[0]?.waiting ?? 0) > 0) return;
    if (Date.now() > deadline) throw new Error(`no connection waited for backend ${pid}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('lock wait on the last box', () => {
  it('R1 a second order waits for the first and is told out of stock when the first commits', async () => {
    const { storeId, productId } = await createShelf(db, 1);
    const [a, b] = [await createUser(db), await createUser(db)];

    const first = await holdLastBox(storeId, productId, a);
    const second = placeOrder(db, randomUUID(), b, orderOf(storeId, productId)).then(
      () => 'box',
      (error: unknown) => (error instanceof DomainError ? error.code : String(error)),
    );
    await waitUntilBlockedBy(first.pid());
    first.finish(true);
    await first.done;

    expect(await second).toBe('OUT_OF_STOCK');
    expect(await stockCounts(db, productId)).toEqual({ stock: 0, held: 1, received: 1 });
  });

  it('R1 a second order waits for the first and gets the box when the first rolls back', async () => {
    const { storeId, productId } = await createShelf(db, 1);
    const [a, b] = [await createUser(db), await createUser(db)];

    const first = await holdLastBox(storeId, productId, a);
    const second = placeOrder(db, randomUUID(), b, orderOf(storeId, productId));
    await waitUntilBlockedBy(first.pid());
    first.finish(false);
    await first.done;

    expect((await second).created).toBe(true);
    expect(await stockCounts(db, productId)).toEqual({ stock: 0, held: 1, received: 1 });
  });
});
