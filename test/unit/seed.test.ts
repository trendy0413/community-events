import { describe, expect, it } from 'vitest';
import { loadSeedData, seedPeople, seedStores } from '../../src/db/seed.js';

describe('seed data', () => {
  it('W5 seed data holds only @example.com people', () => {
    const people = seedPeople(loadSeedData());

    expect(people.length).toBeGreaterThan(0);
    for (const person of people) expect(person.email).toMatch(/@example\.com$/);
  });

  it('gives every person their own id and email', () => {
    const people = seedPeople(loadSeedData());

    expect(new Set(people.map((p) => p.id)).size).toBe(people.length);
    expect(new Set(people.map((p) => p.email.toLowerCase())).size).toBe(people.length);
  });

  it('gives every store a supplier, and every order a contractor and, when taken, a driver', () => {
    const data = loadSeedData();
    const rolesOf = new Map(seedPeople(data).map((person) => [person.id, person.roles]));

    for (const store of seedStores(data)) expect(rolesOf.get(store.supplierId)).toContain('supplier');
    for (const order of data.orders) {
      expect(rolesOf.get(order.contractorId)).toContain('contractor');
      if (order.driverId) expect(rolesOf.get(order.driverId)).toContain('driver');
    }
  });

  it('gives every seeded order enough stock', () => {
    const data = loadSeedData();
    const stock = new Map(data.stores.flatMap((store) => store.products.map((product) => [product.id, product.stock])));
    for (const order of data.orders) {
      for (const line of order.lines) {
        const left = (stock.get(line.productId) ?? 0) - line.quantity;
        expect(left, `${order.id} ${line.productId}`).toBeGreaterThanOrEqual(0);
        stock.set(line.productId, left);
      }
    }
  });

  it('gives proof runs two suppliers, a crowd of 50 contractors and drivers', () => {
    const { proof } = loadSeedData();

    expect(proof.supplier.roles).toEqual(['supplier']);
    expect(proof.otherSupplier.roles).toEqual(['supplier']);
    expect(proof.store.supplierId).toBe(proof.supplier.id);
    expect(proof.otherStore.supplierId).toBe(proof.otherSupplier.id);
    expect(proof.crowd).toHaveLength(50);
    for (const person of proof.crowd) expect(person.roles).toEqual(['contractor']);
    expect(proof.drivers.length).toBeGreaterThanOrEqual(2);
  });
});
