import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { seed } from '../src/db/seed.js';

const db = createDb(loadConfig().databaseUrl);
try {
  const { people, stores, products } = await seed(db);
  console.log(`Seeded ${people} people, ${stores} stores and ${products} products.`);
} finally {
  await db.destroy();
}
