import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../../src/http/app.js';
import type { Problem } from '../../src/http/errors.js';
import type { JobView, OrderView } from '../../src/modules/orders/schemas.js';
import type { ProductView, StoreView } from '../../src/modules/stores/schemas.js';
import { createProduct, createShelf, createStore, createUser, createUsers, JOBSITE, operationOf, orderOf, stockCounts, testDb, v1Operations } from './helpers.js';

// The API over real HTTP handling (routes, identity, can(), validation,
// errors) on real PostgreSQL. The pool is larger than the most parallel
// requests in one test.
const db = testDb(60);
let app: App;

beforeAll(async () => {
  app = await buildApp({ db, authMode: 'dev-stub', logLevel: 'silent' });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await db.destroy();
});

const as = (userId: string) => ({ 'x-dev-user-id': userId });

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (method: Method, url: string, who: string, payload?: object) =>
  app.inject({ method, url, headers: as(who), ...(payload && { payload }) });

const validProduct = { name: 'Drywall screws 1-5/8 in', unit: 'box of 1,000', priceCents: 2297, stock: 40 };

describe('the delivery workflow over HTTP', () => {
  it('R1 R4 R5 the delivery workflow works over HTTP: order, confirm, take, pick up, deliver', async () => {
    const supplier = await createUser(db, ['supplier']);
    const storeId = await createStore(db, supplier);
    const [contractor, other] = await createUsers(db, 2);
    const [driver, slowDriver] = await createUsers(db, 2, ['driver']);
    if (!contractor || !other || !driver || !slowDriver) throw new Error('people expected');

    // The supplier stocks one box.
    const added = await call('POST', `/v1/stores/${storeId}/products`, supplier, { ...validProduct, stock: 1 });
    expect(added.statusCode).toBe(201);
    const product = added.json<ProductView>();
    expect(added.headers.location).toBe(`/v1/products/${product.id}`);

    // A crew finds it and orders it; the next crew is told it is gone.
    const search = await call('GET', `/v1/stores/${storeId}/products?q=SCREWS`, contractor);
    expect(search.json<{ products: ProductView[] }>().products.map((p) => p.id)).toEqual([product.id]);
    const orderId = randomUUID();
    const placed = await call('PUT', `/v1/orders/${orderId}`, contractor, orderOf(storeId, product.id));
    expect(placed.statusCode).toBe(201);
    expect(placed.json<OrderView>()).toMatchObject({ status: 'placed', itemsCents: 2297, deliveryFeeCents: 3500, totalCents: 5797 });
    const late = await call('PUT', `/v1/orders/${randomUUID()}`, other, orderOf(storeId, product.id));
    expect(late.statusCode).toBe(409);
    expect(late.json<Problem>()).toMatchObject({ code: 'OUT_OF_STOCK', detail: 'Drywall screws 1-5/8 in is out of stock.' });

    // The store sees it and confirms; now it is a job.
    const incoming = await call('GET', `/v1/stores/${storeId}/orders`, supplier);
    expect(incoming.json<{ orders: OrderView[] }>().orders.map((o) => o.id)).toEqual([orderId]);
    expect((await call('PUT', `/v1/orders/${orderId}/confirmed`, supplier)).json<OrderView>().status).toBe('confirmed');

    // Two drivers tap "Take this job"; one gets it.
    const board = await call('GET', '/v1/jobs', driver);
    expect(board.json<{ open: JobView[] }>().open.map((job) => job.id)).toContain(orderId);
    const taken = await call('PUT', `/v1/jobs/${orderId}/driver`, driver);
    expect(taken.json<JobView>()).toMatchObject({ status: 'claimed', driver: { id: driver } });
    const second = await call('PUT', `/v1/jobs/${orderId}/driver`, slowDriver);
    expect(second.json<Problem>().code).toBe('JOB_TAKEN');

    // Picked up at the store, then delivered to the jobsite.
    expect((await call('PUT', `/v1/jobs/${orderId}/picked-up`, driver)).json<JobView>().status).toBe('picked_up');
    expect((await call('PUT', `/v1/jobs/${orderId}/delivered`, driver)).json<JobView>().status).toBe('delivered');

    const mine = await call('GET', '/v1/me/orders', contractor);
    expect(mine.json<{ orders: OrderView[] }>().orders[0]).toMatchObject({
      id: orderId,
      status: 'delivered',
      driver: { id: driver },
      jobsite: JOBSITE,
      lines: [{ productId: product.id, quantity: 1, unitPriceCents: 2297 }],
    });
    expect(await stockCounts(db, product.id)).toEqual({ stock: 0, held: 1, received: 1 });
  });

  it('R1 50 parallel HTTP orders for 10 boxes give exactly 10', async () => {
    const { storeId, productId } = await createShelf(db, 10);
    const crews = await createUsers(db, 50);

    const responses = await Promise.all(
      crews.map((crew) => call('PUT', `/v1/orders/${randomUUID()}`, crew, orderOf(storeId, productId))),
    );

    expect(responses.filter((res) => res.statusCode === 201)).toHaveLength(10);
    expect(responses.filter((res) => res.statusCode === 409 && res.json<Problem>().code === 'OUT_OF_STOCK')).toHaveLength(40);
    expect(await stockCounts(db, productId)).toEqual({ stock: 0, held: 10, received: 10 });
  });

  it('R2 a resent order answers 200 with the same order', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const url = `/v1/orders/${randomUUID()}`;

    const first = await call('PUT', url, contractor, orderOf(storeId, productId, 2));
    const again = await call('PUT', url, contractor, orderOf(storeId, productId, 2));
    const changed = await call('PUT', url, contractor, orderOf(storeId, productId, 3));

    expect([first.statusCode, again.statusCode, changed.statusCode]).toEqual([201, 200, 409]);
    expect(again.json<OrderView>().id).toBe(first.json<OrderView>().id);
    expect(changed.json<Problem>().code).toBe('ORDER_ID_IN_USE');
    expect((await call('DELETE', url, contractor)).statusCode).toBe(204);
    expect((await call('DELETE', url, contractor)).statusCode).toBe(204);
    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
  });
});

