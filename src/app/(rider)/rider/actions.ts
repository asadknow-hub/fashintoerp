"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { deliveryCompanies, orderNotes, orders, riderHandovers, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireRider } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, orderName, orderOfOwnAwb, plainNumber } from "@/lib/format";
import { notInExport } from "@/lib/order-close";
import { isShortReason, noShort, shortWhy } from "@/lib/rider-short";
import { cents, endTrip, goingCommission, riderCash } from "@/lib/riders";
import { roleLabel } from "@/lib/roles";
import type { Scanned } from "@/lib/scan";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";

// Everything a rider can do, from their own screen. Each of these asks for
// the rider by name (requireRider) and touches only an order that is with
// that very rider (or, by a scan of its parcel, one that nobody has taken
// out yet): nothing else of the system can be reached from here.

// An amount of money as typed ("169", "1,250.50"): 0 or more, or null.
function money(typed: unknown) {
  const raw = plainNumber(String(typed ?? "").slice(0, 40).trim());
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 99_999_999 ? value.toFixed(2) : null;
}

class Refused extends Error {}

// The rider's own order, held still while it is changed.
async function mine(tx: Tx, orderId: string, riderId: string) {
  const [order] = await tx
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      payment: orders.payment,
      codAmount: orders.codAmount,
      exchangeOfId: orders.exchangeOfId,
      holdAt: orders.packHoldAt,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.riderId, riderId)))
    .for("update");
  if (!order) throw new Refused("This order is no longer with you.");
  return order;
}

const waiting = ["confirmed", "packed"];

// "Picked up": the parcel is in the rider's hands, on its way.
export async function riderPickedUp(orderId: string): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  let name = "";
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (!waiting.includes(order.status)) {
        throw new Refused(
          order.status === "shipped" ? "This order is already picked up." : "This order can't be picked up any more.",
        );
      }
      // On hold for packing (a piece is missing, say): not to go out yet,
      // the same as a parcel that is scanned.
      if (order.holdAt) throw new Refused("This order is on hold. Ask the office before you take it.");
      name = orderName(order.ref, order.number);
      await tx
        .update(orders)
        .set({
          status: "shipped",
          portalAt: sql`coalesce(${orders.portalAt}, now())`,
          dispatchedAt: sql`coalesce(${orders.dispatchedAt}, now())`,
          riderFailedAt: null,
          riderNote: null,
        })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  await audit(rider, {
    area: "orders",
    action: "order.dispatched",
    subject: `Order ${name}`,
    summary: `Picked up by the rider ${rider.name}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Picked up." };
}

// "Delivered": the customer has the parcel, and the rider says how much
// cash they took for it. That cash is with the rider until handed over.
// When it is less than the COD they say why: an Owner decides what the rest
// is (src/lib/rider-short.ts).
export async function riderDelivered(
  orderId: string,
  cashTyped: string,
  why?: { reason: string; note: string },
): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const cash = money(cashTyped);
  if (cash === null) return { error: "Type the cash you collected (0 if nothing)." };
  const reason = String(why?.reason ?? "");
  const said = String(why?.note ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  let done = { name: "", due: "0" };
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (order.status !== "shipped" && !waiting.includes(order.status)) {
        throw new Refused(
          order.status === "delivered" ? "This order is already delivered." : "This order can't be delivered any more.",
        );
      }
      if (order.status !== "shipped" && order.holdAt) {
        throw new Refused("This order is on hold. Ask the office before you take it.");
      }
      const [me] = await tx.select({ fee: users.riderFee }).from(users).where(eq(users.id, rider.id));
      done = {
        name: orderName(order.ref, order.number),
        due: order.payment === "cod" || order.exchangeOfId ? order.codAmount : "0",
      };
      const less = Number(done.due) - Number(cash) >= 0.01;
      if (less && (!isShortReason(reason) || (reason === "other" && !said))) {
        throw new Refused(
          `The customer owes ${formatMoney(done.due)}. Say why you took less, then mark it as delivered again.`,
        );
      }
      await tx
        .update(orders)
        .set({
          status: "delivered",
          portalAt: sql`coalesce(${orders.portalAt}, now())`,
          dispatchedAt: sql`coalesce(${orders.dispatchedAt}, now())`,
          deliveredAt: sql`coalesce(${orders.deliveredAt}, now())`,
          // What this delivery costs with this rider.
          deliveryCharge: me?.fee ?? "0",
          riderCash: cash,
          ...noShort,
          ...(less ? { riderShortReason: reason, riderShortNote: said || null } : {}),
          riderFailedAt: null,
          riderNote: null,
          riderScheduledFor: null,
        })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  const differs = Math.abs(Number(cash) - Number(done.due)) > 0.004;
  await audit(rider, {
    area: "orders",
    action: "order.delivered",
    subject: `Order ${done.name}`,
    summary:
      `Delivered by the rider ${rider.name}, cash collected ${formatMoney(cash)}` +
      (differs ? ` (the order's COD is ${formatMoney(done.due)})` : "") +
      (Number(done.due) - Number(cash) >= 0.01 ? `. Why less: ${shortWhy(reason, said || null)}` : ""),
    orderId,
  });
  pagesChanged();
  return { ok: "Delivered." };
}

