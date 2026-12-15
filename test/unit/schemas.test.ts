import { describe, expect, it } from 'vitest';
import { ListOrdersQuery, PlaceOrderBody } from '../../src/modules/orders/schemas.js';
import { ListProductsQuery, ListStoresQuery } from '../../src/modules/stores/schemas.js';

describe('list queries', () => {
  it('cap every list at 20 rows unless limit says otherwise', () => {
    for (const schema of [ListStoresQuery, ListProductsQuery, ListOrdersQuery]) {
      expect(schema.parse({}).limit).toBe(20);
      expect(schema.parse({ limit: '50' }).limit).toBe(50);
    }
  });

  it('reads the jobsite point from query text', () => {
    expect(ListStoresQuery.parse({ lat: '33.45', lng: '-112.07' })).toMatchObject({ lat: 33.45, lng: -112.07 });
  });
});

describe('place order body', () => {
  it('trims the jobsite address', () => {
    const body = PlaceOrderBody.parse({
      storeId: '5b1c0e2a-7b3d-4e00-9b05-000000000001',
      lines: [{ productId: '5b1c0e2a-7b3d-4e00-9b11-000000000001', quantity: 2 }],
      jobsite: { address: '  3120 N 24th St  ', lat: 33.48, lng: -112.03 },
    });
    expect(body.jobsite.address).toBe('3120 N 24th St');
  });
});
