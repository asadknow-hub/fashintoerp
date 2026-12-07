"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { orders, riderHandovers, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber, text } from "@/lib/format";
import { lockedByPayout } from "@/lib/payouts";
import { cameBackUnsettled, cents, endTrip, goingCommission, riderCash } from "@/lib/riders";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";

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
