import { describe, expect, it } from 'vitest';
import { type Action, type Actor, can } from '../../src/auth/policy.js';
import type { Role } from '../../src/db/schema.js';

const person = (id: string, roles: Role[]): Actor => ({ id, name: id, email: `${id}@example.com`, roles });

const people = {
  contractor: person('contractor', ['contractor']),
  supplier: person('supplier', ['supplier']),
  otherSupplier: person('other-supplier', ['supplier']),
  driver: person('driver', ['driver']),
  admin: person('admin', ['admin']),
};
type Who = keyof typeof people;

/** The store the owner checks are about: run by `supplier`. */
const store = { ownerId: people.supplier.id };

// SPEC section 4, one row per action. Each column is one role alone.
const TABLE: [Action, Record<Who, boolean>][] = [
  ['me:read', { contractor: true, supplier: true, otherSupplier: true, driver: true, admin: true }],
  ['store:read', { contractor: true, supplier: true, otherSupplier: true, driver: true, admin: true }],
  ['store:manage', { contractor: false, supplier: true, otherSupplier: false, driver: false, admin: false }],
  ['store:list-orders', { contractor: false, supplier: true, otherSupplier: false, driver: false, admin: true }],
  ['order:own', { contractor: true, supplier: false, otherSupplier: false, driver: false, admin: false }],
  ['job:work', { contractor: false, supplier: false, otherSupplier: false, driver: true, admin: false }],
  ['user:list', { contractor: false, supplier: false, otherSupplier: false, driver: false, admin: true }],
];

describe('can()', () => {
  it('matches the permission table in SPEC section 4', () => {
    for (const [action, expected] of TABLE) {
      for (const who of Object.keys(people) as Who[]) {
        expect(can(people[who], action, store), `${who} -> ${action}`).toBe(expected[who]);
      }
    }
  });

  it('gives a person with two roles the rights of both', () => {
    const both = person('both', ['contractor', 'driver']);
    expect(can(both, 'order:own')).toBe(true);
    expect(can(both, 'job:work')).toBe(true);
  });

  it('denies owner-only actions when no store is given', () => {
    expect(can(people.supplier, 'store:manage')).toBe(false);
    expect(can(people.supplier, 'store:list-orders')).toBe(false);
  });

  it('fails closed on an action it has no rule for', () => {
    expect(() => can(people.admin, 'store:delete' as Action)).toThrow(/no rule for action/);
  });
});
