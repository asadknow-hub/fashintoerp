import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { within } from "@/lib/order-amount";
import type { ReportRange } from "@/lib/report-range";

// Every order the customers placed in a stretch of time, counted once, and
// what became of it (the top of the report, and its day by day chart).
//
// An exchange makes a new order in the system, but it is not a new order
// from a customer: it is never counted here. It makes the order it replaced
// "exchanged" instead. A return stays on its own order. So each order is in
// exactly one of these, on the day it was taken:
//   cancelled – it was cancelled (before or after it left)
//   returned  – it was sent back (all of it or some pieces)
//   both      – it was swapped for another parcel, and then sent back
//   exchanged – it was swapped for another parcel (and not sent back)
//   delivered – delivered, and nothing came back: a clean sale
//   out       – on its way to the customer right now
//   waiting   – not sent out yet
export const fates = ["delivered", "exchanged", "both", "returned", "cancelled", "out", "waiting"] as const;
export type Fate = (typeof fates)[number];
export type FateDay = { day: string; fate: Fate; n: number; worth: string };

// One line for each day and each of those.
export async function orderFates({ since, until }: ReportRange, timezone: string): Promise<FateDay[]> {
  return db.execute<FateDay>(sql`
    with recursive first as (
      select o.id, o.status, o.created_at,
        (case when o.payment = 'cod' then o.cod_amount else o.total end) as worth
      from orders o
      where o.exchange_of_id is null and ${within(sql`o.created_at`, since, until)}
    ),
    -- the exchanges that followed each of them, all the way down
    after as (
      select f.id as root, x.id, x.status
      from first f join orders x on x.exchange_of_id = f.id
      where x.status <> 'cancelled'
      union all
      select a.root, y.id, y.status
      from after a join orders y on y.exchange_of_id = a.id
      where y.status <> 'cancelled'
    ),
    swapped as (
      select root, bool_or(status = 'returned') as back from after group by root
    ),
    fated as (
      select f.*,
        case
          when f.status = 'cancelled' then 'cancelled'
          when s.root is not null and (f.status = 'returned' or s.back) then 'both'
          when f.status = 'returned' then 'returned'
          when s.root is not null then 'exchanged'
          when f.status = 'delivered' then 'delivered'
          when f.status = 'shipped' then 'out'
          else 'waiting'
        end as fate
      from first f left join swapped s on s.root = f.id
    )
    select
      to_char((f.created_at at time zone ${timezone})::date, 'YYYY-MM-DD') as day,
      f.fate,
      count(*)::int as n,
      coalesce(sum(f.worth), 0) as worth
    from fated f
    group by 1, 2`);
}
