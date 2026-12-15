import { type AddressInfo, createServer, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { type App, buildApp } from '../../src/http/app.js';
import { createUser, testDb, v1Operations } from './helpers.js';

// Health, the signed-in user and the contract: the routes that are not
// about stores or orders.
const db = testDb();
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

describe('users', () => {
  it('shows the signed-in user, and all users only to admins', async () => {
    const contractor = await createUser(db);
    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: as(contractor) });
    expect(me.json()).toMatchObject({ id: contractor, roles: ['contractor'] });

    expect((await app.inject({ method: 'GET', url: '/v1/users', headers: as(contractor) })).statusCode).toBe(403);
    const users = await app.inject({ method: 'GET', url: '/v1/users', headers: as(await createUser(db, ['admin'])) });
    expect(users.statusCode).toBe(200);
    expect(users.json<{ users: { id: string }[] }>().users.map((u) => u.id)).toContain(contractor);
  });
});

describe('contract', () => {
  it('lists every /v1 route the server answers', async () => {
    const contract = (await app.inject({ method: 'GET', url: '/openapi.json' })).json<{ paths: Record<string, object> }>();
    const documented = Object.entries(contract.paths)
      .filter(([path]) => path.startsWith('/v1'))
      .flatMap(([path, operations]) => Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`));
    expect(documented.sort()).toEqual(v1Operations(app));
  });
});

describe('health', () => {
  it('R8 health answers without an identity', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok', identity: 'dev-stub' });
  });

  it('answers 503 when the database refuses connections', async () => {
    // Nothing listens on port 1, so the connection is refused.
    const deadDb = createDb('postgres://nobody:nothing@127.0.0.1:1/none');
    const deadApp = await buildApp({ db: deadDb, authMode: 'dev-stub', logLevel: 'silent' });
    try {
      const res = await deadApp.inject({ method: 'GET', url: '/v1/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'unavailable', db: 'down', identity: 'dev-stub' });
    } finally {
      await deadApp.close();
      await deadDb.destroy();
    }
  });

  it('answers 503 within its time limit when the database hangs', async () => {
    // Accepts connections and never answers, like a database that hangs.
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const hungDb = createDb(`postgres://nobody:nothing@127.0.0.1:${String(port)}/none`);
    const hungApp = await buildApp({ db: hungDb, authMode: 'dev-stub', logLevel: 'silent' });
    try {
      const startedAt = Date.now();
      const res = await hungApp.inject({ method: 'GET', url: '/v1/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ db: 'down' });
      // The health check's own 5 s limit answered: the connection attempt
      // itself would wait until the server goes away.
      expect(Date.now() - startedAt).toBeLessThan(9000);
    } finally {
      server.close();
      for (const socket of sockets) socket.destroy();
      await hungApp.close();
      await hungDb.destroy();
    }
  });
});
