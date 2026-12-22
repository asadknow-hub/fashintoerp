import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { orderItems, orders } from "@/db/schema";
import { orderName } from "@/lib/format";
import { forgetKept, undoExchange } from "@/lib/held-pieces";
import { noShort } from "@/lib/rider-short";
import { changeStock, StockError } from "@/lib/stock";

// Cancelling an order, wherever it is done from: "Cancel Order" on the
// board and the order page, and "Receive cash" on the Riders page, where the
// office says what became of each order a rider had.

// An order that is moved by hand is no part of an AWB export that waits to
// be confirmed: put back to New later, it is a plain New order.
export const notInExport = { awbExportedAt: null, awbExportedByName: null, awbCompanyId: null };

// Lines are always taken in the same order, so two changes of the same
// pieces can't wait on each other.
export const inStockOrder = <T extends { variantId: string; id: string }>(items: T[]) =>
  [...items].sort((a, b) => a.variantId.localeCompare(b.variantId) || a.id.localeCompare(b.id));

// The name of the order that replaced this one in an exchange, if there is
// one that was not cancelled.
export async function liveExchange(tx: Tx, orderId: string) {
  const [next] = await tx
    .select({ number: orders.number, ref: orders.trackingNumber })
    .from(orders)
    .where(and(eq(orders.exchangeOfId, orderId), ne(orders.status, "cancelled")))
    .limit(1);
  return next ? orderName(next.ref, next.number) : null;
}

type Open = { number: number; ref: string | null; dispatchedAt: Date | null; exchangeOfId: string | null };

// Cancels an order that is on its way (new, in the portal or with a rider,
// dispatched): not a delivered or a closed one. The caller holds the order
// still and has checked that. Before the parcel left, its pieces never went
// anywhere and go straight back into stock; after that they are on their way
// back, and are put back one by one on the order page once they arrive.
// `fee`: what a delivery company charges for a parcel the customer opened.
// Answers whether the parcel had left.
export async function cancelOpen(tx: Tx, userId: string, orderId: string, order: Open, fee: string | null) {
  const out = order.dispatchedAt !== null;
  if (!out) {
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId)).for("update");
    for (const item of inStockOrder(items)) {
      // A piece that was already put back or thrown away is settled.
      if (item.backState === "stock" || item.backState === "discarded") continue;
      await changeStock(tx, {
        variantId: item.variantId,
        change: item.quantity,
        reason: "cancelled",
        note: `Order ${orderName(order.ref, order.number)}`,
        orderId,
        userId,
      });
      await tx.update(orderItems).set({ backState: "stock", backAt: sql`now()` }).where(eq(orderItems.id, item.id));
    }
  }
  await tx
    .update(orders)
    .set({ status: "cancelled", cancelledAt: sql`now()`, cancelFee: fee, ...notInExport })
    .where(eq(orders.id, orderId));
  await forgetKept(tx, orderId);
  // A cancelled exchange brings nothing back from the order it replaced.
  if (order.exchangeOfId) await undoExchange(tx, orderId, order.exchangeOfId);
  return out;
}

// An order a rider marked as delivered that in truth did not stay with the
// customer (cancelled at the door): it is cancelled, the cash and the pay
// written for the delivery go, and its pieces are on their way back. Not for
// one that was exchanged since, or whose pieces already came back: there the
// money and the stock are settled. The caller holds the order still.
export async function cancelDelivered(tx: Tx, orderId: string, order: Open) {
  const name = orderName(order.ref, order.number);
  const swapped = await liveExchange(tx, orderId);
  const [settled] = await tx
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.backState, ["stock", "discarded"])))
    .limit(1);
  if (swapped || settled) {
    throw new StockError(
      swapped
        ? `Order ${name} was exchanged with ${swapped}, so it has to stay delivered here. Correct it on the order.`
        : `Pieces of Order ${name} have already come back, so it has to stay delivered here. Correct it on the order.`,
    );
  }
  await forgetKept(tx, orderId);
  await tx
    .update(orders)
    .set({
      status: "cancelled",
      cancelledAt: sql`now()`,
      cancelFee: null,
      dispatchedAt: sql`coalesce(${orders.dispatchedAt}, now())`,
      deliveredAt: null,
      deliveryCharge: null,
      riderCash: null,
      ...noShort,
      riderFailedAt: null,
      riderNote: null,
      riderScheduledFor: null,
      ...notInExport,
    })
    .where(eq(orders.id, orderId));
  if (order.exchangeOfId) await undoExchange(tx, orderId, order.exchangeOfId);
}
