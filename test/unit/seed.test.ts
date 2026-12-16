import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSeedData, nameFromHandle, seedPeople, seedStores } from '../../src/db/seed.js';

describe('seed data', () => {
  it('keeps names and email addresses out of the seed file, which stores a handle per person', () => {
    const raw = readFileSync(path.resolve(import.meta.dirname, '../../seed/personas.json'), 'utf8');

    expect(raw).not.toContain('@');
    expect(raw).not.toMatch(/"email"\s*:/);
    expect(seedPeople(loadSeedData()).length).toBe(70);
  });

  it('makes each name and email from the handle, as the demo always showed them', () => {
    expect(nameFromHandle('contractor-a')).toBe('Contractor A');
    expect(nameFromHandle('proof-supplier2')).toBe('Proof supplier 2');
    expect(nameFromHandle('proof-contractor')).toBe('Proof contractor');
    expect(nameFromHandle('crew01')).toBe('Crew 01');
    expect(nameFromHandle('admin')).toBe('Admin');
    const people = seedPeople(loadSeedData());
    expect(people.find((p) => p.email === 'driver-b@example.com')?.name).toBe('Driver B');
    expect(people.find((p) => p.email === 'crew50@example.com')?.name).toBe('Crew 50');
  });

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
