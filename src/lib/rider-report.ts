import "server-only";
import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, riderHandovers, riderRuns, users } from "@/db/schema";

// A rider's report: what they took out on each trip, and what became of it.
//
// A trip runs until the rider gives back the cash (see endTrip in
// src/lib/riders.ts), so the trips are the rider's cash handovers, oldest
// first, and the one that is going now. A handover in whose time nothing
// was picked up, delivered or given back is cash from before and no trip of
// its own.
//
// Each time an order was with the rider is one line of rider_runs (kept by
// the database, see the schema). A line belongs to the trip it was picked up
// on, and to every trip after it until it is delivered, comes back, or goes
// to someone else:
//   picked    – picked up on this trip
//   carried   – still in the car from the trip before
//   delivered – delivered on this trip (the same ones as the Riders page
//               shows for the handover: orders.riderHandoverId)
//   cameBack  – cancelled after the rider took it out: it came back with them
//   moved     – given to another rider, a delivery company, or the office
//   still     – with the rider when the trip ended (or now)

export type Run = {
  id: string;
  orderId: string;
  number: number;
  ref: string | null;
  customer: string;
  area: string | null;
  city: string | null;
  // The order's own status now.
  status: string;
  givenAt: Date;
  pickedAt: Date | null;
  endedAt: Date | null;
  outcome: "delivered" | "cancelled" | "reassigned" | "taken_back" | null;
  wentTo: string | null;
  // A delivery: the cash taken at the door and the rider's commission.
  cash: number;
  fee: number;
  // Still out: the rider said it could not be delivered.
  failedAt: Date | null;
  note: string | null;
};

export type Trip = {
  // The handover that ended it, or "going".
  key: string;
  number: number;
  from: Date | null;
  // Empty: it is going now.
  to: Date | null;
  handover: { amount: string; toName: string; confirmed: boolean } | null;
  picked: Run[];
  carried: Run[];
  delivered: Run[];
  cameBack: Run[];
  moved: Run[];
  still: Run[];
  // Given to the rider and never picked up: waiting for them now, or given
  // to someone else or cancelled before they came for it.
  waiting: Run[];
  notPicked: Run[];
  cash: number;
  fees: number;
};

// The trips shown: the going one and this many before it.
const SHOWN = 30;

const money = (value: string | null) => Number(value ?? 0);

// The share delivered of what is settled: delivered, or back undelivered.
export const deliveryRate = (delivered: number, cameBack: number) =>
  delivered + cameBack === 0 ? null : Math.round((delivered / (delivered + cameBack)) * 100);

