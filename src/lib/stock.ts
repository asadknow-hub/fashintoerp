import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { stockMovements, variants } from "@/db/schema";

export class StockError extends Error {}

type Reason = (typeof stockMovements.reason.enumValues)[number];

// The one place stock numbers change. Updates the count and writes a history
// line together.
//
// Stock can't be taken below zero by hand (damage, a batch taken out again).
// An order can: it may be taken for pieces that are not there yet ("short"),
// and the stock number then goes below zero by what is owed. Stock that
// comes in later fills that first: 10 pieces received on -2 leave 8.
//
// Returns the stock after the change.
export async function changeStock(
  tx: Tx,
  input: {
    variantId: string;
    change: number;
    reason: Reason;
    note?: string | null;
    userId?: string | null;
    orderId?: string | null;
    // The pieces are for an order: they may be more than there are.
    short?: boolean;
    // What one of them cost, when it is not what the product costs today
    // (kept only for pieces that were damaged or lost).
    unitCost?: string | null;
  },
) {
  if (input.change === 0) return null;
  const [updated] = await tx
    .update(variants)
    .set({ stock: sql`${variants.stock} + ${input.change}` })
    .where(
      and(
        eq(variants.id, input.variantId),
        // Adding is always fine; taking out has to leave zero or more.
        input.change > 0 || input.short
          ? undefined
          : sql`${variants.stock} + ${input.change} >= 0`,
      ),
    )
    .returning({ sku: variants.sku, stock: variants.stock, cost: variants.cost });
  if (!updated) {
    const [current] = await tx
      .select({ sku: variants.sku, stock: variants.stock })
      .from(variants)
      .where(eq(variants.id, input.variantId));
    throw new StockError(
      current
        ? current.stock > 0
          ? `Not enough stock for ${current.sku} (only ${current.stock} left).`
          : `Not enough stock for ${current.sku} (none left).`
        : "That item no longer exists.",
    );
  }
  await tx.insert(stockMovements).values({
    variantId: input.variantId,
    change: input.change,
    reason: input.reason,
    unitCost:
      input.reason !== "damage"
        ? null
        : input.unitCost !== undefined
          ? input.unitCost
          : Number(updated.cost) > 0
            ? updated.cost
            : null,
    note: input.note ?? null,
    userId: input.userId ?? null,
    orderId: input.orderId ?? null,
  });
  return updated.stock;
}

// Puts pieces back that were taken off as damaged or lost: typed by mistake,
// found again, or of a batch that is no longer there. The last ones taken off
// go back first, each at what it was written off for, so that in the reports
// nothing of the loss is left. Returns how many there were to put back (at
// most `pieces`); more than was ever taken off is not put back, and `keep`
// of them stay written off.
export async function putBackDamaged(
  tx: Tx,
  input: { variantId: string; pieces: number; keep?: number; note?: string | null; userId?: string | null },
) {
  if (input.pieces <= 0) return 0;
  const rows = await tx
    .select({ change: stockMovements.change, cost: stockMovements.unitCost })
    .from(stockMovements)
    .where(and(eq(stockMovements.variantId, input.variantId), eq(stockMovements.reason, "damage")))
    .orderBy(asc(stockMovements.createdAt), asc(stockMovements.change));
  // The pieces that are still written off, the last ones at the end.
  const gone: { pieces: number; cost: string | null }[] = [];
  const takeLast = (pieces: number, each?: (pieces: number, cost: string | null) => void) => {
    for (let left = pieces; left > 0 && gone.length > 0; ) {
      const last = gone[gone.length - 1];
      const some = Math.min(left, last.pieces);
      each?.(some, last.cost);
      last.pieces -= some;
      left -= some;
      if (last.pieces === 0) gone.pop();
    }
  };
  for (const row of rows) {
    if (row.change < 0) gone.push({ pieces: -row.change, cost: row.cost });
    else takeLast(row.change);
  }
  const there = -rows.reduce((sum, row) => sum + row.change, 0) - (input.keep ?? 0);
  const back = new Map<string | null, number>();
  takeLast(Math.min(input.pieces, there), (pieces, cost) => back.set(cost, (back.get(cost) ?? 0) + pieces));
  let total = 0;
  for (const [unitCost, pieces] of back) {
    await changeStock(tx, {
      variantId: input.variantId,
      change: pieces,
      reason: "damage",
      note: input.note,
      userId: input.userId,
      unitCost,
    });
    total += pieces;
  }
  return total;
}

// Of the pieces just taken, how many were not there: the stock after taking
// them is below zero by that many (at most all of them).
export const piecesShort = (taken: number, stockAfter: number | null) =>
  stockAfter === null ? 0 : Math.min(taken, Math.max(0, -stockAfter));
