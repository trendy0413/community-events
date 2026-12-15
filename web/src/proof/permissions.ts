import { as } from '../api/client';
import type { DemoPerson } from '../demo/people';
import { createProofProduct, PROOF_JOBSITE, type RaceDeps } from './race';

// Panel 3: five actions, tried live by four people. The expected answers are
// written here from SPEC section 4, not read from the server, so the check
// is not circular. The page only compares; the server decides (W1).

export type Column = 'owner' | 'otherSupplier' | 'contractor' | 'admin';
export type Expected = 'allowed' | 'denied';

export const COLUMNS: { id: Column; label: string }[] = [
  { id: 'owner', label: 'Supplier who runs the store' },
  { id: 'otherSupplier', label: 'Another supplier' },
  { id: 'contractor', label: 'Contractor' },
  { id: 'admin', label: 'Admin' },
];

export interface Check {
  id: string;
  label: string;
  rule: string;
  expected: Record<Column, Expected>;
  /** Sends the call as the person; returns the HTTP status (0 when no answer came). */
  run: (deps: RaceDeps, productId: string, person: DemoPerson, newId: () => string) => Promise<number>;
}

async function statusOf(call: Promise<{ response: Response }>): Promise<number> {
  try {
    return (await call).response.status;
  } catch {
    return 0;
  }
}

export const CHECKS: Check[] = [
  {
    id: 'add-product',
    label: "Add a product to this store's catalog",
    rule: 'R6',
    expected: { owner: 'allowed', otherSupplier: 'denied', contractor: 'denied', admin: 'denied' },
    run: (deps, _productId, person) =>
      statusOf(
        deps.api.POST('/v1/stores/{id}/products', {
          params: { path: { id: deps.storeId } },
          body: { name: 'Permission check (proof page)', unit: 'box', priceCents: 0, stock: 0 },
          ...as(person.id),
        }),
      ),
  },
  {
    id: 'restock',
    label: 'Restock this product',
    rule: 'R6',
    expected: { owner: 'allowed', otherSupplier: 'denied', contractor: 'denied', admin: 'denied' },
    run: (deps, productId, person) =>
      statusOf(
        deps.api.POST('/v1/products/{id}/restock', {
          params: { path: { id: productId } },
          body: { quantity: 1 },
          ...as(person.id),
        }),
      ),
  },
  {
    id: 'store-orders',
    label: "See this store's orders",
    rule: 'R6',
    expected: { owner: 'allowed', otherSupplier: 'denied', contractor: 'denied', admin: 'allowed' },
    run: (deps, _productId, person) =>
      statusOf(deps.api.GET('/v1/stores/{id}/orders', { params: { path: { id: deps.storeId } }, ...as(person.id) })),
  },
  {
    id: 'order',
    label: 'Order this product to a jobsite',
    rule: 'R6',
    expected: { owner: 'denied', otherSupplier: 'denied', contractor: 'allowed', admin: 'denied' },
    run: (deps, productId, person, newId) =>
      statusOf(
        deps.api.PUT('/v1/orders/{orderId}', {
          params: { path: { orderId: newId() } },
          body: { storeId: deps.storeId, lines: [{ productId, quantity: 1 }], jobsite: PROOF_JOBSITE },
          ...as(person.id),
        }),
      ),
  },
  {
    id: 'users',
    label: 'See all users and their emails',
    rule: 'section 4',
    expected: { owner: 'denied', otherSupplier: 'denied', contractor: 'denied', admin: 'allowed' },
    run: (deps, _productId, person) => statusOf(deps.api.GET('/v1/users', as(person.id))),
  },
];

/**
 * 2xx means allowed and 403 means denied. Anything else (401, 404, 409, 500,
 * no answer) is neither, so it never counts as matching the SPEC.
 */
export function judge(status: number): Expected | 'unexpected' {
  if (status >= 200 && status < 300) return 'allowed';
  return status === 403 ? 'denied' : 'unexpected';
}

export interface Cell {
  status: number;
  actual: Expected | 'unexpected';
  matches: boolean;
}

export async function runChecks(
  deps: RaceDeps,
  people: Record<Column, DemoPerson>,
): Promise<{ productId: string; cells: Record<string, Record<Column, Cell>> }> {
  // The checks run on a product of their own (W3), in the store the "owner" column runs.
  const product = await createProofProduct({ ...deps, supplier: people.owner }, 5, 'Permission checks (proof page)');
  const rows = await Promise.all(
    CHECKS.map(async (check) => {
      const row = await Promise.all(
        COLUMNS.map(async ({ id }) => {
          const status = await check.run(deps, product.id, people[id], deps.newId);
          const actual = judge(status);
          return [id, { status, actual, matches: actual === check.expected[id] }] as const;
        }),
      );
      return [check.id, Object.fromEntries(row) as Record<Column, Cell>] as const;
    }),
  );
  return { productId: product.id, cells: Object.fromEntries(rows) };
}
