import { type SQL, sql } from "drizzle-orm";
import { orders } from "@/db/schema";

// What an order brings in: the cash collected on delivery, or, for an order
// that was paid beforehand, the value of its items and delivery.
// (An exchange always counts by its COD, even when that is zero: nothing was
// paid beforehand, the goods were paid for on the order it replaces.)
export const orderAmount = sql<string>`case when ${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null then ${orders.codAmount} else ${orders.total} end`;

// The orders that replaced `id` in exchanges, all the way down the chain
// (cancelled ones left out).
const below = (id: SQL) => sql`
  with recursive chain as (
    select x.id, x.status, x.return_amount from orders x
    where x.exchange_of_id = ${id} and x.status <> 'cancelled'
    union all
    select y.id, y.status, y.return_amount from orders y
    join chain c on y.exchange_of_id = c.id
    where y.status <> 'cancelled'
  )`;

// Was an order that replaced this one in an exchange (or one further down
// the chain) returned in full in the end? Then nothing was sold after all:
// the customer got their money back. (A return of only some of the pieces
// leaves a sale of what was kept: see soldAmount.)
export const exchangeReturned = (id: SQL) => sql`exists (
  ${below(id)}
  select 1 from chain where status = 'returned' and return_amount is null
)`;

// Was anything of an order's exchange sent back in the end, all of it or
// some pieces? The order was then exchanged and returned.
export const exchangeCameBack = sql`exists (
  ${below(sql.raw('"orders"."id"'))}
  select 1 from chain where status = 'returned'
)`;

// What came back to the customer for a return of some pieces, made on an
// order further down the chain of exchanges.
const returnedBelow = (id: SQL) => sql`coalesce((
  ${below(id)}
  select sum(return_amount) from chain where status = 'returned'
), 0)`;

// A return of only some of an order's pieces: the pieces the customer kept
// were still sold.
const partReturned = sql`(${orders.status} = 'returned' and ${orders.returnAmount} is not null)`;

// An order that counts as a sale: not cancelled, not returned (unless only
// some of its pieces were), not an exchange (that replaces pieces already
// sold; its COD is only the delivery charge), and not an order whose
// exchange was returned in full in the end.
// (The order's own id is written out in full so it can never be mistaken
// for a column of the orders looked at inside.)
export const countsAsSale = sql`(
  (${orders.status} not in ('cancelled', 'returned') or ${partReturned})
  and ${orders.exchangeOfId} is null
  and not ${exchangeReturned(sql.raw('"orders"."id"'))}
)`;

// What a sale brought in: the order's amount, less what came back to the
// customer for the pieces that were returned when only some of them were
// (on the order itself, or on an order that replaced it in an exchange).
export const soldAmount = sql<string>`(
  case when ${partReturned} then greatest(${orderAmount} - ${orders.returnAmount}, 0)
    else greatest(${orderAmount} - ${returnedBelow(sql.raw('"orders"."id"'))}, 0) end
)`;

// One row per line of an order, with `counts`: whether its pieces count as
// sold, and `share`: that line's part of what the sale brought in.
//
// A sale is a chain: the first order, where the goods were paid for, and
// the exchanges that followed it. What was sold in the end is what the
// customer holds at the end of the chain: the pieces of the last order that
// did not come back, and the pieces kept from the orders before it. The
// money is what was paid on the first order, less what came back for a
// return of some pieces; it is split over those lines by their value (or
// by pieces when no prices were typed). The sale is dated by its first
// order.
export const itemShares = sql`
  with recursive member as (
    select o.id, o.id as root from orders o where o.exchange_of_id is null
    union all
    select c.id, m.root from orders c join member m on c.exchange_of_id = m.id
  ),
  sale as (
    select
      r.id as root,
      r.created_at,
      r.status <> 'cancelled'
        and not coalesce(bool_or(o.status = 'returned' and o.return_amount is null), false) as stands,
      greatest(
        (case when r.payment = 'cod' then r.cod_amount else r.total end)
        - coalesce(sum(o.return_amount) filter (where o.status = 'returned'), 0),
        0
      ) as amount
    from member m
    join orders o on o.id = m.id and o.status <> 'cancelled'
    join orders r on r.id = m.root
    group by r.id
  ),
  line as (
    select
      i.order_id, i.variant_id, i.quantity, i.unit_cost, o.status, o.exchange_of_id,
      s.root, s.created_at, s.amount,
      (i.quantity * i.unit_price - i.discount) as value,
      s.stands and (
        case
          -- the last order of the chain: what did not come back
          when not exists (
            select 1 from orders x where x.exchange_of_id = o.id and x.status <> 'cancelled'
          ) then
            case when o.status = 'returned' then i.back_state = 'kept'
              else coalesce(i.back_state, '') not in ('stock', 'discarded') end
          -- an order that was exchanged: what the customer kept from it
          else coalesce(i.back_state, '') in ('kept', 'none')
        end
      ) as counts
    from order_items i
    join orders o on o.id = i.order_id and o.status <> 'cancelled'
    join member m on m.id = o.id
    join sale s on s.root = m.root
  )
  select
    order_id, variant_id, quantity, unit_cost, root, status, created_at, exchange_of_id, counts,
    case when not counts then 0
      when sum(value) filter (where counts) over w > 0
        then amount * value / sum(value) filter (where counts) over w
      else amount * quantity::numeric / nullif(sum(quantity) filter (where counts) over w, 0)
    end as share
  from line
  window w as (partition by root)`;

