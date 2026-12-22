"use server";

import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { stockMovements, users, variants } from "@/db/schema";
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

// "Where this number comes from": everything behind the stock of some sizes
// and colors. What came in (each batch), the orders the pieces left on, the
// orders not sent out yet, and what was taken off or corrected by hand.
// They add up to the stock number:
//
//   came in − sold and gone − damaged or lost ± corrected = on the shelf
//   on the shelf − for orders not sent out yet = free to sell (the stock)
export type StoryMove = {
  key: string;
  day: string;
  what: string;
  by: string | null;
  pieces: number;
};
export type StockStory = SoldReport & {
  cameIn: StoryMove[];
  cameInPieces: number;
  lost: StoryMove[];
  lostPieces: number;
  corrected: StoryMove[];
  correctedPieces: number;
  stock: number;
};

export async function stockStory(productId: string, variantIds: string[]): Promise<StockStory> {
  await requireUser();
  const wanted = (Array.isArray(variantIds) ? variantIds : []).filter(isUuid).slice(0, 500);
  const none: StockStory = {
    gone: [],
    gonePieces: 0,
    waiting: [],
    waitingPieces: 0,
    cameIn: [],
    cameInPieces: 0,
    lost: [],
    lostPieces: 0,
    corrected: [],
    correctedPieces: 0,
    stock: 0,
  };
  if (!isUuid(productId) || wanted.length === 0) return none;
  const { timezone } = await getPrefs();
  // One line for each thing that was done: a batch that came in is one
  // line, however many sizes it had.
  const at = sql`date_trunc('minute', ${stockMovements.createdAt})`;
  const [orders, moves, [held]] = await Promise.all([
    goneOrders(productId, wanted, timezone),
    db
      .select({
        reason: stockMovements.reason,
        note: stockMovements.note,
        day: sql<string>`to_char(${at} at time zone ${timezone}, 'Mon FMDD, YYYY')`,
        stamp: sql<string>`${at}::text`,
        by: users.name,
        pieces: sql<number>`sum(${stockMovements.change})::int`,
      })
      .from(stockMovements)
      .innerJoin(variants, eq(variants.id, stockMovements.variantId))
      .leftJoin(users, eq(users.id, stockMovements.userId))
      .where(
        and(
          eq(variants.productId, productId),
          inArray(stockMovements.variantId, wanted),
          inArray(stockMovements.reason, ["opening", "purchase", "damage", "adjustment"]),
        ),
      )
      .groupBy(stockMovements.reason, stockMovements.note, at, users.name)
      .having(sql`sum(${stockMovements.change}) <> 0`)
      .orderBy(sql`${at} desc`, stockMovements.reason),
    db
      .select({ stock: sql<number>`coalesce(sum(${variants.stock}), 0)::int` })
      .from(variants)
      .where(and(eq(variants.productId, productId), inArray(variants.id, wanted))),
  ]);
  const gone = orders.filter((row) => !row.waiting).map(line);
  const waiting = orders.filter((row) => row.waiting).map(line);
  const names = {
    opening: "Opening stock",
    purchase: "Stock received",
    damage: "Damaged / lost",
    adjustment: "Stock corrected",
  } as const;
  const of = (reasons: string[]): StoryMove[] =>
    moves
      .filter((move) => reasons.includes(move.reason))
      .map((move, index) => ({
        key: `${move.reason}:${move.stamp}:${index}`,
        day: move.day,
        what: move.note ?? (move.reason === "damage" && Number(move.pieces) > 0 ? "Put back" : names[move.reason as keyof typeof names]),
        by: move.by,
        pieces: Number(move.pieces),
      }));
  const pieces = (list: { pieces: number }[]) => list.reduce((sum, one) => sum + one.pieces, 0);
  const cameIn = of(["opening", "purchase"]);
  const lost = of(["damage"]);
  const corrected = of(["adjustment"]);
  return {
    gone,
    gonePieces: pieces(gone),
    waiting,
    waitingPieces: pieces(waiting),
    cameIn,
    cameInPieces: pieces(cameIn),
    lost,
    lostPieces: pieces(lost),
    corrected,
    correctedPieces: pieces(corrected),
    stock: Number(held?.stock ?? 0),
  };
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
