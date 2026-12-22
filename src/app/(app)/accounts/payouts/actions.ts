"use server";

import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { deliveryReceipts, payoutDraws, riderHandovers, salaryPayments, transactions } from "@/db/schema";
import { todayIn } from "@/lib/account-period";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber } from "@/lib/format";
import { type Breakdown, canMatch, SIDE_NAME, type Side, dayLabel, worked } from "@/lib/payout-math";
import { moneyHolders, moneyPeople } from "@/lib/in-hand";
import { marketingOneAtATime, marketingTotals, setGeneralAds } from "@/lib/marketing";
import { matchedNow, type Pay, payFromPayout, PayRefused, readPays } from "@/lib/payout-pays";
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
const PAYS_CHANGED = "What the payout pays has changed since the list was opened. Close this and open it again.";
const sumOf = (pays: Pay[]) => Math.round(pays.reduce((sum, one) => sum + one.amount, 0) * 100) / 100;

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
  // For stock or salaries: the bills or the people it pays, with how much
  // for each; together they are the amount.
  pays?: { key: string; amount: number; month?: string; was?: number; done?: boolean }[];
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
  const pays = readPays(input?.pays);
  if (pays === null || (pays.length > 0 && !canMatch(purpose))) return { error: PAYS_CHANGED };
  if (pays.length > 0 && picked.length > 0) return { error: "Tick the trips or what it pays, not both." };
  if (pays.length > 0 && Math.abs(sumOf(pays) - amount) > 0.005) return { error: PAYS_CHANGED };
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
      // What it paid (not from anyone's hand).
      const paid =
        pays.length > 0 && canMatch(purpose)
          ? await payFromPayout(
              tx,
              { id: draw.id, number: next, side, purpose, day: today },
              pays,
              user,
              taker ?? user,
              today,
            )
          : [];
      if (picked.length > 0) {
        await tx.update(riderHandovers).set({ drawId: draw.id }).where(inArray(riderHandovers.id, picked));
      }
      made = {
        number: next,
        left: Math.round((balance - amount) * 100) / 100,
        trips: trips.map((trip) => `${trip.riderName} (${dayLabel(trip.day)}, ${formatMoney(trip.amount)})`),
        taker: taker?.name ?? null,
        bills: paid,
      };
    });
  } catch (err) {
    if (err instanceof Refused || err instanceof PayRefused) {
      // (What is behind the form is drawn again, as it is now.)
      pagesChanged();
      return { error: err.message };
    }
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

// "Which bills?", "Whose salary?" on a payout made without saying: what it
// paid is written down now, on the payout's own day. It can be more than one
// thing, and not all of the money yet.
export async function matchPayout(
  payoutId: string,
  typed: { key: string; amount: number; month?: string; was?: number; done?: boolean }[],
): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId))) return { error: "That payout no longer exists." };
  const pays = readPays(typed);
  if (pays === null) return { error: PAYS_CHANGED };
  if (pays.length === 0) return { error: "Tick what this payout paid." };
  const { timezone } = await getPrefs();
  let done: { number: number; said: string[]; left: number } | null = null;
  try {
    done = await db.transaction(async (tx) => {
      await tx.execute(oneAtATime);
      const [draw] = await tx
        .select({
          id: payoutDraws.id,
          number: payoutDraws.number,
          side: payoutDraws.side,
          amount: payoutDraws.amount,
          purpose: payoutDraws.purpose,
          byId: payoutDraws.byId,
          byName: payoutDraws.byName,
          takenById: payoutDraws.takenById,
          takenByName: payoutDraws.takenByName,
          day: sql<string>`((${payoutDraws.createdAt} at time zone ${timezone})::date)::text`,
        })
        .from(payoutDraws)
        .where(eq(payoutDraws.id, payoutId))
        .for("update");
      if (!draw) throw new Refused("That payout no longer exists.");
      if (!canMatch(draw.purpose)) throw new Refused("Only a payout For Stock or For Salaries pays bills or people.");
      const left = Math.round((Number(draw.amount) - (await matchedNow(tx, draw.id))) * 100) / 100;
      if (sumOf(pays) > left + 0.005) {
        throw new Refused(
          left >= 0.01
            ? `Only ${formatMoney(left)} of this payout is left to match. Tick or type less.`
            : "All of this payout is matched already.",
        );
      }
      const spender = draw.takenByName
        ? { id: draw.takenById ?? user.id, name: draw.takenByName }
        : { id: draw.byId ?? user.id, name: draw.byName };
      const said = await payFromPayout(tx, { ...draw, purpose: draw.purpose }, pays, user, spender, todayIn(timezone));
      return { number: draw.number, said, left: Math.round((left - sumOf(pays)) * 100) / 100 };
    });
  } catch (err) {
    if (err instanceof Refused || err instanceof PayRefused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  await audit(user, {
    area: "money",
    action: "payout.matched",
    subject: `Payout ${done.number}`,
    summary:
      `Payout ${done.number} paid ${done.said.join(", ")}` +
      (done.left >= 0.01 ? `; ${formatMoney(done.left)} of it is still not matched` : ""),
  });
  pagesChanged();
  return { ok: "Saved." };
}

// What a payout paid is let go of: the payments it wrote down itself are
// taken out (the bills and salaries are to pay again); a salary typed on the
// Staff page stays there, and only no longer belongs to the payout.
async function letGo(tx: Tx, payoutId: string) {
  const bills = await tx.delete(transactions).where(eq(transactions.payoutId, payoutId)).returning({ id: transactions.id });
  const salaries = await tx
    .delete(salaryPayments)
    .where(and(eq(salaryPayments.payoutId, payoutId), eq(salaryPayments.payoutMade, true)))
    .returning({ id: salaryPayments.id });
  const typed = await tx
    .update(salaryPayments)
    .set({ payoutId: null })
    .where(eq(salaryPayments.payoutId, payoutId))
    .returning({ id: salaryPayments.id });
  return { bills: bills.length, salaries: salaries.length, typed: typed.length };
}

const lettingGo = (gone: { bills: number; salaries: number }) =>
  [
    gone.bills > 0 ? (gone.bills === 1 ? "the stock bill it paid is" : `the ${gone.bills} stock bills it paid are`) : "",
    gone.salaries > 0 ? (gone.salaries === 1 ? "the salary it paid is" : `the ${gone.salaries} salaries it paid are`) : "",
  ]
    .filter(Boolean)
    .map((text) => `, and ${text} to pay again`)
    .join("");

// "Take these off": a payout was matched to the wrong bills or people.
export async function unmatchPayout(payoutId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId))) return { error: "That payout no longer exists." };
  const done = await db.transaction(async (tx) => {
    await tx.execute(oneAtATime);
    const [draw] = await tx
      .select({ number: payoutDraws.number })
      .from(payoutDraws)
      .where(eq(payoutDraws.id, payoutId))
      .for("update");
    if (!draw) return null;
    return { number: draw.number, ...(await letGo(tx, payoutId)) };
  });
  if (!done) return { error: "That payout no longer exists." };
  if (done.bills + done.salaries + done.typed > 0) {
    await audit(user, {
      area: "money",
      action: "payout.unmatched",
      subject: `Payout ${done.number}`,
      summary: `Payout ${done.number} is no longer matched to what it paid${lettingGo(done)}`,
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// "Remove" on a payout: it was written by mistake. Its amount is back on
// its side.
export async function removePayout(payoutId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId))) return { error: "That payout no longer exists." };
  const done = await db.transaction(async (tx) => {
    await tx.execute(oneAtATime);
    const freed = await letGo(tx, payoutId);
    const [gone] = await tx.delete(payoutDraws).where(eq(payoutDraws.id, payoutId)).returning();
    return gone ? { gone, freed } : null;
  });
  if (!done) return { error: "That payout no longer exists." };
  const { gone, freed } = done;
  await audit(user, {
    area: "money",
    action: "payout.removed",
    subject: `Payout ${gone.number}`,
    summary:
      `Removed payout ${gone.number} (${formatMoney(gone.amount)} from ${SIDE_NAME[gone.side]}, ` +
      `"${gone.note}"): the amount is back on that side${lettingGo(freed)}`,
  });
  pagesChanged();
  return { ok: "Payout removed." };
}

// Change what a payout is For (a payout made before "For" existed is "To
// hold"). A payout that is matched to what it paid keeps what it is: those
// bills or salaries are part of it.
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
    if (was.purpose !== purpose && (await matchedNow(tx, payoutId)) >= 0.01) {
      return {
        error: `This payout is matched to what it paid, so it stays ${was.purpose === "salaries" ? "For Salaries" : "For Stock"}. To change it, take those off it first.`,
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
