import type { Db } from '../../db/client.js';
import { isLostConnection } from '../../db/lost-connection.js';
import { DomainError } from '../../http/errors.js';
import {
  cancelOpenOrder,
  claimJob,
  confirmPlacedOrder,
  declinePlacedOrder,
  deliverJob,
  findOrder,
  findOrderLines,
  findProductStock,
  insertLines,
  insertOrder,
  type OrderLineRow,
  type OrderRow,
  pickUpJob,
  returnStock,
  takeStock,
} from './repository.js';
import { DELIVERY_FEE_CENTS, type PlaceOrderInput } from './schemas.js';

// Orders and delivery jobs (SPEC sections 3 and 8, rules R1-R5 and R12).
// Permissions are checked before these run (can() in the route).

const FOREIGN_KEY_VIOLATION = '23503';
const STORE_FOREIGN_KEY = 'orders_store_id_fkey';

function isUnknownStore(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    'constraint' in error &&
    error.code === FOREIGN_KEY_VIOLATION &&
    error.constraint === STORE_FOREIGN_KEY
  );
}

const storeNotFound = () => new DomainError('NOT_FOUND', 'This store does not exist.');
const orderNotFound = () => new DomainError('NOT_FOUND', 'This order does not exist.');
const forbidden = () => new DomainError('FORBIDDEN', 'You are not allowed to do this.');

/**
 * Runs an order write once more if its connection drops. Safe because each
 * write is idempotent: a first try that did commit makes the second return
 * the same answer a client retry would get.
 */
async function retryOnLostConnection<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isLostConnection(error)) throw error;
    return run();
  }
}

export interface PlaceOrderResult {
  order: OrderRow;
  /** false when this order id was already placed (R2). */
  created: boolean;
}

/** Same contractor, store, jobsite and lines: a resend of the same order. */
function isSameOrder(existing: OrderRow, lines: OrderLineRow[], contractorId: string, input: PlaceOrderInput): boolean {
  const sent = [...input.lines].sort((a, b) => a.productId.localeCompare(b.productId));
  return (
    existing.contractor_id === contractorId &&
    existing.store_id === input.storeId &&
    existing.jobsite_address === input.jobsite.address &&
    existing.jobsite_lat === input.jobsite.lat &&
    existing.jobsite_lng === input.jobsite.lng &&
    lines.length === sent.length &&
    lines.every((line, index) => line.product_id === sent[index]?.productId && line.quantity === sent[index].quantity)
  );
}

