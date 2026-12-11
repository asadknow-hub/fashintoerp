"use server";

import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { orders, ownAwbPrints, settings } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid, orderName } from "@/lib/format";
import { OWN_AWB_MOST, type OwnAwbChoice, ownAwbChoices, type Shipper, shipper } from "@/lib/own-awb";
import { packableIds } from "@/lib/packable";
import { type Role } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";

// "Create AWB" on the Order Board: our own airway bills, for the parcels
// our own riders deliver. The pop-up lists the orders one can be made for;
// the labels themselves open on a page of their own, ready to print.

// Who may change what the labels say about the shipper: the people who run
// the business, and the Logistics Manager whose labels they are.
const setsShipper = (role: Role) => role === "admin" || role === "owner" || role === "logistics";

export type OwnAwbState = {
  shipper: Shipper;
  canEdit: boolean;
  orders: OwnAwbChoice[];
  // Which orders can be packed from what is on the shelf, and which cannot.
  ready: string[];
  short: string[];
};

export async function ownAwbState(): Promise<OwnAwbState> {
  const user = await requireDesk();
  const { timezone } = await getPrefs();
  const [from, list, pack] = await Promise.all([shipper(), ownAwbChoices(timezone), packableIds()]);
  return { shipper: from, canEdit: setsShipper(user.role), orders: list, ready: pack.ready, short: pack.short };
}

// The phone number and address printed on every label as the shipper's.
export async function saveShipper(phoneTyped: string, addressTyped: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!setsShipper(user.role)) return { error: "Only an Owner or the Logistics Manager can change this." };
  const phone = String(phoneTyped ?? "").replace(/\s+/g, " ").trim();
  const address = String(addressTyped ?? "").replace(/\s+/g, " ").trim();
  if (phone.length > 40) return { error: "That phone number is too long." };
  if (phone && !/^[0-9+() -]+$/.test(phone)) return { error: "A phone number has only digits, spaces and + ( ) -." };
  if (address.length > 160) return { error: "Keep the address under 160 letters, so it fits on the label." };
  await db
    .update(settings)
    .set({ shipperPhone: phone || null, shipperAddress: address || null })
    .where(eq(settings.id, 1));
  await audit(user, {
    area: "settings",
    action: "settings.shipper",
    subject: "Airway bill shipper",
    summary: `Set the shipper on our airway bills: tel ${phone || "none"}, address ${address || "the usual one"}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Makes the airway bills of the ticked orders: notes on each that its label
// was made, and gives back where the labels are, to open and print.
export async function createOwnAwb(orderIds: string[]): Promise<{ error: string } | { url: string; count: number }> {
  const user = await requireDesk();
  const ids = Array.isArray(orderIds) ? [...new Set(orderIds.map(String).filter(isUuid))] : [];
  if (ids.length === 0) return { error: "Tick at least one order." };
  if (ids.length > OWN_AWB_MOST) {
    return { error: `That is more than ${OWN_AWB_MOST} labels at once. Untick some and make the rest after.` };
  }
  let made: { id: string; number: number; ref: string | null }[];
  try {
    made = await db.transaction(async (tx) => {
      const done = await tx
        .update(orders)
        .set({ ownAwbAt: sql`now()`, ownAwbByName: user.name })
        .where(sql`${inArray(orders.id, ids)} and ${orders.status} <> 'cancelled'`)
        .returning({ id: orders.id, number: orders.number, ref: orders.trackingNumber });
      // Each print is kept, so an order can say every time its label was made.
      if (done.length > 0) {
        await tx.insert(ownAwbPrints).values(done.map((order) => ({ orderId: order.id, byName: user.name })));
      }
      return done;
    });
  } catch (err) {
    console.error("Create AWB failed", err);
    return { error: "The labels could not be made. Check the connection and try again." };
  }
  if (made.length === 0) return { error: "These orders are no longer there. Look at the list again." };
  const done = new Set(made.map((order) => order.id));
  const kept = ids.filter((id) => done.has(id));
  const names = made
    .sort((a, b) => a.number - b.number)
    .map((order) => orderName(order.ref, order.number));
  await audit(user, {
    area: "orders",
    action: "orders.own_awb",
    subject: "Create AWB",
    summary: `Made our own airway ${names.length === 1 ? "bill" : "bills"} for ${names.length} ${names.length === 1 ? "order" : "orders"}: ${names.join(", ")}`,
    orderId: made.length === 1 ? made[0].id : null,
  });
  pagesChanged();
  return { url: `/awb?ids=${kept.join(",")}`, count: kept.length };
}

// "Delete AWB" in the pop-ups: forgets that the order's label was ever made
// (when, by whom, each time). The order is as if no airway bill had been
// printed for it; one can be made again any time.
export async function deleteOwnAwb(orderId: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(orderId)) return { error: "Order not found." };
  let gone: { number: number; ref: string | null; times: number } | null = null;
  try {
    gone = await db.transaction(async (tx) => {
      const [order] = await tx
        .select({ number: orders.number, ref: orders.trackingNumber, at: orders.ownAwbAt })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) return null;
      const prints = await tx.delete(ownAwbPrints).where(eq(ownAwbPrints.orderId, orderId)).returning({ id: ownAwbPrints.id });
      if (!order.at && prints.length === 0) return null;
      await tx.update(orders).set({ ownAwbAt: null, ownAwbByName: null }).where(eq(orders.id, orderId));
      return { number: order.number, ref: order.ref, times: Math.max(prints.length, 1) };
    });
  } catch (err) {
    console.error("Delete AWB failed", err);
    return { error: "Not deleted. Check the connection and try again." };
  }
  if (!gone) {
    pagesChanged();
    return { error: "This order has no printed airway bill any more." };
  }
  await audit(user, {
    area: "orders",
    action: "order.own_awb_deleted",
    subject: `Order ${orderName(gone.ref, gone.number)}`,
    summary: `Deleted our airway bill's record (it was printed ${gone.times === 1 ? "once" : `${gone.times} times`})`,
    orderId,
  });
  pagesChanged();
  return { ok: "The airway bill was deleted." };
}

