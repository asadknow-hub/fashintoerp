"use server";

import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { deliveryReceipts, payoutDraws, products, riderHandovers, stockPurchases, transactions } from "@/db/schema";
import { todayIn } from "@/lib/account-period";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber } from "@/lib/format";
import { type Breakdown, SIDE_NAME, type Side, dayLabel, worked } from "@/lib/payout-math";
import { moneyHolders, moneyPeople } from "@/lib/in-hand";
import { marketingOneAtATime, marketingTotals, setGeneralAds } from "@/lib/marketing";
import { getPrefs } from "@/lib/settings";
import { isPayoutPurpose, PAYOUT_PURPOSES } from "@/lib/spend-kinds";
import { bankNow, riderTrips, sideBreakdown } from "@/lib/payouts";

// Payouts (the company's bank): creating a payout, taking one out again,
// the marketing total, and the list behind a side. Only Owners and the
// System Admin.

class Refused extends Error {}
// One payout is made or taken out at a time.
const oneAtATime = sql`select pg_advisory_xact_lock(hashtext('payouts'))`;
const isSide = (value: unknown): value is Side => value === "company" || value === "riders";

// What was typed as an amount, or null when it is not one.
function typedAmount(typed: unknown): number | null {
  const plain = plainNumber(String(typed ?? "").trim());
  const value = plain === "" ? NaN : Number(plain);
  if (!Number.isFinite(value) || value < 0 || value > 99_999_999) return null;
  return Math.round(value * 100) / 100;
}

// The trips were picked from a list that is no longer what is there.
const TRIPS_CHANGED = "These trips have changed since the list was opened. Close this and open it again.";
const BILLS_CHANGED = "These stock bills have changed since the list was opened. Close this and open it again.";

