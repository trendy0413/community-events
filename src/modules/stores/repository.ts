import { type Kysely, sql } from 'kysely';
import type { OwnedResource } from '../../auth/policy.js';
import type { Db } from '../../db/client.js';
import type { Database } from '../../db/schema.js';
import type { CreateProductInput, ProductView, StoreView } from './schemas.js';

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance (haversine) from a point to the store's location, in kilometres. */
function distanceKm(lat: number, lng: number) {
  return sql<number>`${EARTH_RADIUS_KM} * 2 * asin(sqrt(
    power(sin(radians(s.lat - ${lat}) / 2), 2)
    + cos(radians(${lat})) * cos(radians(s.lat)) * power(sin(radians(s.lng - ${lng}) / 2), 2)
  ))`;
}

function storeViews(db: Kysely<Database>) {
  return db
    .selectFrom('stores as s')
    .innerJoin('users as sup', 'sup.id', 's.supplier_id')
    .select(['s.id', 's.name', 's.address', 's.lat', 's.lng', 'sup.id as supplier_id', 'sup.name as supplier_name']);
}

interface StoreRow {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  supplier_id: string;
  supplier_name: string;
  distance_km?: number | null;
}

function toStoreView(row: StoreRow): StoreView {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    // One decimal is enough to choose a store, and keeps answers stable.
    distanceKm: row.distance_km == null ? null : Math.round(row.distance_km * 10) / 10,
    supplier: { id: row.supplier_id, name: row.supplier_name },
  };
}

/** R11: nearest first when a point is given, otherwise by name. The id breaks ties. */
export async function listStoreViews(
  db: Db,
  filter: { near?: { lat: number; lng: number }; supplierId?: string; limit: number },
): Promise<StoreView[]> {
  let query = storeViews(db);
  if (filter.supplierId) query = query.where('s.supplier_id', '=', filter.supplierId);
  if (filter.near) {
    const distance = distanceKm(filter.near.lat, filter.near.lng);
    const rows = await query
      .select(distance.as('distance_km'))
      .orderBy(distance)
      .orderBy('s.id')
      .limit(filter.limit)
      .execute();
    return rows.map(toStoreView);
  }
  const rows = await query.orderBy('s.name').orderBy('s.id').limit(filter.limit).execute();
  return rows.map(toStoreView);
}

export async function findStoreView(db: Db, storeId: string): Promise<StoreView | null> {
  const row = await storeViews(db).where('s.id', '=', storeId).executeTakeFirst();
  return row ? toStoreView(row) : null;
}

/** Who runs the store, for permission checks. */
export async function findStoreOwner(db: Db, storeId: string): Promise<OwnedResource | null> {
  const row = await db.selectFrom('stores').select('supplier_id').where('id', '=', storeId).executeTakeFirst();
  return row ? { ownerId: row.supplier_id } : null;
}

/** Who runs the store that sells a product, for permission checks. */
export async function findProductOwner(db: Db, productId: string): Promise<OwnedResource | null> {
  const row = await db
    .selectFrom('products as p')
    .innerJoin('stores as s', 's.id', 'p.store_id')
    .select('s.supplier_id')
    .where('p.id', '=', productId)
    .executeTakeFirst();
  return row ? { ownerId: row.supplier_id } : null;
}

const productColumns = ['id', 'store_id', 'name', 'unit', 'price_cents', 'stock'] as const;

function toProductView(row: {
  id: string;
  store_id: string;
  name: string;
  unit: string;
  price_cents: number;
  stock: number;
}): ProductView {
  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name,
    unit: row.unit,
    priceCents: row.price_cents,
    stock: row.stock,
  };
}

/** A store's catalog by name; `q` matches part of the name, any case. */
export async function listProducts(db: Db, storeId: string, filter: { q?: string; limit: number }): Promise<ProductView[]> {
  let query = db.selectFrom('products').select(productColumns).where('store_id', '=', storeId);
  if (filter.q) {
    // LIKE wildcards in the search text are matched literally.
    const pattern = `%${filter.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    query = query.where('name', 'ilike', pattern);
  }
  const rows = await query.orderBy('name').orderBy('id').limit(filter.limit).execute();
  return rows.map(toProductView);
}

export async function findProduct(db: Db, productId: string): Promise<ProductView | null> {
  const row = await db.selectFrom('products').select(productColumns).where('id', '=', productId).executeTakeFirst();
  return row ? toProductView(row) : null;
}

export async function insertProduct(db: Db, storeId: string, input: CreateProductInput): Promise<ProductView> {
  const row = await db
    .insertInto('products')
    .values({
      store_id: storeId,
      name: input.name,
      unit: input.unit,
      price_cents: input.priceCents,
      stock: input.stock,
      stock_received: input.stock,
    })
    .returning(productColumns)
    .executeTakeFirstOrThrow();
  return toProductView(row);
}

/** New stock on the shelf; received grows with it, so O3 still holds. */
export async function restockProduct(db: Db, productId: string, quantity: number): Promise<ProductView | null> {
  const row = await db
    .updateTable('products')
    .set((eb) => ({ stock: eb('stock', '+', quantity), stock_received: eb('stock_received', '+', quantity) }))
    .where('id', '=', productId)
    .returning(productColumns)
    .executeTakeFirst();
  return row ? toProductView(row) : null;
}
