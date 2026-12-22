import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { customers, orders } from "@/db/schema";
import { orderName } from "@/lib/format";
import { marketingTotals } from "@/lib/marketing";
import { customerRefund } from "@/lib/order-amount";
import {
  type Bank,
  type Breakdown,
  cents,
  type InLine,
  type MoneyLine,
  type OrderLine,
  type RefundLine,
  type Side,
  type SideSums,
  type TripLine,
} from "@/lib/payout-math";

// Payouts: the company's bank (see src/lib/payout-math.ts for the sums).
// This file reads what is behind them:
//
//   money received   the statements whose money arrived (delivery
//                    companies), the cash handed over and confirmed (riders),
//                    less the riders' pay: it is paid out of that cash when
//                    it is received (a handover settled on the Riders page
//                    has it taken off already; for any other, the fee of
//                    each delivery it covers is taken off here). Each
//                    handover is one trip of its rider: see `trips` below.
//   stock used       what the pieces of the delivered orders that money was
//                    for cost, less the pieces that came back into stock
//   refunds          money sent back to customers
//   payouts          the amounts drawn from a side (payout_draws)
//
// Nothing is frozen: every figure is worked out from the orders, statements
// and handovers as they are now.

// A line of a statement that says the parcel was delivered (the same rule
// as kindOf in src/lib/receipts.ts).
const deliveredLine = sql`(
  l.status ~* '\\mdelivered\\M'
  and l.status !~* '(cancel|return|\\mrto\\M|un-?delivered|not\\s+delivered)'
)`;

// Of the order `x` in a query: the part of its rider_cash the rider did not
// collect but owes (an Owner said so: src/lib/rider-short.ts).
const owedPart = sql`(case when x.rider_short_decision = 'owes'
  then least(coalesce(x.rider_short_amount, 0), coalesce(x.rider_cash, 0)) else 0 end)`;

