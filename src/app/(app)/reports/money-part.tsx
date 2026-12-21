import { sql } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { dayWithin, orderAmount, periodMoney, within } from "@/lib/order-amount";
import { paidOrderIds } from "@/lib/payouts";
import type { ReportRange } from "@/lib/report-range";
import { few, How, Part, SumLine } from "./report-ui";

// The money of the period, from what the delivered orders brought in down
// to what is left once everything is paid.
export async function MoneyPart({ range, currency, timezone }: { range: ReportRange; currency: string; timezone: string }) {
  const { since, until } = range;
  // Each amount on the day it happened.
  const money = periodMoney(since, until);
  const days = { from: since, to: until };
  const [[earned], [goods], book, [salaries], [marketing]] = await Promise.all([
    // What the business earned: money in for delivered orders, less the
    // delivery companies' charges, less what was sent back on returns.
    db
      .select({
        income: money.income,
        delivered: money.deliveredOrders,
        sales: money.sales,
        charges: money.charges,
        refunds: money.refunds,
        // …and how much of the sales has reached the business by now.
        paid: sql<string>`coalesce(sum(${orderAmount}) filter (where ${money.delivered} and (
          (${orders.payment} = 'prepaid' and ${orders.exchangeOfId} is null) or ${orders.id} in (${paidOrderIds}))), 0)`,
      })
      .from(orders)
      .where(money.touched),
    // What the goods cost: the pieces of orders delivered in the period, less
    // the pieces that came back into stock in it. Pieces with no cost
    // recorded can't be counted and are reported as such.
    db.execute<{ out: string; back: string; unknown: number }>(sql`
      select
        coalesce(sum(i.quantity * i.unit_cost) filter (where ${money.delivered}), 0) as out,
        coalesce(sum(i.quantity * i.unit_cost) filter (
          where i.back_state = 'stock' and ${within(sql`i.back_at`, since, until)}
        ), 0) as back,
        coalesce(sum(i.quantity) filter (where ${money.delivered} and i.unit_cost is null), 0)::int as unknown
      from order_items i
      join orders on orders.id = i.order_id
      where orders.delivered_at is not null`),
    // Everything else that was paid out or came in, from the accounts book.
    // (Paying for stock is left out: the stock is counted above, piece by
    // piece, as it is sold.)
    db.execute<{ direction: "out" | "in"; total: string }>(sql`
      select direction, coalesce(sum(amount), 0) as total
      from transactions
      where ${dayWithin(sql`day`, days, timezone)} and stock_purchase_id is null
      group by direction`),
    db.execute<{ paid: string }>(sql`
      select coalesce(sum(amount - deducted), 0) as paid
      from salary_payments
      where amount - deducted > 0 and ${dayWithin(sql`day`, days, timezone)}`),
    db.execute<{ spent: string }>(sql`
      select coalesce(sum(after - before), 0) as spent
      from marketing_spend_log
      where ${dayWithin(sql`day`, days, timezone)}`),
  ]);

  const goodsCost = Number(goods.out) - Number(goods.back);
  const income = Number(earned.income);
  const profit = income - goodsCost;
  const otherIn = Number(book.find((line) => line.direction === "in")?.total ?? 0);
  const otherOut = Number(book.find((line) => line.direction === "out")?.total ?? 0);
  const salaryPaid = Number(salaries.paid);
  const marketingSpent = Number(marketing.spent);
  const net = profit + otherIn - otherOut - salaryPaid - marketingSpent;
  const show = (value: number | string) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${show(Math.abs(value))}`;

  return (
    <Part
      n={3}
      title="Money"
      hint="From sales to what is left"
      name="money"
      aside={
        <Link href="/accounts/payouts" className="text-xs font-semibold text-brand hover:underline">
          Payouts
        </Link>
      }
    >
      <dl className="space-y-0.5" data-bridge>
        <SumLine name="sales" label="Delivered orders brought in" sub={few(earned.delivered, "order", "orders")} value={show(earned.sales)} />
        <SumLine name="charges" label="Delivery companies' charges" sign="−" value={show(earned.charges)} />
        <SumLine name="refunds" label="Refunds to customers" sign="−" value={show(earned.refunds)} />
        <SumLine name="income" label="Income" total value={signed(income)} />
        <SumLine
          name="goods"
          label="What those goods cost you"
          sub={goods.unknown > 0 ? `${goods.unknown} pieces have no cost recorded` : undefined}
          sign="−"
          value={show(goodsCost)}
        />
        <SumLine name="gross" label="Profit on the goods" total value={signed(profit)} />
        <SumLine name="marketing" label="Marketing" sign="−" value={show(marketingSpent)} />
        <SumLine name="salaries" label="Salaries and advances" sign="−" value={show(salaryPaid)} />
        <SumLine name="expenses" label="Other expenses" sign="−" value={show(otherOut)} />
        {otherIn > 0 && <SumLine name="other-in" label="Other money in" sign="+" value={show(otherIn)} />}
        <SumLine name="net" label={net < 0 ? "Net loss" : "Net profit"} strong={net < 0 ? "bad" : "good"} value={signed(net)} />
      </dl>
      {Number(earned.sales) >= 0.005 && (
        <p className="mt-2 px-3 text-xs text-stone-700" data-money-paid>
          Of the {show(earned.sales)} delivered orders brought in, <b className="text-emerald-700">{show(earned.paid)}</b> is from orders already
          paid to you and <b className="text-amber-700">{show(Number(earned.sales) - Number(earned.paid))}</b> is from orders not paid to you yet.
        </p>
      )}
      <How>
        Each amount is counted on the day it happened: a delivery on the day it was delivered, a
        refund on the day of the return, an expense on its own day. An order is paid to you once its statement&apos;s money
        is recorded as received, or the rider&apos;s cash is handed over.
      </How>
    </Part>
  );
}