// "Could not deliver": the rider went and the customer did not take it (not
// there, refused, wrong address). The parcel stays with the rider; the
// office sees why and decides: another try, or cancel it and have it back.
export async function riderCouldNot(orderId: string, reasonTyped: string): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const reason = String(reasonTyped ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (!reason) return { error: "Say why it could not be delivered." };
  let name = "";
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (order.status !== "shipped") {
        throw new Refused("Only an order you have picked up can be reported as not delivered.");
      }
      name = orderName(order.ref, order.number);
      await tx
        .update(orders)
        .set({ riderFailedAt: sql`now()`, riderNote: reason })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  await audit(rider, {
    area: "orders",
    action: "order.rider_failed",
    subject: `Order ${name}`,
    summary: `The rider ${rider.name} could not deliver it: ${reason}`,
    orderId,
  });
  pagesChanged();
  return { ok: "The office has been told." };
}

// "Hand over cash": the rider writes down how much they gave, and to whom.
// It leaves "cash with you" at once, and counts as received once that
// person (or an Owner or the System Admin) confirms it.
export async function riderHandsOver(_state: ActionState, form: FormData): Promise<ActionState> {
  const rider = await requireRider();
  const sum = money(form.get("amount"));
  if (sum === null || Number(sum) <= 0) return { error: "Type how much you are handing over." };
  const toId = String(form.get("to") ?? "");
  if (!isUuid(toId)) return { error: "Choose who you are giving the cash to." };
  const note =
    String(form.get("note") ?? "")
      .replace(/[\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200) || null;
  const { timezone } = await getPrefs();
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  let toName = "";
  let commission = 0;
  try {
    await db.transaction(async (tx) => {
      // One handover of this rider at a time, so two can't both count the
      // same cash.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, rider.id)).for("update");
      const [to] = await tx
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .where(and(eq(users.id, toId), eq(users.active, true), ne(users.role, "rider")));
      if (!to) throw new Refused("That person can no longer be chosen.");
      const { holds } = await riderCash(tx, rider.id);
      // The rider keeps their commission on the deliveries of this trip out
      // of the cash: what is left of it is theirs to hand over.
      const trip = await goingCommission(tx, rider.id);
      commission = cents(trip.fees);
      const due = cents(holds - commission);
      if (Number(sum) > due + 0.004) {
        throw new Refused(
          due <= 0
            ? "You have no cash with you to hand over."
            : commission > 0
              ? `You only have ${formatMoney(due)} to hand over, after your commission of ${formatMoney(commission)}.`
              : `You only have ${formatMoney(due)} with you.`,
        );
      }
      toName = `${to.name} (${roleLabel[to.role]})`;
      const [made] = await tx
        .insert(riderHandovers)
        .values({
          riderId: rider.id,
          riderName: rider.name,
          amount: sum,
          commission: commission.toFixed(2),
          toUserId: to.id,
          toName: to.name,
          day,
          note,
          createdByName: rider.name,
        })
        .returning({ id: riderHandovers.id });
      // Giving back the cash ends the trip: what was delivered on it goes
      // with this handover.
      await endTrip(tx, rider.id, made.id);
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  await audit(rider, {
    area: "money",
    action: "rider.handover",
    subject: rider.name,
    summary:
      `The rider ${rider.name} says they gave ${formatMoney(sum)} in cash to ${toName}` +
      (commission > 0 ? ` (after their commission of ${formatMoney(commission)})` : "") +
      (note ? `: ${note}` : ""),
  });
  pagesChanged();
  return { ok: "Written down. It shows as received once they confirm it." };
}

// A handover written down by mistake, and not confirmed yet: taken back.
export async function riderTakesBack(handoverId: string): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(handoverId))) return { error: "That handover no longer exists." };
  const [gone] = await db
    .delete(riderHandovers)
    .where(
      and(
        eq(riderHandovers.id, handoverId),
        eq(riderHandovers.riderId, rider.id),
        sql`${riderHandovers.confirmedAt} is null`,
      ),
    )
    .returning({ amount: riderHandovers.amount, toName: riderHandovers.toName });
  if (!gone) {
    pagesChanged();
    return { error: "It was already confirmed, so it stays." };
  }
  await audit(rider, {
    area: "money",
    action: "rider.handover_removed",
    subject: rider.name,
    summary: `The rider ${rider.name} took back the handover of ${formatMoney(gone.amount)} to ${gone.toName} (written by mistake)`,
  });
  pagesChanged();
  return { ok: "Removed." };
}

// The business's own day, and the days after it ("2026-12-07").
async function daysAhead(count: number) {
  const { timezone } = await getPrefs();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const start = new Date(today + "T00:00:00Z").getTime();
  return Array.from({ length: count + 1 }, (_, index) => new Date(start + index * 86_400_000).toISOString().slice(0, 10));
}

// How far ahead a rider can put an order.
const SCHEDULE_DAYS = 14;

// "Schedule for another day": the customer asked for tomorrow, or a day
// after. The order leaves the rider's lists of today and waits in the
// scheduled one until that day. An empty day puts it back on today.
export async function riderSchedules(orderId: string, dayTyped: string): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const day = String(dayTyped ?? "");
  if (day) {
    const [, ...later] = await daysAhead(SCHEDULE_DAYS);
    if (!realDay(day) || !later.includes(day)) {
      return { error: "Choose a day from tomorrow on, within two weeks." };
    }
  }
  let name = "";
  let was: string | null = null;
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (order.status !== "shipped" && !waiting.includes(order.status)) {
        throw new Refused("This order can't be scheduled any more.");
      }
      name = orderName(order.ref, order.number);
      const [now] = await tx
        .select({ day: orders.riderScheduledFor })
        .from(orders)
        .where(eq(orders.id, orderId));
      was = now?.day ?? null;
      await tx
        .update(orders)
        .set({
          riderScheduledFor: day || null,
          // A day agreed with the customer settles an earlier failed try.
          ...(day ? { riderFailedAt: null, riderNote: null } : {}),
        })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  if ((day || null) !== was) {
    const words = (one: string) =>
      new Date(one + "T00:00:00Z").toLocaleDateString("en-US", {
        timeZone: "UTC",
        weekday: "short",
        day: "numeric",
        month: "short",
      });
    await audit(rider, {
      area: "orders",
      action: "order.rider_scheduled",
      subject: `Order ${name}`,
      summary: day
        ? `The rider ${rider.name} scheduled the delivery for ${words(day)}: the customer asked for another day`
        : `The rider ${rider.name} put the delivery back on today's list`,
      orderId,
    });
  }
  pagesChanged();
  return null;
}

