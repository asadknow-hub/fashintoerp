import "server-only";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { users } from "@/db/schema";

// Private delivery riders: accounts of the kind "rider" (see src/lib/roles.ts).
// An order goes out with a delivery company or with one of them. Given to a
// rider, it moves through the same steps: with the rider, picked up
// (dispatched), delivered. The cash the rider takes at the door is theirs to
// hand over (see riderHandovers in the schema).

export type Rider = { id: string; name: string; fee: number };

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
// be confirmed is no longer in the rider's pocket by their own word).
//   collected – all the cash they ever took at the door
//   handed    – confirmed as received by the office
//   waiting   – written down by the rider, not confirmed yet
export const riderCashSql = sql`
  select u.id,
    coalesce((select sum(o.rider_cash) from orders o where o.rider_id = u.id), 0) as collected,
    coalesce((select sum(h.amount) from rider_handovers h where h.rider_id = u.id and h.confirmed_at is not null), 0) as handed,
    coalesce((select sum(h.amount) from rider_handovers h where h.rider_id = u.id and h.confirmed_at is null), 0) as waiting
  from users u
  where u.role = 'rider'`;

export type RiderCash = { collected: number; handed: number; waiting: number; holds: number };

export async function riderCash(tx: Tx | typeof db, riderId: string): Promise<RiderCash> {
  const [row] = await tx.execute<{ collected: string; handed: string; waiting: string }>(
    sql`${riderCashSql} and u.id = ${riderId}`,
  );
  const collected = Number(row?.collected ?? 0);
  const handed = Number(row?.handed ?? 0);
  const waiting = Number(row?.waiting ?? 0);
  return { collected, handed, waiting, holds: Math.round((collected - handed - waiting) * 100) / 100 };
}
