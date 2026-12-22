import "server-only";
import { sql } from "drizzle-orm";

// When a piece (order_items as `i`, its order as `o`) started on its way
// back; nothing while it is still with the customer, or never left.
export const backSince = sql`case
        when i.back_for is not null then (
          select case when i.back_return then f.returned_at else f.delivered_at end
          from orders f where f.id = i.back_for
        )
        when o.status = 'returned' then o.returned_at
        when o.status = 'cancelled' and o.dispatched_at is not null then o.cancelled_at
      end`;

// The parcels that come back to us (RTO), one line for each order whose
// parcel it is: a return, an order cancelled or refused after it left, or
// the pieces an exchange brings back (they come with the exchange's order).
//
//   awaited – pieces still not marked as received on the order
//   got     – pieces received (put back into stock, or thrown away)
//   lost    – pieces marked as not coming back
//   since   – when it started on its way back
//   got_at  – when the last piece was received
//
// Pieces the customer keeps are no part of it, and neither are the old
// pieces of an exchange that has not been delivered yet (they are still
// with the customer).
export const parcelsBack = sql`
  select w.home,
    coalesce(sum(w.quantity) filter (where w.state is null), 0)::int as awaited,
    coalesce(sum(w.quantity) filter (where w.state in ('stock', 'discarded')), 0)::int as got,
    coalesce(sum(w.quantity) filter (where w.state = 'none'), 0)::int as lost,
    min(w.since) as since,
    max(w.back_at) as got_at
  from (
    select coalesce(i.back_for, o.id) as home, i.quantity, i.back_state as state, i.back_at,
      ${backSince} as since
    from order_items i
    join orders o on o.id = i.order_id
    where coalesce(i.back_state, '') <> 'kept'
      and (
        i.back_for is not null
        or o.status = 'returned'
        or (o.status = 'cancelled' and o.dispatched_at is not null)
      )
  ) w
  where w.since is not null
  group by w.home`;

// Who has an order's parcel, for a query that reads the order as `h` and
// its delivery company as `d`: a word that tells them apart ("c:" a
// delivery company, "r:" one of our riders, "n:" a rider whose account is
// gone), their name, and whether it is a rider.
export const holderKey = sql`coalesce('c:' || h.delivery_company_id::text, 'r:' || h.rider_id::text, 'n:' || h.rider_name, '-')`;
export const holderName = sql`coalesce(d.name, 'Rider · ' || h.rider_name, 'Not with anyone')`;
export const holderIsRider = sql`(h.delivery_company_id is null and h.rider_name is not null)`;
