import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

// "Sold and gone": the pieces of a product that really left. They are the
// pieces taken for orders (less what came back from cancelled, returned or
// exchanged ones), on orders that were sent out: dispatched or delivered.
// Orders not sent out yet (new, airway bill printed, waiting for the rider
// to pick up) are "waiting": their pieces are sold, but still here.
//
// Both the numbers in the Variants table and the list of orders behind a
// number are read from the stock changes of each order, with these same
// rules, so a list always adds up to its number.

// Whether the order `o` has not been sent out yet.
const waiting = sql`(o.status in ('new', 'confirmed', 'packed') and o.dispatched_at is null)`;
const ofOrders = sql`m.reason in ('sale', 'return', 'cancelled')`;

// Per size and color of a product: pieces gone, and pieces waiting to go.
export async function goneByVariant(productId: string) {
  const rows = await db.execute<{ variant_id: string; gone: number; waiting: number }>(sql`
    select
      m.variant_id,
      coalesce(-sum(m.change) filter (where not coalesce(${waiting}, false)), 0)::int as gone,
      coalesce(-sum(m.change) filter (where ${waiting}), 0)::int as waiting
    from stock_movements m
    join variants v on v.id = m.variant_id
    left join orders o on o.id = m.order_id
    where v.product_id = ${productId} and ${ofOrders}
    group by m.variant_id
  `);
  const found = new Map<string, { gone: number; waiting: number }>();
  for (const row of rows) {
    found.set(row.variant_id, { gone: Number(row.gone), waiting: Number(row.waiting) });
  }
  return found;
}

export type GoneOrder = {
  variantId: string;
  orderId: string | null;
  pieces: number;
  waiting: boolean;
  number: number | null;
  ref: string | null;
  status: string | null;
  // The day it was sent out (or, not sent out yet, the day it was taken).
  day: string | null;
  delivered: string | null;
  printed: boolean;
  rider: string | null;
  company: string | null;
  customer: string | null;
};

// The orders behind those numbers, for some sizes and colors of a product:
// one line for each order and size/color, newest first.
export async function goneOrders(productId: string, variantIds: string[], zone: string) {
  if (variantIds.length === 0) return [];
  const day = (at: ReturnType<typeof sql>) => sql`to_char(${at} at time zone ${zone}, 'Mon FMDD, YYYY')`;
  const rows = await db.execute<{
    variant_id: string;
    order_id: string | null;
    found: string | null;
    pieces: number;
    waiting: boolean;
    number: number | null;
    ref: string | null;
    status: string | null;
    day: string | null;
    delivered: string | null;
    printed: boolean;
    rider: string | null;
    company: string | null;
    customer: string | null;
  }>(sql`
    select
      m.variant_id,
      m.order_id,
      o.id as found,
      (-sum(m.change))::int as pieces,
      coalesce(${waiting}, false) as waiting,
      o.number,
      o.tracking_number as ref,
      o.status,
      ${day(sql`coalesce(o.dispatched_at, o.created_at)`)} as day,
      ${day(sql`o.delivered_at`)} as delivered,
      (o.portal_at is not null or o.awb_exported_at is not null or o.own_awb_at is not null) as printed,
      case when o.rider_id is not null or o.rider_name is not null then coalesce(o.rider_name, 'Rider') end as rider,
      dc.name as company,
      c.name as customer
    from stock_movements m
    join variants v on v.id = m.variant_id
    left join orders o on o.id = m.order_id
    left join customers c on c.id = o.customer_id
    left join delivery_companies dc on dc.id = o.delivery_company_id
    where v.product_id = ${productId}
      and m.variant_id in (${sql.join(
        variantIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      and ${ofOrders}
    group by m.variant_id, m.order_id, o.id, dc.name, c.name
    having sum(m.change) <> 0
    order by coalesce(o.dispatched_at, o.created_at) desc nulls last, o.number desc nulls last, m.variant_id
  `);
  const lines: GoneOrder[] = [];
  for (const row of rows) {
    lines.push({
      variantId: row.variant_id,
      // (An order that was deleted since has no page to open.)
      orderId: row.found,
      pieces: Number(row.pieces),
      waiting: row.waiting === true,
      number: row.number === null ? null : Number(row.number),
      ref: row.ref,
      status: row.status,
      day: row.day,
      delivered: row.delivered,
      printed: row.printed === true,
      rider: row.rider,
      company: row.company,
      customer: row.customer,
    });
  }
  return lines;
}
