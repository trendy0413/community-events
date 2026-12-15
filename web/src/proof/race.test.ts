import { describe, expect, it } from 'vitest';
import { createApi } from '../api/client';
import type { DemoPerson } from '../demo/people';
import { type Attempt, outcomeOf, PRESETS, type RaceDeps, runRace, tally, timing, verdict } from './race';

const supplier: DemoPerson = { id: 'supplier-id', name: 'Proof supplier', email: 'p@example.com', roles: ['supplier'] };
const crowd: DemoPerson[] = Array.from({ length: 50 }, (_, i) => ({
  id: `crew-${i + 1}`,
  name: `Crew ${i + 1}`,
  email: `c${i + 1}@example.com`,
  roles: ['contractor'],
}));

/**
 * A stand-in server: it creates products with new ids and sells boxes in the
 * order requests arrive. It only records what the page sends; the real stock
 * rule is tested against PostgreSQL in the API's tests.
 */
function fakeServer() {
  const created: { id: string; store: string; supplier: string | null }[] = [];
  const orders: { productId: string; person: string | null; orderId: string }[] = [];
  const stock = new Map<string, number>();

  const fetch = async (input: Request): Promise<Response> => {
    const url = new URL(input.url);
    const person = input.headers.get('X-Dev-User-Id');
    const newProduct = /^\/v1\/stores\/([^/]+)\/products$/.exec(url.pathname);
    if (input.method === 'POST' && newProduct?.[1]) {
      const body = (await input.json()) as { name: string; stock: number };
      const id = `product-${created.length + 1}`;
      created.push({ id, store: newProduct[1], supplier: person });
      stock.set(id, body.stock);
      return Response.json({ id, name: body.name, stock: body.stock }, { status: 201 });
    }
    const placed = /^\/v1\/orders\/([^/]+)$/.exec(url.pathname);
    if (input.method === 'PUT' && placed?.[1]) {
      const body = (await input.json()) as { lines: { productId: string }[] };
      const productId = body.lines[0]?.productId ?? '';
      orders.push({ productId, person, orderId: placed[1] });
      const left = stock.get(productId) ?? 0;
      if (left < 1) {
        return Response.json(
          { type: 'about:blank', title: 'Conflict', status: 409, code: 'OUT_OF_STOCK', detail: 'Out.' },
          { status: 409, headers: { 'content-type': 'application/problem+json' } },
        );
      }
      stock.set(productId, left - 1);
      return Response.json({ id: placed[1] }, { status: 201 });
    }
    return new Response(null, { status: 404 });
  };
  return { fetch, created, orders };
}

function deps(server: ReturnType<typeof fakeServer>): RaceDeps {
  let tick = 0;
  let ids = 0;
  return {
    api: createApi({ baseUrl: 'http://api.test', fetch: server.fetch as typeof fetch }),
    supplier,
    storeId: 'proof-store',
    crowd,
    now: () => tick++,
    today: () => new Date('2026-12-15T12:00:00Z'),
    newId: () => `order-${++ids}`,
  };
}

const [fiftyForTen] = PRESETS;
if (!fiftyForTen) throw new Error('PRESETS changed: update this test');

describe('proof race', () => {
  it('W3 each proof run creates its own product', async () => {
    const server = fakeServer();

    const first = await runRace(deps(server), fiftyForTen);
    const second = await runRace(deps(server), fiftyForTen);

    expect(server.created).toEqual([
      { id: 'product-1', store: 'proof-store', supplier: 'supplier-id' },
      { id: 'product-2', store: 'proof-store', supplier: 'supplier-id' },
    ]);
    expect(first.productId).not.toBe(second.productId);
    for (const run of [first, second]) {
      const sent = server.orders.filter((o) => o.productId === run.productId);
      // Each crew orders once, as themselves, under a new order id, for this run's product only.
      expect(sent).toHaveLength(50);
      expect(new Set(sent.map((o) => o.person)).size).toBe(50);
      expect(new Set(sent.map((o) => o.orderId)).size).toBe(50);
      expect(tally(run.attempts)).toEqual({ box: 10, out: 40, error: 0 });
    }
  });

  it("W4 badge shows only when the orders taken, the shelf and the store's orders all match the stock", () => {
    expect(verdict(10, 10, { stock: 0, orders: 10 }).noOverselling).toBe(true);

    for (const [given, stock, orders] of [
      [11, 0, 10],
      [10, 1, 10],
      [10, 0, 11],
      [9, 0, 9],
      [10, -1, 10],
    ] as const) {
      const result = verdict(10, given, { stock, orders });
      expect(result.noOverselling, `${given}/${stock}/${orders}`).toBe(false);
      expect(result.numbers.filter((n) => !n.matches).length).toBeGreaterThan(0);
    }
  });

  it('counts only 201 as a box and only 409 OUT_OF_STOCK as sold out', () => {
    expect(outcomeOf(201, null)).toBe('box');
    expect(outcomeOf(409, 'OUT_OF_STOCK')).toBe('out');
    expect(outcomeOf(409, 'ORDER_ID_IN_USE')).toBe('error');
    expect(outcomeOf(200, null)).toBe('error');
    expect(outcomeOf(429, null)).toBe('error');
    expect(outcomeOf(0, null)).toBe('error');
  });

  it('measures how many requests were waiting at the same moment', () => {
    const at = (sentAt: number, doneAt: number) => ({ sentAt, doneAt }) as Attempt;

    expect(timing([at(0, 10), at(1, 11), at(2, 12)])).toEqual({ spreadMs: 2, totalMs: 12, peakInFlight: 3 });
    // One after another: never more than one open.
    expect(timing([at(0, 5), at(5, 9), at(9, 12)]).peakInFlight).toBe(1);
    expect(timing([])).toEqual({ spreadMs: 0, totalMs: 0, peakInFlight: 0 });
  });
});
