import { describe, expect, it } from 'vitest';
import { DEMO_DATA } from '../../src/db/demo-data.js';
import { loadSeedData, nameFromHandle, seedPeople, seedStores } from '../../src/db/seed.js';
import * as web from '../../web/src/demo/data.js';

describe('seed data', () => {
  it('keeps names, handles, email addresses and street addresses out of the demo data, which holds people as ids', () => {
    const raw = JSON.stringify(DEMO_DATA);

    expect(raw).not.toContain('@');
    expect(raw).not.toMatch(/"(email|handle|phone|roles)":/);
    expect(raw).not.toMatch(/\b(St|Rd|Ave|Dr|Blvd|Ln|Way)\b|, [A-Z]{2}"/);
    expect(seedPeople(loadSeedData()).length).toBe(70);
  });

  it('gives the web client the same ids and jobsites as the API demo data', () => {
    const { supplier, otherSupplier, contractor, crowd, drivers, store, otherStore } = DEMO_DATA.proof;

    expect(web.demoAccounts).toEqual(DEMO_DATA.accounts);
    expect(web.proofIds).toEqual({
      supplier,
      otherSupplier,
      contractor,
      crowd,
      drivers,
      store: store.id,
      otherStore: otherStore.id,
    });
    for (const order of DEMO_DATA.orders) expect(web.jobsites).toContainEqual(order.jobsite);
  });

  it('makes each name and email from where the id sits in the demo data, as the demo always showed them', () => {
    expect(nameFromHandle('contractor-a')).toBe('Contractor A');
    expect(nameFromHandle('proof-supplier2')).toBe('Proof supplier 2');
    expect(nameFromHandle('proof-contractor')).toBe('Proof contractor');
    expect(nameFromHandle('crew01')).toBe('Crew 01');
    expect(nameFromHandle('admin')).toBe('Admin');

    const data = loadSeedData();
    expect(data.accounts.map((person) => person.email)).toEqual([
      'contractor-a@example.com',
      'contractor-b@example.com',
      'supplier-a@example.com',
      'supplier-b@example.com',
      'driver-a@example.com',
      'driver-b@example.com',
      'admin@example.com',
    ]);
    expect(data.accounts.find((p) => p.email === 'admin@example.com')?.id).toBe('0d3c2f6e-1a1b-4c00-8a01-000000000005');
    expect(data.proof.otherSupplier.email).toBe('proof-supplier2@example.com');
    expect(data.proof.crowd.at(0)?.id).toBe('0d3c2f6e-1a1b-4c00-8a02-000000000001');
    expect(data.proof.crowd.at(-1)?.email).toBe('crew50@example.com');
    expect(data.proof.drivers.at(-1)?.id).toBe('0d3c2f6e-1a1b-4c00-8a05-000000000010');
    const people = seedPeople(data);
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
