import seed from '../../../seed/personas.json';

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

export const personas: Persona[] = seed.people.map((person) => ({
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
} = seed.proof;

/** Stores the proof page fills; the browse screens hide them. */
export const proofStoreIds = new Set([seed.proof.store.id, seed.proof.otherStore.id]);

/** Sample jobsites for the order screen: the seeded orders' sites, and one more. */
export const jobsites = [
  ...new Map(seed.orders.map((order) => [order.jobsite.address, order.jobsite])).values(),
  { address: '4401 E Indian School Rd, Phoenix, AZ (new build)', lat: 33.4943, lng: -111.9867 },
];

export function findPerson(id: string | null): DemoPerson | null {
  if (!id) return null;
  const { supplier, otherSupplier, contractor, crowd, drivers } = seed.proof;
  return (
    [...seed.people, supplier, otherSupplier, contractor, ...crowd, ...drivers].find((person) => person.id === id) ??
    null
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
