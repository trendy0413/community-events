import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { cancelOrder, claim, confirmOrder, declineOrder, markDelivered, pickUp, placeOrder } from '../modules/orders/service.js';
import type { Db } from './client.js';
import { ROLES, type Database } from './schema.js';

const SEED_FILE = path.resolve(import.meta.dirname, '../../seed/personas.json');

/**
 * A demo person. The seed file stores only a handle such as "contractor-a",
 * never a name or an email address, so it is not a list of people's details.
 * The name and the @example.com email (W5) are made from the handle here.
 * web/src/demo/people.ts makes them the same way.
 */
const Person = z
  .object({
    id: z.uuid(),
    handle: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    roles: z.array(z.enum(ROLES)).min(1),
  })
  .transform(({ id, handle, roles }) => ({ id, name: nameFromHandle(handle), email: `${handle}@example.com`, roles }));

/** "contractor-a" is "Contractor A", "proof-supplier2" is "Proof supplier 2", "crew01" is "Crew 01". */
export function nameFromHandle(handle: string): string {
  return handle
    .split('-')
    .flatMap((part) => part.match(/[a-z]+|[0-9]+/g) ?? [])
    .map((word, index) => {
      if (word.length === 1) return word.toUpperCase();
      return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(' ');
}

const StoreBase = z.object({
  id: z.uuid(),
  supplierId: z.uuid(),
  name: z.string().min(2).max(80),
  address: z.string().min(3).max(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

const Product = z.object({
  id: z.uuid(),
  name: z.string().min(2).max(80),
  unit: z.string().min(1).max(40),
  priceCents: z.number().int().min(0),
  stock: z.number().int().min(0),
});

/** How far the demo reset takes a seeded order, through the order service. */
const Step = z.enum(['placed', 'confirmed', 'claimed', 'picked_up', 'delivered', 'cancelled', 'declined']);

const SeedSchema = z
  .object({
    /** The people a visitor can switch between. */
    people: z.array(Person),
    stores: z.array(StoreBase.extend({ products: z.array(Product) })),
    orders: z.array(
      z.object({
        id: z.uuid(),
        contractorId: z.uuid(),
        storeId: z.uuid(),
        jobsite: z.object({ address: z.string().min(3).max(200), lat: z.number(), lng: z.number() }),
        lines: z.array(z.object({ productId: z.uuid(), quantity: z.number().int().min(1).max(99) })).min(1),
        step: Step,
        /** The driver who takes the job, for the claimed steps and after. */
        driverId: z.uuid().optional(),
      }),
    ),
    /** Proof-page machinery: kept apart from the people's own stores and orders (W3). */
    proof: z.object({
      supplier: Person,
      /** "Another supplier" in the proof page's permission checks. */
      otherSupplier: Person,
      /** Places the order that the drivers race for. */
      contractor: Person,
      store: StoreBase,
      otherStore: StoreBase,
      /** Contractors who all order the last boxes at once. */
      crowd: z.array(Person),
      drivers: z.array(Person).min(2),
    }),
  })
  .superRefine((data, ctx) => {
    // A mistake here would only fail in the reset, after the wipe has committed.
    const orderIds = data.orders.map((order) => order.id);
    if (new Set(orderIds).size !== orderIds.length) {
      ctx.addIssue({ code: 'custom', path: ['orders'], message: 'Order ids must be unique' });
    }
    data.orders.forEach((order, index) => {
      const store = data.stores.find((candidate) => candidate.id === order.storeId);
      if (!store) {
        ctx.addIssue({ code: 'custom', path: ['orders', index, 'storeId'], message: 'Must be a seeded store' });
        return;
      }
      if (!order.lines.every((line) => store.products.some((product) => product.id === line.productId))) {
        ctx.addIssue({ code: 'custom', path: ['orders', index, 'lines'], message: "Must be in the store's catalog" });
      }
      const needsDriver = ['claimed', 'picked_up', 'delivered'].includes(order.step);
      if (needsDriver !== (order.driverId !== undefined)) {
        ctx.addIssue({ code: 'custom', path: ['orders', index, 'driverId'], message: 'Exactly the claimed steps have a driver' });
      }
    });
  });

export type SeedData = z.infer<typeof SeedSchema>;

export function loadSeedData(): SeedData {
  return SeedSchema.parse(JSON.parse(readFileSync(SEED_FILE, 'utf8')));
}

/** Every user in the seed file. */
export function seedPeople(data: SeedData): SeedData['people'] {
  const { supplier, otherSupplier, contractor, crowd, drivers } = data.proof;
  return [...data.people, supplier, otherSupplier, contractor, ...crowd, ...drivers];
}

/** Every store in the seed file, the proof stores included (with no products). */
export function seedStores(data: SeedData): z.infer<typeof StoreBase>[] {
  const stores = data.stores.map((store) => ({
    id: store.id,
    supplierId: store.supplierId,
    name: store.name,
    address: store.address,
    lat: store.lat,
    lng: store.lng,
  }));
  return [...stores, data.proof.store, data.proof.otherStore];
}

/**
 * Upserts the demo people, stores and catalogs. Safe to run again: fixed
 * ids, and stock is left alone on a product that exists, because orders
 * hold part of it (O3). Orders are not seeded here; stock must change only
 * through the order service.
 */
export async function seed(db: Db): Promise<{ people: number; stores: number; products: number }> {
  const data = loadSeedData();
  await db.transaction().execute((trx) => upsertSeedRows(trx, data));
  return {
    people: seedPeople(data).length,
    stores: seedStores(data).length,
    products: data.stores.reduce((sum, store) => sum + store.products.length, 0),
  };
}

export interface ResetResult {
  people: number;
  stores: number;
  products: number;
  orders: number;
}

/**
 * Empties the demo database and seeds it again, then places each seeded
 * order and takes it to its step through the order service. Refuses to run
 * when the database holds a user who is not in the seed file: the demo has
 * no sign-up, so such a user means this is not a demo database.
 *
 * The orders are placed after the wipe has committed. If that step fails,
 * the stores are there with fewer orders, and running the reset again
 * fixes it.
 */
export async function resetDemo(db: Db): Promise<ResetResult> {
  const data = loadSeedData();

  for (let attempt = 1; ; attempt++) {
    try {
      await db.transaction().execute((trx) => wipeAndSeed(trx, data));
      break;
    } catch (error) {
      // API requests lock these tables in other orders, so one that arrives
      // meanwhile can deadlock with the wipe. PostgreSQL then ends one side:
      // that request gets a 500, or this attempt rolls back and runs again.
      if (attempt >= WIPE_ATTEMPTS || !isDeadlock(error)) throw error;
    }
  }

  // One after another: orders from one store share products, and the
  // service would serialize them on the product rows anyway.
  for (const order of data.orders) {
    await placeOrder(db, order.id, order.contractorId, { storeId: order.storeId, lines: order.lines, jobsite: order.jobsite });
    if (order.step === 'cancelled') await cancelOrder(db, order.id, order.contractorId);
    if (order.step === 'declined') await declineOrder(db, order.id);
    if (['confirmed', 'claimed', 'picked_up', 'delivered'].includes(order.step)) await confirmOrder(db, order.id);
    if (order.driverId) {
      await claim(db, order.id, order.driverId);
      if (order.step !== 'claimed') await pickUp(db, order.id, order.driverId);
      if (order.step === 'delivered') await markDelivered(db, order.id, order.driverId);
    }
  }

  return {
    people: seedPeople(data).length,
    stores: seedStores(data).length,
    products: data.stores.reduce((sum, store) => sum + store.products.length, 0),
    orders: data.orders.length,
  };
}

const WIPE_ATTEMPTS = 3;
const DEADLOCK_DETECTED = '40P01';

function isDeadlock(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === DEADLOCK_DETECTED;
}

/** One transaction: if any step fails, the old data stays. */
async function wipeAndSeed(trx: Kysely<Database>, data: SeedData): Promise<void> {
  // Locked first, so no user can be added between the check and the wipe.
  // API requests wait for the commit instead of seeing half-filled tables.
  await sql`LOCK TABLE order_lines, orders, products, stores, users IN ACCESS EXCLUSIVE MODE`.execute(trx);
  const stranger = await trx
    .selectFrom('users')
    .select('id')
    .where('id', 'not in', seedPeople(data).map((person) => person.id))
    .limit(1)
    .executeTakeFirst();
  if (stranger) {
    throw new Error('demo reset: this database has users that are not in seed/personas.json, so it is not wiped');
  }
  // All tables at once: TRUNCATE skips the no-delete triggers on orders and
  // their lines, and emptying them with the products keeps stock and orders
  // in step (SPEC section 5, O3).
  await sql`TRUNCATE order_lines, orders, products, stores, users`.execute(trx);
  await upsertSeedRows(trx, data);
}

async function upsertSeedRows(db: Kysely<Database>, data: SeedData): Promise<void> {
  // One statement per table: the database may be far away, and each round
  // trip costs more than the rows themselves.
  await db
    .insertInto('users')
    .values(seedPeople(data))
    .onConflict((oc) =>
      oc.column('id').doUpdateSet((eb) => ({
        name: eb.ref('excluded.name'),
        email: eb.ref('excluded.email'),
        roles: eb.ref('excluded.roles'),
      })),
    )
    .execute();

  await db
    .insertInto('stores')
    .values(
      seedStores(data).map((store) => ({
        id: store.id,
        supplier_id: store.supplierId,
        name: store.name,
        address: store.address,
        lat: store.lat,
        lng: store.lng,
      })),
    )
    .onConflict((oc) =>
      oc.column('id').doUpdateSet((eb) => ({
        name: eb.ref('excluded.name'),
        address: eb.ref('excluded.address'),
        lat: eb.ref('excluded.lat'),
        lng: eb.ref('excluded.lng'),
      })),
    )
    .execute();

  const products = data.stores.flatMap((store) =>
    store.products.map((product) => ({
      id: product.id,
      store_id: store.id,
      name: product.name,
      unit: product.unit,
      price_cents: product.priceCents,
      stock: product.stock,
      stock_received: product.stock,
    })),
  );
  if (products.length === 0) return;
  await db
    .insertInto('products')
    .values(products)
    // Stock is left alone: orders hold part of it (O3).
    .onConflict((oc) =>
      oc.column('id').doUpdateSet((eb) => ({
        name: eb.ref('excluded.name'),
        unit: eb.ref('excluded.unit'),
        price_cents: eb.ref('excluded.price_cents'),
      })),
    )
    .execute();
}
