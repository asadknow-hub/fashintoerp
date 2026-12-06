"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { orders, riderHandovers, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireRider } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, orderName, plainNumber } from "@/lib/format";
import { riderCash } from "@/lib/riders";
import { roleLabel } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";

// Everything a rider can do, from their own screen. Each of these asks for
// the rider by name (requireRider) and touches only an order that is with
// that very rider: nothing else of the system can be reached from here.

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
export async function riderDelivered(orderId: string, cashTyped: string): Promise<ActionState> {
  const rider = await requireRider();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const cash = money(cashTyped);
  if (cash === null) return { error: "Type the cash you collected (0 if nothing)." };
  let done = { name: "", due: "0" };
  try {
    await db.transaction(async (tx) => {
      const order = await mine(tx, orderId, rider.id);
      if (order.status !== "shipped" && !waiting.includes(order.status)) {
        throw new Refused(
          order.status === "delivered" ? "This order is already delivered." : "This order can't be delivered any more.",
        );
      }
      const [me] = await tx.select({ fee: users.riderFee }).from(users).where(eq(users.id, rider.id));
      done = {
        name: orderName(order.ref, order.number),
        due: order.payment === "cod" || order.exchangeOfId ? order.codAmount : "0",
      };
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
  const differs = Math.abs(Number(cash) - Number(done.due)) > 0.004;
  await audit(rider, {
    area: "orders",
    action: "order.delivered",
    subject: `Order ${done.name}`,
    summary:
      `Delivered by the rider ${rider.name}, cash collected ${formatMoney(cash)}` +
      (differs ? ` (the order's COD is ${formatMoney(done.due)})` : ""),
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
      if (Number(sum) > holds + 0.004) {
        throw new Refused(
          holds > 0
            ? `You only have ${formatMoney(holds)} with you.`
            : "You have no cash with you to hand over.",
        );
      }
      toName = `${to.name} (${roleLabel[to.role]})`;
      await tx.insert(riderHandovers).values({
        riderId: rider.id,
        riderName: rider.name,
        amount: sum,
        toUserId: to.id,
        toName: to.name,
        day,
        note,
        createdByName: rider.name,
      });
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
    summary: `The rider ${rider.name} says they gave ${formatMoney(sum)} in cash to ${toName}` + (note ? `: ${note}` : ""),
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
