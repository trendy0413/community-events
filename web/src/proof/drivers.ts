import { type Api, as, isProblem, unwrap } from '../api/client';
import type { DemoPerson } from '../demo/people';
import { PROOF_JOBSITE } from './race';

// The driver race (SPEC R4): one confirmed order, and every driver tries to
// take the job at the same moment. The page records the answers and reads the order
// back; the server decides who gets it (W1).

export interface DriverRaceDeps {
  api: Api;
  supplier: DemoPerson;
  /** The proof store, which the supplier runs. */
  storeId: string;
  contractor: DemoPerson;
  drivers: DemoPerson[];
  today: () => Date;
  /** A new order id; the order is new for every run (W3). */
  newId: () => string;
}

export type ClaimOutcome = 'got' | 'taken' | 'error';

export interface Claim {
  driver: DemoPerson;
  status: number;
  code: string | null;
  outcome: ClaimOutcome;
}

export interface DriverRace {
  productId: string;
  orderId: string;
  claims: Claim[];
  /** The order as the server shows it afterwards: its status and its driver. */
  readBack: { status: string; driver: { id: string; name: string } | null } | null;
}

/** W3: each run adds its own product and places its own order, so runs never mix. */
export async function runDriverRace(deps: DriverRaceDeps): Promise<DriverRace> {
  const product = await unwrap(
    deps.api.POST('/v1/stores/{id}/products', {
      params: { path: { id: deps.storeId } },
      body: {
        name: `Proof pallet ${deps.today().toISOString().slice(11, 19)} UTC`,
        unit: 'pallet',
        priceCents: 0,
        stock: 1,
      },
      ...as(deps.supplier.id),
    }),
  );
  const orderId = deps.newId();
  await unwrap(
    deps.api.PUT('/v1/orders/{orderId}', {
      params: { path: { orderId } },
      body: { storeId: deps.storeId, lines: [{ productId: product.id, quantity: 1 }], jobsite: PROOF_JOBSITE },
      ...as(deps.contractor.id),
    }),
  );
  // Only a confirmed order is a job (R4).
  await unwrap(
    deps.api.PUT('/v1/orders/{orderId}/confirmed', { params: { path: { orderId } }, ...as(deps.supplier.id) }),
  );

  // All claims start in this one loop, before any answer can arrive.
  const claims = await Promise.all(deps.drivers.map((driver) => claimAs(deps, orderId, driver)));

  const orders = await unwrap(
    deps.api.GET('/v1/stores/{id}/orders', {
      params: { path: { id: deps.storeId }, query: { limit: 50 } },
      ...as(deps.supplier.id),
    }),
  );
  const order = orders.orders.find((row) => row.id === orderId);
  return {
    productId: product.id,
    orderId,
    claims,
    readBack: order ? { status: order.status, driver: order.driver } : null,
  };
}

async function claimAs(deps: DriverRaceDeps, orderId: string, driver: DemoPerson): Promise<Claim> {
  try {
    const { response, error } = await deps.api.PUT('/v1/jobs/{orderId}/driver', {
      params: { path: { orderId } },
      ...as(driver.id),
    });
    const code = isProblem(error) ? error.code : null;
    return { driver, status: response.status, code, outcome: claimOutcome(response.status, code) };
  } catch {
    return { driver, status: 0, code: null, outcome: 'error' };
  }
}

export function claimOutcome(status: number, code: string | null): ClaimOutcome {
  if (status === 200) return 'got';
  if (status === 409 && code === 'JOB_TAKEN') return 'taken';
  return 'error';
}

/**
 * W6: "Exactly one driver" only when one claim got 200, every other was told
 * the job is taken, and the order read back is claimed by that same driver.
 * It compares answers the server gave; it is not the rule itself (W1).
 */
export function exactlyOneDriver(race: Pick<DriverRace, 'claims' | 'readBack'>): boolean {
  const winners = race.claims.filter((claim) => claim.outcome === 'got');
  const taken = race.claims.filter((claim) => claim.outcome === 'taken');
  return (
    winners.length === 1 &&
    taken.length === race.claims.length - 1 &&
    race.readBack?.status === 'claimed' &&
    winners[0]?.driver.id === race.readBack.driver?.id
  );
}
