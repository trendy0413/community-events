import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { DomainError } from '../../src/http/errors.js';
import { findOrder } from '../../src/modules/orders/repository.js';
import { DELIVERY_FEE_CENTS } from '../../src/modules/orders/schemas.js';
import {
  cancelOrder,
  claim,
  confirmOrder,
  declineOrder,
  markDelivered,
  pickUp,
  placeOrder,
} from '../../src/modules/orders/service.js';
import { createProduct, createShelf, createUser, createUsers, JOBSITE, orderOf, stockCounts, testDb } from './helpers.js';

// The order service on real PostgreSQL (SPEC sections 3 and 8). The pool is
// larger than the most parallel calls in one test, so the calls really
// overlap instead of queueing for a connection.
const db = testDb(60);
afterAll(() => db.destroy());

/** The error code a failed call gave, or 'ok'. */
const outcome = (run: Promise<unknown>) =>
  run.then(
    () => 'ok',
    (error: unknown) => (error instanceof DomainError ? error.code : String(error)),
  );

/** Places one order and walks it to `confirmed`, ready for drivers. */
async function confirmedOrder(stock = 10) {
  const shelf = await createShelf(db, stock);
  const contractor = await createUser(db);
  const orderId = randomUUID();
  await placeOrder(db, orderId, contractor, orderOf(shelf.storeId, shelf.productId));
  await confirmOrder(db, orderId);
  return { ...shelf, contractor, orderId };
}

describe('stock (R1)', () => {
  it('R1 rejects an order when the stock is short', async () => {
    const { storeId, productId } = await createShelf(db, 3);
    const contractor = await createUser(db);

    await placeOrder(db, randomUUID(), contractor, orderOf(storeId, productId, 2));
    const short = placeOrder(db, randomUUID(), contractor, orderOf(storeId, productId, 2));

    await expect(short).rejects.toMatchObject({ code: 'OUT_OF_STOCK', message: 'Only 1 box of Drywall screws left.' });
    expect(await stockCounts(db, productId)).toEqual({ stock: 1, held: 2, received: 3 });
  });

  it('R1 50 parallel orders for 10 boxes give exactly 10', async () => {
    const { storeId, productId } = await createShelf(db, 10);
    const crews = await createUsers(db, 50);

    const results = await Promise.all(
      crews.map((crew) => outcome(placeOrder(db, randomUUID(), crew, orderOf(storeId, productId)))),
    );

    expect(results.filter((result) => result === 'ok')).toHaveLength(10);
    expect(results.filter((result) => result === 'OUT_OF_STOCK')).toHaveLength(40);
    expect(await stockCounts(db, productId)).toEqual({ stock: 0, held: 10, received: 10 });
  });

  it('R1 R3 mixed orders and cancels keep the stock adding up', async () => {
    const { storeId, productId } = await createShelf(db, 5);
    const crews = await createUsers(db, 30);
    // Five orders go in first, then 30 crews order while those five cancel.
    const first = await Promise.all(
      crews.slice(0, 5).map(async (crew) => {
        const orderId = randomUUID();
        await placeOrder(db, orderId, crew, orderOf(storeId, productId));
        return { crew, orderId };
      }),
    );

    await Promise.all([
      ...first.map(({ crew, orderId }) => outcome(cancelOrder(db, orderId, crew))),
      ...crews.map((crew) => outcome(placeOrder(db, randomUUID(), crew, orderOf(storeId, productId)))),
    ]);

    const counts = await stockCounts(db, productId);
    expect(counts.stock + counts.held).toBe(5);
    expect(counts.received).toBe(5);
    expect(counts.stock).toBeGreaterThanOrEqual(0);
  });

  it('R1 an order with several lines takes all of them or none', async () => {
    const { storeId, productId } = await createShelf(db, 10);
    const scarce = await createProduct(db, storeId, { stock: 1, name: 'Line level' });
    const contractor = await createUser(db);
    const order = {
      storeId,
      lines: [
        { productId, quantity: 4 },
        { productId: scarce, quantity: 2 },
      ],
      jobsite: JOBSITE,
    };

    await expect(placeOrder(db, randomUUID(), contractor, order)).rejects.toMatchObject({ code: 'OUT_OF_STOCK' });

    // The first line's stock came back with the rollback.
    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
    expect(await stockCounts(db, scarce)).toEqual({ stock: 1, held: 0, received: 1 });
  });

  it("refuses a product from another store's catalog, and an unknown store", async () => {
    const mine = await createShelf(db);
    const theirs = await createShelf(db);
    const contractor = await createUser(db);

    const wrongStore = placeOrder(db, randomUUID(), contractor, orderOf(mine.storeId, theirs.productId));
    await expect(wrongStore).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const noStore = placeOrder(db, randomUUID(), contractor, orderOf(randomUUID(), mine.productId));
    await expect(noStore).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'This store does not exist.' });
    expect(await stockCounts(db, theirs.productId)).toEqual({ stock: 10, held: 0, received: 10 });
  });
});

