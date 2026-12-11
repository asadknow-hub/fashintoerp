"use server";

import { requireDesk } from "@/lib/auth";
import { isUuid, sortSizes, variantLabel } from "@/lib/format";
import { openOrdersToPack, packableIds } from "@/lib/packable";

// The clipboard button of a list on the Order Board: which of that list's
// orders can be packed from what is on the shelf right now, which ones
// cannot (and what they are short of), and the pieces to take off the shelf
// for the ones that can, added up by product, color and size.
//
// On the shelf = the stock free to sell, plus the pieces of the orders that
// are not packed yet (the pieces of a packed order are in its parcel). The
// shelf goes first to the orders whose airway bill is made, then to the
// oldest, whichever list they are in (see lib/packable).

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
  // The ones that are packed already, with what is in each parcel.
  done: PackOrder[];
  // What to take off the shelf for the orders that can be packed.
  pieces: number;
  products: {
    name: string;
    pieces: number;
    lines: { label: string; quantity: number }[];
  }[];
};

const nothing: StockList = { orders: 0, packed: 0, ready: [], short: [], done: [], pieces: 0, products: [] };

export async function stockList(ids: string[]): Promise<StockList> {
  await requireDesk();
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 2000));
  if (wanted.size === 0) return nothing;
  const list: StockList = { ...nothing, ready: [], short: [], done: [], products: [] };
  const take = new Map<string, { name: string; lines: Map<string, { size: string | null; color: string | null; quantity: number }> }>();
  for (const order of await openOrdersToPack()) {
    if (!wanted.has(order.id)) continue;
    if (order.packed) {
      list.packed += 1;
      list.done.push({
        id: order.id,
        name: order.name,
        customer: order.customer,
        pieces: order.lines.reduce((sum, line) => sum + line.quantity, 0),
        lines: order.lines.map((line) => ({
          label: `${line.product} · ${variantLabel(line)}`,
          quantity: line.quantity,
          left: null,
        })),
      });
      continue;
    }
    list.orders += 1;
    (order.enough ? list.ready : list.short).push({
      id: order.id,
      name: order.name,
      customer: order.customer,
      pieces: order.lines.reduce((sum, line) => sum + line.quantity, 0),
      lines: order.lines.map((line) => ({
        label: `${line.product} · ${variantLabel(line)}`,
        quantity: line.quantity,
        left: line.left >= line.quantity ? null : line.left,
      })),
    });
    if (!order.enough) continue;
    for (const line of order.lines) {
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

// For the tick boxes of the airway bills on the board: which orders can be
// packed from the shelf, and which cannot.
export async function packable(): Promise<{ ready: string[]; short: string[] }> {
  await requireDesk();
  return packableIds();
}
