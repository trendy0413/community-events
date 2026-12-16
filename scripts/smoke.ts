// Checks a running deployment from the outside: health, the read API, the
// docs, and that every store's catalog and orders answer (read as a
// contractor and as the admin). Run it against the live demo (SMOKE_URL) or a local
// server. Exits 1 on any problem.
import { loadSeedData } from '../src/db/seed.js';

const base = (process.env.SMOKE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const seed = loadSeedData();
const people = seed.accounts;
// The proof page's stores start empty; each proof run adds its own product.
const seededStores = new Set(seed.stores.map((store) => store.id));
const idOf = (email: string) => {
  const person = people.find((p) => p.email === email);
  if (!person) throw new Error(`smoke: seed file has no ${email}`);
  return person.id;
};
const ADMIN = idOf('admin@example.com');
const CONTRACTOR = idOf('contractor-a@example.com');

const problems: string[] = [];
const check = (ok: boolean, message: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) problems.push(message);
};

async function get(path: string, as?: string): Promise<{ status: number; body: unknown; type: string }> {
  const response = await fetch(`${base}${path}`, { headers: as ? { 'X-Dev-User-Id': as } : {} });
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, type, body: type.includes('json') ? await response.json() : await response.text() };
}

interface StoreView {
  id: string;
  name: string;
}

// A database that scales to zero can take a few seconds to wake.
let health = await get('/v1/health');
for (let attempt = 1; health.status !== 200 && attempt < 5; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  health = await get('/v1/health');
}
check(health.status === 200, `health answers 200 (got ${health.status})`);

// The middle of the seeded Phoenix area.
const stores = await get('/v1/stores?lat=33.45&lng=-112.07&limit=50', CONTRACTOR);
const nearby = (stores.body as { stores?: StoreView[] }).stores ?? [];
check(stores.status === 200 && nearby.length > 0, `a contractor sees stores near a jobsite (${nearby.length})`);

const docs = await get('/docs');
check(docs.status === 200 && docs.type.includes('html'), 'Swagger UI answers at /docs');
const contract = await get('/openapi.json');
check(contract.status === 200 && (contract.body as { openapi?: string }).openapi === '3.1.0', 'the contract answers');

let broken = 0;
for (const store of nearby) {
  const catalog = await get(`/v1/stores/${store.id}/products?limit=50`, CONTRACTOR);
  const orders = await get(`/v1/stores/${store.id}/orders?limit=50`, ADMIN);
  const products = (catalog.body as { products?: unknown[] }).products?.length ?? 0;
  const needsProducts = seededStores.has(store.id);
  if (catalog.status !== 200 || (needsProducts && products === 0) || orders.status !== 200) {
    broken++;
    console.log(`FAIL ${store.name}: catalog ${catalog.status} with ${products} products, orders ${orders.status}`);
  }
}
check(broken === 0, `every store's catalog and orders answer, and seeded stores have products (${nearby.length} stores)`);

if (problems.length > 0) {
  console.error(`\n${problems.length} check(s) failed at ${base}`);
  process.exitCode = 1;
}