// The delivered orders whose money came in, one row each (`lines`):
//   - an order a paid statement lists as delivered, with the COD and the
//     charges that statement (and any later one) has for it;
//   - a rider's delivered orders, the oldest first, as far as the cash they
//     handed over covers them (less their fee for each one). What a rider
//     owes for cash they did not collect ("owed", part of rider_cash) comes
//     after the trips that were handed over, and before what they delivered
//     since ("going"): the order counts with the cash it had, and with the
//     rest once that is given too. (So what they give for it is not taken
//     for the cash of a new delivery, which is still with them.)
const countedOrders = sql`
  with paid as (
    select l.order_id,
      (array_agg('Statement ' || r.invoice_no order by r.received_at, r.id) filter (where ${deliveredLine}))[1] as via,
      sum(l.cod) as cod, sum(l.charges) as charge
    from delivery_receipt_lines l
    join delivery_receipts r on r.id = l.receipt_id
    where r.accepted_at is not null and r.received_at is not null and l.order_id is not null
    group by l.order_id
    having bool_or(${deliveredLine})
  ),
  ridden as (
    select o.id as order_id, 'Rider ' || coalesce(o.rider_name, '') as via,
      o.own + case when o.owed_upto <= coalesce(h.handed, 0) + 0.005 then o.owed else 0 end as cod,
      coalesce(o.delivery_charge, 0) as charge
    from (
      select y.*,
        sum(y.net) over in_order
          + case when y.going then coalesce(sum(y.owed) filter (where not y.going) over of_rider, 0) else 0 end as upto,
        case when y.going then sum(y.net) over of_rider else sum(y.net) filter (where not y.going) over of_rider end
          + sum(y.owed) over in_order as owed_upto
      from (
        select z.*, greatest(z.own - coalesce(z.delivery_charge, 0), 0) as net,
          not bool_or(z.given) over (partition by z.rider_id order by z.delivered_at desc, z.number desc) as going
        from (
          select x.id, x.number, x.delivered_at, x.rider_id, x.rider_name, x.delivery_charge,
            coalesce(x.rider_cash, 0) - ${owedPart} as own, ${owedPart} as owed,
            exists (
              select 1 from rider_handovers g where g.id = x.rider_handover_id and g.confirmed_at is not null
            ) as given
          from orders x
          where x.rider_id is not null and x.delivered_at is not null and x.status in ('delivered', 'returned')
        ) z
      ) y
      window of_rider as (partition by y.rider_id),
        in_order as (partition by y.rider_id order by y.delivered_at, y.number)
    ) o
    left join (
      -- A handover settled with the rider's pay says what they kept
      -- (commission): with it, it covers the cash of its trip in full.
      -- Counted here as the orders are, less the fee of each one.
      select g.rider_id,
        sum(g.amount + coalesce(g.commission, 0)) - coalesce(sum(t.fees), 0) as handed
      from rider_handovers g
      left join lateral (
        select sum(least(coalesce(x.delivery_charge, 0), coalesce(x.rider_cash, 0) - ${owedPart})) as fees
        from orders x
        where x.rider_handover_id = g.id and g.commission is not null
          and x.delivered_at is not null and x.status in ('delivered', 'returned')
      ) t on true
      where g.confirmed_at is not null and g.rider_id is not null
      group by g.rider_id
    ) h on h.rider_id = o.rider_id
    where o.upto <= coalesce(h.handed, 0) + 0.005
  ),
  counted as (
    select order_id, via, 'company' as side, cod, charge from paid
    union all
    select order_id, via, 'riders' as side, cod, charge from ridden
    where order_id not in (select order_id from paid)
  ),
  lines as (
    select n.side, o.id, o.number, o.tracking_number as ref, c.name as customer, n.via,
      o.delivered_at, n.cod, n.charge,
      -- A rider's order whose pay was not taken out of the cash at a settled
      -- handover: the rider is paid their fee for it from the cash received.
      (n.side = 'riders' and not exists (
        select 1 from rider_handovers g where g.id = o.rider_handover_id and g.commission is not null
      )) as pay_due,
      -- The trip (confirmed handover) a rider's order belongs to: the one
      -- it was handed over with; for an order from before trips were kept,
      -- the rider's first handover after the delivery, else their latest.
      case when n.side = 'riders' then o.rider_id end as rider_id,
      case when n.side = 'riders' then coalesce(
        (select g.id from rider_handovers g where g.id = o.rider_handover_id and g.confirmed_at is not null),
        (select g.id from rider_handovers g
          where g.rider_id = o.rider_id and g.confirmed_at is not null and g.created_at >= o.delivered_at
          order by g.created_at, g.id limit 1),
        (select g.id from rider_handovers g
          where g.rider_id = o.rider_id and g.confirmed_at is not null
          order by g.created_at desc, g.id limit 1)
      ) end as trip_id,
      coalesce(sum(i.quantity) filter (where coalesce(i.back_state, '') <> 'stock'), 0)::int as pieces,
      coalesce(sum(i.quantity) filter (
        where i.unit_cost is null and coalesce(i.back_state, '') <> 'stock'
      ), 0)::int as unknown,
      coalesce(sum(i.quantity * i.unit_cost) filter (where coalesce(i.back_state, '') <> 'stock'), 0) as stock
    from counted n
    join orders o on o.id = n.order_id
    join customers c on c.id = o.customer_id
    left join order_items i on i.order_id = o.id
    where o.delivered_at is not null and o.status in ('delivered', 'returned')
    group by n.side, o.id, o.number, o.tracking_number, c.name, n.via, o.delivered_at, n.cod, n.charge,
      o.rider_handover_id, o.rider_id
  ),
  -- The riders' trips: each confirmed handover, with
  --   kept – the rider's pay taken out of the cash when it was settled;
  --   due  – the pay that is still inside the cash handed over: the fee of
  --          each delivery of the trip that was not settled so (never more
  --          than the cash of that delivery, nor than the cash handed over).
  -- The cash before the rider's pay is amount + kept; what came to the
  -- company is amount − due.
  trips as (
    select g.id, g.rider_id, g.rider_name, g.to_name, g.day, g.confirmed_at, g.amount, g.draw_id,
      case when g.held_by_name is not null then g.held_by_id else g.to_user_id end as holder_id,
      coalesce(g.held_by_name, g.to_name) as holder,
      coalesce(g.commission, 0) as kept,
      least(coalesce(d.due, 0), greatest(g.amount, 0)) as due,
      coalesce(d.orders, 0)::int as orders,
      (select count(*) from orders x where x.rider_cancel_handover_id = g.id and x.rider_cancel_pay > 0)::int as cancelled
    from rider_handovers g
    left join (
      select trip_id, count(*) as orders, sum(least(charge, cod)) filter (where pay_due) as due
      from lines where side = 'riders' and trip_id is not null
      group by trip_id
    ) d on d.trip_id = g.id
    where g.confirmed_at is not null
  )`;

