"use server";

import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { auditLog, customers, deliveryCompanies, orderItems, orders, products, riderHandovers, users, variants } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatDateTime, formatMoney, isUuid, orderName, plainNumber, text } from "@/lib/format";
import { lockedByPayout } from "@/lib/payouts";
import { cameBackUnsettled, cents, endTrip, goingCommission, riderCash } from "@/lib/riders";
import { manages } from "@/lib/roles";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import type { Company, OrderCard } from "../orders/order-actions";

// The office's side of the riders' cash: confirming what a rider says they
// handed over, saying it was not received, and writing down cash taken from
// a rider directly.

const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

// Whose word counts for a handover: the person the cash was given to, an
// Owner, or the System Admin.
const mayAnswer = (user: { id: string; role: Parameters<typeof manages>[0] }, toUserId: string | null) =>
  manages(user.role) || toUserId === user.id;
const NOT_YOURS = { error: "Only the person the cash was given to, an Owner or the System Admin can do that." };

// "Received": the cash a rider wrote down did arrive.
export async function confirmHandover(handoverId: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(handoverId))) return { error: "That handover no longer exists." };
  const [one] = await db.select().from(riderHandovers).where(eq(riderHandovers.id, handoverId));
  if (!one) return { error: "That handover no longer exists." };
  if (!mayAnswer(user, one.toUserId)) return NOT_YOURS;
  const [done] = await db
    .update(riderHandovers)
    .set({ confirmedAt: sql`now()`, confirmedByName: user.name })
    .where(and(eq(riderHandovers.id, handoverId), isNull(riderHandovers.confirmedAt)))
    .returning({ id: riderHandovers.id });
  if (done) {
    await audit(user, {
      area: "money",
      action: "rider.handover_confirmed",
      subject: one.riderName,
      summary: `Confirmed ${formatMoney(one.amount)} in cash received from the rider ${one.riderName} (given to ${one.toName})`,
    });
  }
  pagesChanged();
  return { ok: "Confirmed." };
}

// "Not received": the rider wrote down cash that did not arrive. The line
// goes, and the cash counts as with the rider again.
export async function rejectHandover(handoverId: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(handoverId))) return { error: "That handover no longer exists." };
  const [one] = await db.select().from(riderHandovers).where(eq(riderHandovers.id, handoverId));
  if (!one) return { error: "That handover no longer exists." };
  if (!mayAnswer(user, one.toUserId)) return NOT_YOURS;
  // One that was confirmed is only taken out again by an Owner or the
  // System Admin (it was written by mistake).
  if (one.confirmedAt && !manages(user.role)) {
    return { error: "It was already confirmed. Only an Owner or the System Admin can take it out again." };
  }
  // Cash a closed payout has counted stays as it was counted.
  const locked = one.confirmedAt ? await lockedByPayout(one.payoutId, "This cash") : null;
  if (locked) return { error: locked };
  const [gone] = await db
    .delete(riderHandovers)
    .where(eq(riderHandovers.id, handoverId))
    .returning({ id: riderHandovers.id });
  if (gone) {
    await audit(user, {
      area: "money",
      action: one.confirmedAt ? "rider.handover_removed" : "rider.handover_rejected",
      subject: one.riderName,
      summary: one.confirmedAt
        ? `Took out the confirmed handover of ${formatMoney(one.amount)} from the rider ${one.riderName} to ${one.toName}: the cash counts as with the rider again`
        : `Said the ${formatMoney(one.amount)} the rider ${one.riderName} wrote as given to ${one.toName} was not received: the cash counts as with the rider again`,
    });
  }
  pagesChanged();
  return { ok: "Done." };
}

// The final bill of a settled trip, shown once it is recorded.
export type Bill = {
  rider: string;
  // What the rider held: the cash of this trip and what was left from before.
  held: number;
  delivered: number;
  // Cancelled orders the rider was paid for, and how many were not.
  paid: number;
  unpaid: number;
  commission: number;
  // The cash that came to the office.
  amount: number;
  // Still with the rider after it (less than 0: owed to the rider).
  left: number;
};
export type ReceiveState = { error?: string; bill?: Bill } | null;