export async function riderReport(riderId: string) {
  const previous = sql`(select max(p.created_at) from rider_handovers p
    where p.rider_id = ${riderHandovers.riderId} and p.created_at < ${riderHandovers.createdAt} and p.amount >= 0)`;
  const [[rider], handovers, [totals]] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, active: users.active, fee: users.riderFee })
      .from(users)
      .where(and(eq(users.id, riderId), eq(users.role, "rider"))),
    db
      .select({
        id: riderHandovers.id,
        createdAt: riderHandovers.createdAt,
        amount: riderHandovers.amount,
        toName: riderHandovers.toName,
        confirmedAt: riderHandovers.confirmedAt,
        // Something happened in its time: it ended a trip.
        // (Money the office paid the rider ends no trip.)
        busy: sql<boolean>`${riderHandovers.amount} >= 0 and (
          exists (select 1 from orders o where o.rider_handover_id = ${riderHandovers.id})
          or exists (
            select 1 from rider_runs r
            where r.rider_id = ${riderHandovers.riderId} and r.picked_at is not null and (
              (r.picked_at <= ${riderHandovers.createdAt} and r.picked_at > coalesce(${previous}, '-infinity'::timestamptz))
              or (r.ended_at <= ${riderHandovers.createdAt} and r.ended_at > coalesce(${previous}, '-infinity'::timestamptz))
            )
          )
        )`,
      })
      .from(riderHandovers)
      .where(eq(riderHandovers.riderId, riderId))
      .orderBy(asc(riderHandovers.createdAt), asc(riderHandovers.id)),
    // Everything they ever did, in one line.
    db
      .select({
        picked: sql<number>`(count(*) filter (where ${riderRuns.pickedAt} is not null))::int`,
        delivered: sql<number>`(count(*) filter (where ${riderRuns.outcome} = 'delivered'))::int`,
        cameBack: sql<number>`(count(*) filter (where ${riderRuns.outcome} = 'cancelled' and ${riderRuns.pickedAt} is not null))::int`,
        moved: sql<number>`(count(*) filter (where ${riderRuns.outcome} in ('reassigned', 'taken_back')))::int`,
        still: sql<number>`(count(*) filter (where ${riderRuns.outcome} is null and ${riderRuns.pickedAt} is not null))::int`,
        cash: sql<string>`coalesce(sum(${orders.riderCash}) filter (where ${riderRuns.outcome} = 'delivered'), 0)`,
        fees: sql<string>`coalesce(sum(${orders.deliveryCharge}) filter (where ${riderRuns.outcome} = 'delivered'), 0)`,
      })
      .from(riderRuns)
      .innerJoin(orders, eq(orders.id, riderRuns.orderId))
      .where(eq(riderRuns.riderId, riderId)),
  ]);
  if (!rider) return null;

  // The handovers that ended a trip, oldest first; the going trip comes
  // after the last of them.
  const ended = handovers.filter((one) => one.busy);
  const going = ended.length;
  const first = Math.max(0, going - SHOWN);
  // What was in the rider's hands on the trips shown had not left them
  // before the first of these began.
  const since = first > 0 ? ended[first - 1].createdAt : null;
  const rows = await db
    .select({
      id: riderRuns.id,
      orderId: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      customer: customers.name,
      area: orders.area,
      city: orders.city,
      status: orders.status,
      givenAt: riderRuns.givenAt,
      pickedAt: riderRuns.pickedAt,
      endedAt: riderRuns.endedAt,
      outcome: riderRuns.outcome,
      wentTo: riderRuns.wentTo,
      cash: orders.riderCash,
      fee: orders.deliveryCharge,
      handoverId: orders.riderHandoverId,
      failedAt: orders.riderFailedAt,
      note: orders.riderNote,
    })
    .from(riderRuns)
    .innerJoin(orders, eq(orders.id, riderRuns.orderId))
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        eq(riderRuns.riderId, riderId),
        since ? or(isNull(riderRuns.endedAt), gte(riderRuns.endedAt, since)) : undefined,
      ),
    )
    .orderBy(asc(riderRuns.givenAt), asc(orders.number))
    .limit(6000);

  const ends = ended.map((one) => one.createdAt.getTime());
  const place = new Map(ended.map((one, index) => [one.id, index]));
  // The trip a moment falls in: the first one that ended at or after it.
  const tripAt = (when: Date) => {
    const index = ends.findIndex((end) => end >= when.getTime());
    return index === -1 ? going : index;
  };

  const blank = (index: number): Trip => {
    const handover = ended[index];
    return {
      key: handover ? handover.id : "going",
      number: index + 1,
      from: null,
      to: handover ? handover.createdAt : null,
      handover: handover
        ? { amount: handover.amount, toName: handover.toName, confirmed: handover.confirmedAt !== null }
        : null,
      picked: [],
      carried: [],
      delivered: [],
      cameBack: [],
      moved: [],
      still: [],
      waiting: [],
      notPicked: [],
      cash: 0,
      fees: 0,
    };
  };
  const trips = new Map<number, Trip>();
  for (let index = first; index <= going; index++) trips.set(index, blank(index));

  for (const row of rows) {
    const delivered = row.outcome === "delivered";
    const run: Run = {
      ...row,
      cash: delivered ? money(row.cash) : 0,
      fee: delivered ? money(row.fee) : 0,
      failedAt: row.outcome === null ? row.failedAt : null,
      note: row.outcome === null ? row.note : null,
    };
    // The trip it left the rider on. A delivery is on the trip its cash was
    // handed over for (the going one while it is not handed over).
    const end =
      row.endedAt === null
        ? Infinity
        : delivered && row.handoverId && place.has(row.handoverId)
          ? (place.get(row.handoverId) as number)
          : delivered && !row.handoverId && row.cash !== null
            ? going
            : tripAt(row.endedAt);
    if (row.pickedAt === null) {
      if (row.endedAt === null) trips.get(going)?.waiting.push(run);
      else trips.get(end)?.notPicked.push(run);
      continue;
    }
    const pick = Math.min(tripAt(row.pickedAt), end);
    for (let index = Math.max(pick, first); index <= Math.min(end, going); index++) {
      const trip = trips.get(index) as Trip;
      (index === pick ? trip.picked : trip.carried).push(run);
      if (index < end) trip.still.push(run);
      else if (delivered) {
        trip.delivered.push(run);
        trip.cash += run.cash;
        trip.fees += run.fee;
      } else if (row.outcome === "cancelled") trip.cameBack.push(run);
      else trip.moved.push(run);
    }
  }

  const time = (when: Date | null) => (when ? when.getTime() : 0);
  for (const [index, trip] of trips) {
    trip.delivered.sort((a, b) => time(a.endedAt) - time(b.endedAt));
    trip.cameBack.sort((a, b) => time(a.endedAt) - time(b.endedAt));
    trip.moved.sort((a, b) => time(a.endedAt) - time(b.endedAt));
    trip.still.sort((a, b) => time(a.pickedAt) - time(b.pickedAt));
    trip.cash = Math.round(trip.cash * 100) / 100;
    trip.fees = Math.round(trip.fees * 100) / 100;
    // It began with what was still in the car, where the trip before ended;
    // else with the first pick-up.
    const before = index > 0 ? ended[index - 1].createdAt : null;
    const firstPick = trip.picked.reduce<Date | null>(
      (earliest, run) => (run.pickedAt && (!earliest || run.pickedAt < earliest) ? run.pickedAt : earliest),
      null,
    );
    trip.from = trip.carried.length > 0 ? (before ?? firstPick) : (firstPick ?? before);
  }

  return {
    rider: { id: rider.id, name: rider.name, active: rider.active, fee: rider.fee === null ? null : Number(rider.fee) },
    // Newest first: the going trip, then the ones before it.
    trips: [...trips.values()].reverse(),
    // Trips that ended before the ones shown.
    older: first,
    totals: {
      trips: going,
      picked: totals?.picked ?? 0,
      delivered: totals?.delivered ?? 0,
      cameBack: totals?.cameBack ?? 0,
      moved: totals?.moved ?? 0,
      still: totals?.still ?? 0,
      cash: money(totals?.cash ?? null),
      fees: money(totals?.fees ?? null),
    },
  };
}
