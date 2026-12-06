"use server";

import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { variants } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { isUuid, orderName, sortSizes } from "@/lib/format";
import { getPrefs } from "@/lib/settings";
import { type GoneOrder, goneOrders } from "@/lib/sold-gone";

// The orders behind a number of the "Sold & gone" view of the Variants
// table: which orders the pieces left on, and, apart from those, the orders
// that are not sent out yet (they are not in the number).

export type SoldLine = {
  key: string;
  orderId: string | null;
  order: string;
  customer: string | null;
  variantId: string;
  status: string;
  day: string | null;
  with: string | null;
  pieces: number;
};
export type SoldReport = {
  gone: SoldLine[];
  gonePieces: number;
  waiting: SoldLine[];
  waitingPieces: number;
};

// One order's line, as it is shown.
const line = (row: GoneOrder): SoldLine => ({
  key: `${row.orderId ?? "gone"}:${row.variantId}:${row.number ?? ""}`,
  orderId: row.orderId,
  order: row.number === null ? "An order that is no longer there" : orderName(row.ref, row.number),
  customer: row.customer,
  variantId: row.variantId,
  status: row.waiting
    ? row.rider
      ? "Waiting for the rider to pick up"
      : row.printed
        ? "Airway bill printed"
        : "New"
    : row.status === "delivered"
      ? row.delivered
        ? `Delivered ${row.delivered}`
        : "Delivered"
      : row.status === "shipped"
        ? "Dispatched"
        : row.status === "returned"
          ? "Returned, not back in stock"
          : row.status === "cancelled"
            ? "Cancelled, not back in stock"
            : row.status === null
              ? "—"
              : "Sent out",
  day: row.day,
  with: row.rider ? `Rider: ${row.rider}` : row.company,
  pieces: row.pieces,
});

export async function soldReport(productId: string, variantIds: string[]): Promise<SoldReport> {
  await requireUser();
  const wanted = (Array.isArray(variantIds) ? variantIds : []).filter(isUuid).slice(0, 500);
  const empty = { gone: [], gonePieces: 0, waiting: [], waitingPieces: 0 };
  if (!isUuid(productId) || wanted.length === 0) return empty;
  const { timezone } = await getPrefs();
  const rows = await goneOrders(productId, wanted, timezone);
  const gone = rows.filter((row) => !row.waiting).map(line);
  const waiting = rows.filter((row) => row.waiting).map(line);
  const pieces = (list: SoldLine[]) => list.reduce((sum, line) => sum + line.pieces, 0);
  return { gone, gonePieces: pieces(gone), waiting, waitingPieces: pieces(waiting) };
}

// "N pieces pending allocation": which sizes and colors they are, and the
// orders they are on.
//
// A size is owed pieces when its stock is below zero. The stock on record
// goes to the oldest orders first, so the pieces with nothing behind them
// are on the newest ones: first the orders not sent out yet (they wait for
// stock), then the latest ones that were sent out.
export type PendingGroup = {
  variantId: string;
  size: string | null;
  color: string | null;
  pieces: number;
  // Pieces on orders not sent out yet, and pieces that already went out.
  waiting: SoldLine[];
  sent: SoldLine[];
  // Pieces no order still on record accounts for.
  other: number;
};
export type PendingReport = { pieces: number; groups: PendingGroup[] };

export async function pendingReport(productId: string): Promise<PendingReport> {
  await requireUser();
  if (!isUuid(productId)) return { pieces: 0, groups: [] };
  const owed = await db
    .select({ id: variants.id, size: variants.size, color: variants.color, stock: variants.stock })
    .from(variants)
    .where(and(eq(variants.productId, productId), lt(variants.stock, 0)));
  if (owed.length === 0) return { pieces: 0, groups: [] };
  const { timezone } = await getPrefs();
  // (Newest first, which is the order the pieces are owed in.)
  const rows = await goneOrders(
    productId,
    owed.map((v) => v.id),
    timezone,
  );
  const sizes = sortSizes([...new Set(owed.map((v) => v.size))]);
  const groups = owed
    .map((v): PendingGroup => {
      let left = -v.stock;
      const take = (waiting: boolean) =>
        rows
          .filter((row) => row.variantId === v.id && row.waiting === waiting && row.pieces > 0)
          .flatMap((row) => {
            const pieces = Math.min(row.pieces, left);
            if (pieces <= 0) return [];
            left -= pieces;
            return [{ ...line(row), pieces }];
          });
      const waiting = take(true);
      const sent = take(false);
      return { variantId: v.id, size: v.size, color: v.color, pieces: -v.stock, waiting, sent, other: left };
    })
    .sort(
      (a, b) =>
        (a.color ?? "").localeCompare(b.color ?? "") || sizes.indexOf(a.size) - sizes.indexOf(b.size),
    );
  return { pieces: groups.reduce((sum, group) => sum + group.pieces, 0), groups };
}
