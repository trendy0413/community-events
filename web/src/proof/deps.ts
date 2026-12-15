import { api } from '../api/client';
import { proof } from '../demo/people';
import type { RaceDeps } from './race';

/** The proof page's calls go to the live API, as the proof supplier and the crowd, in the proof store. */
export const deps: RaceDeps = {
  api,
  supplier: proof.supplier,
  storeId: proof.store.id,
  crowd: proof.crowd,
  now: () => performance.now(),
  today: () => new Date(),
  newId: () => crypto.randomUUID(),
};
