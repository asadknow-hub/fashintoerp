import { sql } from "drizzle-orm";

// What became of the pieces of an order line, for the reports. Written for
// a query that reads order_items as `i` and its order as `o`.
//
// A piece was sent when its order left with the delivery company. Of those:
//   refused   – the order was cancelled after it left (not accepted at the door)
//   returned  – it came back in a return: picked for one (on its own order or
//               on an earlier order of an exchange), or on an order returned
//               whole
//   exchanged – it came back because the customer swapped it for another
// Everything else that was sent stayed with the customer.
//
// (Refused as in refusedParcel of delivery-status.ts, in every report the
// same: the company's file can say so for an order never marked as sent.)
export const pieceRefused = sql`(o.status = 'cancelled' and (
  o.dispatched_at is not null or coalesce(o.courier_kind, '') in ('opened', 'returned') or coalesce(o.cancel_fee, 0) > 0
))`;
export const pieceSent = sql`(o.dispatched_at is not null or ${pieceRefused})`;
export const pieceReturned = sql`(
  o.status <> 'cancelled' and (
    i.back_return
    or (o.status = 'returned' and i.back_for is null and coalesce(i.back_state, '') not in ('kept', 'none'))
  )
)`;
export const pieceExchanged = sql`(o.status <> 'cancelled' and i.back_for is not null and not i.back_return)`;
// What one piece that was damaged or lost had cost by then. Written for a
// query that reads stock_movements as `m` and its size and color as `v`.
export const damageCost = sql`coalesce(m.unit_cost, v.cost)`;
// Any of the three.
export const pieceBack = sql`(${pieceRefused} or ${pieceReturned} or ${pieceExchanged})`;
