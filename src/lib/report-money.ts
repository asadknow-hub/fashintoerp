import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { marketingTotals } from "@/lib/marketing";
import { dayWithin, orderAmount, periodMoney, riderShort, within } from "@/lib/order-amount";
import { matchedOf } from "@/lib/payout-match";
import { owedStill, paidOrderIds } from "@/lib/payouts";
import { damageCost } from "@/lib/report-pieces";
import type { ReportRange } from "@/lib/report-range";
import type { SpendKind } from "@/lib/spend-kinds";

// The money of a period, from what the delivered orders brought in down to
// what is left once everything is paid. Each dirham counts once:
//   - ads are what Marketing Spend says they cost. Paying for them (a payout
//     For Marketing, a payment of that kind) is not a second cost;
//   - stock is counted piece by piece as it is sold, not when it is bought;
//   - a payout For Salaries, Subscriptions or Miscellaneous was spent on
//     that, less the salaries it is matched to (those count by themselves);
//     one "To hold" is only in a hand, and what it pays counts;
//   - goods that were lost: damaged on the shelf, or sent on an order that
//     was refused and thrown away or never seen again. (The pieces of an
//     order that was delivered are in the cost of the goods already, unless
//     they came back into stock.);
//   - what the owners take for themselves, or put in, is no cost and no
//     income of the business: it stands under the profit.
export async function reportMoney({ since, until }: ReportRange, timezone: string) {
  // Each amount on the day it happened.
  const money = periodMoney(since, until);
  const days = { from: since, to: until };
  const [[earned], [goods], [lost], book, [marketing], ads, [adsPaid]] = await Promise.all([
    // What the business earned: money in for delivered orders, less the
    // delivery companies' charges, less what was sent back on returns.
    db
      .select({
        income: money.income,
        delivered: money.deliveredOrders,
        // (of them the parcels of an exchange, which are no new orders)
        swaps: sql<number>`(count(*) filter (where ${money.delivered} and ${orders.exchangeOfId} is not null))::int`,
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
    // recorded can't be counted and are reported as such (the same way:
    // less the ones that came back).
    db.execute<{ out: string; back: string; unknown: number }>(sql`
      select
        coalesce(sum(i.quantity * i.unit_cost) filter (where ${money.delivered}), 0) as out,
        coalesce(sum(i.quantity * i.unit_cost) filter (
          where i.back_state = 'stock' and ${within(sql`i.back_at`, since, until)}
        ), 0) as back,
        greatest(coalesce(sum(i.quantity) filter (where ${money.delivered} and i.unit_cost is null), 0)
          - coalesce(sum(i.quantity) filter (
            where i.unit_cost is null and i.back_state = 'stock' and ${within(sql`i.back_at`, since, until)}
          ), 0), 0)::int as unknown
      from order_items i
      join orders on orders.id = i.order_id
      where orders.delivered_at is not null`),
    // (At what a piece had cost by then. The ones that were put back, typed by
    // mistake or found again, are taken off again on the day of that.)
    db.execute<{ damaged: string; damaged_units: number; gone: string; gone_units: number; unknown: number }>(sql`
      select d.cost as damaged, d.units as damaged_units, g.cost as gone, g.units as gone_units,
        greatest(d.unknown, 0) + g.unknown as unknown
      from (
        select coalesce(-sum(m.change * ${damageCost}), 0) as cost, coalesce(-sum(m.change), 0)::int as units,
          coalesce(-sum(m.change) filter (where ${damageCost} = 0), 0)::int as unknown
        from stock_movements m join variants v on v.id = m.variant_id
        where m.reason = 'damage' and ${within(sql`m.created_at`, since, until)}
      ) d, (
        select coalesce(sum(i.quantity * i.unit_cost), 0) as cost, coalesce(sum(i.quantity), 0)::int as units,
          coalesce(sum(i.quantity) filter (where i.unit_cost is null), 0)::int as unknown
        from order_items i join orders on orders.id = i.order_id
        where i.back_state in ('discarded', 'none') and ${within(sql`i.back_at`, since, until)}
          and orders.dispatched_at is not null
          and not (orders.delivered_at is not null and orders.status in ('delivered', 'returned'))
      ) g`),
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

  const spentOn = (kind: string) => Number(book.find((line) => line.kind === kind)?.total ?? 0);
  const goodsCost = Number(goods.out) - Number(goods.back);
  const income = Number(earned.income);
  // The profit on the goods, before what the business itself costs.
  const profit = income - goodsCost;
  // (A bill of the kind "stock" that is not for a stock purchase: packaging.)
  const expenses = (["subscriptions", "stock", "misc"] as const)
    .map((kind) => ({ kind, total: spentOn(kind) }))
    .filter((one) => one.total >= 0.005);
  const otherIn = spentOn("in");
  const otherOut = expenses.reduce((sum, one) => sum + one.total, 0);
  const salaries = spentOn("salaries");
  const marketingSpent = Number(marketing.spent);
  const lostGoods = Number(lost.damaged) + Number(lost.gone);
  const net = profit - lostGoods + otherIn - otherOut - salaries - marketingSpent;
  // The owners' own money.
  const ownersOut = spentOn("personal");
  const ownersIn = spentOn("owners-in");
  return {
    delivered: earned.delivered,
    swaps: earned.swaps,
    returnedSince: earned.returnedSince,
    sales: Number(earned.sales),
    short: Number(earned.short),
    shortOrders: earned.shortOrders,
    charges: Number(earned.charges),
    refunds: Number(earned.refunds),
    paid: Number(earned.paid),
    income,
    goodsCost,
    unknown: goods.unknown,
    profit,
    lostGoods,
    damagedUnits: lost.damaged_units,
    goneUnits: lost.gone_units,
    // Of all the lost ones: with no cost recorded, so they count as nothing.
    lostUnknown: lost.unknown,
    marketing: marketingSpent,
    salaries,
    expenses,
    otherOut,
    otherIn,
    net,
    ownersOut,
    ownersIn,
    kept: net - ownersOut + ownersIn,
    adsPaid: Number(adsPaid.paid),
    adsTotal: ads.total,
  };
}
