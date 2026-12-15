import { sql } from 'kysely';
import type { Db } from './client.js';

export interface StockDrift {
  id: string;
  name: string;
  /** Everything the supplier ever put on the shelf. */
  received: number;
  /** On the shelf now. */
  stock: number;
  /** Held by orders that are not cancelled or declined. */
  held: number;
}

/**
 * O3: every product whose stock does not add up: what was received must
 * equal what is on the shelf plus what open and delivered orders hold. One
 * statement, so it reads one snapshot: an order committing meanwhile is
 * counted on both sides or on neither. Read-only.
 */
export async function findStockDrift(db: Db): Promise<StockDrift[]> {
  const held = sql<string>`coalesce(sum(l.quantity) FILTER (WHERE o.status NOT IN ('cancelled', 'declined')), 0)`;
  const rows = await db
    .selectFrom('products as p')
    .leftJoin('order_lines as l', 'l.product_id', 'p.id')
    .leftJoin('orders as o', 'o.id', 'l.order_id')
    .select(['p.id', 'p.name', 'p.stock_received as received', 'p.stock', held.as('held')])
    .groupBy('p.id')
    .having(sql<boolean>`p.stock_received <> p.stock + ${held}`)
    .orderBy('p.id')
    .execute();
  // sum() of integers is a bigint, which pg returns as a string.
  return rows.map((row) => ({ ...row, held: Number(row.held) }));
}
