// The ids and sample jobsites the demo screens need, the same as in the API's
// demo data (src/db/demo-data.ts). Web code must not import that file (W1),
// so a unit test there keeps the two the same.

/** The demo people as ids, by role, in the order the API seeds them. */
export const demoAccounts = {
  contractor: ['0d3c2f6e-1a1b-4c00-8a01-000000000009', '0d3c2f6e-1a1b-4c00-8a01-000000000014'],
  supplier: ['0d3c2f6e-1a1b-4c00-8a01-000000000008', '0d3c2f6e-1a1b-4c00-8a01-000000000012'],
  driver: ['0d3c2f6e-1a1b-4c00-8a01-000000000010', '0d3c2f6e-1a1b-4c00-8a01-000000000011'],
  admin: ['0d3c2f6e-1a1b-4c00-8a01-000000000005'],
};

/** The proof page's own accounts and stores (W3). */
export const proofIds = {
  supplier: '0d3c2f6e-1a1b-4c00-8a04-000000000001',
  otherSupplier: '0d3c2f6e-1a1b-4c00-8a04-000000000003',
  contractor: '0d3c2f6e-1a1b-4c00-8a04-000000000002',
  crowd: { idPrefix: '0d3c2f6e-1a1b-4c00-8a02-', count: 50 },
  drivers: { idPrefix: '0d3c2f6e-1a1b-4c00-8a05-', count: 10 },
  store: '5b1c0e2a-7b3d-4e00-9b05-000000000009',
  otherStore: '5b1c0e2a-7b3d-4e00-9b05-000000000010',
};

/** Sample jobsites for the order screen: the seeded orders' sites, and one more. */
export const jobsites = [
  { address: 'Demo jobsite, garage addition', lat: 33.48, lng: -112.03 },
  { address: 'Demo jobsite, kitchen remodel', lat: 33.49, lng: -112.04 },
  { address: 'Demo jobsite, new build', lat: 33.49, lng: -111.99 },
];
