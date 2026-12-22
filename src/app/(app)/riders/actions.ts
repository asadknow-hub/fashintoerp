"use server";

import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { auditLog, customers, deliveryCompanies, orderItems, orderNotes, orders, products, riderHandovers, users, variants } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk, requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatDateTime, formatMoney, isUuid, orderName, pieceWords, plainNumber, starWords, text } from "@/lib/format";
import { giftWords } from "@/lib/gift";
import { paidOnFirstOrderIs, paidOnThisOrderWillBe } from "@/lib/held-pieces";
import { cancelDelivered, cancelOpen, notInExport } from "@/lib/order-close";
import { missingCash, noShort, shortAfterCash, type ShortDecision, shortUndecided } from "@/lib/rider-short";
import { cameBackUnsettled, cents, endTrip, goingCommission, onGoingTrip, riderCash } from "@/lib/riders";
import { manages } from "@/lib/roles";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { StockError } from "@/lib/stock";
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
  const [gone] = await db
    .delete(riderHandovers)
    .where(eq(riderHandovers.id, handoverId))
    .returning({ id: riderHandovers.id });
  if (gone) {
    await audit(user, {
      area: "money",
      action: one.confirmedAt ? "rider.handover_removed" : "rider.handover_rejected",
      subject: one.riderName,
      summary: Number(one.amount) < 0
        ? `Took out the payment of ${formatMoney(-Number(one.amount))} to the rider ${one.riderName}: it counts as owed to them again`
        : one.confirmedAt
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
  "Something changed while this was open (a new delivery, an order moved, or cash handed over). The list is up to date now: check it and confirm again.";

// What the office says became of an order the rider had.
//   was – where it stood when the list was looked at: marked as delivered by
//         the rider on this trip, still with them, or cancelled and brought
//         back (not settled yet);
//   to  – what it really is: delivered, still with the rider, cancelled
//         after the customer opened the parcel, or simply cancelled;
//   rate – what the rider is paid for it; cash – what they took at the door.
const settleWas = ["delivered", "with", "back"] as const;
const settleTo = ["delivered", "with", "opened", "cancelled"] as const;
type SettleWas = (typeof settleWas)[number];
type SettleTo = (typeof settleTo)[number];
type Said = { id: string; was: SettleWas; to: SettleTo; rate: number; cash: number };
const allowed: Record<SettleWas, readonly SettleTo[]> = {
  delivered: ["delivered", "opened", "cancelled"],
  with: ["with", "delivered", "opened", "cancelled"],
  back: ["opened", "cancelled"],
};

// The lines of the pop-up, as it sent them.
function readSaid(form: FormData): Said[] | null {
  let list: unknown;
  try {
    const sent = form.get("rows");
    list = JSON.parse(typeof sent === "string" && sent.length <= 400_000 ? sent || "[]" : "x");
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length > 600) return null;
  const said: Said[] = [];
  const seen = new Set<string>();
  for (const one of list as Record<string, unknown>[]) {
    if (!one || typeof one !== "object") return null;
    const id = String(one.id ?? "");
    const was = settleWas.find((key) => key === one.was);
    const to = settleTo.find((key) => key === one.to);
    const rate = Number(plainNumber(String(one.rate ?? "")) || NaN);
    const cash = Number(plainNumber(String(one.cash ?? "")) || NaN);
    if (!isUuid(id) || seen.has(id) || !was || !to || !allowed[was].includes(to)) return null;
    if (!Number.isFinite(rate) || rate < 0 || rate > 99_999) return null;
    if (!Number.isFinite(cash) || cash < 0 || cash > 99_999_999) return null;
    seen.add(id);
    said.push({ id, was, to, rate: cents(rate), cash: cents(cash) });
  }
  return said;
}

// Refused after something was already written: everything is taken back.
class Refuse extends Error {}

// "Receive cash": someone of the office takes the cash of a rider's trip
// and settles it. The pop-up lists every order the rider had: what they
// marked as delivered, what is still with them, and the cancelled ones they
// brought back. For each the office says what it really is (delivered,
// opened and cancelled, cancelled) and what the rider is paid for it. The
// rider keeps that pay out of the cash; what is left comes to the office.
// It is confirmed at once, in the name of whoever took it.
export async function receiveCash(riderId: string, _state: ReceiveState, form: FormData): Promise<ReceiveState> {
  const user = await requireDesk();
  if (!isUuid(String(riderId))) return { error: "That rider no longer exists." };
  const raw = plainNumber(text(form, "amount"));
  const sum = raw ? Number(raw) : NaN;
  if (!Number.isFinite(sum) || sum < 0 || sum > 99_999_999) {
    return { error: "Enter the cash you received." };
  }
  const said = readSaid(form);
  if (!said) return { error: "A rate or an amount in the list is not a number, 0 or more." };
  // What the pop-up showed as held: the bill must be the one looked at.
  const seenHeld = Number(text(form, "held"));
  const note = text(form, "note").replace(/[\u0000-\u001f]/g, " ").slice(0, 200) || null;
  const { timezone } = await getPrefs();
  // What was done to single orders, for their history.
  const lines: { orderId: string; action: string; subject: string; summary: string }[] = [];
  let answer: { error: string } | { bill: Bill };
  try {
    answer = await db.transaction(async (tx) => {
      // One handover of this rider at a time, so two can't count the same cash.
      const [rider] = await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.id, riderId), eq(users.role, "rider")))
        .for("update");
      if (!rider) return { error: "That rider no longer exists." } as const;
      const { holds: heldBefore } = await riderCash(tx, rider.id);
      // The rider's orders the list is about, held still: the deliveries of
      // the trip that is going, what is with them, what they brought back.
      const now = await tx
        .select({
          id: orders.id,
          number: orders.number,
          ref: orders.trackingNumber,
          status: orders.status,
          dispatchedAt: orders.dispatchedAt,
          exchangeOfId: orders.exchangeOfId,
          cash: orders.riderCash,
          codAmount: orders.codAmount,
          riderShortDecision: orders.riderShortDecision,
          riderShortAmount: orders.riderShortAmount,
          charge: orders.deliveryCharge,
          going: sql<boolean>`${onGoingTrip}`,
          back: sql<boolean>`${cameBackUnsettled}`,
        })
        .from(orders)
        .where(
          and(
            eq(orders.riderId, rider.id),
            sql`(${onGoingTrip} or ${orders.status} in ('confirmed', 'packed', 'shipped') or ${cameBackUnsettled})`,
          ),
        )
        .orderBy(orders.id)
        .for("update");
      const standing = (one: (typeof now)[number]): SettleWas =>
        one.going ? "delivered" : one.status === "cancelled" ? "back" : "with";
      const byId = new Map(now.map((one) => [one.id, one]));
      // Every line must still be what the pop-up showed, and no delivery of
      // this trip may be missing from it.
      const stale =
        !(Math.abs(seenHeld - heldBefore) <= 0.005) ||
        said.some((one) => {
          const order = byId.get(one.id);
          return !order || standing(order) !== one.was;
        }) ||
        now.some((one) => standing(one) === "delivered" && !said.some((line) => line.id === one.id));
      if (stale) return { error: CHANGED } as const;

      // The cancelled orders settled now, with what the rider is paid for each.
      const cancelled: { id: string; pay: number }[] = [];
      const money = (value: number) => formatMoney(value);
      for (const one of said) {
        const order = byId.get(one.id)!;
        const name = orderName(order.ref, order.number);
        const line = (action: string, summary: string) =>
          lines.push({ orderId: order.id, action, subject: `Order ${name}`, summary });
        if (one.to === "with") continue;
        if (one.to === "delivered") {
          if (one.was === "delivered") {
            // Delivered, as the rider said: the cash and the pay can be set right.
            const cashWas = Number(order.cash ?? 0);
            const rateWas = Number(order.charge ?? 0);
            // An order returned since stays as it was: only its pay is set.
            const cashNow = order.status === "delivered" ? one.cash : cashWas;
            if (Math.abs(cashNow - cashWas) > 0.004 || Math.abs(one.rate - rateWas) > 0.004) {
              await tx
                .update(orders)
                .set({
                  riderCash: cashNow.toFixed(2),
                  deliveryCharge: one.rate.toFixed(2),
                  // (What an Owner said about missing cash was for the old amount.)
                  ...(Math.abs(cashNow - cashWas) > 0.004 ? shortAfterCash(order, cashNow) : {}),
                })
                .where(eq(orders.id, order.id));
              line(
                "order.delivery_updated",
                `Set right at Receive cash (rider ${rider.name}): ` +
                  [
                    Math.abs(cashNow - cashWas) > 0.004 ? `cash collected ${money(cashNow)} (was ${money(cashWas)})` : "",
                    Math.abs(one.rate - rateWas) > 0.004 ? `the rider's pay ${money(one.rate)} (was ${money(rateWas)})` : "",
                  ]
                    .filter(Boolean)
                    .join(", "),
              );
            }
            continue;
          }
          // Still with the rider by the screen, delivered in truth.
          await tx
            .update(orders)
            .set({
              status: "delivered",
              portalAt: sql`coalesce(${orders.portalAt}, now())`,
              dispatchedAt: sql`coalesce(${orders.dispatchedAt}, now())`,
              deliveredAt: sql`coalesce(${orders.deliveredAt}, now())`,
              deliveryCharge: one.rate.toFixed(2),
              riderCash: one.cash.toFixed(2),
              ...noShort,
              riderFailedAt: null,
              riderNote: null,
              riderScheduledFor: null,
              packHoldAt: null,
              packHoldByName: null,
              ...notInExport,
            })
            .where(eq(orders.id, order.id));
          line(
            "order.delivered",
            `Marked as delivered at Receive cash (rider ${rider.name}): cash collected ${money(one.cash)}, the rider's pay ${money(one.rate)}`,
          );
          continue;
        }
        // Cancelled: after the customer opened the parcel, or without.
        const opened = one.to === "opened";
        let pieces = "";
        if (one.was === "delivered") {
          if (order.status !== "delivered") {
            throw new Refuse(`Order ${name} was returned since, so it stays as it is here. Correct it on the order.`);
          }
          await cancelDelivered(tx, order.id, order);
          pieces = "; it had been marked as delivered; its pieces are on their way back";
        } else if (one.was === "with") {
          if (opened && order.dispatchedAt === null) {
            throw new Refuse(`Order ${name} was not picked up, so the customer can't have opened it. Choose Cancelled.`);
          }
          const out = await cancelOpen(tx, user.id, order.id, order, null);
          pieces = out ? "; its pieces are on their way back" : "; its pieces went back into stock";
        }
        cancelled.push({ id: order.id, pay: one.rate });
        if (one.was !== "back" || one.rate > 0) {
          line(
            one.was === "back" ? "order.rider_paid" : "order.cancelled",
            (one.was === "back"
              ? `Settled at Receive cash (rider ${rider.name})`
              : `Cancelled at Receive cash (rider ${rider.name})`) +
              (opened ? ": the customer opened the parcel, then cancelled" : "") +
              pieces +
              (one.rate > 0 ? `; the rider is paid ${money(one.rate)} for the trip` : "; the rider is not paid for it"),
          );
        }
      }

      // The trip as it stands now: the cash with the rider, and their pay.
      const [{ holds }, trip] = [await riderCash(tx, rider.id), await goingCommission(tx, rider.id)];
      const paid = cancelled.filter((one) => one.pay > 0);
      const commission = cents(trip.fees + paid.reduce((total, one) => total + one.pay, 0));
      if (trip.count === 0 && cancelled.length === 0 && holds <= 0.004) {
        throw new Refuse(`${rider.name} has nothing to settle.`);
      }
      // What is to come after the rider's pay. Nothing, when the pay is all
      // the cash (or more: the rest is owed to the rider).
      const due = Math.max(cents(holds - commission), 0);
      if (sum > due + 0.004) {
        throw new Refuse(
          due > 0
            ? `After the commission of ${rider.name} only ${formatMoney(due)} is to come.`
            : `After the commission of ${rider.name} no cash is to come: enter 0.`,
        );
      }
      if (trip.count === 0 && cancelled.length === 0 && sum <= 0) {
        throw new Refuse("Enter the cash you received, more than 0.");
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
      for (const one of cancelled) {
        await tx
          .update(orders)
          .set({ riderCancelHandoverId: made.id, riderCancelPay: one.pay > 0 ? one.pay.toFixed(2) : null })
          .where(and(eq(orders.riderId, rider.id), eq(orders.id, one.id)));
      }
      const bill: Bill = {
        rider: rider.name,
        held: holds,
        delivered: trip.count,
        paid: paid.length,
        unpaid: cancelled.length - paid.length,
        commission,
        amount: cents(sum),
        left: cents(holds - commission - sum),
      };
      return { bill } as const;
    });
  } catch (err) {
    if (!(err instanceof Refuse) && !(err instanceof StockError)) throw err;
    answer = { error: err.message };
  }
  if ("error" in answer) {
    pagesChanged();
    return { error: answer.error };
  }
  const { bill } = answer;
  for (const line of lines) {
    await audit(user, { area: "orders", ...line });
  }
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

// "Cash missing" on Riders: a rider took less than an order's COD, and an
// Owner says what the rest is: a discount, paid to the office another way,
// or owed by the rider (src/lib/rider-short.ts).
export async function decideShort(orderId: string, decision: ShortDecision, seen: number): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  if (!["discount", "paid", "owes"].includes(decision)) return { error: "Choose what the missing cash is." };
  const done = await db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        deliveredAt: orders.deliveredAt,
        payment: orders.payment,
        codAmount: orders.codAmount,
        exchangeOfId: orders.exchangeOfId,
        riderId: orders.riderId,
        rider: orders.riderName,
        riderCash: orders.riderCash,
        riderShortDecision: orders.riderShortDecision,
        riderShortAmount: orders.riderShortAmount,
        returnAmount: orders.returnAmount,
        refundBase: orders.refundBase,
        refundSentAt: orders.refundSentAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update");
    if (!order || !order.deliveredAt || !["delivered", "returned"].includes(order.status)) {
      return { error: "This order is not delivered any more." } as const;
    }
    const name = orderName(order.ref, order.number);
    const missing = missingCash(order);
    if (missing < 0.01) return { error: `Nothing is missing on ${name} any more.` } as const;
    if (Math.abs(missing - Number(seen)) > 0.004) {
      return { error: `${formatMoney(missing)} is missing on ${name} now. Look again, then choose.` } as const;
    }
    // (More went missing after an earlier answer, when the COD was raised. A
    // part that was paid to the office, or that the rider owes, stays written
    // down as that: the COD or the rider's cash follows the new answer.)
    const before = order.riderShortDecision;
    const answer =
      before === "paid" || (before === "owes" && decision === "discount")
        ? {}
        : {
            riderShortDecision: decision,
            riderShortAmount: cents(missing + (before === "owes" ? Number(order.riderShortAmount ?? 0) : 0)).toFixed(2),
            riderShortByName: user.name,
            riderShortAt: sql`now()`,
          };
    if (decision === "discount") {
      // The customer owed less: the same as a COD that is corrected. Money
      // that was sent back to them already stays what it was.
      const cod = cents(Number(order.codAmount) - missing).toFixed(2);
      const sent = order.status === "returned" && order.refundSentAt !== null;
      if (!sent) await paidOnThisOrderWillBe(tx, orderId, cod);
      await tx
        .update(orders)
        .set({
          ...answer,
          codAmount: cod,
          ...(sent && order.returnAmount === null ? { refundBase: order.refundBase ?? order.codAmount } : {}),
        })
        .where(eq(orders.id, orderId));
      if (!order.exchangeOfId) await paidOnFirstOrderIs(tx, orderId, cod, true);
    } else if (decision === "paid") {
      // (With a part that was paid so before, all of it.)
      const all = cents(Number(order.codAmount) - Number(order.riderCash)).toFixed(2);
      await tx
        .update(orders)
        .set({
          riderShortDecision: decision,
          riderShortAmount: all,
          riderShortByName: user.name,
          riderShortAt: sql`now()`,
        })
        .where(eq(orders.id, orderId));
    } else {
      if (!order.riderId) {
        return { error: "The rider has no account any more, so this can't be put on their cash. Choose another answer." } as const;
      }
      await tx
        .update(orders)
        .set({ ...answer, riderCash: cents(Number(order.riderCash) + missing).toFixed(2) })
        .where(eq(orders.id, orderId));
    }
    return { name, missing, rider: order.rider ?? "the rider" } as const;
  });
  if ("error" in done) {
    pagesChanged();
    return { error: done.error };
  }
  const sum = formatMoney(done.missing);
  await audit(user, {
    area: "money",
    action: "rider.short_decided",
    subject: `Order ${done.name}`,
    summary:
      `${sum} that the rider ${done.rider} did not collect: ` +
      (decision === "discount"
        ? "a discount that was agreed, the COD is lowered to what was collected"
        : decision === "paid"
          ? "the customer paid it to the office another way"
          : `${done.rider} owes it, it counts as cash with them`),
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// "Ask again" on the order: the answer above was a mistake. The order is back
// on "Cash missing", and a rider who was said to owe the rest does not any
// more. (A discount is taken back by correcting the COD.)
export async function askShortAgain(orderId: string, was: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const done = await db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        rider: orders.riderName,
        riderCash: orders.riderCash,
        decision: orders.riderShortDecision,
        amount: orders.riderShortAmount,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update");
    if (!order || order.riderCash === null || !["delivered", "returned"].includes(order.status)) {
      return { error: "This order is not delivered any more." } as const;
    }
    if (order.decision !== was || (order.decision !== "paid" && order.decision !== "owes")) {
      return { error: "What was said about its missing cash has changed. Look again." } as const;
    }
    const sum = Number(order.amount ?? 0);
    await tx
      .update(orders)
      .set({
        ...shortUndecided,
        ...(order.decision === "owes" ? { riderCash: Math.max(cents(Number(order.riderCash) - sum), 0).toFixed(2) } : {}),
      })
      .where(eq(orders.id, orderId));
    return { name: orderName(order.ref, order.number), sum, decision: order.decision, rider: order.rider ?? "the rider" } as const;
  });
  if ("error" in done) {
    pagesChanged();
    return { error: done.error };
  }
  await audit(user, {
    area: "money",
    action: "rider.short_reopened",
    subject: `Order ${done.name}`,
    summary:
      `Took back what was said about ${formatMoney(done.sum)} that the rider ${done.rider} did not collect (` +
      (done.decision === "owes" ? `${done.rider} owes it: it no longer counts as cash with them` : "paid to the office another way") +
      "): it is asked again under Cash missing",
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// "Pay the rider": the office owes a rider money (their pay was more than
// the cash they collected, on orders paid beforehand, or a trip to the door
// that was paid), and gives it to them. It is written down as cash going
// the other way: a handover of less than nothing, with no commission,
// counted at once. It doesn't end the rider's trip.
export async function payRider(riderId: string, _state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(riderId))) return { error: "That rider no longer exists." };
  const raw = plainNumber(text(form, "amount"));
  const sum = raw ? cents(Number(raw)) : NaN;
  if (!Number.isFinite(sum) || sum <= 0) return { error: "Enter the amount you paid the rider, more than 0." };
  const note = text(form, "note").replace(/[\u0000-\u001f]/g, " ").slice(0, 200) || null;
  const { timezone } = await getPrefs();
  const done = await db.transaction(async (tx) => {
    const [rider] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.id, riderId), eq(users.role, "rider")))
      .for("update");
    if (!rider) return { error: "That rider no longer exists." } as const;
    const { holds } = await riderCash(tx, rider.id);
    const owed = cents(-holds);
    if (owed < 0.01) return { error: `Nothing is owed to ${rider.name} now.` } as const;
    if (sum > owed + 0.004) return { error: `Only ${formatMoney(owed)} is owed to ${rider.name}.` } as const;
    await tx.insert(riderHandovers).values({
      riderId: rider.id,
      riderName: rider.name,
      amount: (-sum).toFixed(2),
      commission: "0",
      toUserId: user.id,
      toName: user.name,
      day: todayIn(timezone),
      note: note ?? "Paid to the rider",
      createdByName: user.name,
      confirmedAt: sql`now()`,
      confirmedByName: user.name,
    });
    return { rider: rider.name, left: cents(owed - sum) } as const;
  });
  if ("error" in done) return { error: done.error };
  await audit(user, {
    area: "money",
    action: "rider.paid",
    subject: done.rider,
    summary:
      `Paid the rider ${done.rider} ${formatMoney(sum)} that was owed to them` +
      (done.left >= 0.01 ? `; ${formatMoney(done.left)} is still owed` : "") +
      (note ? `: ${note}` : ""),
  });
  pagesChanged();
  return { ok: `Paid ${formatMoney(sum)} to ${done.rider}.` };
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
      giftNote: orders.giftNote,
      starredAt: orders.starredAt,
      starredByName: orders.starredByName,
      giftSize: orders.giftSize,
      customer: customers.name,
      phone: customers.phone,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(and(eq(orders.id, orderId), isNotNull(orders.riderId), inArray(orders.status, [...withRider])));
  if (!order) return { error: "This order is no longer with a rider." };
  const [items, companies, history] = await Promise.all([
    db
      .select({
        quantity: orderItems.quantity,
        product: products.name,
        size: variants.size,
        color: variants.color,
        print: orderItems.print,
      })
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
        .map((item) => `${item.product}: ${[item.quantity, pieceWords(item)].filter(Boolean).join(" ")}`)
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
      gift: order.giftNote ? giftWords(order.giftNote, order.giftSize) : null,
      star: starWords(when(order.starredAt), order.starredByName),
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

// The office answers a rider about an order (it was escalated: "Customer
// not answering"): a note the rider sees on their screen. With `handBack`,
// the order goes back to the rider: no longer Escalated.
export async function officeRiderReply(orderId: string, bodyTyped: string, handBack: boolean): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const body = String(bodyTyped ?? "")
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 1000);
  if (!body) {
    return { error: handBack ? "Write what the rider should know, for example: Customer will be home after 6 pm." : "Write the note first." };
  }
  let done: { name: string; rider: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const order = await riderOrder(tx, orderId);
      await tx.insert(orderNotes).values({ orderId, body, userId: user.id, userName: user.name, forRider: true });
      if (handBack) await tx.update(orders).set({ riderEscalatedAt: null }).where(eq(orders.id, orderId));
      done = { name: order.name, rider: order.rider };
    });
  } catch (err) {
    if (err instanceof NotThere) {
      pagesChanged();
      return GONE;
    }
    throw err;
  }
  const said = done as { name: string; rider: string } | null;
  if (said) {
    await audit(user, {
      area: "orders",
      action: handBack ? "order.rider_handed_back" : "order.rider_reply",
      subject: `Order ${said.name}`,
      summary: handBack ? `Handed it back to ${said.rider}: ${body}` : `Wrote to ${said.rider}: ${body}`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: handBack ? `Handed back to ${said?.rider ?? "the rider"}.` : "Sent to the rider." };
}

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
