import { z } from 'zod';
import { Latitude, LimitQuery, Longitude, text } from '../../http/schemas.js';

// Stores and their catalogs (SPEC section 6).

export const StoreIdParams = z.object({ id: z.uuid() });
export const ProductIdParams = z.object({ id: z.uuid() });

/**
 * R11: with a point (the jobsite), stores come nearest first with their
 * distance. Query strings are text, so the numbers are coerced.
 */
export const ListStoresQuery = z
  .strictObject({
    lat: z.coerce.number().pipe(Latitude).optional(),
    lng: z.coerce.number().pipe(Longitude).optional(),
    supplier: z.literal('me').optional(),
    limit: LimitQuery,
  })
  .refine((query) => (query.lat === undefined) === (query.lng === undefined), {
    message: 'Send lat and lng together',
    path: ['lat'],
  });

export const ListProductsQuery = z.strictObject({
  /** Part of the product name, any case. */
  q: z.string().trim().max(80).optional(),
  limit: LimitQuery,
});

// Ids and names only: other people's emails never leave the server (R7).
export const Person = z.object({ id: z.uuid(), name: z.string() });

export const StoreResponse = z
  .object({
    id: z.uuid(),
    name: z.string(),
    address: z.string(),
    lat: z.number(),
    lng: z.number(),
    /** Kilometres from the point in the query; null without one. */
    distanceKm: z.number().nullable(),
    supplier: Person,
  })
  .meta({ id: 'Store' });

export type StoreView = z.infer<typeof StoreResponse>;

export const StoreListResponse = z.object({ stores: z.array(StoreResponse) }).meta({ id: 'StoreList' });

export const ProductResponse = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    name: z.string(),
    unit: z.string(),
    priceCents: z.number().int(),
    stock: z.number().int(),
  })
  .meta({ id: 'Product' });

export type ProductView = z.infer<typeof ProductResponse>;

export const ProductListResponse = z.object({ products: z.array(ProductResponse) }).meta({ id: 'ProductList' });

// R10. strictObject rejects unknown fields.
export const CreateProductBody = z
  .strictObject({
    name: text(2, 80),
    unit: text(1, 40),
    priceCents: z.number().int().min(0).max(1_000_000),
    stock: z.number().int().min(0).max(100_000),
  })
  .meta({ id: 'CreateProduct' });

export type CreateProductInput = z.infer<typeof CreateProductBody>;

export const RestockBody = z
  .strictObject({ quantity: z.number().int().min(1).max(100_000) })
  .meta({ id: 'Restock' });