export async function placeOrder(
  db: Db,
  orderId: string,
  contractorId: string,
  input: PlaceOrderInput,
): Promise<PlaceOrderResult> {
  return retryOnLostConnection(() =>
    db.transaction().execute(async (trx) => {
      let inserted: OrderRow | null;
      try {
        inserted = await insertOrder(trx, orderId, contractorId, input, DELIVERY_FEE_CENTS);
      } catch (error) {
        if (isUnknownStore(error)) throw storeNotFound();
        throw error;
      }

      if (!inserted) {
        // R2: the id exists. A parallel resend waited for the first insert
        // to commit, so the row is visible now. It is a resend of this order
        // only if everything matches; anything else would silently drop the
        // new body, so it is refused.
        const existing = await findOrder(trx, orderId);
        if (existing && isSameOrder(existing, await findOrderLines(trx, orderId), contractorId, input)) {
          return { order: existing, created: false };
        }
        throw new DomainError('ORDER_ID_IN_USE', 'This order id is already used for another order.');
      }

      // R1, in product id order (the lock order). A DomainError thrown here
      // rolls back the order and every line taken before it.
      const lines: OrderLineRow[] = [];
      for (const line of [...input.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const price = await takeStock(trx, input.storeId, line.productId, line.quantity);
        if (price === null) {
          const product = await findProductStock(trx, line.productId);
          if (!product || product.store_id !== input.storeId) {
            throw new DomainError('NOT_FOUND', "A product in this order is not in this store's catalog.");
          }
          throw new DomainError(
            'OUT_OF_STOCK',
            product.stock === 0
              ? `${product.name} is out of stock.`
              : `Only ${product.stock} ${product.unit} of ${product.name} left.`,
          );
        }
        lines.push({ order_id: orderId, product_id: line.productId, quantity: line.quantity, unit_price_cents: price });
      }
      await insertLines(trx, orderId, lines);
      return { order: inserted, created: true };
    }),
  );
}

/** R3: the contractor cancels until a driver takes the job. Cancelling twice is not an error. */
export async function cancelOrder(db: Db, orderId: string, contractorId: string): Promise<{ cancelled: boolean }> {
  return retryOnLostConnection(() =>
    db.transaction().execute(async (trx) => {
      if (await cancelOpenOrder(trx, orderId, contractorId)) {
        await returnStock(trx, orderId);
        return { cancelled: true };
      }
      const existing = await findOrder(trx, orderId);
      if (!existing) throw orderNotFound();
      if (existing.contractor_id !== contractorId) throw forbidden();
      if (existing.status === 'cancelled' || existing.status === 'declined') return { cancelled: false };
      throw new DomainError('ORDER_CLAIMED', 'A driver has taken this delivery, so it can no longer be cancelled.');
    }),
  );
}

/** R3: the supplier declines an order it has not confirmed. Declining twice is not an error. */
export async function declineOrder(db: Db, orderId: string): Promise<void> {
  await retryOnLostConnection(() =>
    db.transaction().execute(async (trx) => {
      if (await declinePlacedOrder(trx, orderId)) {
        await returnStock(trx, orderId);
        return;
      }
      const existing = await findOrder(trx, orderId);
      if (!existing) throw orderNotFound();
      if (existing.status === 'declined') return;
      throw new DomainError('ORDER_NOT_PLACED', `This order is ${existing.status.replace('_', ' ')}, so it cannot be declined.`);
    }),
  );
}

/** The supplier confirms: the order becomes a job for drivers. Confirming twice is not an error. */
export async function confirmOrder(db: Db, orderId: string): Promise<void> {
  if (await confirmPlacedOrder(db, orderId)) return;
  const existing = await findOrder(db, orderId);
  if (!existing) throw orderNotFound();
  if (existing.status === 'cancelled' || existing.status === 'declined') {
    throw new DomainError('ORDER_NOT_PLACED', `This order is ${existing.status}, so it cannot be confirmed.`);
  }
}

/** R4: the job becomes this driver's, or the answer says why not. Claiming again is not an error. */
export async function claim(db: Db, orderId: string, driverId: string): Promise<void> {
  // Two attempts: if the supplier confirmed between the UPDATE and the read
  // below, the job is open now, and trying once more takes it.
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (await claimJob(db, orderId, driverId)) return;
    const existing = await findOrder(db, orderId);
    if (!existing) throw orderNotFound();
    if (existing.driver_id === driverId) return;
    if (existing.driver_id) throw new DomainError('JOB_TAKEN', 'Another driver has taken this delivery.');
    if (existing.status !== 'confirmed') {
      const why = existing.status === 'placed' ? 'not confirmed by the store yet' : existing.status;
      throw new DomainError('JOB_NOT_OPEN', `This order is ${why}, so it cannot be taken.`);
    }
  }
  throw new Error('claim: an open job could not be taken twice in a row');
}

/** R5: only the driver who has the job picks it up. Picking it up again is not an error. */
export async function pickUp(db: Db, orderId: string, driverId: string): Promise<void> {
  if (await pickUpJob(db, orderId, driverId)) return;
  const existing = await findOrder(db, orderId);
  if (!existing) throw orderNotFound();
  if (existing.driver_id === driverId && (existing.status === 'picked_up' || existing.status === 'delivered')) return;
  throw new DomainError('FORBIDDEN', 'Only the driver who took this delivery can pick it up.');
}

/** R5: only that driver marks it delivered, after the pickup. Marking it again is not an error. */
export async function markDelivered(db: Db, orderId: string, driverId: string): Promise<void> {
  if (await deliverJob(db, orderId, driverId)) return;
  const existing = await findOrder(db, orderId);
  if (!existing) throw orderNotFound();
  if (existing.driver_id === driverId && existing.status === 'delivered') return;
  if (existing.driver_id === driverId) {
    throw new DomainError('JOB_NOT_PICKED_UP', 'Pick the delivery up at the store before marking it delivered.');
  }
  throw new DomainError('FORBIDDEN', 'Only the driver who took this delivery can mark it delivered.');
}