// The rider opened WhatsApp for the customer's first or second number: the
// button stays marked, so they can tell whom they have written to.
export async function riderMessaged(orderId: string, second: boolean): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return null;
  await db
    .update(orders)
    .set(
      second
        ? { riderMessaged2At: sql`coalesce(${orders.riderMessaged2At}, now())` }
        : { riderMessagedAt: sql`coalesce(${orders.riderMessagedAt}, now())` },
    )
    .where(and(eq(orders.id, orderId), eq(orders.riderId, rider.id)));
  pagesChanged();
  return null;
}

// A note from the rider on one of their orders ("Customer not answering,
// tried 3 times"), seen by the office on the order and on the Riders page.
// With `escalate`, the rider asks the office for help with it: the order is
// marked Escalated until someone of the office hands it back.
export async function riderNote(orderId: string, bodyTyped: string, escalate: boolean): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const body = String(bodyTyped ?? "")
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 1000);
  if (!body) return { error: escalate ? "Say what the office should do, for example: Customer not answering." : "Write the note first." };
  let name = "";
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (!["confirmed", "packed", "shipped"].includes(order.status)) {
        throw new Refused("This order is closed: a note can't be added to it here.");
      }
      name = orderName(order.ref, order.number);
      await tx.insert(orderNotes).values({ orderId, body, userId: rider.id, userName: rider.name, forRider: true });
      if (escalate) await tx.update(orders).set({ riderEscalatedAt: sql`now()` }).where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      return { error: err.message };
    }
    throw err;
  }
  await audit(rider, {
    area: "orders",
    action: escalate ? "order.rider_escalated" : "order.rider_note",
    subject: `Order ${name}`,
    summary: escalate ? `The rider ${rider.name} escalated it to the office: ${body}` : `The rider ${rider.name} added a note: ${body}`,
    orderId,
  });
  pagesChanged();
  return { ok: escalate ? "Sent to the office." : "Note added." };
}

// The rider moved their orders up and down: the list is kept in that order
// (it is theirs alone, and changes nothing else about an order).
export async function riderSorts(orderIds: string[]): Promise<ActionState> {
  const rider = await requireRider();
  const ids = Array.isArray(orderIds) ? [...new Set(orderIds.map(String))].slice(0, 300) : [];
  if (ids.length === 0 || !ids.every(isUuid)) return { error: "The order of the list was not saved. Try again." };
  await db.execute(sql`
    update orders o set rider_sort = placed.at
    from unnest(array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]) with ordinality as placed(id, at)
    where o.id = placed.id and o.rider_id = ${rider.id}`);
  pagesChanged();
  return null;
}

