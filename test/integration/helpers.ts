import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { inject } from 'vitest';
import type { App } from '../../src/http/app.js';
import { createDb, type Db } from '../../src/db/client.js';
import type { Role } from '../../src/db/schema.js';

/** A Kysely instance on the test database (see global-setup.ts). */
export function testDb(max?: number): Db {
  return createDb(inject('databaseUrl'), max === undefined ? {} : { max });
}

// Every helper makes fresh rows with random IDs and emails, so tests never see
// each other's data. (Files still run one at a time: see vitest.config.ts.)

export async function createUser(db: Db, roles: Role[] = ['contractor']): Promise<string> {
  const { id } = await db
    .insertInto('users')
    .values({ email: `${randomUUID()}@example.com`, name: 'Test person', roles })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

/** One statement for all of them: setup should not open a connection per user. */
export async function createUsers(db: Db, count: number, roles: Role[] = ['contractor']): Promise<string[]> {
  const rows = await db
    .insertInto('users')
    .values(Array.from({ length: count }, () => ({ email: `${randomUUID()}@example.com`, name: 'Test person', roles })))
    .returning('id')
    .execute();
  return rows.map((row) => row.id);
}

/** A store in central Phoenix unless a location is given. */
export async function createStore(
  db: Db,
  supplierId: string,
  at: { lat: number; lng: number } = { lat: 33.45, lng: -112.07 },
  storeId?: string,
): Promise<string> {
  const { id } = await db
    .insertInto('stores')
    .values({ ...(storeId ? { id: storeId } : {}), supplier_id: supplierId, name: 'Test yard', address: '1 Test St', ...at })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

export async function createProduct(
  db: Db,
  storeId: string,
  overrides: { stock?: number; priceCents?: number; name?: string } = {},
): Promise<string> {
  const stock = overrides.stock ?? 10;
  const { id } = await db
    .insertInto('products')
    .values({
      store_id: storeId,
      name: overrides.name ?? 'Drywall screws',
      unit: 'box',
      price_cents: overrides.priceCents ?? 2000,
      stock,
      stock_received: stock,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

/** A supplier with one store and one product. */
export async function createShelf(db: Db, stock = 10): Promise<{ supplierId: string; storeId: string; productId: string }> {
  const supplierId = await createUser(db, ['supplier']);
  const storeId = await createStore(db, supplierId);
  return { supplierId, storeId, productId: await createProduct(db, storeId, { stock }) };
}

export const JOBSITE = { address: '3120 N 24th St, Phoenix, AZ', lat: 33.4842, lng: -112.0302 };

/** An order body for one product. */
export function orderOf(storeId: string, productId: string, quantity = 1) {
  return { storeId, lines: [{ productId, quantity }], jobsite: JOBSITE };
}

/**
 * A product's stock on the shelf, and the units that orders which are not
 * cancelled or declined hold. Received must equal the two together; every
 * race test ends by checking that (O3).
 */
export async function stockCounts(db: Db, productId: string): Promise<{ stock: number; held: number; received: number }> {
  const product = await db
    .selectFrom('products')
    .select(['stock', 'stock_received'])
    .where('id', '=', productId)
    .executeTakeFirstOrThrow();
  const { held } = await db
    .selectFrom('order_lines as l')
    .innerJoin('orders as o', 'o.id', 'l.order_id')
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('l.quantity'), sql<string>`0`).as('held'))
    .where('l.product_id', '=', productId)
    .where('o.status', 'not in', ['cancelled', 'declined'])
    .executeTakeFirstOrThrow();
  return { stock: product.stock, held: Number(held), received: product.stock_received };
}

/**
 * Every /v1 operation the server answers, as "PUT /v1/orders/{orderId}", read
 * from Fastify's own route tree. Unlike the OpenAPI contract, this also
 * lists routes hidden from the docs. HEAD is left out: Fastify adds it to
 * every GET.
 */
export function v1Operations(app: App): string[] {
  const segments: string[] = [];
  const operations: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const node = /^((?:│ {3}| {4})*)[├└]── (\S+)(?: \(([^)]*)\))?$/.exec(line);
    if (!node) continue;
    const [, indent = '', segment = '', methods = ''] = node;
    segments.length = indent.length / 4;
    segments.push(segment);
    const path = segments.join('').replace(/:(\w+)/g, '{$1}');
    if (!path.startsWith('/v1/') && path !== '/v1') continue;
    for (const method of methods.split(', ')) {
      if (method && method !== 'HEAD') operations.push(`${method} ${path}`);
    }
  }
  if (operations.length === 0) throw new Error('v1Operations: no /v1 routes found; did the route tree format change?');
  return operations.sort();
}

/**
 * The operation a test request calls, in the v1Operations form. `id` is
 * replaced by {id}; `params` names other path values, as { [orderId]: 'orderId' }.
 */
export function operationOf(method: string, url: string, id: string, params: Record<string, string> = {}): string {
  let path = url.split('?')[0] ?? url;
  for (const [value, name] of Object.entries(params)) path = path.replaceAll(value, `{${name}}`);
  return `${method} ${path.replaceAll(id, '{id}')}`;
}