describe('resends (R2)', () => {
  it('R2 sending the same order twice returns the same order', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const orderId = randomUUID();

    const first = await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 3));
    const again = await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 3));

    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, order: { id: orderId } });
    expect(await stockCounts(db, productId)).toEqual({ stock: 7, held: 3, received: 10 });
  });

  it('R2 10 parallel resends of one order give one order', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const orderId = randomUUID();

    const results = await Promise.all(
      Array.from({ length: 10 }, () => placeOrder(db, orderId, contractor, orderOf(storeId, productId, 2))),
    );

    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await stockCounts(db, productId)).toEqual({ stock: 8, held: 2, received: 10 });
  });

  it('R2 a different order under a used id is refused', async () => {
    const { storeId, productId } = await createShelf(db);
    const [contractor, other] = [await createUser(db), await createUser(db)];
    const orderId = randomUUID();
    await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 1));

    for (const [name, run] of [
      ['other quantity', () => placeOrder(db, orderId, contractor, orderOf(storeId, productId, 2))],
      ['other jobsite', () => placeOrder(db, orderId, contractor, { ...orderOf(storeId, productId), jobsite: { ...JOBSITE, address: '9 Elm St' } })],
      ['other contractor', () => placeOrder(db, orderId, other, orderOf(storeId, productId, 1))],
    ] as const) {
      expect(await outcome(run()), name).toBe('ORDER_ID_IN_USE');
    }
    expect(await stockCounts(db, productId)).toEqual({ stock: 9, held: 1, received: 10 });
  });
});

describe('cancel and decline (R3)', () => {
  it('R3 cancel puts the stock back', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const orderId = randomUUID();
    await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 4));

    expect(await cancelOrder(db, orderId, contractor)).toEqual({ cancelled: true });

    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
    expect((await findOrder(db, orderId))?.status).toBe('cancelled');
  });

  it('R3 double cancel puts the stock back only once', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const orderId = randomUUID();
    await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 4));

    const results = await Promise.all([cancelOrder(db, orderId, contractor), cancelOrder(db, orderId, contractor)]);

    expect(results.filter((result) => result.cancelled)).toHaveLength(1);
    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
  });

  it('R3 decline puts the stock back', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const orderId = randomUUID();
    await placeOrder(db, orderId, contractor, orderOf(storeId, productId, 4));

    await declineOrder(db, orderId);
    await declineOrder(db, orderId);

    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
    expect(await outcome(confirmOrder(db, orderId))).toBe('ORDER_NOT_PLACED');
    // A confirmed order is the store's promise; it can no longer be declined.
    const { orderId: confirmed } = await confirmedOrder();
    expect(await outcome(declineOrder(db, confirmed))).toBe('ORDER_NOT_PLACED');
  });

  it('R3 a contractor cannot cancel after a driver takes the job', async () => {
    const { orderId, contractor, productId } = await confirmedOrder();
    const driver = await createUser(db, ['driver']);
    await claim(db, orderId, driver);

    expect(await outcome(cancelOrder(db, orderId, contractor))).toBe('ORDER_CLAIMED');
    expect(await outcome(cancelOrder(db, orderId, await createUser(db)))).toBe('FORBIDDEN');
    expect(await stockCounts(db, productId)).toEqual({ stock: 9, held: 1, received: 10 });
  });
});

