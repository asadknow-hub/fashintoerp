"use server";

import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { orderItems, orders, products, variants } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { isUuid, sortSizes, variantLabel } from "@/lib/format";

// "Stock list" on the Order Board: the pieces a column's orders need, added
// up by product, color and size, with no order numbers. It is what to take
// off the shelf to pack them.

export type StockList = {
  orders: number;
  pieces: number;
  products: {
    name: string;
    pieces: number;
    lines: { label: string; quantity: number }[];
  }[];
};

export async function stockList(ids: string[]): Promise<StockList> {
  await requireUser();
  const wanted = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 2000);
  if (wanted.length === 0) return { orders: 0, pieces: 0, products: [] };
  const rows = await db
    .select({
      orderId: orders.id,
      productId: products.id,
      product: products.name,
      variantId: variants.id,
      size: variants.size,
      color: variants.color,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    // Only orders that have not left yet: one moved on since the board was
    // opened no longer needs its pieces picked.
    .where(and(inArray(orders.id, wanted), inArray(orders.status, ["new", "confirmed", "packed"])));

  const byProduct = new Map<
    string,
    { name: string; lines: Map<string, { size: string | null; color: string | null; quantity: number }> }
  >();
  for (const row of rows) {
    const product = byProduct.get(row.productId) ?? { name: row.product, lines: new Map() };
    byProduct.set(row.productId, product);
    const line = product.lines.get(row.variantId) ?? { size: row.size, color: row.color, quantity: 0 };
    line.quantity += row.quantity;
    product.lines.set(row.variantId, line);
  }
  const list = [...byProduct.values()]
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
  return {
    orders: new Set(rows.map((row) => row.orderId)).size,
    pieces: list.reduce((sum, product) => sum + product.pieces, 0),
    products: list,
  };
}
