import type { ColumnType, Generated } from 'kysely';

// Table types for Kysely. They mirror migrations/*.sql; the migrations are the
// source of truth for constraints, these only describe the column shapes.

export const ROLES = ['contractor', 'supplier', 'driver', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ORDER_STATUSES = ['placed', 'confirmed', 'claimed', 'picked_up', 'delivered', 'cancelled', 'declined'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// timestamptz comes back as a Date; inserts may pass a Date or an ISO string.
type DefaultTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type OptionalTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  roles: Role[];
  created_at: DefaultTimestamp;
}

export interface StoresTable {
  id: Generated<string>;
  supplier_id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  created_at: DefaultTimestamp;
}

export interface ProductsTable {
  id: Generated<string>;
  store_id: string;
  name: string;
  unit: string;
  price_cents: number;
  /** On the shelf now. */
  stock: number;
  /** Everything the supplier ever added; stock plus what open orders hold (O3). */
  stock_received: number;
  created_at: DefaultTimestamp;
}

export interface OrdersTable {
  /** Chosen by the client (SPEC R2). */
  id: string;
  store_id: string;
  contractor_id: string;
  jobsite_address: string;
  jobsite_lat: number;
  jobsite_lng: number;
  items_cents: number;
  delivery_fee_cents: number;
  status: Generated<OrderStatus>;
  driver_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: DefaultTimestamp;
  confirmed_at: OptionalTimestamp;
  claimed_at: OptionalTimestamp;
  picked_up_at: OptionalTimestamp;
  delivered_at: OptionalTimestamp;
  cancelled_at: OptionalTimestamp;
  declined_at: OptionalTimestamp;
}

export interface OrderLinesTable {
  order_id: string;
  product_id: string;
  quantity: number;
  unit_price_cents: number;
}

export interface Database {
  users: UsersTable;
  stores: StoresTable;
  products: ProductsTable;
  orders: OrdersTable;
  order_lines: OrderLinesTable;
}
