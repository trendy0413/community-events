import { type Api, as, isProblem, unwrap } from '../api/client';
import type { DemoPerson } from '../demo/people';

// The proof page's race: one new product with a few boxes on the shelf,
// then one order per crew, all sent at the same moment. Everything here
// records what the server answered; nothing decides who gets a box (W1).

export interface Preset {
  id: string;
  label: string;
  stock: number;
  crews: number;
}

export const PRESETS: Preset[] = [
  { id: '50-for-10', label: '50 crews, 10 boxes', stock: 10, crews: 50 },
  { id: '20-for-1', label: '20 crews, 1 box', stock: 1, crews: 20 },
];

export type Outcome = 'box' | 'out' | 'error';

export interface Attempt {
  person: DemoPerson;
  /** The order id this crew sent. */
  orderId: string;
  /** HTTP status; 0 when no answer came back. */
  status: number;
  code: string | null;
  outcome: Outcome;
  /** Milliseconds on the page's clock. */
  sentAt: number;
  doneAt: number;
  body: unknown;
}

export interface Race {
  storeId: string;
  productId: string;
  name: string;
  stock: number;
  attempts: Attempt[];
}

export interface RaceDeps {
  api: Api;
  /** Runs the proof store, so proof products never mix with real catalogs. */
  supplier: DemoPerson;
  storeId: string;
  crowd: DemoPerson[];
  /** A monotonic clock in milliseconds, for timings. */
  now: () => number;
  /** Wall-clock time, for the product's name. */
  today: () => Date;
  /** A new order id per order (R2). */
  newId: () => string;
}

/** Where the proof orders go: the proof page's own fake jobsite. */
export const PROOF_JOBSITE = { address: 'Proof page, gate A', lat: 33.4, lng: -112.2 };

/** W3: every run gets its own product, so runs by different visitors never mix. */
export async function createProofProduct(deps: RaceDeps, stock: number, name: string) {
  return unwrap(
    deps.api.POST('/v1/stores/{id}/products', {
      params: { path: { id: deps.storeId } },
      body: { name, unit: 'box', priceCents: 2297, stock },
      ...as(deps.supplier.id),
    }),
  );
}

export async function runRace(deps: RaceDeps, preset: Preset): Promise<Race> {
  const name = `Proof screws ${deps.today().toISOString().slice(11, 19)} UTC`;
  const product = await createProofProduct(deps, preset.stock, name);
  // All calls start in this one loop, before any answer can arrive.
  const attempts = await Promise.all(
    deps.crowd.slice(0, preset.crews).map((person) => order(deps, product.id, person)),
  );
  return { storeId: deps.storeId, productId: product.id, name: product.name, stock: product.stock, attempts };
}

/** One order for one box, sent as the given crew. */
export async function order(deps: RaceDeps, productId: string, person: DemoPerson): Promise<Attempt> {
  const sentAt = deps.now();
  const orderId = deps.newId();
  try {
    const { response, data, error } = await deps.api.PUT('/v1/orders/{orderId}', {
      params: { path: { orderId } },
      body: { storeId: deps.storeId, lines: [{ productId, quantity: 1 }], jobsite: PROOF_JOBSITE },
      ...as(person.id),
    });
    const code = isProblem(error) ? error.code : null;
    return {
      person,
      orderId,
      status: response.status,
      code,
      outcome: outcomeOf(response.status, code),
      sentAt,
      doneAt: deps.now(),
      body: response.ok ? data : error,
    };
  } catch {
    return { person, orderId, status: 0, code: null, outcome: 'error', sentAt, doneAt: deps.now(), body: null };
  }
}

export function outcomeOf(status: number, code: string | null): Outcome {
  if (status === 201) return 'box';
  if (status === 409 && code === 'OUT_OF_STOCK') return 'out';
  // Anything else, a 200 "same order again" included, is not what a race of
  // different crews should get, so it shows as an error.
  return 'error';
}

export function tally(attempts: Attempt[]): Record<Outcome, number> {
  const counts: Record<Outcome, number> = { box: 0, out: 0, error: 0 };
  for (const attempt of attempts) counts[attempt.outcome] += 1;
  return counts;
}

export interface Timing {
  /** From the first request sent to the last one sent. */
  spreadMs: number;
  /** From the first request sent to the last answer. */
  totalMs: number;
  /** The most requests that were waiting for an answer at the same moment. */
  peakInFlight: number;
}

export function timing(attempts: Attempt[]): Timing {
  if (attempts.length === 0) return { spreadMs: 0, totalMs: 0, peakInFlight: 0 };
  const firstSent = Math.min(...attempts.map((a) => a.sentAt));
  const lastSent = Math.max(...attempts.map((a) => a.sentAt));
  const lastDone = Math.max(...attempts.map((a) => a.doneAt));

  // Sweep over start (+1) and end (-1) points; at equal times, ends first.
  const points = attempts.flatMap((a) => [
    { at: a.sentAt, step: 1 },
    { at: a.doneAt, step: -1 },
  ]);
  points.sort((x, y) => x.at - y.at || x.step - y.step);
  let inFlight = 0;
  let peakInFlight = 0;
  for (const point of points) {
    inFlight += point.step;
    peakInFlight = Math.max(peakInFlight, inFlight);
  }
  return { spreadMs: lastSent - firstSent, totalMs: lastDone - firstSent, peakInFlight };
}

export interface ReadBack {
  /** What the product read back says is left on the shelf. */
  stock: number;
  /** The store's orders that hold this product. */
  orders: number;
}

/** Reads the product and the store's orders back, as the supplier who runs the store. */
export async function readBack(deps: RaceDeps, race: Pick<Race, 'productId' | 'name'>): Promise<ReadBack> {
  const [catalog, orders] = await Promise.all([
    unwrap(
      deps.api.GET('/v1/stores/{id}/products', {
        params: { path: { id: deps.storeId }, query: { q: race.name, limit: 50 } },
        ...as(deps.supplier.id),
      }),
    ),
    unwrap(
      deps.api.GET('/v1/stores/{id}/orders', {
        params: { path: { id: deps.storeId }, query: { limit: 50 } },
        ...as(deps.supplier.id),
      }),
    ),
  ]);
  const product = catalog.products.find((p) => p.id === race.productId);
  return {
    stock: product?.stock ?? -1,
    orders: orders.orders.filter((o) => o.lines.some((line) => line.productId === race.productId)).length,
  };
}

export interface CheckedNumber {
  label: string;
  value: number;
  /** What this number must be. */
  expected: number;
  matches: boolean;
}

export interface Verdict {
  noOverselling: boolean;
  numbers: CheckedNumber[];
}

/**
 * W4: "No overselling" only when the boxes the responses gave out and the
 * store's orders both equal the stock, and the shelf reads back empty. It
 * compares numbers the server returned; it is not a stock rule (W1).
 */
export function verdict(stock: number, boxesGiven: number, back: ReadBack): Verdict {
  const numbers = [
    { label: 'Got a box (201 answers)', value: boxesGiven, expected: stock },
    { label: "The store's orders for it", value: back.orders, expected: stock },
    { label: 'Left on the shelf', value: back.stock, expected: 0 },
  ].map((n) => ({ ...n, matches: n.value === n.expected }));
  return { noOverselling: numbers.every((n) => n.matches), numbers };
}
