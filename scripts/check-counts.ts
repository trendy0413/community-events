// O3: the stock alert. Lists every product whose stock does not add up
// (received = on the shelf + held by orders), and exits 1 if there is any,
// which fails the scheduled monitor workflow, and that failure is the alert.
// Read-only.
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { findStockDrift } from '../src/db/count-drift.js';

const db = createDb(loadConfig().databaseUrl);
try {
  const drift = await findStockDrift(db);
  // Names are user input and may hold line breaks; quoted as JSON they stay
  // on one line, so they cannot forge lines or CI log commands.
  for (const product of drift) {
    console.log(
      `FAIL product ${product.id} ${JSON.stringify(product.name)}: received ${product.received}, on the shelf ${product.stock}, held by orders ${product.held}`,
    );
  }
  if (drift.length > 0) {
    console.error(`\n${drift.length} product(s) have stock that does not add up.`);
    process.exitCode = 1;
  } else {
    console.log('ok   every product: received = on the shelf + held by orders');
  }
} finally {
  await db.destroy();
}