// The orders one of our labels can be printed for: with one of our riders
// and not delivered yet, or still New (the ones Create AWB lists).
const printable = or(
  and(isNotNull(orders.riderId), inArray(orders.status, ["new", "confirmed", "packed", "shipped"])),
  eq(orders.status, "new"),
);
const NO_PHONE =
  "The shipper's phone is not set yet. Press Create AWB on the Order Board and save it there first.";

// "Print" beside the AWB in an order's pop-up: the label of that one order.
export async function printOwnAwb(orderId: string): Promise<{ error: string } | { url: string; count: number }> {
  await requireDesk();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const [from, [order]] = await Promise.all([
    shipper(),
    db.select({ id: orders.id }).from(orders).where(and(eq(orders.id, orderId), printable)),
  ]);
  if (!order) return { error: "Our airway bill can no longer be printed for this order." };
  if (!from.phone) return { error: NO_PHONE };
  return createOwnAwb([orderId]);
}

// "Print AWB" on the Order Board's New list: the labels of the orders ticked
// there, in the order they were ticked in the list.
export async function printOwnAwbs(orderIds: string[]): Promise<{ error: string } | { url: string; count: number }> {
  await requireDesk();
  const ids = Array.isArray(orderIds) ? [...new Set(orderIds.map(String).filter(isUuid))] : [];
  if (ids.length === 0) return { error: "Tick at least one order." };
  if (ids.length > OWN_AWB_MOST) {
    return { error: `That is more than ${OWN_AWB_MOST} labels at once. Untick some and print the rest after.` };
  }
  const [from, found] = await Promise.all([
    shipper(),
    db.select({ id: orders.id }).from(orders).where(and(inArray(orders.id, ids), printable)),
  ]);
  if (!from.phone) return { error: NO_PHONE };
  const still = new Set(found.map((order) => order.id));
  const kept = ids.filter((id) => still.has(id));
  if (kept.length === 0) return { error: "These orders have moved on. Look at the list again." };
  return createOwnAwb(kept);
}
