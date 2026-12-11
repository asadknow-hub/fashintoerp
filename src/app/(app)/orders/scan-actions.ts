"use server";

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders } from "@/db/schema";
import { audit, orderSubject } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { orderName, orderOfOwnAwb } from "@/lib/format";
import type { Scanned } from "@/lib/scan";

// "Scan to pack" on the Order Board: the barcode of our own airway bill is
// scanned once the parcel is packed, and the order is marked as packed, by
// the one who scanned it. A parcel whose packing was on hold is packed all
// the same: scanning it is how it comes off hold. A parcel that should not
// go out (cancelled, returned) says so instead.
export async function scanPack(codeTyped: string): Promise<Scanned> {
  const user = await requireDesk();
  const typed = String(codeTyped ?? "").trim().slice(0, 40);
  if (!typed) return { error: "Nothing was scanned." };
  // The barcode's own number, or the order's name typed by hand.
  const number = orderOfOwnAwb(typed);
  let done: Scanned = { error: "Not saved." };
  let packed: { id: string; name: string; held: boolean } | null = null;
  await db.transaction(async (tx) => {
    const found = await tx
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        packedAt: orders.packedAt,
        packedByName: orders.packedByName,
        packHoldAt: orders.packHoldAt,
        customer: customers.name,
      })
      .from(orders)
      .leftJoin(customers, eq(customers.id, orders.customerId))
      .where(
        number !== null && number <= 2_000_000_000
          ? eq(orders.number, number)
          : sql`lower(btrim(${orders.trackingNumber})) = ${typed.toLowerCase()}`,
      )
      .limit(2)
      .for("update", { of: orders });
    if (found.length === 0) {
      done = { error: `No order has the number ${typed}.` };
      return;
    }
    if (found.length > 1) {
      done = { error: `More than one order is called ${typed}: scan its barcode instead.` };
      return;
    }
    const order = found[0];
    const name = orderName(order.ref, order.number);
    const who = order.customer ? `${name} · ${order.customer}` : name;
    if (order.status === "cancelled" || order.status === "returned") {
      done = { error: `${who} is ${order.status}: do not send it.`, name };
    } else if (order.status === "shipped" || order.status === "delivered") {
      done = {
        note: `${who} has already ${order.status === "delivered" ? "been delivered" : "gone out"}.`,
        name,
      };
    } else if (order.packedAt) {
      done = { note: `${who} is already packed${order.packedByName ? ` (by ${order.packedByName})` : ""}.`, name };
    } else {
      // (Packed or on hold, never both: the hold ends here.)
      const held = order.packHoldAt !== null;
      await tx
        .update(orders)
        .set({ packedAt: sql`now()`, packedByName: user.name, packHoldAt: null, packHoldByName: null })
        .where(eq(orders.id, order.id));
      packed = { id: order.id, name, held };
      done = { ok: held ? `${who} is packed (it was on hold for packing).` : `${who} is packed.`, name };
    }
  });
  const saved = packed as { id: string; name: string; held: boolean } | null;
  if (saved) {
    await audit(user, {
      area: "orders",
      action: "order.packed",
      subject: await orderSubject(saved.id),
      summary: saved.held ? "Marked as packed (scanned), and taken off hold for packing" : "Marked as packed (scanned)",
      orderId: saved.id,
    });
    pagesChanged();
  }
  return done;
}