describe('delivery jobs (R4, R5)', () => {
  it('R4 10 parallel claims give exactly one driver', async () => {
    const { orderId } = await confirmedOrder();
    const drivers = await createUsers(db, 10, ['driver']);

    const results = await Promise.all(drivers.map((driver) => outcome(claim(db, orderId, driver))));

    expect(results.filter((result) => result === 'ok')).toHaveLength(1);
    expect(results.filter((result) => result === 'JOB_TAKEN')).toHaveLength(9);
    const winner = drivers[results.indexOf('ok')];
    expect(await findOrder(db, orderId)).toMatchObject({ status: 'claimed', driver_id: winner });
    // Claiming again keeps the job.
    if (winner) expect(await outcome(claim(db, orderId, winner))).toBe('ok');
  });

  it('R4 an order the store has not confirmed cannot be taken', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const driver = await createUser(db, ['driver']);
    const orderId = randomUUID();
    await placeOrder(db, orderId, contractor, orderOf(storeId, productId));

    await expect(claim(db, orderId, driver)).rejects.toMatchObject({
      code: 'JOB_NOT_OPEN',
      message: 'This order is not confirmed by the store yet, so it cannot be taken.',
    });
    await cancelOrder(db, orderId, contractor);
    expect(await outcome(claim(db, orderId, driver))).toBe('JOB_NOT_OPEN');
  });

  it('R4 a cancel and a claim at the same moment never both go through', async () => {
    for (let round = 0; round < 10; round++) {
      const { orderId, contractor, productId } = await confirmedOrder();
      const driver = await createUser(db, ['driver']);

      const [cancelled, claimed] = await Promise.all([
        outcome(cancelOrder(db, orderId, contractor)),
        outcome(claim(db, orderId, driver)),
      ]);

      // Exactly one wins; the loser is told why.
      expect([cancelled, claimed].sort()).toEqual(cancelled === 'ok' ? ['JOB_NOT_OPEN', 'ok'] : ['ORDER_CLAIMED', 'ok']);
      const order = await findOrder(db, orderId);
      expect(order?.status).toBe(cancelled === 'ok' ? 'cancelled' : 'claimed');
      expect(await stockCounts(db, productId)).toEqual(
        cancelled === 'ok' ? { stock: 10, held: 0, received: 10 } : { stock: 9, held: 1, received: 10 },
      );
    }
  });

  it('R5 only the claiming driver picks up and delivers', async () => {
    const { orderId } = await confirmedOrder();
    const [driver, other] = await createUsers(db, 2, ['driver']);
    if (!driver || !other) throw new Error('two drivers expected');
    await claim(db, orderId, driver);

    expect(await outcome(pickUp(db, orderId, other))).toBe('FORBIDDEN');
    await pickUp(db, orderId, driver);
    expect(await outcome(markDelivered(db, orderId, other))).toBe('FORBIDDEN');
    await markDelivered(db, orderId, driver);

    expect(await findOrder(db, orderId)).toMatchObject({ status: 'delivered', driver_id: driver });
  });

  it('R5 delivery needs the pickup first, and repeating a step changes nothing', async () => {
    const { orderId } = await confirmedOrder();
    const driver = await createUser(db, ['driver']);
    await claim(db, orderId, driver);

    expect(await outcome(markDelivered(db, orderId, driver))).toBe('JOB_NOT_PICKED_UP');
    await pickUp(db, orderId, driver);
    await pickUp(db, orderId, driver);
    await markDelivered(db, orderId, driver);
    await markDelivered(db, orderId, driver);
    await pickUp(db, orderId, driver);

    const order = await findOrder(db, orderId);
    expect(order?.status).toBe('delivered');
    expect(order?.picked_up_at?.getTime()).toBeLessThanOrEqual(order?.delivered_at?.getTime() ?? 0);
  });
});

describe('prices (R12)', () => {
  it('R12 the order total is the lines at the price when ordered plus the delivery fee', async () => {
    const { storeId, productId } = await createShelf(db);
    const blades = await createProduct(db, storeId, { priceCents: 2498, name: 'Utility knife blades' });
    const contractor = await createUser(db);
    const orderId = randomUUID();

    await placeOrder(db, orderId, contractor, {
      storeId,
      lines: [
        { productId, quantity: 3 },
        { productId: blades, quantity: 1 },
      ],
      jobsite: JOBSITE,
    });
    // A later price change does not move an order that is already placed.
    await db.updateTable('products').set({ price_cents: 9999 }).where('id', '=', productId).execute();

    const order = await findOrder(db, orderId);
    expect(order).toMatchObject({ items_cents: 3 * 2000 + 2498, delivery_fee_cents: DELIVERY_FEE_CENTS });
    expect(DELIVERY_FEE_CENTS).toBe(3500);
  });
});