// "Scan": the rider points the phone at the barcode of a parcel's airway
// bill. A parcel of theirs that is waiting is picked up by it; one they
// already have is shown to them. A parcel that is not on their list, and
// has not gone out with anyone yet (it is still New, or waits with another
// rider or a delivery company), becomes theirs by the scan and is picked
// up: the one who holds the parcel is the one who takes it. One that has
// already gone out, is closed or is on hold is refused.
export async function riderScan(codeTyped: string): Promise<Scanned> {
  const rider = await requireRider();
  const typed = String(codeTyped ?? "").trim().slice(0, 40);
  if (!typed) return { error: "Nothing was scanned." };
  const number = orderOfOwnAwb(typed);
  const found = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      riderId: orders.riderId,
    })
    .from(orders)
    .where(
      number !== null && number <= 2_000_000_000
        ? eq(orders.number, number)
        : sql`lower(btrim(${orders.trackingNumber})) = ${typed.toLowerCase()}`,
    )
    .limit(2);
  if (found.length !== 1) return { error: "No order was found for this parcel." };
  const order = found[0];
  const name = orderName(order.ref, order.number);
  if (order.riderId !== rider.id) return takenByScan(rider, order.id);
  if (order.status === "shipped") return { note: `${name} is already picked up.`, name, id: order.id };
  if (order.status === "delivered") return { note: `${name} is already delivered.`, name, id: order.id };
  const result = await riderPickedUp(order.id);
  if (result?.error) return { error: `${name}: ${result.error}`, name, id: order.id };
  return { ok: `${name} is picked up.`, name, id: order.id };
}

// A parcel that was not on the rider's list, scanned by them: given to them
// and picked up in one go, when nobody has taken it out yet.
async function takenByScan(rider: { id: string; name: string }, orderId: string): Promise<Scanned> {
  let name = "";
  let was = "";
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          number: orders.number,
          ref: orders.trackingNumber,
          status: orders.status,
          riderId: orders.riderId,
          riderName: orders.riderName,
          companyId: orders.deliveryCompanyId,
          holdAt: orders.packHoldAt,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new Refused("No order was found for this parcel.");
      name = orderName(order.ref, order.number);
      const [company] = order.companyId
        ? await tx
            .select({ name: deliveryCompanies.name })
            .from(deliveryCompanies)
            .where(eq(deliveryCompanies.id, order.companyId))
        : [];
      const mine = order.riderId === rider.id;
      const holder = mine
        ? null
        : order.riderId
          ? `the rider ${order.riderName ?? "another rider"}`
          : (company?.name ?? null);
      if (order.status === "cancelled" || order.status === "returned") {
        throw new Refused(`${name} is ${order.status}. Give the parcel back to the office.`);
      }
      if (order.status === "delivered") {
        throw new Refused(`${name} is already marked as delivered. Ask the office.`);
      }
      if (order.status === "shipped") {
        throw new Refused(
          mine
            ? `${name} is already picked up.`
            : `${name} has already gone out${holder ? ` with ${holder}` : ""}. Ask the office.`,
        );
      }
      if (order.holdAt) throw new Refused(`${name} is on hold. Ask the office before you take it.`);
      was = mine ? "" : order.status === "new" ? "it was New" : holder ? `it was with ${holder}` : "it was waiting";
      await tx
        .update(orders)
        .set({
          status: "shipped",
          portalAt: sql`coalesce(${orders.portalAt}, now())`,
          dispatchedAt: sql`coalesce(${orders.dispatchedAt}, now())`,
          deliveryCompanyId: null,
          riderId: rider.id,
          riderName: rider.name,
          // (What another rider noted, wrote or planned is not this rider's.)
          ...(mine
            ? {}
            : {
                riderCash: null,
                ...noShort,
                riderHandoverId: null,
                riderMessagedAt: null,
                riderMessaged2At: null,
                riderScheduledFor: null,
              }),
          riderFailedAt: null,
          riderNote: null,
          deliveryCharge: null,
          ...notInExport,
        })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    if (err instanceof Refused) {
      pagesChanged();
      // (Not theirs: there is no card of it on their screen to show.)
      return { error: err.message };
    }
    throw err;
  }
  if (was) {
    await audit(rider, {
      area: "orders",
      action: "order.rider_assigned",
      subject: `Order ${name}`,
      summary: `Assigned to the rider ${rider.name}: they scanned the parcel (${was})`,
      orderId,
    });
  }
  await audit(rider, {
    area: "orders",
    action: "order.dispatched",
    subject: `Order ${name}`,
    summary: `Picked up by the rider ${rider.name}`,
    orderId,
  });
  pagesChanged();
  return {
    ok: was ? `${name} is picked up. It was not on your list: now it is.` : `${name} is picked up.`,
    name,
    id: orderId,
  };
}