const CHANGED =
  "Something changed while this was open (a new delivery, or cash handed over). The list is up to date now: check it and confirm again.";

// "Receive cash": someone of the office takes the cash of a rider's trip
// and settles it. The rider keeps their commission out of the cash: their
// fee for each delivery, and for each cancelled order they brought back that
// the office chooses to pay. What is left comes to the office. It is
// confirmed at once, in the name of whoever took it.
export async function receiveCash(riderId: string, _state: ReceiveState, form: FormData): Promise<ReceiveState> {
  const user = await requireDesk();
  if (!isUuid(String(riderId))) return { error: "That rider no longer exists." };
  const raw = plainNumber(text(form, "amount"));
  const sum = raw ? Number(raw) : NaN;
  if (!Number.isFinite(sum) || sum < 0 || sum > 99_999_999) {
    return { error: "Enter the cash you received." };
  }
  const ids = (key: string) => [...new Set(form.getAll(key).map(String).filter(isUuid))].slice(0, 500);
  // The cancelled orders the pop-up listed, and the ones ticked "pay".
  const shown = ids("shown");
  const pay = new Set(ids("pay"));
  // What the pop-up showed as held and as commission: the bill must be the
  // one that was looked at.
  const seenHeld = Number(text(form, "held"));
  const seenCommission = Number(text(form, "commission"));
  const note = text(form, "note").replace(/[\u0000-\u001f]/g, " ").slice(0, 200) || null;
  const { timezone } = await getPrefs();
  const answer = await db.transaction(async (tx) => {
    // One handover of this rider at a time, so two can't count the same cash.
    const [rider] = await tx
      .select({ id: users.id, name: users.name, fee: users.riderFee })
      .from(users)
      .where(and(eq(users.id, riderId), eq(users.role, "rider")))
      .for("update");
    if (!rider) return { error: "That rider no longer exists." } as const;
    const [{ holds }, trip, cameBack] = [
      await riderCash(tx, rider.id),
      await goingCommission(tx, rider.id),
      await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.riderId, rider.id), cameBackUnsettled)),
    ];
    const unsettled = new Set(cameBack.map((one) => one.id));
    const settled = shown.filter((id) => unsettled.has(id));
    const fee = Number(rider.fee ?? 0);
    const paid = fee > 0 ? settled.filter((id) => pay.has(id)) : [];
    const commission = cents(trip.fees + fee * paid.length);
    if (
      !(Math.abs(seenHeld - holds) <= 0.005) ||
      !(Math.abs(seenCommission - commission) <= 0.005) ||
      settled.length !== shown.length
    ) {
      return { error: CHANGED } as const;
    }
    if (trip.count === 0 && settled.length === 0 && holds <= 0.004) {
      return { error: `${rider.name} has nothing to settle.` } as const;
    }
    // What is to come after the rider's pay. Nothing, when the pay is all
    // the cash (or more: the rest is owed to the rider).
    const due = Math.max(cents(holds - commission), 0);
    if (sum > due + 0.004) {
      return {
        error:
          due > 0
            ? `After the commission of ${rider.name} only ${formatMoney(due)} is to come.`
            : `After the commission of ${rider.name} no cash is to come: enter 0.`,
      } as const;
    }
    if (trip.count === 0 && settled.length === 0 && sum <= 0) {
      return { error: "Enter the cash you received, more than 0." } as const;
    }
    const [made] = await tx
      .insert(riderHandovers)
      .values({
        riderId: rider.id,
        riderName: rider.name,
        amount: sum.toFixed(2),
        commission: commission.toFixed(2),
        toUserId: user.id,
        toName: user.name,
        day: todayIn(timezone),
        note,
        createdByName: user.name,
        confirmedAt: sql`now()`,
        confirmedByName: user.name,
      })
      .returning({ id: riderHandovers.id });
    // Giving back the cash ends the rider's trip: what was delivered on it
    // goes with this handover, and so do the cancelled orders settled now.
    await endTrip(tx, rider.id, made.id);
    if (settled.length > 0) {
      await tx
        .update(orders)
        .set({
          riderCancelHandoverId: made.id,
          riderCancelPay:
            paid.length > 0
              ? sql`case when ${inArray(orders.id, paid)} then ${fee.toFixed(2)}::numeric end`
              : null,
        })
        .where(and(eq(orders.riderId, rider.id), inArray(orders.id, settled)));
    }
    const bill: Bill = {
      rider: rider.name,
      held: holds,
      delivered: trip.count,
      paid: paid.length,
      unpaid: settled.length - paid.length,
      commission,
      amount: cents(sum),
      left: cents(holds - commission - sum),
    };
    return { bill } as const;
  });
  if ("error" in answer) {
    pagesChanged();
    return { error: answer.error };
  }
  const { bill } = answer;
  const parts = [
    `${bill.delivered} ${bill.delivered === 1 ? "delivery" : "deliveries"}`,
    ...(bill.paid > 0 ? [`${bill.paid} cancelled paid`] : []),
    ...(bill.unpaid > 0 ? [`${bill.unpaid} cancelled not paid`] : []),
  ];
  await audit(user, {
    area: "money",
    action: "rider.cash_received",
    subject: bill.rider,
    summary:
      `Received ${formatMoney(bill.amount)} in cash from the rider ${bill.rider}; ` +
      `the rider kept ${formatMoney(bill.commission)} as commission (${parts.join(", ")})` +
      (bill.left > 0.004 ? `; ${formatMoney(bill.left)} is still with the rider` : "") +
      (bill.left < -0.004 ? `; ${formatMoney(-bill.left)} is owed to the rider` : "") +
      (note ? `: ${note}` : ""),
  });
  pagesChanged();
  return { bill };
}

