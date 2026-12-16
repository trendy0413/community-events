import seed from '../../../seed/demo.json';

// The demo's fake people (SPEC section 9, W5), read from the same seed file
// the server is seeded from, so the ids always match. What each person may
// do is decided by the server; the text here only describes it (W2).

export interface DemoPerson {
  id: string;
  name: string;
  email: string;
  roles: string[];
}

interface Persona extends DemoPerson {
  /** One line on what to try as this person. */
  tryThis: string;
  /** Where "Continue as" leads. */
  startAt: string;
}

const GUIDE: Record<string, Pick<Persona, 'tryThis' | 'startAt'>> = {
  'contractor-a@example.com': {
    tryThis: 'Foreman on a garage addition. Finds the nearest yard, orders screws, follows the delivery.',
    startAt: '/order',
  },
  'contractor-b@example.com': {
    tryThis: 'Another contractor, on a kitchen remodel. Race Contractor A for the last box.',
    startAt: '/order',
  },
  'supplier-a@example.com': {
    tryThis: 'Runs Buckeye Lumber & Supply. Confirms or declines orders, restocks.',
    startAt: '/store',
  },
  'supplier-b@example.com': {
    tryThis: "Runs two Desert Supply stores. Try to answer one of Supplier A's orders.",
    startAt: '/store',
  },
  'driver-a@example.com': { tryThis: 'Driver. Takes confirmed jobs, picks them up, delivers them.', startAt: '/jobs' },
  'driver-b@example.com': { tryThis: 'Another driver. Race Driver A for an open job.', startAt: '/jobs' },
  'admin@example.com': {
    tryThis: "Admin. Sees every user and every store's orders. Changes nothing.",
    startAt: '/admin',
  },
};

/**
 * The seed file holds ids only, never a name or an email. The server's seed
 * loader gives each id a handle from where it sits in the file and makes the
 * name and the @example.com email from it. This does the same, so the demo
 * shows exactly the people the server seeded.
 */
function account(id: string, handle: string, role: string): DemoPerson {
  const name = handle
    .split('-')
    .flatMap((part) => part.match(/[a-z]+|[0-9]+/g) ?? [])
    .map((word, index) => {
      if (word.length === 1) return word.toUpperCase();
      return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(' ');
  return { id, name, email: `${handle}@example.com`, roles: [role] };
}

/** "contractor-a", "contractor-b" and so on, or just "admin" when a role has one id. */
function lettered(role: string, ids: string[]): DemoPerson[] {
  return ids.map((id, index) => {
    const handle = ids.length === 1 ? role : `${role}-${String.fromCharCode(97 + index)}`;
    return account(id, handle, role);
  });
}

/** A numbered group such as crew01 to crew50. Each id is the prefix and the number in 12 digits. */
function numbered(group: { idPrefix: string; count: number }, handle: string, role: string): DemoPerson[] {
  return Array.from({ length: group.count }, (_, index) => {
    const n = String(index + 1);
    return account(`${group.idPrefix}${n.padStart(12, '0')}`, `${handle}${n.padStart(2, '0')}`, role);
  });
}

const ROLES = ['contractor', 'supplier', 'driver', 'admin'] as const;
const people = ROLES.flatMap((role) => lettered(role, seed.accounts[role]));

export const personas: Persona[] = people.map((person) => ({
  ...person,
  ...(GUIDE[person.email] ?? { tryThis: '', startAt: '/order' }),
}));

/** Proof-page machinery: its own supplier, store, crowd and drivers, kept apart from the people's own (W3). */
export const proof: {
  supplier: DemoPerson;
  otherSupplier: DemoPerson;
  contractor: DemoPerson;
  store: { id: string };
  crowd: DemoPerson[];
  drivers: DemoPerson[];
} = {
  supplier: account(seed.proof.supplier, 'proof-supplier', 'supplier'),
  otherSupplier: account(seed.proof.otherSupplier, 'proof-supplier2', 'supplier'),
  contractor: account(seed.proof.contractor, 'proof-contractor', 'contractor'),
  store: seed.proof.store,
  crowd: numbered(seed.proof.crowd, 'crew', 'contractor'),
  drivers: numbered(seed.proof.drivers, 'driver', 'driver'),
};

/** Stores the proof page fills; the browse screens hide them. */
export const proofStoreIds = new Set([seed.proof.store.id, seed.proof.otherStore.id]);

/** Sample jobsites for the order screen: the seeded orders' sites, and one more. */
export const jobsites = [
  ...new Map(seed.orders.map((order) => [order.jobsite.address, order.jobsite])).values(),
  { address: 'Demo jobsite, new build', lat: 33.49, lng: -111.99 },
];

export function findPerson(id: string | null): DemoPerson | null {
  if (!id) return null;
  const { supplier, otherSupplier, contractor, crowd, drivers } = proof;
  return (
    [...people, supplier, otherSupplier, contractor, ...crowd, ...drivers].find((person) => person.id === id) ?? null
  );
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}