// "Create a Payout": an amount is drawn from one side, with the reason in
// words. It can't be more than what is left on that side. From the riders'
// side, trips can be picked in place of typing the amount: the payout is
// then what those trips brought the company, and each trip remembers its
// payout, so it can't be picked twice.
export async function createPayout(input: {
  side: string;
  amount: string;
  note: string;
  trips?: string[];
  // The owner who takes the money (empty: the one making the payout).
  takenBy?: string;
  // What it is for (src/lib/spend-kinds.ts): "hold", or what it was spent on.
  purpose?: string;
  // For stock: the stock purchases it pays, each all that is left on it.
  bills?: string[];
}): Promise<ActionState> {
  const user = await requireOwner();
  const side = input?.side;
  if (!isSide(side)) return { error: "Choose the side the payout is drawn from." };
  const amount = typedAmount(input?.amount);
  if (amount === null || amount < 0.01) return { error: "Enter the amount of the payout." };
  const note = String(input?.note ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
  if (!note) return { error: "Write the reason for this payout." };
  const picked = Array.isArray(input?.trips) ? [...new Set(input.trips.map(String))] : [];
  if (picked.length > 200 || !picked.every(isUuid)) return { error: TRIPS_CHANGED };
  if (picked.length > 0 && side !== "riders") return { error: TRIPS_CHANGED };
  const purpose = input?.purpose;
  if (!isPayoutPurpose(purpose)) return { error: "Choose what the payout is for." };
  const billIds = Array.isArray(input?.bills) ? [...new Set(input.bills.map(String))] : [];
  if (billIds.length > 200 || !billIds.every(isUuid)) return { error: BILLS_CHANGED };
  if (billIds.length > 0 && purpose !== "stock") return { error: BILLS_CHANGED };
  if (billIds.length > 0 && picked.length > 0) return { error: "Tick the trips or the stock bills, not both." };
  const { timezone } = await getPrefs();
  const today = todayIn(timezone);

  const takerId = input?.takenBy ? String(input.takenBy) : user.id;
  if (!isUuid(takerId)) return { error: "Choose the owner who takes the money." };

  type Made = { number: number; left: number; trips: string[]; taker: string | null; bills: string[] };
  let made: Made | null = null;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(oneAtATime);
      const taker = takerId === user.id ? null : (await moneyPeople(tx)).find((one) => one.id === takerId);
      if (takerId !== user.id && !taker) throw new Refused("Choose an Owner to take the money.");
      // The picked trips: still there, not in a payout, and worth the amount.
      let trips: Awaited<ReturnType<typeof riderTrips>> = [];
      if (picked.length > 0) {
        await tx
          .select({ id: riderHandovers.id })
          .from(riderHandovers)
          .where(inArray(riderHandovers.id, picked))
          .for("update");
        const open = await riderTrips(tx, "open");
        trips = open.filter((trip) => picked.includes(trip.id));
        const worth = trips.reduce((sum, trip) => sum + trip.amount, 0);
        if (trips.length !== picked.length || Math.abs(worth - amount) > 0.005) throw new Refused(TRIPS_CHANGED);
      }
      // The stock bills ticked: still there, with something left on each,
      // together worth the amount.
      let paying: { id: string; name: string; left: number }[] = [];
      if (billIds.length > 0) {
        const found = await tx
          .select({
            id: stockPurchases.id,
            name: sql<string>`'Stock: ' || ${products.name}
              || case when coalesce(${stockPurchases.note}, '') <> '' then ' · ' || ${stockPurchases.note} else '' end
              || ' (' || ${stockPurchases.units} || ' pcs)'`,
            total: stockPurchases.totalCost,
            paid: sql<string>`coalesce((select sum(t.amount) from transactions t where t.stock_purchase_id = ${stockPurchases.id}), 0)`,
          })
          .from(stockPurchases)
          .innerJoin(products, eq(products.id, stockPurchases.productId))
          .where(inArray(stockPurchases.id, billIds))
          .for("update", { of: stockPurchases });
        paying = found.map((one) => ({
          id: one.id,
          name: one.name,
          left: Math.round((Number(one.total ?? 0) - Number(one.paid)) * 100) / 100,
        }));
        const worth = paying.reduce((sum, one) => sum + one.left, 0);
        if (
          paying.length !== billIds.length ||
          paying.some((one) => one.left < 0.01) ||
          Math.abs(worth - amount) > 0.005
        ) {
          throw new Refused(BILLS_CHANGED);
        }
      }
      const bank = await bankNow(tx);
      const { balance } = worked(bank[side], 0);
      if (amount > balance + 0.005) {
        throw new Refused(
          balance > 0
            ? `Only ${formatMoney(balance)} is left on ${SIDE_NAME[side]}. Enter that or less.`
            : `Nothing is left on ${SIDE_NAME[side]} to draw from.`,
        );
      }
      const [{ next }] = await tx
        .select({ next: sql<number>`coalesce(max(${payoutDraws.number}), 0) + 1` })
        .from(payoutDraws);
      const [draw] = await tx
        .insert(payoutDraws)
        .values({
          number: next,
          side,
          amount: amount.toFixed(2),
          note,
          byId: user.id,
          byName: user.name,
          takenById: taker?.id ?? null,
          takenByName: taker?.name ?? null,
          purpose,
        })
        .returning({ id: payoutDraws.id });
      // Each stock bill ticked is paid, all that is left on it, by this
      // payout (not from anyone's hand).
      for (const bill of paying) {
        await tx.insert(transactions).values({
          day: today,
          direction: "out",
          amount: bill.left.toFixed(2),
          purpose: bill.name.slice(0, 200),
          byUserId: taker?.id ?? user.id,
          byName: taker?.name ?? user.name,
          stockPurchaseId: bill.id,
          category: "stock",
          payoutId: draw.id,
          createdBy: user.id,
        });
      }
      if (picked.length > 0) {
        await tx.update(riderHandovers).set({ drawId: draw.id }).where(inArray(riderHandovers.id, picked));
      }
      made = {
        number: next,
        left: Math.round((balance - amount) * 100) / 100,
        trips: trips.map((trip) => `${trip.riderName} (${dayLabel(trip.day)}, ${formatMoney(trip.amount)})`),
        taker: taker?.name ?? null,
        bills: paying.map((one) => `${one.name} (${formatMoney(one.left)})`),
      };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const done = made as Made | null;
  if (done) {
    await audit(user, {
      area: "money",
      action: "payout.created",
      subject: `Payout ${done.number}`,
      summary:
        `Created payout ${done.number}: ${formatMoney(amount)} drawn from ${SIDE_NAME[side]} ` +
        `(${formatMoney(done.left)} left)` +
        (done.taker ? `, taken by ${done.taker}` : "") +
        `, ${PAYOUT_PURPOSES.find((one) => one.key === purpose)?.label ?? purpose}` +
        (done.bills.length > 0 ? `, paying ${done.bills.join(", ")}` : "") +
        (done.trips.length > 0 ? `, for the ${done.trips.length === 1 ? "trip" : "trips"} of ${done.trips.join(", ")}` : "") +
        `. Reason: ${note}`,
    });
  }
  pagesChanged();
  return { ok: "Payout created." };
}

// "Remove" on a payout: it was written by mistake. Its amount is back on
// its side.
export async function removePayout(payoutId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId))) return { error: "That payout no longer exists." };
  const [{ paidBills }] = await db
    .select({ paidBills: sql<number>`count(*)::int` })
    .from(transactions)
    .where(eq(transactions.payoutId, payoutId));
  // (The stock bills it paid are open again: their payments go with it.)
  const [gone] = await db.delete(payoutDraws).where(eq(payoutDraws.id, payoutId)).returning();
  if (!gone) return { error: "That payout no longer exists." };
  await audit(user, {
    area: "money",
    action: "payout.removed",
    subject: `Payout ${gone.number}`,
    summary:
      `Removed payout ${gone.number} (${formatMoney(gone.amount)} from ${SIDE_NAME[gone.side]}, ` +
      `"${gone.note}"): the amount is back on that side` +
      (paidBills > 0 ? `, and the ${paidBills === 1 ? "stock bill it paid is" : `${paidBills} stock bills it paid are`} to pay again` : ""),
  });
  pagesChanged();
  return { ok: "Payout removed." };
}