describe('stores near a jobsite (R11)', () => {
  it('R11 stores come nearest first, with their distance', async () => {
    const supplier = await createUser(db, ['supplier']);
    // Somewhere no other test puts a store, so only these three are near.
    const jobsite = { lat: -41.29, lng: 174.78 };
    // Ids in the opposite order to the distances, so the id tie-breaker alone
    // can never put them in the right order.
    const [farId, middleId, nearId] = [randomUUID(), randomUUID(), randomUUID()].sort();
    const far = await createStore(db, supplier, { lat: -41.29, lng: 175.2 }, farId);
    const near = await createStore(db, supplier, { lat: -41.3, lng: 174.78 }, nearId);
    const middle = await createStore(db, supplier, { lat: -41.29, lng: 174.9 }, middleId);

    const res = await call('GET', `/v1/stores?lat=${jobsite.lat}&lng=${jobsite.lng}&limit=3`, await createUser(db));

    const stores = res.json<{ stores: StoreView[] }>().stores;
    expect(stores.map((store) => store.id)).toEqual([near, middle, far]);
    expect(stores.map((store) => store.distanceKm)).toEqual([1.1, 10, 35.1]);
  });

  it('R11 lists by name without a point, and needs lat and lng together', async () => {
    const supplier = await createUser(db, ['supplier']);
    await createStore(db, supplier);
    const someone = await createUser(db);

    const mine = await call('GET', '/v1/stores?supplier=me', supplier);
    expect(mine.json<{ stores: StoreView[] }>().stores).toEqual([expect.objectContaining({ distanceKm: null })]);
    const half = await call('GET', '/v1/stores?lat=33.4', someone);
    expect(half.statusCode).toBe(400);
    expect(half.json<Problem>().errors?.map((error) => error.field)).toContain('lat');
  });
});

