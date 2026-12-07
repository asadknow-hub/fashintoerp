import "server-only";
import { desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { customers, orders, payouts } from "@/db/schema";
import { orderName } from "@/lib/format";
import { customerRefund } from "@/lib/order-amount";
import { cents, type MoneyLine, type OpenPayout, type OrderLine, type Totals } from "@/lib/payout-math";

// Payouts: the books are closed each time money has come in (see the
// payouts table in the schema).
//
//   money received − refunds − marketing since the last payout − stock used
//   = profit
//
// This file works out the payout that is open: everything that has come in
// and has not been counted in a closed payout yet.

// A line of a statement that says the parcel was delivered (the same rule
// as kindOf in src/lib/receipts.ts).
const deliveredLine = sql`(
  l.status ~* '\\mdelivered\\M'
  and l.status !~* '(cancel|return|\\mrto\\M|un-?delivered|not\\s+delivered)'
)`;

const sum = (values: number[]) => cents(values.reduce((a, b) => a + b, 0));

export async function openPayout(tx: Tx | typeof db = db): Promise<OpenPayout> {
  const [last] = await tx
    .select({ number: payouts.number, marketingTotal: payouts.marketingTotal })
    .from(payouts)
    .orderBy(desc(payouts.number))
    .limit(1);

  // Money that came in and is not in a payout yet.
  const statementRows = await tx.execute<{
    id: string;
    invoice_no: string;
    company: string;
    day: string | null;
    amount: string;
  }>(sql`
    select r.id, r.invoice_no, c.name as company, r.received_on::text as day,
      coalesce(r.received_amount, r.stated_total) as amount
    from delivery_receipts r
    join delivery_companies c on c.id = r.company_id
    where r.accepted_at is not null and r.received_at is not null and r.payout_id is null
    order by r.received_on, r.received_at, r.id`);
  const handoverRows = await tx.execute<{
    id: string;
    rider_name: string;
    to_name: string;
    day: string;
    amount: string;
  }>(sql`
    select h.id, h.rider_name, h.to_name, h.day::text as day, h.amount
    from rider_handovers h
    where h.confirmed_at is not null and h.payout_id is null
    order by h.day, h.confirmed_at, h.id`);

  // The delivered orders that money was for, and that no payout has
  // counted yet:
  //   - an order a paid statement lists as delivered;
  //   - a rider's delivered orders, the oldest first, as far as the cash
  //     they handed over covers them (less their fee for each one).
  const usedRows = await tx.execute<{
    id: string;
    number: number;
    ref: string | null;
    customer: string;
    via: string | null;
    pieces: number;
    unknown: number;
    gross: string;
    back: string;
  }>(sql`
    with paid as (
      select distinct on (l.order_id) l.order_id, 'Statement ' || r.invoice_no as via
      from delivery_receipt_lines l
      join delivery_receipts r on r.id = l.receipt_id
      where r.accepted_at is not null and r.received_at is not null
        and l.order_id is not null and ${deliveredLine}
      order by l.order_id, r.received_at
    ),
    ridden as (
      select o.id as order_id, 'Rider ' || coalesce(o.rider_name, '') as via
      from (
        select x.id, x.rider_id, x.rider_name,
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
      select order_id, via from paid
      union all
      select order_id, via from ridden where order_id not in (select order_id from paid)
    )
    select o.id, o.number, o.tracking_number as ref, c.name as customer, n.via,
      coalesce(sum(i.quantity) filter (where coalesce(i.back_state, '') <> 'stock'), 0)::int as pieces,
      coalesce(sum(i.quantity) filter (
        where i.unit_cost is null and coalesce(i.back_state, '') <> 'stock'
      ), 0)::int as unknown,
      coalesce(sum(i.quantity * i.unit_cost), 0) as gross,
      coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'stock'), 0) as back
    from counted n
    join orders o on o.id = n.order_id
    join customers c on c.id = o.customer_id
    left join order_items i on i.order_id = o.id
    where o.delivered_at is not null and o.status in ('delivered', 'returned')
      and not exists (select 1 from payout_lines p where p.order_id = o.id and p.kind = 'used')
    group by o.id, o.number, o.tracking_number, c.name, n.via, o.delivered_at
    order by o.delivered_at, o.number`);

  // Pieces of orders counted in an earlier payout that came back into
  // stock since (or went out again: a return that was undone).
  const backRows = await tx.execute<{
    id: string;
    number: number;
    ref: string | null;
    customer: string;
    via: string | null;
    credit: string;
  }>(sql`
    select o.id, o.number, o.tracking_number as ref, c.name as customer, seen.via,
      (now_back.cost - seen.cost) as credit
    from (
      select p.order_id, sum(p.back_seen) as cost, min(p.via) filter (where p.kind = 'used') as via
      from payout_lines p
      where p.kind in ('used', 'back') and p.order_id is not null
      group by p.order_id
    ) seen
    join orders o on o.id = seen.order_id
    join customers c on c.id = o.customer_id
    join lateral (
      select coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'stock'), 0) as cost
      from order_items i where i.order_id = o.id
    ) now_back on true
    where abs(now_back.cost - seen.cost) >= 0.005
    order by o.number`);

  // Money sent back to customers that no payout has counted yet.
  const refundRows = await tx
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      customer: customers.name,
      amount: customerRefund,
    })
    .from(orders)
    .innerJoin(customers, sql`${customers.id} = ${orders.customerId}`)
    .where(
      sql`${orders.refundSentAt} is not null and ${customerRefund} >= 0.005
        and not exists (
          select 1 from payout_lines p where p.order_id = "orders"."id" and p.kind = 'refund'
        )`,
    )
    .orderBy(orders.refundSentAt, orders.number);

  const statements: MoneyLine[] = statementRows.map((row) => ({
    id: row.id,
    name: `Statement ${row.invoice_no}`,
    from: row.company,
    day: row.day,
    amount: Number(row.amount),
    href: `/accounts/receipts/${row.id}`,
  }));
  const handovers: MoneyLine[] = handoverRows.map((row) => ({
    id: row.id,
    name: `Cash from ${row.rider_name}`,
    from: `given to ${row.to_name}`,
    day: row.day,
    amount: Number(row.amount),
    href: null,
  }));
  const used: OrderLine[] = usedRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    via: row.via,
    pieces: row.pieces,
    unknownPieces: row.unknown,
    amount: cents(Number(row.gross) - Number(row.back)),
    backSeen: cents(Number(row.back)),
  }));
  const back: OrderLine[] = backRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    via: row.via,
    pieces: 0,
    unknownPieces: 0,
    amount: cents(Number(row.credit)),
    backSeen: cents(Number(row.credit)),
  }));
  const refunds: OrderLine[] = refundRows.map((row) => ({
    orderId: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    via: null,
    pieces: 0,
    unknownPieces: 0,
    amount: cents(Number(row.amount)),
    backSeen: 0,
  }));

  const totals: Totals = {
    companyMoney: sum(statements.map((line) => line.amount)),
    riderMoney: sum(handovers.map((line) => line.amount)),
    refunds: sum(refunds.map((line) => line.amount)),
    stockUsed: sum(used.map((line) => line.amount)),
    stockBack: sum(back.map((line) => line.amount)),
    orders: used.length,
    pieces: used.reduce((n, line) => n + line.pieces, 0),
    unknownPieces: used.reduce((n, line) => n + line.unknownPieces, 0),
  };
  return {
    number: (last?.number ?? 0) + 1,
    marketingBefore: Number(last?.marketingTotal ?? 0),
    statements,
    handovers,
    used,
    back,
    refunds,
    totals,
    seen: [
      statements.length,
      handovers.length,
      totals.companyMoney.toFixed(2),
      totals.riderMoney.toFixed(2),
      totals.refunds.toFixed(2),
      totals.stockUsed.toFixed(2),
      totals.stockBack.toFixed(2),
      totals.orders,
    ].join("|"),
  };
}

// Said when someone tries to change money that a closed payout has counted:
// the payout would no longer add up. Empty when it is in no payout.
export async function lockedByPayout(payoutId: string | null, what: string): Promise<string | null> {
  if (!payoutId) return null;
  const [payout] = await db.select({ number: payouts.number }).from(payouts).where(eq(payouts.id, payoutId));
  if (!payout) return null;
  return `${what} is counted in Payout ${payout.number}, which is closed, so it can't be changed here. Undo that payout first (Accounts, Payouts).`;
}