/* ---------- An order that is with a rider: what the rider did, and the office's corrections ---------- */

// How far ahead a delivery can be put (the same as on the rider's screen).
const SCHEDULE_DAYS = 14;
const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  });
// The days from tomorrow on that a delivery can be put on.
function daysFromTomorrow(timezone: string) {
  const start = new Date(todayIn(timezone) + "T00:00:00Z").getTime();
  return Array.from({ length: SCHEDULE_DAYS }, (_, index) =>
    new Date(start + (index + 1) * 86_400_000).toISOString().slice(0, 10),
  );
}

const withRider = ["confirmed", "packed", "shipped"] as const;

export type RiderOrderStory = {
  // The order as the usual pop-up of an order takes it (to give it to
  // another rider, mark it delivered or cancel it), and its companies.
  card: OrderCard;
  companies: Company[];
  phone: string | null;
  // Where it stands with the rider.
  state: "pick" | "out" | "failed" | "later";
  given: string | null;
  picked: string | null;
  failed: { at: string; note: string } | null;
  later: { day: string; words: string } | null;
  // When the rider wrote to the customer on WhatsApp (first, second number).
  messaged: string | null;
  messaged2: string | null;
  // The days it can be scheduled for.
  days: { day: string; words: string }[];
  // What was done to the order, the latest first.
  history: { at: string; who: string; summary: string }[];
};

