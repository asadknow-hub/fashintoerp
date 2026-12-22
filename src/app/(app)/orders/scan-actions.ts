"use server";

import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders } from "@/db/schema";
import { audit, orderSubject } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { printToChoose } from "@/lib/awb";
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
    } else if ((await printToChoose(tx, [order.id])).has(order.id)) {
      done = { error: `${who}: the print is not chosen yet. Ask the customer, then set it on the order.`, name };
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

// "This can't be packed" in Scan to pack (the pop-up is red then): the
// parcel that is scanned goes on hold for packing, by the one who scanned
// it. One that was marked as packed is no longer (packed or on hold, never
// both). One that has gone out, or should not go out, says so instead.
export async function scanCannotPack(codeTyped: string): Promise<Scanned> {
  const user = await requireDesk();
  const typed = String(codeTyped ?? "").trim().slice(0, 40);
  if (!typed) return { error: "Nothing was scanned." };
  const number = orderOfOwnAwb(typed);
  let done: Scanned = { error: "Not saved." };
  let held: { id: string; wasPacked: boolean } | null = null;
  await db.transaction(async (tx) => {
    const found = await tx
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        packedAt: orders.packedAt,
        packHoldAt: orders.packHoldAt,
        packHoldByName: orders.packHoldByName,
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
      done = { error: `${who} is ${order.status}: nothing to hold.`, name };
    } else if (order.status === "shipped" || order.status === "delivered") {
      done = {
        error: `${who} has already ${order.status === "delivered" ? "been delivered" : "gone out"}: it cannot go on hold.`,
        name,
      };
    } else if (order.packHoldAt) {
      done = {
        note: `${who} is already on hold for packing${order.packHoldByName ? ` (by ${order.packHoldByName})` : ""}.`,
        name,
      };
    } else {
      const wasPacked = order.packedAt !== null;
      await tx
        .update(orders)
        .set({ packHoldAt: sql`now()`, packHoldByName: user.name, packedAt: null, packedByName: null })
        .where(eq(orders.id, order.id));
      held = { id: order.id, wasPacked };
      done = {
        ok: wasPacked
          ? `${who} is on hold for packing (it is no longer marked as packed).`
          : `${who} is on hold for packing.`,
        name,
      };
    }
  });
  const saved = held as { id: string; wasPacked: boolean } | null;
  if (saved) {
    await audit(user, {
      area: "orders",
      action: "order.pack_hold",
      subject: await orderSubject(saved.id),
      summary: saved.wasPacked
        ? "Put on hold for packing (scanned as can't be packed), and no longer marked as packed"
        : "Put on hold for packing (scanned as can't be packed)",
      orderId: saved.id,
    });
    pagesChanged();
  }
  return done;
}
