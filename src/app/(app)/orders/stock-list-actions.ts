"use server";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { requireDesk } from "@/lib/auth";
import { isUuid, orderName, sortSizes, variantLabel } from "@/lib/format";

// The clipboard button of a list on the Order Board: which of that list's
// orders can be packed from what is on the shelf right now, which ones
// cannot (and what they are short of), and the pieces to take off the shelf
// for the ones that can, added up by product, color and size.
//
// On the shelf = the stock free to sell, plus the pieces of the orders that
// are not packed yet (the pieces of a packed order are in its parcel). The
// shelf goes to the oldest orders first, whichever list they are in; an
// order that cannot be packed in full takes nothing, so its pieces are there
// for the next one.

export type PackOrder = {
  id: string;
  name: string;
  customer: string;
  pieces: number;
  lines: {
    label: string;
    quantity: number;
    // When it is short: how many of these are left on the shelf for it.
    left: number | null;
  }[];
};

export type StockList = {
  // The orders of the list that are not packed yet, and those that are.
  orders: number;
  packed: number;
  ready: PackOrder[];
  short: PackOrder[];
  // What to take off the shelf for the orders that can be packed.
  pieces: number;
  products: {
    name: string;
    pieces: number;
    lines: { label: string; quantity: number }[];
  }[];
};

const nothing: StockList = { orders: 0, packed: 0, ready: [], short: [], pieces: 0, products: [] };

export async function stockList(ids: string[]): Promise<StockList> {
  await requireDesk();
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 2000));
  if (wanted.size === 0) return nothing;
  // Every order that has not left yet, with its pieces: the oldest first.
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
      v.stock,
      sum(i.quantity)::int as quantity
    from orders o
    left join customers c on c.id = o.customer_id
    left join order_items i on i.order_id = o.id and i.back_state is null
    left join variants v on v.id = i.variant_id
    left join products p on p.id = v.product_id
    where o.status in ('new', 'confirmed', 'packed')
      and o.dispatched_at is null
    group by o.id, c.name, v.id, p.id
    order by o.created_at, o.number, p.name, v.color nulls first, v.size nulls first, v.id
  `);

  type Line = { variantId: string; productId: string; product: string; size: string | null; color: string | null; quantity: number };
  type Open = { id: string; name: string; customer: string; packed: boolean; lines: Line[] };
  const open = new Map<string, Open>();
  // What is on the shelf of each item: the stock free to sell, plus the
  // pieces of the orders that are not packed yet.
  const shelf = new Map<string, number>();
  for (const row of rows) {
    const order = open.get(row.order_id) ?? {
      id: row.order_id,
      name: orderName(row.ref, Number(row.number)),
      customer: row.customer ?? "",
      packed: row.packed === true,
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
      quantity,
    });
    if (!shelf.has(row.variant_id)) shelf.set(row.variant_id, Number(row.stock ?? 0));
    if (!order.packed) shelf.set(row.variant_id, (shelf.get(row.variant_id) ?? 0) + quantity);
  }

  const list: StockList = { ...nothing, ready: [], short: [], products: [] };
  const take = new Map<string, { name: string; lines: Map<string, { size: string | null; color: string | null; quantity: number }> }>();
  for (const order of open.values()) {
    const mine = wanted.has(order.id);
    if (order.packed) {
      if (mine) list.packed += 1;
      continue;
    }
    const left = (line: Line) => Math.max(0, shelf.get(line.variantId) ?? 0);
    const enough = order.lines.every((line) => left(line) >= line.quantity);
    if (mine) {
      list.orders += 1;
      (enough ? list.ready : list.short).push({
        id: order.id,
        name: order.name,
        customer: order.customer,
        pieces: order.lines.reduce((sum, line) => sum + line.quantity, 0),
        lines: order.lines.map((line) => ({
          label: `${line.product} · ${variantLabel(line)}`,
          quantity: line.quantity,
          left: left(line) >= line.quantity ? null : left(line),
        })),
      });
    }
    if (!enough) continue;
    for (const line of order.lines) {
      shelf.set(line.variantId, (shelf.get(line.variantId) ?? 0) - line.quantity);
      if (!mine) continue;
      const product = take.get(line.productId) ?? { name: line.product, lines: new Map() };
      take.set(line.productId, product);
      const sum = product.lines.get(line.variantId) ?? { size: line.size, color: line.color, quantity: 0 };
      sum.quantity += line.quantity;
      product.lines.set(line.variantId, sum);
    }
  }

  list.products = [...take.values()]
    .map((product) => {
      const lines = [...product.lines.values()];
      // By color, and within a color from the smallest size up.
      const sizes = sortSizes([...new Set(lines.map((line) => line.size))]);
      lines.sort(
        (a, b) =>
          (a.color ?? "").localeCompare(b.color ?? "") || sizes.indexOf(a.size) - sizes.indexOf(b.size),
      );
      return {
        name: product.name,
        pieces: lines.reduce((sum, line) => sum + line.quantity, 0),
        lines: lines.map((line) => ({ label: variantLabel(line), quantity: line.quantity })),
      };
    })
    .sort((a, b) => b.pieces - a.pieces || a.name.localeCompare(b.name));
  list.pieces = list.products.reduce((sum, product) => sum + product.pieces, 0);
  return list;
}
