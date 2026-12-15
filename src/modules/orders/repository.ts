import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { OwnedResource } from '../../auth/policy.js';
import type { Db } from '../../db/client.js';
import type { Database, OrderLinesTable, OrdersTable } from '../../db/schema.js';
import type { JobView, OrderView, PlaceOrderInput } from './schemas.js';

// The SQL behind SPEC section 8. Stock changes only here, inside
// transactions that the order service opens. Lock order in every
// transaction: the order row first, then its products in product id order,
// so two orders for the same products never deadlock.

type Trx = Transaction<Database>;
export type OrderRow = Selectable<OrdersTable>;
export type OrderLineRow = Selectable<OrderLinesTable>;

/** Place step 1: insert the order under the client's id, or nothing if that id exists (R2). */
export async function insertOrder(
  trx: Trx,
  orderId: string,
  contractorId: string,
  input: PlaceOrderInput,
  deliveryFeeCents: number,
): Promise<OrderRow | null> {
  const row = await trx
    .insertInto('orders')
    .values({
      id: orderId,
      store_id: input.storeId,
      contractor_id: contractorId,
      jobsite_address: input.jobsite.address,
      jobsite_lat: input.jobsite.lat,
      jobsite_lng: input.jobsite.lng,
      // Set in step 3, once the prices are read.
      items_cents: 0,
      delivery_fee_cents: deliveryFeeCents,
    })
    .onConflict((oc) => oc.column('id').doNothing())
    .returningAll()
    .executeTakeFirst();
  return row ?? null;
}

export async function findOrder(db: Kysely<Database>, orderId: string): Promise<OrderRow | null> {
  return (await db.selectFrom('orders').selectAll().where('id', '=', orderId).executeTakeFirst()) ?? null;
}

export async function findOrderLines(db: Kysely<Database>, orderId: string): Promise<OrderLineRow[]> {
  return db.selectFrom('order_lines').selectAll().where('order_id', '=', orderId).orderBy('product_id').execute();
}

/**
 * Place step 2 (R1): take `quantity` off the shelf if that many are there.
 * A second order for the same product waits for this row lock, then checks
 * the WHERE again on the new stock. Returns the price to charge, or null.
 */
export async function takeStock(trx: Trx, storeId: string, productId: string, quantity: number): Promise<number | null> {
  const row = await trx
    .updateTable('products')
    .set((eb) => ({ stock: eb('stock', '-', quantity) }))
    .where('id', '=', productId)
    .where('store_id', '=', storeId)
    .where('stock', '>=', quantity)
    .returning('price_cents')
    .executeTakeFirst();
  return row ? row.price_cents : null;
}

export async function findProductStock(
  db: Kysely<Database>,
  productId: string,
): Promise<{ store_id: string; name: string; unit: string; stock: number } | null> {
  const row = await db
    .selectFrom('products')
    .select(['store_id', 'name', 'unit', 'stock'])
    .where('id', '=', productId)
    .executeTakeFirst();
  return row ?? null;
}

/** Place step 3: the lines at the prices just read, and the order's items total (R12). */
export async function insertLines(trx: Trx, orderId: string, lines: OrderLineRow[]): Promise<void> {
  await trx.insertInto('order_lines').values(lines).execute();
  const itemsCents = lines.reduce((sum, line) => sum + line.quantity * line.unit_price_cents, 0);
  await trx.updateTable('orders').set({ items_cents: itemsCents }).where('id', '=', orderId).execute();
}

/** Puts an order's stock back on the shelf; called only after its status changed to cancelled or declined (R3). */
export async function returnStock(trx: Trx, orderId: string): Promise<void> {
  for (const line of await findOrderLines(trx, orderId)) {
    await trx
      .updateTable('products')
      .set((eb) => ({ stock: eb('stock', '+', line.quantity) }))
      .where('id', '=', line.product_id)
      .execute();
  }
}

