"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { riderHandovers, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber, text } from "@/lib/format";
import { lockedByPayout } from "@/lib/payouts";
import { endTrip, riderCash } from "@/lib/riders";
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

// "Receive cash": someone of the office takes cash from a rider and writes
// it down themselves. It is confirmed at once, in their name.
export async function receiveCash(
  riderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(riderId))) return { error: "That rider no longer exists." };
  const raw = plainNumber(text(form, "amount"));
  const sum = raw ? Number(raw) : NaN;
  if (!Number.isFinite(sum) || sum <= 0 || sum > 99_999_999) {
    return { error: "Enter the amount you received, more than 0." };
  }
  const note = text(form, "note").replace(/[\u0000-\u001f]/g, " ").slice(0, 200) || null;
  const { timezone } = await getPrefs();
  const answer = await db.transaction(async (tx) => {
    // One handover of this rider at a time, so two can't count the same cash.
    const [rider] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.id, riderId), eq(users.role, "rider")))
      .for("update");
    if (!rider) return { error: "That rider no longer exists." } as const;
    const { holds } = await riderCash(tx, rider.id);
    if (sum > holds + 0.004) {
      return {
        error:
          holds > 0
            ? `${rider.name} only holds ${formatMoney(holds)}.`
            : `${rider.name} holds no cash. (Cash they wrote as handed over is confirmed in the list below.)`,
      } as const;
    }
    const [made] = await tx
      .insert(riderHandovers)
      .values({
        riderId: rider.id,
        riderName: rider.name,
        amount: sum.toFixed(2),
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
    // goes with this handover.
    await endTrip(tx, rider.id, made.id);
    return { name: rider.name } as const;
  });
  if ("error" in answer) return { error: answer.error };
  await audit(user, {
    area: "money",
    action: "rider.cash_received",
    subject: answer.name,
    summary: `Received ${formatMoney(sum)} in cash from the rider ${answer.name}` + (note ? `: ${note}` : ""),
  });
  pagesChanged();
  return { ok: "Recorded." };
}