// Everything the pop-up of an order on the Riders page shows.
export async function riderOrderStory(orderId: string): Promise<RiderOrderStory | { error: string }> {
  await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const { timezone, currency } = await getPrefs();
  const [order] = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      payment: orders.payment,
      codAmount: orders.codAmount,
      total: orders.total,
      refundBase: orders.refundBase,
      exchangeOfId: orders.exchangeOfId,
      city: orders.city,
      area: orders.area,
      riderId: orders.riderId,
      riderName: orders.riderName,
      riderCash: orders.riderCash,
      riderNote: orders.riderNote,
      riderFailedAt: orders.riderFailedAt,
      riderMessagedAt: orders.riderMessagedAt,
      riderMessaged2At: orders.riderMessaged2At,
      later: sql<string | null>`case when ${orders.riderScheduledFor} > (now() at time zone ${timezone})::date then ${orders.riderScheduledFor}::text end`,
      portalAt: orders.portalAt,
      dispatchedAt: orders.dispatchedAt,
      deliveredAt: orders.deliveredAt,
      deliveryCharge: orders.deliveryCharge,
      packedAt: orders.packedAt,
      packedByName: orders.packedByName,
      packHoldAt: orders.packHoldAt,
      packHoldByName: orders.packHoldByName,
      customer: customers.name,
      phone: customers.phone,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(and(eq(orders.id, orderId), isNotNull(orders.riderId), inArray(orders.status, [...withRider])));
  if (!order) return { error: "This order is no longer with a rider." };
  const [items, companies, history] = await Promise.all([
    db
      .select({ quantity: orderItems.quantity, product: products.name, size: variants.size, color: variants.color })
      .from(orderItems)
      .innerJoin(variants, eq(variants.id, orderItems.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(products.name)),
    db
      .select({
        id: deliveryCompanies.id,
        name: deliveryCompanies.name,
        rate: deliveryCompanies.rate,
        openedFee: deliveryCompanies.openedFee,
      })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.active, true))
      .orderBy(asc(deliveryCompanies.name)),
    db
      .select({ at: auditLog.at, who: auditLog.userName, summary: auditLog.summary })
      .from(auditLog)
      .where(eq(auditLog.orderId, orderId))
      .orderBy(desc(auditLog.at))
      .limit(40),
  ]);
  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : null);
  const owes = order.payment === "cod" || order.exchangeOfId !== null;
  const name = orderName(order.ref, order.number);
  return {
    card: {
      id: order.id,
      number: order.number,
      name,
      customer: order.customer,
      phone: order.phone,
      stage: order.status === "shipped" ? "dispatched" : "portal",
      status: order.status,
      exchangedWith: null,
      place: [order.city, order.area].filter(Boolean).join(" · "),
      contents: items
        .map((item) => `${item.product}: ${[item.quantity, item.size, item.color].filter(Boolean).join(" ")}`)
        .join(" · "),
      cod: owes ? formatMoney(order.codAmount, currency) : "Paid",
      paid: Number(order.refundBase ?? (owes ? order.codAmount : order.total)),
      exchangeOf: null,
      missing: 0,
      company: order.riderName ? `Rider · ${order.riderName}` : null,
      companyId: null,
      riderId: order.riderId,
      rider: order.riderName,
      riderCash: order.riderCash === null ? null : Number(order.riderCash),
      riderNote: order.riderFailedAt ? order.riderNote || "no reason given" : null,
      codDue: owes ? Number(order.codAmount) : 0,
      portalAt: when(order.portalAt),
      dispatchedAt: when(order.dispatchedAt),
      deliveredAt: when(order.deliveredAt),
      deliveryCharge: order.deliveryCharge === null ? null : Number(order.deliveryCharge),
      packing: {
        packedAt: order.packedAt
          ? `${when(order.packedAt)}${order.packedByName ? ` by ${order.packedByName}` : ""}`
          : null,
        holdAt: order.packHoldAt
          ? `since ${when(order.packHoldAt)}${order.packHoldByName ? ` by ${order.packHoldByName}` : ""}`
          : null,
      },
    },
    companies: companies.map((company) => ({
      id: company.id,
      name: company.name,
      rate: Number(company.rate),
      openedFee: Number(company.openedFee),
    })),
    phone: order.phone,
    state: order.riderFailedAt ? "failed" : order.later ? "later" : order.status === "shipped" ? "out" : "pick",
    given: when(order.portalAt),
    picked: order.status === "shipped" ? when(order.dispatchedAt) : null,
    failed: order.riderFailedAt
      ? { at: formatDateTime(order.riderFailedAt, timezone), note: order.riderNote || "no reason given" }
      : null,
    later: order.later ? { day: order.later, words: dayWords(order.later) } : null,
    messaged: when(order.riderMessagedAt),
    messaged2: when(order.riderMessaged2At),
    days: daysFromTomorrow(timezone).map((day) => ({ day, words: dayWords(day) })),
    history: history.map((line) => ({
      at: formatDateTime(line.at, timezone),
      who: line.who,
      summary: line.summary,
    })),
  };
}

class NotThere extends Error {}