// The delivery company's side of an order.
//
// What it collected from customers: the COD of an order it delivered. That
// stays collected even if the order was returned afterwards; the customer is
// paid back by bank transfer, not by the delivery company.
export const courierCollected = sql<string>`(
  case when ${orders.deliveredAt} is not null and ${orders.status} in ('delivered', 'returned')
    then ${orders.codAmount} else 0 end
)`;

// What it keeps for itself: the delivery charge of a delivered order, the
// charge for collecting a return, and the charge for a parcel that was
// opened and then refused. (With a rider of our own: their fee for a
// delivery, and what they were paid for a cancelled order they brought back.)
export const courierCharges = sql<string>`(
  case when ${orders.deliveredAt} is not null and ${orders.status} in ('delivered', 'returned')
    then coalesce(${orders.deliveryCharge}, 0) else 0 end
  + case when ${orders.status} = 'returned' then coalesce(${orders.returnCharge}, 0) else 0 end
  + case when ${orders.status} = 'cancelled'
    then coalesce(${orders.cancelFee}, 0) + coalesce(${orders.riderCancelPay}, 0) else 0 end
)`;

// What goes back to the customer by bank transfer on a return: what they
// paid for the goods (on an exchange, what they paid on the order it
// replaced), less the part of the delivery cost they agreed to cover.
// On a return of only some pieces, that is what they paid less the price of
// the pieces they keep.
export const customerRefund = sql<string>`(
  case when ${orders.status} = 'returned' and ${orders.deliveredAt} is not null
    then greatest(coalesce(${orders.returnAmount}, ${orders.refundBase}, ${orderAmount}) - coalesce(${orders.returnFee}, 0), 0)
    else 0 end
)`;

// What an order earned in the end: the money that came in for it once it was
// delivered (its COD, or what was paid beforehand), less everything the
// delivery company charged, less what was sent back to the customer. A
// return therefore costs both delivery trips, less what the customer covered.
export const orderIncome = sql<string>`(
  case when ${orders.deliveredAt} is not null and ${orders.status} in ('delivered', 'returned')
    then ${orderAmount} else 0 end
  - ${courierCharges}
  - ${customerRefund}
)`;

// Cash that is missing on an order one of our riders delivered: they took
// less than its COD, and no Owner has said yet what the rest is (see
// src/lib/rider-short.ts).
export const riderShort = sql<string>`(
  case when ${orders.riderCash} is not null and ${orders.deliveredAt} is not null
    and ${orders.status} in ('delivered', 'returned')
    and (${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null)
    then greatest(${orders.codAmount} - ${orders.riderCash}
      - case when ${orders.riderShortDecision} = 'paid' then coalesce(${orders.riderShortAmount}, 0) else 0 end, 0)
    else 0 end
)`;

/* ---------- A period of time ---------- */

// Where "the last N days" starts: at midnight, in the business's own time
// zone, N − 1 days ago. So "last 7 days" is today and the six days before
// it, whole days, not the last 168 hours. Nothing for "all time".
export function periodStart(days: number | null, timezone: string): SQL | null {
  if (days === null) return null;
  return sql`((date_trunc('day', now() at time zone ${timezone}) - make_interval(days => ${days - 1})) at time zone ${timezone})`;
}

