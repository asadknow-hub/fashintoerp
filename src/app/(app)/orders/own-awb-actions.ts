"use server";

import { eq, inArray, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { orders, settings } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid, orderName } from "@/lib/format";
import { OWN_AWB_MOST, type OwnAwbChoice, ownAwbChoices, type Shipper, shipper } from "@/lib/own-awb";
import { type Role } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";

// "Create AWB" on the Order Board: our own airway bills, for the parcels
// our own riders deliver. The pop-up lists the orders one can be made for;
// the labels themselves open on a page of their own, ready to print.

// Who may change what the labels say about the shipper: the people who run
// the business, and the Logistics Manager whose labels they are.
const setsShipper = (role: Role) => role === "admin" || role === "owner" || role === "logistics";

export type OwnAwbState = { shipper: Shipper; canEdit: boolean; orders: OwnAwbChoice[] };

export async function ownAwbState(): Promise<OwnAwbState> {
  const user = await requireDesk();
  const { timezone } = await getPrefs();
  const [from, list] = await Promise.all([shipper(), ownAwbChoices(timezone)]);
  return { shipper: from, canEdit: setsShipper(user.role), orders: list };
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
    made = await db
      .update(orders)
      .set({ ownAwbAt: sql`now()`, ownAwbByName: user.name })
      .where(sql`${inArray(orders.id, ids)} and ${orders.status} <> 'cancelled'`)
      .returning({ id: orders.id, number: orders.number, ref: orders.trackingNumber });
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