// The ids of the delivered orders whose money came in (a paid statement,
// or a rider's cash handed over): a query of one column, order_id.
export const paidOrderIds = sql`${countedOrders} select order_id from counted`;

// Of those orders, the cash a rider still owes for them (they did not collect
// it, and have not given it since). `which`: a condition on the orders.
export const owedStill = (which: SQL) => sql`(
  ${countedOrders}
  select coalesce(sum(greatest(orders.rider_cash - n.cod, 0)), 0)
  from counted n
  join orders on orders.id = n.order_id
  where n.side = 'riders' and orders.rider_short_decision = 'owes' and ${which}
)`;

// The same, order by order: a query of order_id and owed.
export const owedByOrder = sql`${countedOrders}
  select n.order_id, greatest(o.rider_cash - n.cod, 0) as owed
  from counted n
  join orders o on o.id = n.order_id
  where n.side = 'riders' and o.rider_short_decision = 'owes' and o.rider_cash - n.cod >= 0.005`;

// Money sent back to a customer counts on the side the order went out by.
const refundSide = sql<Side>`case when ${orders.riderId} is not null then 'riders' else 'company' end`;
const refunded = sql`${orders.refundSentAt} is not null and ${customerRefund} >= 0.005`;

const nothing = (): SideSums => ({
  received: 0,
  payments: 0,
  pay: 0,
  refunds: 0,
  refundOrders: 0,
  stock: 0,
  orders: 0,
  pieces: 0,
  unknownPieces: 0,
  drawn: 0,
  draws: 0,
});

// The bank as it stands: both sides, and the marketing total.
export async function bankNow(tx: Tx | typeof db = db): Promise<Bank> {
  const [moneyRows, stockRows, refundRows, drawRows, marketing] = await Promise.all([
    tx.execute<{ payments: number; amount: string }>(sql`
      select count(*)::int as payments, coalesce(sum(coalesce(r.received_amount, r.stated_total)), 0) as amount
      from delivery_receipts r
      where r.accepted_at is not null and r.received_at is not null`),
    // The orders of each side; for the riders also their trips: the cash
    // that came after their pay, and that pay.
    tx.execute<{
      side: Side;
      orders: number | null;
      pieces: number | null;
      unknown: number | null;
      stock: string | null;
      payments: number | null;
      received: string | null;
      pay: string | null;
    }>(sql`
      ${countedOrders}
      select coalesce(s.side, t.side) as side, s.orders, s.pieces, s.unknown, s.stock, t.payments, t.received, t.pay
      from (
        select side, count(*)::int as orders, coalesce(sum(pieces), 0)::int as pieces,
          coalesce(sum(unknown), 0)::int as unknown, coalesce(sum(stock), 0) as stock
        from lines group by side
      ) s
      full join (
        select 'riders' as side, count(*)::int as payments, coalesce(sum(amount - due), 0) as received,
          coalesce(sum(kept + due), 0) as pay
        from trips
      ) t on t.side = s.side`),
    tx
      .select({
        side: refundSide,
        orders: sql<number>`count(*)::int`,
        amount: sql<string>`coalesce(sum(${customerRefund}), 0)`,
      })
      .from(orders)
      .where(refunded)
      .groupBy(refundSide),
    tx.execute<{ side: Side; draws: number; amount: string }>(sql`
      select side, count(*)::int as draws, coalesce(sum(amount), 0) as amount
      from payout_draws group by side`),
    marketingTotals(tx),
  ]);
  const bank: Bank = {
    marketingTotal: marketing.total,
    marketingGeneral: marketing.general,
    marketingProducts: marketing.lines,
    company: nothing(),
    riders: nothing(),
  };
  for (const row of moneyRows) {
    bank.company.received = cents(Number(row.amount));
    bank.company.payments = row.payments;
  }
  for (const row of stockRows) {
    bank[row.side].stock = cents(Number(row.stock ?? 0));
    bank[row.side].orders = row.orders ?? 0;
    bank[row.side].pieces = row.pieces ?? 0;
    bank[row.side].unknownPieces = row.unknown ?? 0;
    if (row.side === "riders") {
      // The riders' pay comes out of the cash at the moment it is received.
      bank.riders.received = cents(Number(row.received ?? 0));
      bank.riders.payments = row.payments ?? 0;
      bank.riders.pay = cents(Number(row.pay ?? 0));
    }
  }
  for (const row of refundRows) {
    bank[row.side].refunds = cents(Number(row.amount));
    bank[row.side].refundOrders = row.orders;
  }
  for (const row of drawRows) {
    bank[row.side].drawn = cents(Number(row.amount));
    bank[row.side].draws = row.draws;
  }
  return bank;
}

