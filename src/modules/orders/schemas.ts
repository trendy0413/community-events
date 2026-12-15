import { z } from 'zod';
import { ORDER_STATUSES } from '../../db/schema.js';
import { Latitude, LimitQuery, Longitude, text } from '../../http/schemas.js';
import { Person } from '../stores/schemas.js';

// On-demand orders and delivery jobs (SPEC sections 3 and 6).

/** R12: the flat delivery fee on every order, in cents. */
export const DELIVERY_FEE_CENTS = 3500;

export const OrderIdParams = z.object({ orderId: z.uuid() });

export const Jobsite = z
  .strictObject({
    address: text(3, 200),
    lat: Latitude,
    lng: Longitude,
  })
  .meta({ id: 'Jobsite' });

// R10. strictObject rejects unknown fields. A product appears once per order;
// the quantity says how many.
export const PlaceOrderBody = z
  .strictObject({
    storeId: z.uuid(),
    lines: z
      .array(z.strictObject({ productId: z.uuid(), quantity: z.number().int().min(1).max(99) }))
      .min(1)
      .max(20)
      .refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length, 'List each product once'),
    jobsite: Jobsite,
  })
  .meta({ id: 'PlaceOrder' });

export type PlaceOrderInput = z.infer<typeof PlaceOrderBody>;

export const ListOrdersQuery = z.strictObject({ limit: LimitQuery });

const Status = z.enum(ORDER_STATUSES);

const OrderLine = z.object({
  productId: z.uuid(),
  name: z.string(),
  unit: z.string(),
  quantity: z.number().int(),
  unitPriceCents: z.number().int(),
});

const StoreSummary = z.object({ id: z.uuid(), name: z.string(), address: z.string() });

const JobsiteView = z.object({ address: z.string(), lat: z.number(), lng: z.number() });

const Amounts = {
  itemsCents: z.number().int(),
  deliveryFeeCents: z.number().int(),
  totalCents: z.number().int(),
};

/** An order for its contractor, and for its store's supplier and admins (with the contractor's name). */
export const OrderResponse = z
  .object({
    id: z.uuid(),
    status: Status,
    store: StoreSummary,
    contractor: Person,
    jobsite: JobsiteView,
    lines: z.array(OrderLine),
    ...Amounts,
    driver: Person.nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Order' });

export type OrderView = z.infer<typeof OrderResponse>;

export const OrderListResponse = z.object({ orders: z.array(OrderResponse) }).meta({ id: 'OrderList' });

/** An order as a delivery job, for drivers: what to bring, from where, to where; never who ordered it (R7). */
export const JobResponse = z
  .object({
    id: z.uuid(),
    status: Status,
    store: StoreSummary,
    jobsite: JobsiteView,
    lines: z.array(OrderLine),
    deliveryFeeCents: z.number().int(),
    driver: Person.nullable(),
  })
  .meta({ id: 'Job' });

export type JobView = z.infer<typeof JobResponse>;

export const JobBoardResponse = z
  .object({ open: z.array(JobResponse), mine: z.array(JobResponse) })
  .meta({ id: 'JobBoard' });
