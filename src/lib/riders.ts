import "server-only";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { orders, users } from "@/db/schema";

// Private delivery riders: accounts of the kind "rider" (see src/lib/roles.ts).
// An order goes out with a delivery company or with one of them. Given to a
// rider, it moves through the same steps: with the rider, picked up
// (dispatched), delivered. The cash the rider takes at the door is theirs to
// hand over (see riderHandovers in the schema).

export type Rider = { id: string; name: string; fee: number };

// One colour for each rider, the same wherever the rider is shown: on the
// Riders page's map (their pin, their stops, their line of the list) and on
// their button where an order is given to a rider. The riders take them in
// turn: the ones who can sign in first, by name.
export const RIDER_COLOURS = ["#4f46e5", "#0d9488", "#db2777", "#d97706", "#2563eb", "#7c3aed", "#059669", "#dc2626"];
export const riderOrder = [desc(users.active), asc(users.name)];
export async function riderColours(tx: Tx | typeof db = db): Promise<Map<string, string>> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "rider"))
    .orderBy(...riderOrder);
  return new Map(rows.map((row, index) => [row.id, RIDER_COLOURS[index % RIDER_COLOURS.length]]));
}

// The riders an order can be given to: those who can sign in, and the one
// it is with already (whose access may have been switched off since).
export async function ridersToChoose(tx: Tx | typeof db = db, also?: string | null): Promise<Rider[]> {
  const rows = await tx
    .select({ id: users.id, name: users.name, fee: users.riderFee })
    .from(users)
    .where(
      and(eq(users.role, "rider"), also ? or(eq(users.active, true), eq(users.id, also)) : eq(users.active, true)),
    )
    .orderBy(asc(users.name));
  return rows.map((row) => ({ id: row.id, name: row.name, fee: Number(row.fee ?? 0) }));
}

// The cash each rider holds: what they collected on their delivered orders,
// less what they handed over (confirmed or not yet: a handover that waits to
// be confirmed is no longer in the rider's pocket by their own word), less
// what they kept of it as their pay when a handover was settled.
//   collected – all the cash they ever took at the door
//   handed    – confirmed as received by the office
//   waiting   – written down by the rider, not confirmed yet
//   kept      – their commission, settled at the handovers
// Less than nothing: the rider's pay was more than the cash they collected
// (orders paid beforehand), and the business owes them the rest.
export const riderCashSql = sql`
  select u.id,
    coalesce((select sum(o.rider_cash) from orders o where o.rider_id = u.id), 0) as collected,
    coalesce((select sum(h.amount) from rider_handovers h where h.rider_id = u.id and h.confirmed_at is not null), 0) as handed,
    coalesce((select sum(h.amount) from rider_handovers h where h.rider_id = u.id and h.confirmed_at is null), 0) as waiting,
    coalesce((select sum(h.commission) from rider_handovers h where h.rider_id = u.id), 0) as kept
  from users u
  where u.role = 'rider'`;

export type RiderCash = { collected: number; handed: number; waiting: number; kept: number; holds: number };

export const cents = (value: number) => Math.round(value * 100) / 100;

export async function riderCash(tx: Tx | typeof db, riderId: string): Promise<RiderCash> {
  const [row] = await tx.execute<{ collected: string; handed: string; waiting: string; kept: string }>(
    sql`${riderCashSql} and u.id = ${riderId}`,
  );
  const collected = Number(row?.collected ?? 0);
  const handed = Number(row?.handed ?? 0);
  const waiting = Number(row?.waiting ?? 0);
  const kept = Number(row?.kept ?? 0);
  return { collected, handed, waiting, kept, holds: cents(collected - handed - waiting - kept) };
}

// A rider's work goes by trips, not by days: they may deliver half of what
// they carry at night and the rest the next morning. A trip runs until they
// give back the cash; what they delivered since the handover before belongs
// to it (orders.riderHandoverId). What is still in their car stays with
// them, for the next trip.
//
// Called when a handover is written down: the deliveries of the trip that
// was going are put on it. (A handover that is taken out again lets them
// go: they are on the going trip once more.)
export async function endTrip(tx: Tx, riderId: string, handoverId: string) {
  await tx
    .update(orders)
    .set({ riderHandoverId: handoverId })
    .where(sql`${orders.riderId} = ${riderId} and ${orders.riderCash} is not null and ${orders.riderHandoverId} is null`);
}

// A delivery of the trip that is going: made by a rider, its cash not
// handed over yet.
export const onGoingTrip = sql`(${orders.riderId} is not null and ${orders.riderCash} is not null and ${orders.riderHandoverId} is null)`;

// A cancelled order its rider brought back, not settled yet: the office
// says at the next "Receive cash" whether the rider is paid for that trip
// to the door (orders.riderCancelPay). Older ones are no longer asked.
export const cameBackUnsettled = sql`(
  ${orders.status} = 'cancelled' and ${orders.riderId} is not null and ${orders.riderCancelHandoverId} is null
  and coalesce(${orders.cancelledAt}, ${orders.createdAt}) > now() - interval '60 days'
  and exists (
    select 1 from rider_runs r
    where r.order_id = ${orders.id} and r.rider_id = ${orders.riderId}
      and r.outcome = 'cancelled' and r.picked_at is not null
  )
)`;

// The rider's commission on the deliveries of the trip that is going.
export async function goingCommission(tx: Tx | typeof db, riderId: string) {
  const [row] = await tx
    .select({
      count: sql<number>`count(*)::int`,
      cash: sql<string>`coalesce(sum(${orders.riderCash}), 0)`,
      fees: sql<string>`coalesce(sum(${orders.deliveryCharge}), 0)`,
    })
    .from(orders)
    .where(sql`${orders.riderId} = ${riderId} and ${onGoingTrip}`);
  return { count: row?.count ?? 0, cash: Number(row?.cash ?? 0), fees: Number(row?.fees ?? 0) };
}
