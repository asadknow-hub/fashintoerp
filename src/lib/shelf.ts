import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { orderItems, orders, variants } from "@/db/schema";

// A count is of the shelf, and the shelf also holds the pieces of orders
// that were taken but not sent out yet: those are already off the stock
// number. So a count is compared with stock plus those pieces.
//
// Pieces per variant that are packed for (or waiting on) an order that has
// not been dispatched, for the given variants or for one whole product.
export async function shelfHeld(of: { variantIds: string[] } | { productId: string }) {
  const held = new Map<string, number>();
  if ("variantIds" in of && of.variantIds.length === 0) return held;
  const rows = await db
    .select({
      variantId: orderItems.variantId,
      pieces: sql<number>`sum(${orderItems.quantity})::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .where(
      and(
        "variantIds" in of
          ? inArray(orderItems.variantId, of.variantIds)
          : eq(variants.productId, of.productId),
        inArray(orders.status, ["new", "confirmed", "packed"]),
        isNull(orders.dispatchedAt),
        isNull(orderItems.backState),
      ),
    )
    .groupBy(orderItems.variantId);
  for (const row of rows) held.set(row.variantId, row.pieces);
  return held;
}

// Orders can be taken for pieces that are not in stock: the stock number is
// then below zero by what is owed. This says which waiting orders that
// falls on. The pieces really on the shelf go to the oldest orders first,
// so it is the newest ones that wait.
//
// For each order item that is short: how many of its pieces are not there.
// Only orders that have not been sent out can be waiting.
export async function waitingForStock() {
  const rows = await db.execute<{
    order_id: string;
    item_id: string;
    variant_id: string;
    missing: number;
  }>(sql`
    select order_id, item_id, variant_id, missing from (
      select
        oi.order_id,
        oi.id as item_id,
        oi.variant_id,
        greatest(
          0,
          least(
            oi.quantity,
            sum(oi.quantity) over (
              partition by oi.variant_id order by o.created_at, o.number, oi.id
            ) - (v.stock + sum(oi.quantity) over (partition by oi.variant_id))
          )
        )::int as missing
      from order_items oi
      join orders o on o.id = oi.order_id
      join variants v on v.id = oi.variant_id
      where v.stock < 0
        and o.status in ('new', 'confirmed', 'packed')
        and o.dispatched_at is null
        and oi.back_state is null
    ) waiting
    where missing > 0
  `);
  const byOrder = new Map<string, { itemId: string; variantId: string; missing: number }[]>();
  for (const row of rows) {
    byOrder.set(row.order_id, [
      ...(byOrder.get(row.order_id) ?? []),
      { itemId: row.item_id, variantId: row.variant_id, missing: Number(row.missing) },
    ]);
  }
  return byOrder;
}

// The orders not sent out yet that hold pieces of a product, each with its
// pieces. A fresh count is of the shelf: the pieces of an order that is
// packed are in a parcel (in the building, not on the shelf), the others
// are still on the shelf.
export type OpenOrder = {
  orderId: string;
  number: number;
  ref: string | null;
  // Ticked "Packed" on the order.
  packed: boolean;
  // Airway bill printed, booked with a delivery company or given to a rider.
  printed: boolean;
  lines: { variantId: string; quantity: number }[];
};

export async function openOrders(productId: string, tx: Pick<typeof db, "select"> = db) {
  const rows = await tx
    .select({
      orderId: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      packed: sql<boolean>`${orders.packedAt} is not null`,
      printed: sql<boolean>`(${orders.status} <> 'new' or ${orders.awbExportedAt} is not null or ${orders.ownAwbAt} is not null)`,
      variantId: orderItems.variantId,
      quantity: sql<number>`sum(${orderItems.quantity})::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .where(
      and(
        eq(variants.productId, productId),
        inArray(orders.status, ["new", "confirmed", "packed"]),
        isNull(orders.dispatchedAt),
        isNull(orderItems.backState),
      ),
    )
    .groupBy(orders.id, orderItems.variantId)
    .orderBy(orders.createdAt, orders.number);
  const found = new Map<string, OpenOrder>();
  for (const row of rows) {
    const order = found.get(row.orderId) ?? {
      orderId: row.orderId,
      number: row.number,
      ref: row.ref,
      packed: row.packed === true,
      printed: row.printed === true,
      lines: [],
    };
    order.lines.push({ variantId: row.variantId, quantity: Number(row.quantity) });
    found.set(row.orderId, order);
  }
  return [...found.values()];
}
