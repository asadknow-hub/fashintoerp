import { sql } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { dayWithin, orderAmount, periodMoney, riderShort, within } from "@/lib/order-amount";
import { marketingTotals } from "@/lib/marketing";
import { matchedOf } from "@/lib/payout-match";
import { owedStill, paidOrderIds } from "@/lib/payouts";
import type { ReportRange } from "@/lib/report-range";
import { type SpendKind, spendKind } from "@/lib/spend-kinds";
import { few, How, Part, SumLine } from "./report-ui";

// The money of the period, from what the delivered orders brought in down
// to what is left once everything is paid. Each dirham counts once:
//   - ads are what Marketing Spend says they cost. Paying for them (a payout
//     For Marketing, a payment of that kind) is not a second cost;
//   - stock is counted piece by piece as it is sold, not when it is bought;
//   - a payout For Salaries, Subscriptions or Miscellaneous was spent on
//     that, less the salaries it is matched to (those count by themselves);
//     one "To hold" is only in a hand, and what it pays counts;
//   - what the owners take for themselves, or put in, is no cost and no
//     income of the business: it stands under the profit.
export async function MoneyPart({ range, currency, timezone }: { range: ReportRange; currency: string; timezone: string }) {
  const { since, until } = range;
  // Each amount on the day it happened.
  const money = periodMoney(since, until);
  const days = { from: since, to: until };
  const [[earned], [goods], book, [marketing], ads, [adsPaid]] = await Promise.all([
    // What the business earned: money in for delivered orders, less the
    // delivery companies' charges, less what was sent back on returns.
    db
      .select({
        income: money.income,
        delivered: money.deliveredOrders,
        returnedSince: money.returnedSince,
        sales: money.sales,
        short: money.short,
        shortOrders: money.shortOrders,
        charges: money.charges,
        refunds: money.refunds,
        // …and how much of the sales has reached the business by now. (Not
        // the cash a rider owes for one of them and has not given yet.)
        paid: sql<string>`(coalesce(sum(${orderAmount} - ${riderShort}) filter (where ${money.delivered} and (
          (${orders.payment} = 'prepaid' and ${orders.exchangeOfId} is null) or ${orders.id} in (${paidOrderIds}))), 0)
          - ${owedStill(money.delivered)})`,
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
    // Everything else that was paid out or came in, by kind: what was paid
    // on Accounts, the payouts made For something, and the salaries.
    db.execute<{ kind: SpendKind | "in" | "owners-in"; total: string }>(sql`
      select kind, sum(amount) as total from (
        select case when t.direction = 'out' then t.category
            when t.category = 'personal' then 'owners-in' else 'in' end as kind, t.amount
        from transactions t
        where ${dayWithin(sql`t.day`, days, timezone)} and t.stock_purchase_id is null
        union all
        select d.purpose, d.amount - ${matchedOf}
        from payout_draws d
        where d.purpose not in ('hold', 'stock', 'marketing')
          and ${dayWithin(sql`(d.created_at at time zone ${timezone})::date`, days, timezone)}
        union all
        select 'salaries', s.amount - s.deducted
        from salary_payments s
        where ${dayWithin(sql`s.day`, days, timezone)}
      ) spent
      group by kind`),
    db.execute<{ spent: string }>(sql`
      select coalesce(sum(after - before), 0) as spent
      from marketing_spend_log
      where ${dayWithin(sql`day`, days, timezone)}`),
    // All the marketing there is, against all that was paid for it: more
    // paid than typed means some of it is missing here.
    marketingTotals(),
    db.execute<{ paid: string }>(sql`
      select coalesce((select sum(amount) from transactions where direction = 'out' and category = 'marketing'), 0)
        + coalesce((select sum(amount) from payout_draws where purpose = 'marketing'), 0) as paid`),
  ]);

  const goodsCost = Number(goods.out) - Number(goods.back);
  const income = Number(earned.income);
  const profit = income - goodsCost;
  const spentOn = (kind: string) => Number(book.find((line) => line.kind === kind)?.total ?? 0);
  const otherIn = spentOn("in");
  // (A bill of the kind "stock" that is not for a stock purchase: packaging.)
  const expenses = (["subscriptions", "stock", "misc"] as const)
    .map((kind) => ({ kind, total: spentOn(kind) }))
    .filter((one) => one.total >= 0.005);
  const otherOut = expenses.reduce((sum, one) => sum + one.total, 0);
  const salaryPaid = spentOn("salaries");
  const marketingSpent = Number(marketing.spent);
  const net = profit + otherIn - otherOut - salaryPaid - marketingSpent;
  // The owners' own money.
  const ownersOut = spentOn("personal");
  const ownersIn = spentOn("owners-in");
  const adsMissing = Number(adsPaid.paid) - ads.total;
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
        <SumLine
          name="sales"
          label="Delivered orders brought in"
          sub={
            few(earned.delivered, "order", "orders") +
            (earned.returnedSince > 0 ? `, ${earned.returnedSince} of them returned since` : "")
          }
          value={show(earned.sales)}
        />
        {Number(earned.short) >= 0.005 && (
          <SumLine
            name="short"
            label="Cash riders did not collect"
            sub={`${few(earned.shortOrders, "order", "orders")}, for you to decide on Riders`}
            sign="−"
            value={show(earned.short)}
          />
        )}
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
        <SumLine
          name="expenses"
          label="Other expenses"
          sub={expenses.map((one) => `${spendKind(one.kind).label} ${show(one.total)}`).join(" · ") || undefined}
          sign="−"
          value={show(otherOut)}
        />
        {otherIn > 0 && <SumLine name="other-in" label="Other money in" sign="+" value={show(otherIn)} />}
        <SumLine name="net" label={net < 0 ? "Net loss" : "Net profit"} strong={net < 0 ? "bad" : "good"} value={signed(net)} />
        {(ownersOut >= 0.005 || ownersIn >= 0.005) && (
          <div className="pt-1.5" data-owners-money>
            {ownersOut >= 0.005 && (
              <SumLine name="owners-out" label="The owners took out" sub="Personal: not a cost of the business" sign="−" value={show(ownersOut)} />
            )}
            {ownersIn >= 0.005 && <SumLine name="owners-in" label="The owners put in" sign="+" value={show(ownersIn)} />}
            <SumLine
              name="kept"
              label="Profit after the owners' money"
              sub="Not cash in hand: stock you bought is not taken off. What you can take is on Payouts."
              total
              value={signed(net - ownersOut + ownersIn)}
            />
          </div>
        )}
      </dl>
      {adsMissing >= 0.005 && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-ads-missing>
          {show(adsPaid.paid)} was paid for marketing in all, but Marketing Spend says {show(ads.total)}. Type the rest
          on{" "}
          <Link href="/accounts/marketing" className="font-semibold underline">
            Marketing Spend
          </Link>
          , or this profit is too high.
        </p>
      )}
      {Number(earned.sales) >= 0.005 && (
        <p className="mt-2 px-3 text-xs text-stone-700" data-money-paid>
          Of the {show(earned.sales)} delivered orders brought in, <b className="text-emerald-700">{show(earned.paid)}</b> is from orders already
          paid to you and <b className="text-amber-700">{show(Number(earned.sales) - Number(earned.paid))}</b> is from orders not paid to you yet.
        </p>
      )}
      <How>
        The profit on Payouts is another one: before salaries and other expenses, and only for orders already paid to
        you. Each amount is counted on the day it happened: a delivery on the day it was delivered, a
        refund on the day of the return, an expense on its own day. An order is paid to you once its statement&apos;s money
        is recorded as received, or the rider&apos;s cash is handed over.
      </How>
    </Part>
  );
}
