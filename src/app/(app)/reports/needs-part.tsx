import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { ChevronRight, CircleCheck } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { customers, deliveryCompanies, orders, products, variants } from "@/db/schema";
import { formatMoney, orderName } from "@/lib/format";
import { customerRefund, riderShort } from "@/lib/order-amount";
import { openPayouts } from "@/lib/payout-pays";
import { expected, LATE_MONEY_DAYS, lateOwed, LATE_PARCEL_DAYS, owedWhere, parcelsNotBack, settled } from "@/lib/receipts";
import { riderCashSql } from "@/lib/riders";
import { waitingForStock } from "@/lib/shelf";
import { few, Part } from "./report-ui";

// What is waiting for someone, as things stand right now, whatever the
// dates of the report: only what there is something of.
export async function NeedsPart({ currency, timezone }: { currency: string; timezone: string }) {
  const [[owed], [now], [low], [claims], stuck, waiting, notBack, [cash], [short], loose] = await Promise.all([
    // Refunds not sent yet, however long ago the return was: money still owed.
    db
      .select({
        orders: sql<number>`count(*)::int`,
        unsent: sql<string>`coalesce(sum(${customerRefund}), 0)`,
      })
      .from(orders)
      .where(and(eq(orders.status, "returned"), isNull(orders.refundSentAt), sql`${customerRefund} > 0`)),
    // What is waiting for someone right now, whatever the period.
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
      .select({ items: sql<number>`count(*)::int` })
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
    // Parcels out for over a week, the oldest first.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        customer: customers.name,
        city: orders.city,
        who: sql<string>`coalesce(${deliveryCompanies.name}, 'Rider · ' || ${orders.riderName}, 'Nobody chosen')`,
        days: sql<number>`extract(day from now() - ${orders.dispatchedAt})::int`,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(sql`${orders.status} = 'shipped' and ${orders.dispatchedAt} < now() - interval '7 days'`)
      .orderBy(asc(orders.dispatchedAt))
      .limit(30),
    waitingForStock(),
    parcelsNotBack(),
    // The cash our own riders have not handed over yet.
    db.execute<{ holds: string; riders: number }>(sql`
      select coalesce(sum(c.holds), 0) as holds, count(*)::int as riders
      from (select collected - handed - waiting - kept as holds from (${riderCashSql}) cash) c
      where c.holds >= 0.005`),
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

  const money = [
    {
      key: "owed",
      n: now.owedOrders,
      text: `${signed(Number(now.owedMoney))} not on an accepted statement yet, from the delivery companies (${few(now.owedOrders, "order", "orders")}${now.late > 0 ? `, ${now.late} waiting over ${LATE_MONEY_DAYS} days` : ""})`,
      href: "/accounts/receipts",
    },
    { key: "cash", n: cash.riders, text: `${show(cash.holds)} in cash still with ${few(cash.riders, "rider", "riders")}`, href: "/riders" },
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
    { key: "check", n: claims.to_check, text: few(claims.to_check, "statement", "statements") + " to check and accept", href: "/accounts/receipts" },
    { key: "unpaid", n: claims.unpaid, text: `${signed(Number(claims.unpaid_money))} on ${few(claims.unpaid, "accepted statement", "accepted statements")} not paid yet`, href: "/accounts/receipts" },
    { key: "claims", n: claims.lines, text: `${show(claims.claim)} to claim back on ${few(claims.lines, "statement line", "statement lines")}`, href: "/accounts/receipts" },
    { key: "refunds", n: owed.orders, text: `${show(owed.unsent)} of refunds still to send to customers (${few(owed.orders, "return", "returns")})`, href: "/orders?status=returned" },
  ];
  const parcels = [
    { key: "new", n: now.fresh, text: few(now.fresh, "new order is", "new orders are") + " not in the delivery system yet", href: "/orders?view=board" },
    { key: "nostock", n: waiting.size, text: few(waiting.size, "order is", "orders are") + " waiting for stock", href: "/orders?status=nostock" },
    {
      key: "back",
      n: notBack.length,
      text: `${few(notBack.length, "parcel", "parcels")} sent back over ${LATE_PARCEL_DAYS} days ago ${notBack.length === 1 ? "has" : "have"} not arrived`,
      href: "/accounts/receipts",
    },
    { key: "low", n: low.items, text: few(low.items, "size or color is", "sizes or colors are") + " low or out of stock", href: "/inventory?view=low" },
  ];
  const lines = [...money, ...parcels].filter((line) => line.n > 0);
  const item = "flex items-center gap-2 px-1 py-2 hover:bg-brand-50";
  const dot = <span className="size-1.5 shrink-0 rounded-full bg-amber-500" />;

  return (
    <Part n={4} title="Needs you" hint="As things stand right now" name="needs">
      {lines.length + now.stuck === 0 ? (
        <p className="flex items-center gap-2 text-sm text-stone-600" data-attention-none>
          <CircleCheck className="size-5 text-emerald-600" /> Nothing is waiting: no order, refund, payment or stock needs a look.
        </p>
      ) : (
        <ul className="divide-y divide-stone-100 text-sm" data-attention>
          {lines.map((line) => (
            <li key={line.key} data-need={line.key}>
              <Link href={line.href} className={item}>
                {dot}
                <span className="min-w-0 flex-1">{line.text}</span>
                <ChevronRight className="size-4 shrink-0 text-stone-400" />
              </Link>
            </li>
          ))}
          {now.stuck > 0 && (
            <li data-need="stuck">
              <details className="group">
                <summary className={item + " cursor-pointer list-none [&::-webkit-details-marker]:hidden"}>
                  {dot}
                  <span className="min-w-0 flex-1">
                    {few(now.stuck, "order was", "orders were")} sent out over 7 days ago and not delivered yet
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-stone-400 transition group-open:rotate-90" />
                </summary>
                <ul className="mb-2 ml-3.5 space-y-1 text-xs" data-stuck>
                  {stuck.map((row) => (
                    <li key={row.id} className="flex flex-wrap gap-x-2">
                      <Link href={`/orders/${row.id}`} className="font-bold text-brand hover:underline">
                        {orderName(row.ref, row.number)}
                      </Link>
                      <span className="min-w-0 flex-1 text-stone-600">
                        {[row.customer, row.city, row.who].filter(Boolean).join(" · ")}
                      </span>
                      <b className="text-rose-700">{row.days} days</b>
                    </li>
                  ))}
                  {now.stuck > stuck.length && <li className="text-stone-500">and {now.stuck - stuck.length} more</li>}
                </ul>
              </details>
            </li>
          )}
        </ul>
      )}
    </Part>
  );
}