/** Cancel step 1 (R3): only before a driver has taken it, and only by its contractor. */
export async function cancelOpenOrder(trx: Trx, orderId: string, contractorId: string): Promise<boolean> {
  const row = await trx
    .updateTable('orders')
    .set({ status: 'cancelled', cancelled_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('contractor_id', '=', contractorId)
    .where('status', 'in', ['placed', 'confirmed'])
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Decline step 1 (R3): only an order the supplier has not confirmed yet. */
export async function declinePlacedOrder(trx: Trx, orderId: string): Promise<boolean> {
  const row = await trx
    .updateTable('orders')
    .set({ status: 'declined', declined_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('status', '=', 'placed')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** The supplier has the items ready to go: the order becomes a delivery job. */
export async function confirmPlacedOrder(db: Db, orderId: string): Promise<boolean> {
  const row = await db
    .updateTable('orders')
    .set({ status: 'confirmed', confirmed_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('status', '=', 'placed')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * R4 in one statement: the job goes to this driver only if it is confirmed
 * and nobody has it. A second claim, or a cancel, waits for this row lock,
 * then re-checks its WHERE on the new row and matches nothing.
 */
export async function claimJob(db: Db, orderId: string, driverId: string): Promise<boolean> {
  const row = await db
    .updateTable('orders')
    .set({ status: 'claimed', driver_id: driverId, claimed_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('status', '=', 'confirmed')
    .where('driver_id', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** R5: the driver who has the job collects it from the store. */
export async function pickUpJob(db: Db, orderId: string, driverId: string): Promise<boolean> {
  const row = await db
    .updateTable('orders')
    .set({ status: 'picked_up', picked_up_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('driver_id', '=', driverId)
    .where('status', '=', 'claimed')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** R5: then hands it over at the jobsite. */
export async function deliverJob(db: Db, orderId: string, driverId: string): Promise<boolean> {
  const row = await db
    .updateTable('orders')
    .set({ status: 'delivered', delivered_at: sql<Date>`now()` })
    .where('id', '=', orderId)
    .where('driver_id', '=', driverId)
    .where('status', '=', 'picked_up')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Who runs the order's store, for permission checks. */
export async function findOrderStoreOwner(db: Db, orderId: string): Promise<OwnedResource | null> {
  const row = await db
    .selectFrom('orders as o')
    .innerJoin('stores as s', 's.id', 'o.store_id')
    .select('s.supplier_id')
    .where('o.id', '=', orderId)
    .executeTakeFirst();
  return row ? { ownerId: row.supplier_id } : null;
}

/** Orders with their store, contractor and driver, for the read views. */
function orderDetails(db: Kysely<Database>) {
  return db
    .selectFrom('orders as o')
    .innerJoin('stores as s', 's.id', 'o.store_id')
    .innerJoin('users as c', 'c.id', 'o.contractor_id')
    .leftJoin('users as d', 'd.id', 'o.driver_id')
    .select([
      'o.id',
      'o.status',
      'o.jobsite_address',
      'o.jobsite_lat',
      'o.jobsite_lng',
      'o.items_cents',
      'o.delivery_fee_cents',
      'o.created_at',
      's.id as store_id',
      's.name as store_name',
      's.address as store_address',
      'c.id as contractor_id',
      'c.name as contractor_name',
      'd.id as driver_id',
      'd.name as driver_name',
    ]);
}

type OrderDetailRow = Awaited<ReturnType<ReturnType<typeof orderDetails>['executeTakeFirstOrThrow']>>;
type LineView = OrderView['lines'][number];

/** The lines of many orders in one query, keyed by order id. */
async function linesByOrder(db: Db, orderIds: string[]): Promise<Map<string, LineView[]>> {
  const byOrder = new Map<string, LineView[]>();
  if (orderIds.length === 0) return byOrder;
  const rows = await db
    .selectFrom('order_lines as l')
    .innerJoin('products as p', 'p.id', 'l.product_id')
    .select(['l.order_id', 'l.product_id', 'p.name', 'p.unit', 'l.quantity', 'l.unit_price_cents'])
    .where('l.order_id', 'in', orderIds)
    .orderBy('p.name')
    .orderBy('l.product_id')
    .execute();
  for (const row of rows) {
    const lines = byOrder.get(row.order_id) ?? [];
    lines.push({
      productId: row.product_id,
      name: row.name,
      unit: row.unit,
      quantity: row.quantity,
      unitPriceCents: row.unit_price_cents,
    });
    byOrder.set(row.order_id, lines);
  }
  return byOrder;
}

function common(row: OrderDetailRow, lines: Map<string, LineView[]>) {
  return {
    id: row.id,
    status: row.status,
    store: { id: row.store_id, name: row.store_name, address: row.store_address },
    jobsite: { address: row.jobsite_address, lat: row.jobsite_lat, lng: row.jobsite_lng },
    lines: lines.get(row.id) ?? [],
    driver: row.driver_id && row.driver_name ? { id: row.driver_id, name: row.driver_name } : null,
  };
}

async function toOrderViews(db: Db, rows: OrderDetailRow[]): Promise<OrderView[]> {
  const lines = await linesByOrder(db, rows.map((row) => row.id));
  return rows.map((row) => ({
    ...common(row, lines),
    contractor: { id: row.contractor_id, name: row.contractor_name },
    itemsCents: row.items_cents,
    deliveryFeeCents: row.delivery_fee_cents,
    totalCents: row.items_cents + row.delivery_fee_cents,
    createdAt: row.created_at.toISOString(),
  }));
}

async function toJobViews(db: Db, rows: OrderDetailRow[]): Promise<JobView[]> {
  const lines = await linesByOrder(db, rows.map((row) => row.id));
  return rows.map((row) => ({ ...common(row, lines), deliveryFeeCents: row.delivery_fee_cents }));
}

export async function findOrderView(db: Db, orderId: string): Promise<OrderView | null> {
  const row = await orderDetails(db).where('o.id', '=', orderId).executeTakeFirst();
  return row ? ((await toOrderViews(db, [row]))[0] ?? null) : null;
}

export async function findJobView(db: Db, orderId: string): Promise<JobView | null> {
  const row = await orderDetails(db).where('o.id', '=', orderId).executeTakeFirst();
  return row ? ((await toJobViews(db, [row]))[0] ?? null) : null;
}

/** Newest first; the id breaks ties so the order is stable. */
export async function listOrders(
  db: Db,
  filter: { contractorId?: string; storeId?: string; limit: number },
): Promise<OrderView[]> {
  let query = orderDetails(db);
  if (filter.contractorId) query = query.where('o.contractor_id', '=', filter.contractorId);
  if (filter.storeId) query = query.where('o.store_id', '=', filter.storeId);
  const rows = await query.orderBy('o.created_at', 'desc').orderBy('o.id').limit(filter.limit).execute();
  return toOrderViews(db, rows);
}

const JOB_LIST_LIMIT = 50;

/** Confirmed orders nobody has taken, oldest first: the crew that has waited longest goes first. */
export async function listOpenJobs(db: Db): Promise<JobView[]> {
  const rows = await orderDetails(db)
    .where('o.status', '=', 'confirmed')
    .orderBy('o.created_at')
    .orderBy('o.id')
    .limit(JOB_LIST_LIMIT)
    .execute();
  return toJobViews(db, rows);
}

/** The driver's jobs, newest first. */
export async function listMyJobs(db: Db, driverId: string): Promise<JobView[]> {
  const rows = await orderDetails(db)
    .where('o.driver_id', '=', driverId)
    .orderBy('o.created_at', 'desc')
    .orderBy('o.id')
    .limit(JOB_LIST_LIMIT)
    .execute();
  return toJobViews(db, rows);
}
