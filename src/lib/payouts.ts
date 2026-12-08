import "server-only";
import { sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { customers, orders, settings } from "@/db/schema";
import { orderName } from "@/lib/format";
import { customerRefund } from "@/lib/order-amount";
import {
  type Bank,
  type Breakdown,
  cents,
  type MoneyLine,
  type OrderLine,
  type RefundLine,
  type Side,
  type SideSums,
} from "@/lib/payout-math";

// Payouts: the company's bank (see src/lib/payout-math.ts for the sums).
// This file reads what is behind them:
//
//   money received   the statements whose money arrived (delivery
//                    companies), the cash handed over and confirmed (riders),
//                    less the riders' pay: it is paid out of that cash when
//                    it is received (a handover settled on the Riders page
//                    has it taken off already; for any other, the fee of
//                    each delivery it covers is taken off here)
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

// The delivered orders whose money came in, one row each (`lines`):
//   - an order a paid statement lists as delivered, with the COD and the
//     charges that statement (and any later one) has for it;
//   - a rider's delivered orders, the oldest first, as far as the cash they
//     handed over covers them (less their fee for each one).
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
      coalesce(o.rider_cash, 0) as cod, coalesce(o.delivery_charge, 0) as charge
    from (
      select x.id, x.rider_id, x.rider_name, x.rider_cash, x.delivery_charge,
        sum(greatest(coalesce(x.rider_cash, 0) - coalesce(x.delivery_charge, 0), 0))
          over (partition by x.rider_id order by x.delivered_at, x.number) as upto
      from orders x
      where x.rider_id is not null and x.delivered_at is not null and x.status in ('delivered', 'returned')
    ) o
    left join (
      -- A handover settled with the rider's pay says what they kept
      -- (commission): with it, it covers the cash of its trip in full.
      -- Counted here as the orders are, less the fee of each one.
      select g.rider_id,
        sum(g.amount + coalesce(g.commission, 0)) - coalesce(sum(t.fees), 0) as handed
      from rider_handovers g
      left join lateral (
        select sum(least(coalesce(x.delivery_charge, 0), coalesce(x.rider_cash, 0))) as fees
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
      o.rider_handover_id
  )`;

// The riders' pay that is still inside the cash they handed over: their fee
// for each delivery (never more than the cash of that delivery).
const payDue = sql`coalesce(sum(least(charge, cod)) filter (where pay_due), 0)`;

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
  const [moneyRows, stockRows, refundRows, drawRows, [business]] = await Promise.all([
    tx.execute<{ side: Side; payments: number; amount: string }>(sql`
      select 'company' as side, count(*)::int as payments,
        coalesce(sum(coalesce(r.received_amount, r.stated_total)), 0) as amount
      from delivery_receipts r
      where r.accepted_at is not null and r.received_at is not null
      union all
      select 'riders' as side, count(*)::int as payments, coalesce(sum(h.amount), 0) as amount
      from rider_handovers h
      where h.confirmed_at is not null`),
    tx.execute<{ side: Side; orders: number; pieces: number; unknown: number; stock: string; pay: string }>(sql`
      ${countedOrders}
      select side, count(*)::int as orders, coalesce(sum(pieces), 0)::int as pieces,
        coalesce(sum(unknown), 0)::int as unknown, coalesce(sum(stock), 0) as stock, ${payDue} as pay
      from lines group by side`),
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
    tx.select({ marketingTotal: settings.marketingTotal }).from(settings).limit(1),
  ]);
  const bank: Bank = {
    marketingTotal: Number(business?.marketingTotal ?? 0),
    company: nothing(),
    riders: nothing(),
  };
  for (const row of moneyRows) {
    bank[row.side].received = cents(Number(row.amount));
    bank[row.side].payments = row.payments;
  }
  for (const row of stockRows) {
    bank[row.side].stock = cents(Number(row.stock));
    bank[row.side].orders = row.orders;
    bank[row.side].pieces = row.pieces;
    bank[row.side].unknownPieces = row.unknown;
    // The riders' pay comes out of the cash at the moment it is received.
    const pay = Math.min(cents(Number(row.pay)), bank[row.side].received);
    bank[row.side].pay = pay;
    bank[row.side].received = cents(bank[row.side].received - pay);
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

// What is behind one side: the money that came in, the delivered orders it
// was for (with the delivery charge and the stock cost of each), and the
// refunds.
export async function sideBreakdown(side: Side): Promise<Breakdown> {
  const [moneyRows, orderRows, [{ orders: orderCount, pay }], refundRows] = await Promise.all([
    side === "company"
      ? db.execute<{ id: string; name: string; from: string; day: string | null; amount: string }>(sql`
          select r.id, 'Statement ' || r.invoice_no as name, c.name as "from", r.received_on::text as day,
            coalesce(r.received_amount, r.stated_total) as amount
          from delivery_receipts r
          join delivery_companies c on c.id = r.company_id
          where r.accepted_at is not null and r.received_at is not null
          order by r.received_on desc, r.received_at desc, r.id
          limit ${MOST}`)
      : db.execute<{ id: string; name: string; from: string; day: string | null; amount: string }>(sql`
          select h.id, 'Cash from ' || h.rider_name as name, 'given to ' || h.to_name as "from",
            h.day::text as day, h.amount
          from rider_handovers h
          where h.confirmed_at is not null
          order by h.day desc, h.confirmed_at desc, h.id
          limit ${MOST}`),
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
    }>(sql`
      ${countedOrders}
      select id, number, ref, customer, via, cod, charge, pieces, unknown, stock
      from lines where side = ${side}
      order by delivered_at desc, number desc
      limit ${MOST}`),
    db.execute<{ orders: number; pay: string }>(sql`
      ${countedOrders}
      select count(*)::int as orders, ${payDue} as pay from lines where side = ${side}`),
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
    href: side === "company" ? `/accounts/receipts/${row.id}` : null,
  }));
  // The riders' pay, taken out of the cash as it was received.
  const cash = money.reduce((sum, line) => sum + line.amount, 0);
  const paid = Math.min(cents(Number(pay)), cents(cash));
  if (paid > 0) {
    money.push({
      id: "riders-pay",
      name: "Riders' pay",
      from: "paid out of the cash when it was received",
      day: null,
      amount: -paid,
      href: null,
    });
  }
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
  }));
  const refunds: RefundLine[] = refundRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    amount: cents(Number(row.amount)),
  }));
  return { money, orders: lines, orderCount, refunds };
}