// Change what a payout is For (a payout made before "For" existed is "To
// hold"). A payout that paid stock bills itself keeps what it is: those
// bills are part of it.
export async function changePayoutPurpose(
  payoutId: string,
  purpose: string,
): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId)))
    return { error: "That payout no longer exists." };
  if (!isPayoutPurpose(purpose))
    return { error: "Choose what the payout is for." };
  const result = await db.transaction(async (tx) => {
    await tx.execute(oneAtATime);
    const [was] = await tx
      .select({ number: payoutDraws.number, purpose: payoutDraws.purpose })
      .from(payoutDraws)
      .where(eq(payoutDraws.id, payoutId));
    if (!was) return { error: "That payout no longer exists." } as const;
    const [{ paidBills }] = await tx
      .select({ paidBills: sql<number>`count(*)::int` })
      .from(transactions)
      .where(eq(transactions.payoutId, payoutId));
    if (paidBills > 0) {
      return {
        error:
          "This payout paid stock bills, so it stays For Stock. To change it, remove it and make it again.",
      } as const;
    }
    if (was.purpose === purpose)
      return { same: true, number: was.number } as const;
    await tx
      .update(payoutDraws)
      .set({ purpose })
      .where(eq(payoutDraws.id, payoutId));
    return { number: was.number, before: was.purpose } as const;
  });
  if ("error" in result) return { error: result.error };
  if ("same" in result) return { ok: "Saved." };
  const label = (key: string) =>
    PAYOUT_PURPOSES.find((one) => one.key === key)?.label.replace(
      / \(.*\)$/,
      "",
    ) ?? key;
  await audit(user, {
    area: "money",
    action: "payout.purpose",
    subject: `Payout ${result.number}`,
    summary: `Payout ${result.number}: ${label(result.before)} → ${label(purpose)}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// The total spent on marketing until now, typed on Payouts. It is kept on
// Marketing Spend with the rest: what is typed beyond what the products
// there add up to is general ads.
export async function saveMarketing(typed: string): Promise<ActionState> {
  const user = await requireOwner();
  const total = typedAmount(typed);
  if (total === null) return { error: "Enter the total spent on marketing until now (0 if nothing was spent)." };
  const { timezone } = await getPrefs();
  const done = await db.transaction(async (tx) => {
    await tx.execute(marketingOneAtATime);
    const now = await marketingTotals(tx);
    if (Math.abs(now.total - total) < 0.005) return { same: true } as const;
    if (total < now.products - 0.004) {
      return {
        error: `The products on Marketing Spend already add up to ${formatMoney(now.products)}. If that is too much, lower them there first.`,
      } as const;
    }
    await setGeneralAds(tx, total - now.products, user, todayIn(timezone));
    return { before: now.total } as const;
  });
  if ("error" in done) return { error: done.error };
  if ("same" in done) return { ok: "Saved." };
  await audit(user, {
    area: "money",
    action: "payout.marketing",
    subject: "Marketing spend",
    summary: `Marketing spent until now: ${formatMoney(done.before)} → ${formatMoney(total)}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Who has the money of a statement, or of a rider's trip, now: chosen in
// "Recent money in". It changes no sum. A trip a payout has drawn is with
// whoever took that payout, and can't be changed here.
export async function setMoneyHolder(kind: string, id: string, personId: string): Promise<ActionState> {
  const user = await requireOwner();
  const GONE = "That money is no longer in the list. Open the page again.";
  if ((kind !== "statement" && kind !== "handover") || !isUuid(String(id))) return { error: GONE };
  const person = (await moneyHolders()).find((one) => one.id === personId);
  if (!person) return { error: "Choose someone of the office." };
  const held = { heldById: person.id, heldByName: person.name };
  // What the trip brought the company, as the list shows it: less the pay
  // that is still inside the cash.
  const trip = kind === "handover" ? (await riderTrips(db, "open")).find((one) => one.id === id) : undefined;
  const [saved] =
    kind === "statement"
      ? await db
          .update(deliveryReceipts)
          .set(held)
          .where(and(eq(deliveryReceipts.id, id), isNotNull(deliveryReceipts.acceptedAt), isNotNull(deliveryReceipts.receivedAt)))
          .returning({
            what: sql<string>`'Delivery receipt ' || ${deliveryReceipts.invoiceNo}`,
            amount: sql<string>`coalesce(${deliveryReceipts.receivedAmount}, ${deliveryReceipts.statedTotal})`,
          })
      : await db
          .update(riderHandovers)
          .set(held)
          .where(and(eq(riderHandovers.id, id), isNotNull(riderHandovers.confirmedAt), isNull(riderHandovers.drawId)))
          .returning({ what: sql<string>`'Cash from ' || ${riderHandovers.riderName}`, amount: riderHandovers.amount });
  if (!saved) {
    return { error: kind === "handover" ? "This cash is in a payout already, or was taken out. Open the page again." : GONE };
  }
  await audit(user, {
    area: "money",
    action: "money.holder",
    subject: saved.what,
    summary: `The ${formatMoney(trip?.amount ?? saved.amount)} is with ${person.name}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// The list behind a side: what came in, and the orders it was for.
export async function payoutBreakdown(side: string): Promise<Breakdown | null> {
  await requireOwner();
  if (!isSide(side)) return null;
  return sideBreakdown(side);
}
