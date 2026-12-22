import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { orderName } from "@/lib/format";

// Which orders can be packed from what is on the shelf right now.
//
// On the shelf = the stock free to sell, plus the pieces of the orders that
// are not packed yet (the pieces of a packed order are in its parcel). The
// shelf goes first to the orders whose airway bill is made (printed by us,
// booked with a delivery company or given to a rider): their pieces are
// spoken for. Then to the oldest orders, whichever list of the board they
// are in. An order that cannot be packed in full takes nothing, so its
// pieces are there for the next one. No piece is promised twice.

export type OpenLine = {
  variantId: string;
  productId: string;
  product: string;
  size: string | null;
  color: string | null;
  // The print that goes on them, and whether the product is printed to
  // order (then one has to be chosen before it can be packed).
  print: string | null;
  printed: boolean;
  quantity: number;
  // How many of these were on the shelf for it at its turn.
  left: number;
};

export type OpenOrderPack = {
  id: string;
  name: string;
  customer: string;
  // Already packed: its pieces are in its parcel.
  packed: boolean;
  // Not packed yet, and every piece of it is on the shelf.
  enough: boolean;
  lines: OpenLine[];
};

// Every order that has not left yet, in the order the shelf goes to them.
export async function openOrdersToPack(): Promise<OpenOrderPack[]> {
  const rows = await db.execute<{
    order_id: string;
    number: number;
    ref: string | null;
    customer: string | null;
    packed: boolean;
    variant_id: string | null;
    product_id: string | null;
    product: string | null;
    size: string | null;
    color: string | null;
    print: string | null;
    printed: boolean | null;
    stock: number | null;
    quantity: number | null;
  }>(sql`
    select
      o.id as order_id,
      o.number,
      o.tracking_number as ref,
      c.name as customer,
      (o.packed_at is not null) as packed,
      v.id as variant_id,
      p.id as product_id,
      p.name as product,
      v.size,
      v.color,
      i.print,
      p.printed,
      v.stock,
      sum(i.quantity)::int as quantity
    from orders o
    left join customers c on c.id = o.customer_id
    left join order_items i on i.order_id = o.id and i.back_state is null
    left join variants v on v.id = i.variant_id
    left join products p on p.id = v.product_id
    where o.status in ('new', 'confirmed', 'packed')
      and o.dispatched_at is null
    group by o.id, c.name, v.id, p.id, i.print
    order by
      (o.status <> 'new' or o.awb_exported_at is not null or o.own_awb_at is not null) desc,
      o.created_at, o.number, p.name, v.color nulls first, v.size nulls first, v.id, i.print nulls first
  `);

  const open = new Map<string, OpenOrderPack>();
  // What is on the shelf of each item: the stock free to sell, plus the
  // pieces of the orders that are not packed yet.
  const shelf = new Map<string, number>();
  for (const row of rows) {
    const order = open.get(row.order_id) ?? {
      id: row.order_id,
      name: orderName(row.ref, Number(row.number)),
      customer: row.customer ?? "",
      packed: row.packed === true,
      enough: false,
      lines: [],
    };
    open.set(row.order_id, order);
    if (!row.variant_id || !row.product_id) continue;
    const quantity = Number(row.quantity ?? 0);
    order.lines.push({
      variantId: row.variant_id,
      productId: row.product_id,
      product: row.product ?? "",
      size: row.size,
      color: row.color,
      print: row.print,
      printed: row.printed === true,
      quantity,
      left: 0,
    });
    if (!shelf.has(row.variant_id)) shelf.set(row.variant_id, Number(row.stock ?? 0));
    if (!order.packed) shelf.set(row.variant_id, (shelf.get(row.variant_id) ?? 0) + quantity);
  }

  for (const order of open.values()) {
    if (order.packed) continue;
    // (The same size and color with two prints takes from the same pile.)
    const mine = new Map<string, number>();
    for (const line of order.lines) {
      const before = mine.get(line.variantId) ?? 0;
      line.left = Math.max(0, (shelf.get(line.variantId) ?? 0) - before);
      mine.set(line.variantId, before + line.quantity);
    }
    order.enough = order.lines.every((line) => line.left >= line.quantity);
    if (!order.enough) continue;
    for (const line of order.lines) {
      shelf.set(line.variantId, (shelf.get(line.variantId) ?? 0) - line.quantity);
    }
  }
  return [...open.values()];
}

// For the tick boxes of the airway bills: the orders that can be packed
// from the shelf, and the ones that cannot. (A packed order is in neither.)
export async function packableIds() {
  const ready: string[] = [];
  const short: string[] = [];
  for (const order of await openOrdersToPack()) {
    if (!order.packed) (order.enough ? ready : short).push(order.id);
  }
  return { ready, short };
}
