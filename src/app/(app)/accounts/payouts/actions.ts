"use server";

import { eq, inArray, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { payoutDraws, riderHandovers, settings } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber } from "@/lib/format";
import { type Breakdown, SIDE_NAME, type Side, dayLabel, worked } from "@/lib/payout-math";
import { moneyPeople } from "@/lib/in-hand";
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

  const takerId = input?.takenBy ? String(input.takenBy) : user.id;
  if (!isUuid(takerId)) return { error: "Choose the owner who takes the money." };

  let made: { number: number; left: number; trips: string[]; taker: string | null } | null = null;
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
        })
        .returning({ id: payoutDraws.id });
      if (picked.length > 0) {
        await tx.update(riderHandovers).set({ drawId: draw.id }).where(inArray(riderHandovers.id, picked));
      }
      made = {
        number: next,
        left: Math.round((balance - amount) * 100) / 100,
        trips: trips.map((trip) => `${trip.riderName} (${dayLabel(trip.day)}, ${formatMoney(trip.amount)})`),
        taker: taker?.name ?? null,
      };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const done = made as { number: number; left: number; trips: string[]; taker: string | null } | null;
  if (done) {
    await audit(user, {
      area: "money",
      action: "payout.created",
      subject: `Payout ${done.number}`,
      summary:
        `Created payout ${done.number}: ${formatMoney(amount)} drawn from ${SIDE_NAME[side]} ` +
        `(${formatMoney(done.left)} left)` +
        (done.taker ? `, taken by ${done.taker}` : "") +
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
  const [gone] = await db.delete(payoutDraws).where(eq(payoutDraws.id, payoutId)).returning();
  if (!gone) return { error: "That payout no longer exists." };
  await audit(user, {
    area: "money",
    action: "payout.removed",
    subject: `Payout ${gone.number}`,
    summary:
      `Removed payout ${gone.number} (${formatMoney(gone.amount)} from ${SIDE_NAME[gone.side]}, ` +
      `"${gone.note}"): the amount is back on that side`,
  });
  pagesChanged();
  return { ok: "Payout removed." };
}

// The total spent on marketing until now. It is shared between the two
// sides by the money each one received.
export async function saveMarketing(typed: string): Promise<ActionState> {
  const user = await requireOwner();
  const total = typedAmount(typed);
  if (total === null) return { error: "Enter the total spent on marketing until now (0 if nothing was spent)." };
  const [before] = await db.select({ id: settings.id, total: settings.marketingTotal }).from(settings).limit(1);
  if (!before) return { error: "The business is not set up yet (Settings)." };
  if (Math.abs(Number(before.total) - total) < 0.005) return { ok: "Saved." };
  await db.update(settings).set({ marketingTotal: total.toFixed(2) }).where(eq(settings.id, before.id));
  await audit(user, {
    area: "money",
    action: "payout.marketing",
    subject: "Marketing spend",
    summary: `Marketing spent until now: ${formatMoney(before.total)} → ${formatMoney(total)}`,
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