// The most orders a breakdown lists (the newest ones).
const MOST = 500;

// The riders' trips (the newest ones): the cash before their pay, the pay,
// what came to the company, and the payout a trip was picked for. "open":
// only the ones no payout has drawn yet, to pick from.
export async function riderTrips(tx: Tx | typeof db = db, only?: "open"): Promise<TripLine[]> {
  const rows = await tx.execute<{
    id: string;
    rider_id: string | null;
    rider_name: string;
    to_name: string;
    day: string | null;
    amount: string;
    kept: string;
    due: string;
    orders: number;
    cancelled: number;
    payout: number | null;
  }>(sql`
    ${countedOrders}
    select t.id, t.rider_id, t.rider_name, t.to_name, t.day::text as day, t.amount, t.kept, t.due, t.orders,
      t.cancelled, p.number as payout
    from trips t
    left join payout_draws p on p.id = t.draw_id
    ${only === "open" ? sql`where t.draw_id is null` : sql``}
    order by t.day desc, t.confirmed_at desc, t.id
    limit ${MOST}`);
  return rows.map((row) => ({
    id: row.id,
    rider: row.rider_id ?? `name:${row.rider_name}`,
    riderName: row.rider_name,
    to: row.to_name,
    day: row.day,
    orders: row.orders,
    cancelled: row.cancelled,
    cash: cents(Number(row.amount) + Number(row.kept)),
    pay: cents(Number(row.kept) + Number(row.due)),
    amount: cents(Number(row.amount) - Number(row.due)),
    payout: row.payout,
  }));
}

// How many of the latest amounts are listed on each side.
const RECENT = 100;

