import { as, unwrap } from '../api/client';
import type { DemoPerson } from '../demo/people';
import { type Attempt, order, type Race, type RaceDeps } from './race';

// Panel 2: on the product of the last race, one crew cancels its order
// twice, then every crew that was told "out of stock" tries again at once.
// Each step records the server's answers and the shelf read back afterwards.

export interface CancelStep {
  label: string;
  /** The answers to this step's calls, as "204" or "201 × 1, 409 × 39". */
  answers: string;
  /** The product's stock read back after the step. */
  stockAfter: number;
}

export async function cancelAs(deps: RaceDeps, orderId: string, person: DemoPerson): Promise<number> {
  try {
    const { response } = await deps.api.DELETE('/v1/orders/{orderId}', {
      params: { path: { orderId } },
      ...as(person.id),
    });
    return response.status;
  } catch {
    return 0;
  }
}

export async function stockOf(deps: RaceDeps, race: Pick<Race, 'productId' | 'name'>): Promise<number> {
  const catalog = await unwrap(
    deps.api.GET('/v1/stores/{id}/products', {
      params: { path: { id: deps.storeId }, query: { q: race.name, limit: 50 } },
      ...as(deps.supplier.id),
    }),
  );
  return catalog.products.find((p) => p.id === race.productId)?.stock ?? -1;
}

/** "201 × 1, 409 × 39": how many calls got each status, in status order. */
export function summarize(statuses: number[]): string {
  const counts = new Map<number, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([status, count]) => `${status || 'no answer'} × ${count}`)
    .join(', ');
}

export async function cancelOnce(deps: RaceDeps, race: Race, holder: Attempt): Promise<CancelStep> {
  const status = await cancelAs(deps, holder.orderId, holder.person);
  return {
    label: `${holder.person.name} cancels`,
    answers: summarize([status]),
    stockAfter: await stockOf(deps, race),
  };
}

export async function retryOut(deps: RaceDeps, race: Race, told: DemoPerson[]): Promise<CancelStep> {
  const attempts: Attempt[] = await Promise.all(told.map((person) => order(deps, race.productId, person)));
  return {
    label: `The ${told.length} who were told "out of stock" try again at once`,
    answers: summarize(attempts.map((a) => a.status)),
    stockAfter: await stockOf(deps, race),
  };
}
