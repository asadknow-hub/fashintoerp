import "server-only";
import { and, eq, sql } from "drizzle-orm";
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
    .returning({ sku: variants.sku, stock: variants.stock });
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
    note: input.note ?? null,
    userId: input.userId ?? null,
    orderId: input.orderId ?? null,
  });
  return updated.stock;
}

// Of the pieces just taken, how many were not there: the stock after taking
// them is below zero by that many (at most all of them).
export const piecesShort = (taken: number, stockAfter: number | null) =>
  stockAfter === null ? 0 : Math.min(taken, Math.max(0, -stockAfter));
