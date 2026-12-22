"use server";

import { requireDesk } from "@/lib/auth";
import { isUuid, sortSizes, variantLabel } from "@/lib/format";
import { openOrdersToPack, packableIds } from "@/lib/packable";

// The clipboard button of a list on the Order Board: which of that list's
// orders can be packed from what is on the shelf right now, which ones
// cannot (and what they are short of), and the pieces of the list added up
// by product, color and size: for all its orders that are not packed yet,
// and for only the ones that can be packed.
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
  products: ItemSum[];
  // The same for every order of the list that is not packed yet, whether
  // the shelf has all of it or not.
  all: { pieces: number; products: ItemSum[] };
};

type ItemSum = {
  name: string;
  pieces: number;
  lines: { label: string; quantity: number }[];
};

const nothing: StockList = {
  orders: 0,
  packed: 0,
  ready: [],
  short: [],
  done: [],
  pieces: 0,
  products: [],
  all: { pieces: 0, products: [] },
};

// Pieces added up by product, then by color, size and print (so it also
// says how many of each to print).
type Kind = { size: string | null; color: string | null; print: string | null; printed: boolean; quantity: number };
type Take = Map<string, { name: string; lines: Map<string, Kind> }>;

function addTo(take: Take, lines: (Kind & { productId: string; product: string; variantId: string })[]) {
  for (const line of lines) {
    const product = take.get(line.productId) ?? { name: line.product, lines: new Map() };
    take.set(line.productId, product);
    const key = `${line.variantId} ${line.print ?? ""}`;
    const sum = product.lines.get(key) ?? { ...line, quantity: 0 };
    sum.quantity += line.quantity;
    product.lines.set(key, sum);
  }
}

function summed(take: Take): ItemSum[] {
  return [...take.values()]
    .map((product) => {
      const lines = [...product.lines.values()];
      // By color, and within a color from the smallest size up.
      const sizes = sortSizes([...new Set(lines.map((line) => line.size))]);
      lines.sort(
        (a, b) =>
          (a.color ?? "").localeCompare(b.color ?? "") ||
          sizes.indexOf(a.size) - sizes.indexOf(b.size) ||
          (a.print ?? "").localeCompare(b.print ?? ""),
      );
      return {
        name: product.name,
        pieces: lines.reduce((sum, line) => sum + line.quantity, 0),
        lines: lines.map((line) => ({ label: variantLabel(line), quantity: line.quantity })),
      };
    })
    .sort((a, b) => b.pieces - a.pieces || a.name.localeCompare(b.name));
}

export async function stockList(ids: string[]): Promise<StockList> {
  await requireDesk();
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 2000));
  if (wanted.size === 0) return nothing;
  const list: StockList = { ...nothing, ready: [], short: [], done: [], products: [] };
  const take: Take = new Map();
  const takeAll: Take = new Map();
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
    addTo(takeAll, order.lines);
    if (order.enough) addTo(take, order.lines);
  }

  list.products = summed(take);
  list.pieces = list.products.reduce((sum, product) => sum + product.pieces, 0);
  const everything = summed(takeAll);
  list.all = { products: everything, pieces: everything.reduce((sum, product) => sum + product.pieces, 0) };
  return list;
}

// For the tick boxes of the airway bills on the board: which orders can be
// packed from the shelf, and which cannot.
export async function packable(): Promise<{ ready: string[]; short: string[] }> {
  await requireDesk();
  return packableIds();
}