describe('who may do what (R6)', () => {
  it("R6 only the store's supplier changes its catalog", async () => {
    const { storeId, productId } = await createShelf(db);
    const denied = [await createUser(db, ['supplier']), await createUser(db), await createUser(db, ['driver']), await createUser(db, ['admin'])];

    for (const who of denied) {
      expect((await call('POST', `/v1/stores/${storeId}/products`, who, validProduct)).statusCode).toBe(403);
      expect((await call('POST', `/v1/products/${productId}/restock`, who, { quantity: 5 })).statusCode).toBe(403);
    }
    const owner = (await db.selectFrom('stores').select('supplier_id').where('id', '=', storeId).executeTakeFirstOrThrow()).supplier_id;
    const restocked = await call('POST', `/v1/products/${productId}/restock`, owner, { quantity: 5 });
    expect(restocked.json<ProductView>().stock).toBe(15);
    expect(await stockCounts(db, productId)).toEqual({ stock: 15, held: 0, received: 15 });
  });

  it("R6 only the store's supplier sees and answers its orders", async () => {
    const { supplierId, storeId, productId } = await createShelf(db);
    const orderId = randomUUID();
    await call('PUT', `/v1/orders/${orderId}`, await createUser(db), orderOf(storeId, productId));
    const otherSupplier = await createUser(db, ['supplier']);
    const admin = await createUser(db, ['admin']);

    for (const who of [otherSupplier, await createUser(db), await createUser(db, ['driver'])]) {
      expect((await call('GET', `/v1/stores/${storeId}/orders`, who)).statusCode).toBe(403);
    }
    // Admins read, and change nothing.
    expect((await call('GET', `/v1/stores/${storeId}/orders`, admin)).statusCode).toBe(200);
    for (const who of [otherSupplier, admin]) {
      expect((await call('PUT', `/v1/orders/${orderId}/confirmed`, who)).statusCode).toBe(403);
      expect((await call('PUT', `/v1/orders/${orderId}/declined`, who)).statusCode).toBe(403);
    }
    expect((await call('PUT', `/v1/orders/${orderId}/declined`, supplierId)).json<OrderView>().status).toBe('declined');
  });

  it('R6 only contractors order and only drivers take jobs', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    for (const roles of [['supplier'], ['driver'], ['admin']] as const) {
      const who = await createUser(db, [...roles]);
      const res = await call('PUT', `/v1/orders/${randomUUID()}`, who, orderOf(storeId, productId));
      expect(res.statusCode, roles.join()).toBe(403);
      expect((await call('GET', '/v1/me/orders', who)).statusCode, roles.join()).toBe(403);
    }
    for (const who of [contractor, await createUser(db, ['supplier']), await createUser(db, ['admin'])]) {
      expect((await call('GET', '/v1/jobs', who)).statusCode).toBe(403);
      expect((await call('PUT', `/v1/jobs/${randomUUID()}/driver`, who)).statusCode).toBe(403);
    }
    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
  });
});