// The order, held still while the office corrects it: it must still be
// with a rider and not delivered.
async function riderOrder(tx: Tx, orderId: string) {
  const [order] = await tx
    .select({
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      rider: orders.riderName,
      failedAt: orders.riderFailedAt,
      note: orders.riderNote,
      day: orders.riderScheduledFor,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), isNotNull(orders.riderId), inArray(orders.status, [...withRider])))
    .for("update");
  if (!order) throw new NotThere();
  return { ...order, name: orderName(order.ref, order.number), rider: order.rider ?? "the rider" };
}
const GONE = { error: "This order is no longer with a rider. Look at the list again." };

// The rider said the order could not be delivered, and that was not so (or
// is settled): the report is taken off, and the order is out for delivery
// again.
export async function officeClearsFailed(orderId: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  let done: { name: string; rider: string; note: string | null } | null = null;
  try {
    await db.transaction(async (tx) => {
      const order = await riderOrder(tx, orderId);
      if (!order.failedAt) return;
      await tx.update(orders).set({ riderFailedAt: null, riderNote: null }).where(eq(orders.id, orderId));
      done = { name: order.name, rider: order.rider, note: order.note };
    });
  } catch (err) {
    if (err instanceof NotThere) {
      pagesChanged();
      return GONE;
    }
    throw err;
  }
  const cleared = done as { name: string; rider: string; note: string | null } | null;
  if (cleared) {
    await audit(user, {
      area: "orders",
      action: "order.rider_failed_cleared",
      subject: `Order ${cleared.name}`,
      summary: `Took off ${cleared.rider}'s report that it could not be delivered${cleared.note ? ` (${cleared.note})` : ""}: it is out for delivery again`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: "The report is taken off." };
}

// The office puts the delivery on another day (the customer asked for it),
// or, with no day, back on today's list. A day settles a failed try, as it
// does when the rider sets it.
export async function officeSchedules(orderId: string, dayTyped: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const day = String(dayTyped ?? "");
  const { timezone } = await getPrefs();
  if (day && (!realDay(day) || !daysFromTomorrow(timezone).includes(day))) {
    return { error: "Choose a day from tomorrow on, within two weeks." };
  }
  let done: { name: string; rider: string; was: string | null } | null = null;
  try {
    await db.transaction(async (tx) => {
      const order = await riderOrder(tx, orderId);
      await tx
        .update(orders)
        .set({ riderScheduledFor: day || null, ...(day ? { riderFailedAt: null, riderNote: null } : {}) })
        .where(eq(orders.id, orderId));
      done = { name: order.name, rider: order.rider, was: order.day };
    });
  } catch (err) {
    if (err instanceof NotThere) {
      pagesChanged();
      return GONE;
    }
    throw err;
  }
  const set = done as { name: string; rider: string; was: string | null } | null;
  if (set && (day || null) !== set.was) {
    await audit(user, {
      area: "orders",
      action: "order.rider_scheduled",
      subject: `Order ${set.name}`,
      summary: day
        ? `Scheduled the delivery with ${set.rider} for ${dayWords(day)} (set by the office)`
        : `Put the delivery with ${set.rider} back on today's list (set by the office)`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: day ? "Scheduled." : "Back on today's list." };
}

// The rider marked the parcel picked up by mistake: it is back with the
// orders they still have to pick up.
export async function officeUndoesPickup(orderId: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  let done: { name: string; rider: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const order = await riderOrder(tx, orderId);
      if (order.status !== "shipped") return;
      await tx
        .update(orders)
        .set({ status: "confirmed", dispatchedAt: null, riderFailedAt: null, riderNote: null })
        .where(eq(orders.id, orderId));
      done = { name: order.name, rider: order.rider };
    });
  } catch (err) {
    if (err instanceof NotThere) {
      pagesChanged();
      return GONE;
    }
    throw err;
  }
  const back = done as { name: string; rider: string } | null;
  if (back) {
    await audit(user, {
      area: "orders",
      action: "order.steps_undone",
      subject: `Order ${back.name}`,
      summary: `Moved back to "to pick up" with ${back.rider}: it had been marked picked up`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: "Back to the orders to pick up." };
}
