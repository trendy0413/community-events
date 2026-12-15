import { sql } from 'kysely';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { loadSeedData, seed, seedPeople, seedStores } from '../../src/db/seed.js';
import { testDb } from './helpers.js';

const db = testDb();
afterAll(() => db.destroy());

describe('database', () => {
  it('runs against PostgreSQL 16 or newer', async () => {
    const { rows } = await sql<{ server_version_num: string }>`SHOW server_version_num`.execute(db);
    expect(Number(rows[0]?.server_version_num)).toBeGreaterThanOrEqual(160000);
  });

  it('applies nothing when migrations run again', async () => {
    const result = await migrate(inject('databaseUrl'));
    expect(result.applied).toEqual([]);
    expect(result.skipped).toContain('001_init.sql');
  });

  it('seeds the demo people, stores and catalogs, and can run twice', async () => {
    const data = loadSeedData();
    // Another test file may have placed orders already. Seeding itself must
    // never change stock, which orders hold part of (O3).
    const stockBefore = new Map(
      (await db.selectFrom('products').select(['id', 'stock', 'stock_received']).execute()).map((row) => [row.id, row]),
    );

    await seed(db);
    const second = await seed(db);

    expect(second.people).toBe(seedPeople(data).length);
    const users = await db.selectFrom('users').select('id').where('id', 'in', seedPeople(data).map((p) => p.id)).execute();
    expect(users).toHaveLength(seedPeople(data).length);
    const stores = await db.selectFrom('stores').select('id').where('id', 'in', seedStores(data).map((s) => s.id)).execute();
    expect(stores).toHaveLength(seedStores(data).length);

    const planned = data.stores.flatMap((store) => store.products);
    const products = await db
      .selectFrom('products')
      .select(['id', 'stock', 'stock_received'])
      .where('id', 'in', planned.map((p) => p.id))
      .execute();
    expect(products).toHaveLength(planned.length);
    for (const product of products) {
      const before = stockBefore.get(product.id);
      const seeded = planned.find((p) => p.id === product.id)?.stock;
      expect(product.stock).toBe(before?.stock ?? seeded);
      expect(product.stock_received).toBe(before?.stock_received ?? seeded);
    }
  });
});
