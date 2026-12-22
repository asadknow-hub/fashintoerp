import "server-only";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, products, variants } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { customerRefund, riderShort } from "@/lib/order-amount";
import { openPayouts } from "@/lib/payout-pays";
import { expected, LATE_MONEY_DAYS, lateOwed, LATE_PARCEL_DAYS, owedWhere, parcelsNotBack, settled } from "@/lib/receipts";
import { riderCashSql } from "@/lib/riders";
import { waitingForStock } from "@/lib/shelf";

export type Need = { key: string; text: string; href: string };

const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// What is waiting for someone, as things stand right now, whatever the
// dates of the report: only what there is something of.
export async function reportNeeds(currency: string, timezone: string, stuckHref: string) {
  const [[owed], [now], [low], [claims], waiting, notBack, [cash], [short], loose] = await Promise.all([
    // Refunds not sent yet, however long ago the return was: money still owed.
    db
      .select({
        orders: sql<number>`count(*)::int`,
        unsent: sql<string>`coalesce(sum(${customerRefund}), 0)`,
      })
      .from(orders)
      .where(and(eq(orders.status, "returned"), isNull(orders.refundSentAt), sql`${customerRefund} > 0`)),
    db
      .select({
        fresh: sql<number>`(count(*) filter (where ${orders.status} = 'new'))::int`,
        stuck: sql<number>`(count(*) filter (where ${orders.status} = 'shipped' and ${orders.dispatchedAt} < now() - interval '7 days'))::int`,
        owedOrders: sql<number>`(count(*) filter (where ${owedWhere(null)}))::int`,
        late: sql<number>`(count(*) filter (where ${lateOwed}))::int`,
        owedMoney: sql<string>`coalesce(sum(${expected} - ${settled}) filter (where ${owedWhere(null)}), 0)`,
      })
      .from(orders),
    db
      .select({ items: sql<number>`count(*)::int`, products: sql<number>`count(distinct ${products.id})::int` })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(products.archived, false), lte(variants.stock, variants.lowStockAt))),
    db.execute<{ claim: string; lines: number; unpaid: number; unpaid_money: string; to_check: number }>(sql`
      select
        coalesce((select sum(l.claim) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id
          where r.accepted_at is not null and l.outcome in ('check', 'missing') and l.sorted_at is null), 0) as claim,
        (select count(*) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id
          where r.accepted_at is not null and l.outcome in ('check', 'missing') and l.sorted_at is null and coalesce(l.claim, 0) > 0)::int as lines,
        (select count(*) from delivery_receipts where accepted_at is not null and received_at is null)::int as unpaid,
        (select coalesce(sum(stated_total), 0) from delivery_receipts where accepted_at is not null and received_at is null) as unpaid_money,
        (select count(*) from delivery_receipts where accepted_at is null)::int as to_check`),
    waitingForStock(),
    parcelsNotBack(),
    // The cash our own riders have not handed over yet.
    db.execute<{ holds: string; riders: number; waiting: string; givers: number }>(sql`
      select coalesce(sum(c.holds) filter (where c.holds >= 0.005), 0) as holds,
        (count(*) filter (where c.holds >= 0.005))::int as riders,
        -- (…and what they say they gave, and nobody has confirmed yet)
        coalesce(sum(c.waiting), 0) as waiting,
        (count(*) filter (where c.waiting >= 0.005))::int as givers
      from (select waiting, collected - handed - waiting - kept as holds from (${riderCashSql}) cash) c`),
    // What riders did not collect, and nobody said yet what it is.
    db
      .select({
        orders: sql<number>`count(*)::int`,
        missing: sql<string>`coalesce(sum(${riderShort}), 0)`,
      })
      .from(orders)
      .where(sql`${orders.riderCash} is not null and ${riderShort} >= 0.01`),
    // Payouts for stock or salaries with nothing said of what they paid.
    openPayouts(timezone),
  ]);
  const looseOn = (purpose: "stock" | "salaries") => {
    const found = loose.filter((one) => one.purpose === purpose);
    return { n: found.length, left: found.reduce((sum, one) => sum + one.left, 0) };
  };
  const [stockLoose, salariesLoose] = [looseOn("stock"), looseOn("salaries")];
  const show = (value: number | string) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${show(Math.abs(value))}`;

  const lines: (Need & { n: number })[] = [
    { key: "new", n: now.fresh, text: few(now.fresh, "new order is", "new orders are") + " not in the delivery system yet", href: "/orders?view=board" },
    { key: "nostock", n: waiting.size, text: few(waiting.size, "order is", "orders are") + " waiting for stock", href: "/orders?status=nostock" },
    { key: "stuck", n: now.stuck, text: few(now.stuck, "order was", "orders were") + " sent out over 7 days ago and not delivered yet", href: stuckHref },
    {
      key: "back",
      n: notBack.length,
      text: `${few(notBack.length, "parcel", "parcels")} sent back over ${LATE_PARCEL_DAYS} days ago ${notBack.length === 1 ? "has" : "have"} not arrived`,
      href: "/accounts/receipts",
    },
    {
      key: "owed",
      n: now.owedOrders,
      text: `${signed(Number(now.owedMoney))} not on an accepted statement yet, from the delivery companies (${few(now.owedOrders, "order", "orders")}${now.late > 0 ? `, ${now.late} waiting over ${LATE_MONEY_DAYS} days` : ""})`,
      href: "/accounts/receipts",
    },
    { key: "unpaid", n: claims.unpaid, text: `${signed(Number(claims.unpaid_money))} on ${few(claims.unpaid, "accepted statement", "accepted statements")} not paid yet`, href: "/accounts/receipts" },
    { key: "check", n: claims.to_check, text: few(claims.to_check, "statement", "statements") + " to check and accept", href: "/accounts/receipts" },
    { key: "claims", n: claims.lines, text: `${show(claims.claim)} to claim back on ${few(claims.lines, "statement line", "statement lines")}`, href: "/accounts/receipts" },
    { key: "cash", n: cash.riders, text: `${show(cash.holds)} in cash still with ${few(cash.riders, "rider", "riders")}`, href: "/riders" },
    {
      key: "handover",
      n: cash.givers,
      text: `${few(cash.givers, "rider says", "riders say")} they handed over ${show(cash.waiting)}: confirm that it arrived`,
      href: "/riders",
    },
    {
      key: "short",
      n: short.orders,
      text: `${show(short.missing)} riders did not collect on ${few(short.orders, "order", "orders")}: say if it was a discount or the rider owes it`,
      href: "/riders#missing",
    },
    {
      key: "stock-payouts",
      n: stockLoose.n,
      text: `${show(stockLoose.left)} taken for stock on ${few(stockLoose.n, "payout", "payouts")}: say which bills it paid, or they still show as to pay`,
      href: "/accounts/payouts#made",
    },
    {
      key: "salary-payouts",
      n: salariesLoose.n,
      text: `${show(salariesLoose.left)} taken for salaries on ${few(salariesLoose.n, "payout", "payouts")}: say whose salary it was, or it is counted or paid twice`,
      href: "/accounts/payouts#made",
    },
    { key: "refunds", n: owed.orders, text: `${show(owed.unsent)} of refunds still to send to customers (${few(owed.orders, "return", "returns")})`, href: "/orders?status=returned" },
    { key: "low", n: low.items, text: `${few(low.items, "size or color", "sizes or colors")} of ${few(low.products, "product", "products")} ${low.items === 1 ? "is" : "are"} low or out of stock`, href: "/inventory?view=low" },
  ];
  return {
    lines: lines.filter((line) => line.n > 0) as Need[],
    unsent: owed.unsent,
    low: low.items,
  };
}