describe('privacy (R7)', () => {
  /** One order of each kind the reads can show, and the people around it. */
  async function scene() {
    const { supplierId, storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const driver = await createUser(db, ['driver']);
    const orderId = randomUUID();
    await call('PUT', `/v1/orders/${orderId}`, contractor, orderOf(storeId, productId));
    await call('PUT', `/v1/orders/${orderId}/confirmed`, supplierId);
    const openId = randomUUID();
    await call('PUT', `/v1/orders/${openId}`, contractor, orderOf(storeId, productId));
    await call('PUT', `/v1/orders/${openId}/confirmed`, supplierId);
    await call('PUT', `/v1/jobs/${orderId}/driver`, driver);
    return { supplierId, storeId, productId, contractor, driver, orderId };
  }

  // Every /v1 route but /v1/health and /v1/me, as `who` sees it.
  function everyRead(ids: Awaited<ReturnType<typeof scene>>) {
    return [
      ['GET', '/v1/users'],
      ['GET', '/v1/stores?lat=33.45&lng=-112.07'],
      ['GET', `/v1/stores/${ids.storeId}`],
      ['GET', `/v1/stores/${ids.storeId}/products`],
      ['POST', `/v1/stores/${ids.storeId}/products`],
      ['POST', `/v1/products/${ids.productId}/restock`],
      ['GET', `/v1/stores/${ids.storeId}/orders`],
      ['PUT', `/v1/orders/${ids.orderId}`],
      ['DELETE', `/v1/orders/${ids.orderId}`],
      ['GET', '/v1/me/orders'],
      ['PUT', `/v1/orders/${ids.orderId}/confirmed`],
      ['PUT', `/v1/orders/${ids.orderId}/declined`],
      ['GET', '/v1/jobs'],
      ['PUT', `/v1/jobs/${ids.orderId}/driver`],
      ['PUT', `/v1/jobs/${ids.orderId}/picked-up`],
      ['PUT', `/v1/jobs/${ids.orderId}/delivered`],
    ] as const;
  }

  async function expectNoEmails(who: string, ids: Awaited<ReturnType<typeof scene>>) {
    const routes = everyRead(ids);
    for (const [method, url] of routes) {
      const payload =
        method === 'POST' && url.endsWith('/products')
          ? validProduct
          : url.endsWith('/restock')
            ? { quantity: 1 }
            : method === 'PUT' && url === `/v1/orders/${ids.orderId}`
              ? orderOf(ids.storeId, ids.productId)
              : undefined;
      const res = await call(method, url, who, payload);
      expect(res.statusCode, `${method} ${url}`).toBeLessThan(500);
      expect(res.body, `${method} ${url}`).not.toContain('@');
    }
    // The list must name every route the server answers, so a new route cannot skip this.
    const covered = routes.map(([method, url]) =>
      operationOf(method, url, ids.storeId, { [ids.productId]: 'id', [ids.orderId]: 'orderId' }),
    );
    expect(v1Operations(app).filter((op) => op !== 'GET /v1/health' && op !== 'GET /v1/me').sort()).toEqual([...covered].sort());
  }

  it("R7 no endpoint shows another user's email to a contractor", async () => {
    const ids = await scene();
    await expectNoEmails(ids.contractor, ids);
  });

  it("R7 no endpoint shows another user's email to a supplier", async () => {
    const ids = await scene();
    await expectNoEmails(ids.supplierId, ids);
  });

  it("R7 no endpoint shows another user's email to a driver", async () => {
    const ids = await scene();
    await expectNoEmails(ids.driver, ids);
  });

  it('R7 drivers never see who ordered, and contractors see only their own orders', async () => {
    const ids = await scene();
    const board = await call('GET', '/v1/jobs', ids.driver);
    expect(board.body).not.toContain(ids.contractor);
    expect(board.json<{ open: JobView[]; mine: JobView[] }>().mine.map((job) => job.id)).toContain(ids.orderId);

    const stranger = await createUser(db);
    expect((await call('GET', '/v1/me/orders', stranger)).json<{ orders: OrderView[] }>().orders).toEqual([]);
    expect((await call('DELETE', `/v1/orders/${ids.orderId}`, stranger)).statusCode).toBe(403);
  });
});

describe('identity (R8)', () => {
  // Every /v1 route except /v1/health, each with input that is also invalid
  // where it takes any: if the identity check ran after validation, these
  // would answer 400 instead of 401.
  const EVERY_ROUTE = [
    { method: 'GET', url: '/v1/me' },
    { method: 'GET', url: '/v1/users' },
    { method: 'GET', url: '/v1/stores?limit=0' },
    { method: 'GET', url: '/v1/stores/not-a-uuid' },
    { method: 'GET', url: '/v1/stores/not-a-uuid/products' },
    { method: 'POST', url: '/v1/stores/not-a-uuid/products', payload: { name: 'x' } },
    { method: 'POST', url: '/v1/products/not-a-uuid/restock', payload: {} },
    { method: 'GET', url: '/v1/stores/not-a-uuid/orders' },
    { method: 'PUT', url: '/v1/orders/no-order', payload: {} },
    { method: 'DELETE', url: '/v1/orders/no-order' },
    { method: 'GET', url: '/v1/me/orders?limit=0' },
    { method: 'PUT', url: '/v1/orders/no-order/confirmed' },
    { method: 'PUT', url: '/v1/orders/no-order/declined' },
    { method: 'GET', url: '/v1/jobs' },
    { method: 'PUT', url: '/v1/jobs/no-order/driver' },
    { method: 'PUT', url: '/v1/jobs/no-order/picked-up' },
    { method: 'PUT', url: '/v1/jobs/no-order/delivered' },
  ] as const;

  async function expectUnauthenticated(headers: Record<string, string>): Promise<void> {
    for (const route of EVERY_ROUTE) {
      const res = await app.inject({ ...route, headers });
      const label = `${route.method} ${route.url} ${JSON.stringify(headers)}`;
      expect(res.statusCode, label).toBe(401);
      expect(res.headers['content-type'], label).toMatch(/^application\/problem\+json/);
      expect(res.json<Problem>().code, label).toBe('UNAUTHENTICATED');
    }
  }

  it('R8 request without identity gets 401', async () => {
    await expectUnauthenticated({});
    await expectUnauthenticated({ 'x-dev-user-id': 'not-a-uuid' });

    const covered = EVERY_ROUTE.map((route) => operationOf(route.method, route.url, 'not-a-uuid', { 'no-order': 'orderId' }));
    expect(v1Operations(app).filter((operation) => operation !== 'GET /v1/health').sort()).toEqual([...covered].sort());
  });

  it('R8 unknown user gets 401', async () => {
    await expectUnauthenticated(as(randomUUID()));
  });
});

describe('input limits (R10)', () => {
  it('R10 rejects invalid product input', async () => {
    const supplier = await createUser(db, ['supplier']);
    const storeId = await createStore(db, supplier);
    const cases: [string, Record<string, unknown>, string][] = [
      ['name too short', { ...validProduct, name: 'a' }, 'name'],
      ['name of spaces only', { ...validProduct, name: '     ' }, 'name'],
      ['name too long', { ...validProduct, name: 'x'.repeat(81) }, 'name'],
      ['name with a NUL character', { ...validProduct, name: 'Nails\u0000' }, 'name'],
      ['unit missing', { name: 'Nails', priceCents: 1, stock: 1 }, 'unit'],
      ['negative price', { ...validProduct, priceCents: -1 }, 'priceCents'],
      ['price not whole', { ...validProduct, priceCents: 1.5 }, 'priceCents'],
      ['negative stock', { ...validProduct, stock: -1 }, 'stock'],
      ['unknown field', { ...validProduct, color: 'red' }, 'body'],
    ];
    for (const [name, payload, field] of cases) {
      const res = await call('POST', `/v1/stores/${storeId}/products`, supplier, payload);
      expect(res.statusCode, name).toBe(400);
      expect(res.json<Problem>().errors?.map((error) => error.field), name).toContain(field);
    }
    expect(await db.selectFrom('products').select('id').where('store_id', '=', storeId).execute()).toEqual([]);

    const accepted = await call('POST', `/v1/stores/${storeId}/products`, supplier, { ...validProduct, name: '  ab  ', stock: 0 });
    expect(accepted.json<ProductView>()).toMatchObject({ name: 'ab', stock: 0 });
  });

  it('R10 rejects invalid order input', async () => {
    const { storeId, productId } = await createShelf(db);
    const contractor = await createUser(db);
    const valid = orderOf(storeId, productId);
    const cases: [string, Record<string, unknown>, string][] = [
      ['no lines', { ...valid, lines: [] }, 'lines'],
      ['quantity zero', { ...valid, lines: [{ productId, quantity: 0 }] }, 'lines.0.quantity'],
      ['quantity above 99', { ...valid, lines: [{ productId, quantity: 100 }] }, 'lines.0.quantity'],
      ['a product twice', { ...valid, lines: [{ productId, quantity: 1 }, { productId, quantity: 1 }] }, 'lines'],
      ['jobsite address too short', { ...valid, jobsite: { ...JOBSITE, address: 'x' } }, 'jobsite.address'],
      ['latitude out of range', { ...valid, jobsite: { ...JOBSITE, lat: 91 } }, 'jobsite.lat'],
      ['longitude out of range', { ...valid, jobsite: { ...JOBSITE, lng: -181 } }, 'jobsite.lng'],
      ['store not a uuid', { ...valid, storeId: 'yard' }, 'storeId'],
      ['unknown field', { ...valid, tip: 5 }, 'body'],
    ];
    for (const [name, payload, field] of cases) {
      const res = await call('PUT', `/v1/orders/${randomUUID()}`, contractor, payload);
      expect(res.statusCode, name).toBe(400);
      expect(res.json<Problem>().errors?.map((error) => error.field), name).toContain(field);
    }
    expect(await stockCounts(db, productId)).toEqual({ stock: 10, held: 0, received: 10 });
  });
});

describe('status codes', () => {
  it('answers a malformed id with VALIDATION_FAILED and an unknown one with NOT_FOUND', async () => {
    const contractor = await createUser(db);
    const supplier = await createUser(db, ['supplier']);
    const driver = await createUser(db, ['driver']);

    const malformed = await call('GET', '/v1/stores/not-a-uuid', contractor);
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json<Problem>().code).toBe('VALIDATION_FAILED');

    const storeId = await createStore(db, supplier);
    const productId = await createProduct(db, storeId);
    for (const [method, url, who, payload] of [
      ['GET', `/v1/stores/${randomUUID()}`, contractor, undefined],
      ['GET', `/v1/stores/${randomUUID()}/products`, contractor, undefined],
      ['POST', `/v1/stores/${randomUUID()}/products`, supplier, validProduct],
      ['POST', `/v1/products/${randomUUID()}/restock`, supplier, { quantity: 1 }],
      ['GET', `/v1/stores/${randomUUID()}/orders`, supplier, undefined],
      ['PUT', `/v1/orders/${randomUUID()}`, contractor, orderOf(randomUUID(), productId)],
      ['DELETE', `/v1/orders/${randomUUID()}`, contractor, undefined],
      ['PUT', `/v1/orders/${randomUUID()}/confirmed`, supplier, undefined],
      ['PUT', `/v1/jobs/${randomUUID()}/driver`, driver, undefined],
      ['PUT', `/v1/jobs/${randomUUID()}/picked-up`, driver, undefined],
      ['PUT', `/v1/jobs/${randomUUID()}/delivered`, driver, undefined],
    ] as const) {
      const res = await call(method, url, who, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json<Problem>().code).toBe('NOT_FOUND');
    }
  });
});