// The money that came in lately, on each side, the newest first: from whom,
// when, how much, and who has it now. (An office paying a rider what it owed
// them is money out: left out.)
export async function recentIns(timezone: string): Promise<Record<Side, InLine[]>> {
  const [statements, trips] = await Promise.all([
    db.execute<{ id: string; invoice: string; from: string; day: string | null; amount: string; holder_id: string | null; holder: string | null }>(sql`
      select r.id, r.invoice_no as invoice, c.name as "from",
        coalesce(r.received_on, (r.received_at at time zone ${timezone})::date)::text as day,
        coalesce(r.received_amount, r.stated_total) as amount, r.held_by_id as holder_id, r.held_by_name as holder
      from delivery_receipts r
      join delivery_companies c on c.id = r.company_id
      where r.accepted_at is not null and r.received_at is not null
        and coalesce(r.received_amount, r.stated_total) > 0
      order by coalesce(r.received_on, (r.received_at at time zone ${timezone})::date) desc, r.received_at desc, r.id
      limit ${RECENT}`),
    db.execute<{
      id: string;
      from: string;
      day: string | null;
      amount: string;
      orders: number;
      holder_id: string | null;
      holder: string;
      payout: number | null;
      taken_by: string | null;
    }>(sql`
      ${countedOrders}
      select t.id, t.rider_name as "from", t.day::text as day, t.amount - t.due as amount, t.orders,
        t.holder_id, t.holder, p.number as payout, coalesce(p.taken_by_name, p.by_name) as taken_by
      from trips t
      left join payout_draws p on p.id = t.draw_id
      where t.amount - t.due >= 0.01
      order by t.day desc, t.confirmed_at desc, t.id
      limit ${RECENT}`),
  ]);
  return {
    company: statements.map((row) => ({
      kind: "statement",
      id: row.id,
      from: row.from,
      what: `Statement ${row.invoice}`,
      day: row.day,
      amount: cents(Number(row.amount)),
      holderId: row.holder_id,
      holder: row.holder,
      payout: null,
    })),
    riders: trips.map((row) => ({
      kind: "handover",
      id: row.id,
      from: row.from,
      what: `${row.orders} ${row.orders === 1 ? "order" : "orders"}`,
      day: row.day,
      amount: cents(Number(row.amount)),
      holderId: row.holder_id,
      holder: row.holder,
      payout: row.payout === null ? null : { number: row.payout, takenBy: row.taken_by ?? "" },
    })),
  };
}

// What is behind one side: the money that came in, the delivered orders it
// was for (with the delivery charge and the stock cost of each), and the
// refunds.
export async function sideBreakdown(side: Side): Promise<Breakdown> {
  const [moneyRows, trips, orderRows, [{ orders: orderCount }], refundRows] = await Promise.all([
    side === "company"
      ? db.execute<{ id: string; name: string; from: string; day: string | null; amount: string }>(sql`
          select r.id, 'Statement ' || r.invoice_no as name, c.name as "from", r.received_on::text as day,
            coalesce(r.received_amount, r.stated_total) as amount
          from delivery_receipts r
          join delivery_companies c on c.id = r.company_id
          where r.accepted_at is not null and r.received_at is not null
          order by r.received_on desc, r.received_at desc, r.id
          limit ${MOST}`)
      : Promise.resolve([]),
    side === "riders" ? riderTrips() : Promise.resolve([]),
    db.execute<{
      id: string;
      number: number;
      ref: string | null;
      customer: string;
      via: string | null;
      cod: string;
      charge: string;
      pieces: number;
      unknown: number;
      stock: string;
      rider_id: string | null;
      trip_id: string | null;
    }>(sql`
      ${countedOrders}
      select id, number, ref, customer, via, cod, charge, pieces, unknown, stock, rider_id, trip_id
      from lines where side = ${side}
      order by delivered_at desc, number desc
      limit ${MOST}`),
    db.execute<{ orders: number }>(sql`
      ${countedOrders}
      select count(*)::int as orders from lines where side = ${side}`),
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        customer: customers.name,
        amount: customerRefund,
      })
      .from(orders)
      .innerJoin(customers, sql`${customers.id} = ${orders.customerId}`)
      .where(sql`${refunded} and ${refundSide} = ${side}`)
      .orderBy(sql`${orders.refundSentAt} desc`, orders.number)
      .limit(MOST),
  ]);
  const money: MoneyLine[] = moneyRows.map((row) => ({
    id: row.id,
    name: row.name,
    from: row.from,
    day: row.day,
    amount: Number(row.amount),
    href: `/accounts/receipts/${row.id}`,
  }));
  const lines: OrderLine[] = orderRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    via: row.via,
    cod: cents(Number(row.cod)),
    charge: cents(Number(row.charge)),
    pieces: row.pieces,
    unknownPieces: row.unknown,
    stock: cents(Number(row.stock)),
    rider: row.rider_id,
    tripId: row.trip_id,
  }));
  const refunds: RefundLine[] = refundRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    amount: cents(Number(row.amount)),
  }));
  return { money, trips, orders: lines, orderCount, refunds };
}
