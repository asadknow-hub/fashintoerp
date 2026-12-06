"use server";

import { requireUser } from "@/lib/auth";
import { isUuid, orderName } from "@/lib/format";
import { getPrefs } from "@/lib/settings";
import { goneOrders } from "@/lib/sold-gone";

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

export async function soldReport(productId: string, variantIds: string[]): Promise<SoldReport> {
  await requireUser();
  const wanted = (Array.isArray(variantIds) ? variantIds : []).filter(isUuid).slice(0, 500);
  const empty = { gone: [], gonePieces: 0, waiting: [], waitingPieces: 0 };
  if (!isUuid(productId) || wanted.length === 0) return empty;
  const { timezone } = await getPrefs();
  const rows = await goneOrders(productId, wanted, timezone);
  const line = (row: (typeof rows)[number]): SoldLine => ({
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
  const gone = rows.filter((row) => !row.waiting).map(line);
  const waiting = rows.filter((row) => row.waiting).map(line);
  const pieces = (list: SoldLine[]) => list.reduce((sum, line) => sum + line.pieces, 0);
  return { gone, gonePieces: pieces(gone), waiting, waitingPieces: pieces(waiting) };
}