// A stretch of time by name, for the accounts pages: where it starts and
// (for a month that is over) where it ends, both at midnight in the
// business's own time zone. Nothing means "no limit on that side".
export const namedPeriods = [
  { key: "month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "90", label: "Last 90 days" },
  { key: "year", label: "This year" },
  { key: "all", label: "All time" },
] as const;
export type PeriodKey = (typeof namedPeriods)[number]["key"];

export function periodRange(key: PeriodKey, timezone: string): { from: SQL | null; to: SQL | null } {
  const startOf = (unit: "month" | "year", back = sql`interval '0'`) =>
    sql`((date_trunc(${unit}, now() at time zone ${timezone}) - ${back}) at time zone ${timezone})`;
  switch (key) {
    case "month":
      return { from: startOf("month"), to: null };
    case "last-month":
      return { from: startOf("month", sql`interval '1 month'`), to: startOf("month") };
    case "90":
      return { from: periodStart(90, timezone), to: null };
    case "year":
      return { from: startOf("year"), to: null };
    default:
      return { from: null, to: null };
  }
}

// The same stretch for something kept as a calendar day (no time of day).
export const dayWithin = (day: SQL, range: { from: SQL | null; to: SQL | null }, timezone: string) =>
  sql`(
    ${range.from === null ? sql`true` : sql`${day} >= (${range.from} at time zone ${timezone})::date`}
    and ${range.to === null ? sql`true` : sql`${day} < (${range.to} at time zone ${timezone})::date`}
  )`;

export const within = (at: SQL, since: SQL | null, until: SQL | null = null) =>
  sql`(
    ${since === null ? sql`true` : sql`${at} >= ${since}`}
    and ${until === null ? sql`true` : sql`${at} < ${until}`}
  )`;

// The money of a period, each amount counted on the day it happened: an
// order's COD and delivery charge on the day it was delivered, a return's
// charge and refund on the day it was returned, an opened-parcel fee on the
// day it was cancelled. So an order delivered in one month and returned in
// the next shows as money in for the first and money out for the second,
// the way the delivery company's own statements have it.
//
// The pieces are sums: use them in a select over orders.
export function periodMoney(since: SQL | null, until: SQL | null = null) {
  const delivered = sql`(
    ${orders.deliveredAt} is not null and ${orders.status} in ('delivered', 'returned')
    and ${within(sql`${orders.deliveredAt}`, since, until)}
  )`;
  const returned = sql`(
    ${orders.status} = 'returned'
    and ${within(sql`coalesce(${orders.returnedAt}, ${orders.deliveredAt}, ${orders.createdAt})`, since, until)}
  )`;
  const cancelled = sql`(
    ${orders.status} = 'cancelled'
    and ${within(sql`coalesce(${orders.cancelledAt}, ${orders.createdAt})`, since, until)}
  )`;
  // What came in for the delivered orders: their COD, or what was paid beforehand.
  const sales = sql<string>`coalesce(sum(${orderAmount}) filter (where ${delivered}), 0)`;
  // What was collected from customers: the COD, less what one of our riders
  // did not get of it.
  const collected = sql<string>`coalesce(sum(${orders.codAmount} - ${riderShort}) filter (where ${delivered}), 0)`;
  // What it kept: delivery charges, return charges, opened-parcel fees.
  const charges = sql<string>`(
    coalesce(sum(${orders.deliveryCharge}) filter (where ${delivered}), 0)
    + coalesce(sum(${orders.returnCharge}) filter (where ${returned}), 0)
    + coalesce(sum(coalesce(${orders.cancelFee}, 0) + coalesce(${orders.riderCancelPay}, 0)) filter (where ${cancelled}), 0)
  )`;
  // What went back to customers by bank transfer.
  const refunds = sql<string>`coalesce(sum(${customerRefund}) filter (where ${returned}), 0)`;
  // What our riders did not collect of it.
  const short = sql<string>`coalesce(sum(${riderShort}) filter (where ${delivered}), 0)`;
  const shortOrders = sql<number>`(count(*) filter (where ${delivered} and ${riderShort} >= 0.01))::int`;
  // What the business earned: money in for delivered orders, less the
  // delivery company's charges, less refunds.
  const income = sql<string>`(
    coalesce(sum(${orderAmount}) filter (where ${delivered}), 0) - ${short} - ${charges} - ${refunds}
  )`;
  // The orders `sales` is the money of, and how many of them were returned
  // since.
  const deliveredOrders = sql<number>`(count(*) filter (where ${delivered}))::int`;
  const returnedSince = sql<number>`(count(*) filter (where ${delivered} and ${orders.status} = 'returned'))::int`;
  // Orders with anything at all in the period.
  const touched = sql`(${delivered} or ${returned} or ${cancelled})`;
  return {
    delivered,
    returned,
    cancelled,
    sales,
    collected,
    charges,
    refunds,
    short,
    shortOrders,
    income,
    deliveredOrders,
    returnedSince,
    touched,
  };
}
