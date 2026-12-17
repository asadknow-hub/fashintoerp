import { and, eq, isNull, lte, sql } from "drizzle-orm";
import {
  BellRing,
  ChartColumn,
  Coins,
  Package,
  PiggyBank,
  Scale,
  ShoppingCart,
  TrendingUp,
  Truck,
  Undo2,
  Wallet,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { deliveryCompanies, orders, products, stockPurchases, variants } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import {
  countsAsSale,
  customerRefund,
  dayWithin,
  itemShares,
  periodMoney,
  soldAmount,
  within,
} from "@/lib/order-amount";
import { expected, owedWhere, parcelsNotBack, settled } from "@/lib/receipts";
import { type ReportRange, reportHref } from "@/lib/report-range";
import { seriesPlan } from "@/lib/report-series";
import { waitingForStock } from "@/lib/shelf";
import { OrdersBoard } from "./orders-board";
import { few, How, PairBars, SumLine } from "./report-ui";

// The first tab: the business at a glance. What sold and what it brought
// in, how that turns into profit, how the days went, what is waiting for
// someone, and the money tied up in stock and with the delivery companies.
export async function Overview({
  range,
  currency,
  timezone,
  today,
}: {
  range: ReportRange;
  currency: string;
  timezone: string;
  today: string;
}) {
  const { since, until } = range;
  // Orders that count as sales, taken inside the period.
  const counted = and(countsAsSale, within(sql`${orders.createdAt}`, since, until));
  // The money of the period, each amount on the day it happened.
  const money = periodMoney(since, until);
  const saleIn = within(sql`s.created_at`, since, until);
  const days = { from: since, to: until };

  const [
    [sales],
    [pieces],
    [stock],
    [paid],
    [low],
    best,
    payouts,
    [earned],
    [returns],
    [owed],
    [goods],
    book,
    [salaries],
    [marketing],
    taken,
    delivered,
    [now],
    waiting,
    notBack,
    board,
  ] = await Promise.all([
    db
      .select({
        orders: sql<number>`count(*)::int`,
        revenue: sql<string>`coalesce(sum(${soldAmount}), 0)`,
      })
      .from(orders)
      .where(counted),
    // The pieces sold: what the customers of those sales hold in the end.
    db.execute<{ units: number }>(sql`
      select coalesce(sum(s.quantity), 0)::int as units
      from (${itemShares}) s
      where s.counts and ${saleIn}`),
    db
      .select({
        units: sql<number>`coalesce(sum(greatest(${variants.stock}, 0)), 0)::int`,
        cost: sql<string>`coalesce(sum(greatest(${variants.stock}, 0) * ${variants.cost}), 0)`,
        selling: sql<string>`coalesce(sum(greatest(${variants.stock}, 0) * ${variants.price}), 0)`,
      })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(eq(products.archived, false)),
    db
      .select({
        total: sql<string>`coalesce(sum(${stockPurchases.totalCost}), 0)`,
        units: sql<number>`coalesce(sum(${stockPurchases.units}), 0)::int`,
      })
      .from(stockPurchases),
    db
      .select({ items: sql<number>`count(*)::int` })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(products.archived, false), lte(variants.stock, variants.lowStockAt))),
    // What each product brought in: its share of what customers paid (COD).
    db.execute<{ id: string; name: string; units: number; revenue: string }>(sql`
      select p.id, p.name, sum(s.quantity)::int as units, coalesce(sum(s.share), 0) as revenue
      from (${itemShares}) s
      join variants v on v.id = s.variant_id
      join products p on p.id = v.product_id
      where s.counts and ${saleIn}
      group by p.id, p.name
      order by sum(s.quantity) desc, p.name
      limit 10`),
    db
      .select({
        // (What our own riders delivered is theirs: not a company nobody chose.)
        company: sql<string>`case when ${deliveryCompanies.name} is not null then ${deliveryCompanies.name} when (${orders.riderId} is not null) then 'Our own riders' else 'No company chosen' end`,
        orders: money.deliveredOrders,
        cod: money.collected,
        charges: money.charges,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(money.touched)
      .groupBy(deliveryCompanies.id, deliveryCompanies.name, sql`(${orders.riderId} is not null)`)
      .having(sql`${money.collected} <> 0 or ${money.charges} <> 0 or ${money.deliveredOrders} > 0`)
      .orderBy(deliveryCompanies.name),
    // What the business earned: money in for delivered orders, less the
    // delivery companies' charges, less what was sent back on returns.
    db
      .select({
        income: money.income,
        delivered: money.deliveredOrders,
        sales: money.sales,
        charges: money.charges,
        refunds: money.refunds,
      })
      .from(orders)
      .where(money.touched),
    // Returns made in the period: what goes back to customers and what it costs.
    db
      .select({
        orders: sql<number>`count(*)::int`,
        refunds: sql<string>`coalesce(sum(${customerRefund}), 0)`,
        covered: sql<string>`coalesce(sum(${orders.returnFee}), 0)`,
        charges: sql<string>`coalesce(sum(${orders.returnCharge}), 0)`,
      })
      .from(orders)
      .where(money.returned),
    // Refunds not sent yet, however long ago the return was: money still owed.
    db
      .select({
        orders: sql<number>`count(*)::int`,
        unsent: sql<string>`coalesce(sum(${customerRefund}), 0)`,
      })
      .from(orders)
      .where(and(eq(orders.status, "returned"), isNull(orders.refundSentAt), sql`${customerRefund} > 0`)),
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
    // Day by day: the orders taken…
    db.execute<{ day: string; n: number }>(sql`
      select to_char((created_at at time zone ${timezone})::date, 'YYYY-MM-DD') as day, count(*)::int as n
      from orders
      where exchange_of_id is null and ${within(sql`created_at`, since, until)}
      group by 1`),
    // …and the orders delivered.
    db.execute<{ day: string; n: number }>(sql`
      select to_char((delivered_at at time zone ${timezone})::date, 'YYYY-MM-DD') as day, count(*)::int as n
      from orders
      where delivered_at is not null and status in ('delivered', 'returned')
        and ${within(sql`delivered_at`, since, until)}
      group by 1`),
    // What is waiting for someone right now, whatever the period.
    db
      .select({
        fresh: sql<number>`(count(*) filter (where ${orders.status} = 'new'))::int`,
        inPortal: sql<number>`(count(*) filter (where ${orders.status} in ('confirmed', 'packed')))::int`,
        stuck: sql<number>`(count(*) filter (where ${orders.status} = 'shipped' and ${orders.dispatchedAt} < now() - interval '7 days'))::int`,
        owedOrders: sql<number>`(count(*) filter (where ${owedWhere(null)}))::int`,
        owedMoney: sql<string>`coalesce(sum(${expected} - ${settled}) filter (where ${owedWhere(null)}), 0)`,
        first: sql<string | null>`to_char((min(${orders.createdAt}) at time zone ${timezone})::date, 'YYYY-MM-DD')`,
      })
      .from(orders),
    waitingForStock(),
    parcelsNotBack(),
    // The board at the top: every order of the period, and what became of it.
    OrdersBoard({ range, currency, timezone, today }),
  ]);

  const goodsCost = Number(goods.out) - Number(goods.back);
  const income = Number(earned.income);
  const profit = income - goodsCost;
  const otherIn = Number(book.find((line) => line.direction === "in")?.total ?? 0);
  const otherOut = Number(book.find((line) => line.direction === "out")?.total ?? 0);
  const salaryPaid = Number(salaries.paid);
  const marketingSpent = Number(marketing.spent);
  const net = profit + otherIn - otherOut - salaryPaid - marketingSpent;
  const payoutTotal = payouts.reduce(
    (sum, row) => ({
      orders: sum.orders + row.orders,
      cod: sum.cod + Number(row.cod),
      charges: sum.charges + Number(row.charges),
    }),
    { orders: 0, cod: 0, charges: 0 },
  );
  const show = (value: number | string) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${show(Math.abs(value))}`;

  // The days of the period in order, each with what was taken and delivered.
  const plan = seriesPlan(range, today, now.first);
  const pieceOf = (day: string) => {
    let found = plan.keys[0];
    for (const key of plan.keys) {
      if (key <= day) found = key;
      else break;
    }
    return found;
  };
  const sums = new Map(plan.keys.map((key) => [key, { a: 0, b: 0 }]));
  for (const row of taken) {
    const slot = sums.get(pieceOf(row.day));
    if (slot) slot.a += row.n;
  }
  for (const row of delivered) {
    const slot = sums.get(pieceOf(row.day));
    if (slot) slot.b += row.n;
  }
  const series = plan.keys.map((key) => ({ label: plan.label(key), ...sums.get(key)! }));

  const cards = [
    {
      label: "Sales",
      value: show(sales.revenue),
      note: `${sales.orders} ${sales.orders === 1 ? "order" : "orders"} · what customers pay (COD)`,
      icon: TrendingUp,
      tone: "bg-brand-50 border-brand-100",
      iconTone: "bg-brand-100 text-brand",
      href: "/orders",
    },
    {
      label: "Income",
      value: show(earned.income),
      note: `${earned.delivered} delivered · COD less charges, returns and cancellations`,
      icon: Wallet,
      tone: "bg-emerald-50 border-emerald-100",
      iconTone: "bg-emerald-100 text-emerald-600",
      href: "/orders?status=delivered",
    },
    {
      label: "Profit",
      value: show(profit),
      note:
        `Income less ${show(goodsCost)} cost of goods` +
        (goods.unknown > 0 ? ` · ${goods.unknown} pcs have no cost` : ""),
      icon: PiggyBank,
      tone: "bg-amber-50 border-amber-100",
      iconTone: "bg-amber-100 text-amber-600",
      href: "/accounts/transactions?cat=stock&p=all",
    },
    {
      label: "Units Sold",
      value: `${pieces.units} units`,
      note: range.label,
      icon: ShoppingCart,
      tone: "bg-rose-50 border-rose-100",
      iconTone: "bg-rose-100 text-rose-600",
      href: "/orders",
    },
    {
      label: "Stock on hand",
      value: `${stock.units} units`,
      note: `${low.items} low or out`,
      icon: Package,
      tone: "bg-brand-50 border-brand-100",
      iconTone: "bg-brand-100 text-brand",
      href: "/inventory",
    },
  ];

  // What is waiting for someone: only what there is something of.
  const attention = [
    { n: now.fresh, text: few(now.fresh, "new order is", "new orders are") + " not in the delivery system yet", href: "/orders?view=board" },
    { n: waiting.size, text: few(waiting.size, "order is", "orders are") + " waiting for stock", href: "/orders?status=nostock" },
    { n: now.stuck, text: few(now.stuck, "order was", "orders were") + " dispatched over 7 days ago and not delivered yet", href: reportHref("delivery", range) },
    { n: notBack.length, text: few(notBack.length, "parcel", "parcels") + " sent back over 14 days ago " + (notBack.length === 1 ? "has" : "have") + " not arrived", href: "/accounts/receipts" },
    { n: owed.orders, text: `${show(owed.unsent)} of refunds still to send to customers (${few(owed.orders, "return", "returns")})`, href: "/orders?status=returned" },
    { n: now.owedOrders, text: `${signed(Number(now.owedMoney))} still to come from the delivery companies (${few(now.owedOrders, "order", "orders")})`, href: "/accounts/receipts" },
    { n: low.items, text: few(low.items, "size or color is", "sizes or colors are") + " low or out of stock", href: reportHref("stock", range) },
  ].filter((line) => line.n > 0);

  return (
    <>
      {board}
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5" data-report-cards>
        {cards.map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className={"flex items-center gap-3 rounded-xl border px-4 py-3 hover:shadow-sm " + card.tone}
          >
            <span className={"flex size-10 shrink-0 items-center justify-center rounded-lg " + card.iconTone}>
              <card.icon className="size-5" strokeWidth={1.9} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-medium text-stone-600">{card.label}</span>
              <span className="block text-base leading-tight font-extrabold tabular-nums">
                {card.value}
              </span>
              <span className="block truncate text-[11px] text-stone-500">{card.note}</span>
            </span>
          </Link>
        ))}
      </div>

      <div className="mb-3 grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Block
          title="From sales to profit"
          subtitle={range.label}
          icon={<Scale />}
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
          <How>
            Each amount is counted on the day it happened: a delivery on the day it was delivered, a
            refund on the day of the return, an expense on its own day.
          </How>
        </Block>

        <div className="space-y-3">
          <Block title="Orders taken and delivered" subtitle={`By ${plan.each} · ${range.label}`} icon={<ChartColumn />}>
            <PairBars name="days" rows={series} first="Taken" second="Delivered" />
          </Block>
          <Block title="Needs attention" subtitle="As things stand right now" icon={<BellRing />}>
            {attention.length === 0 ? (
              <p className="text-sm text-stone-600" data-attention-none>
                Nothing is waiting: no order, refund, payout or stock needs a look.
              </p>
            ) : (
              <ul className="space-y-1 text-sm" data-attention>
                {attention.map((line) => (
                  <li key={line.text}>
                    <Link href={line.href} className="flex items-start gap-2 rounded-lg px-2 py-1 hover:bg-brand-50">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
                      <span className="min-w-0">{line.text}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Block>
        </div>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Block
          title="Best sellers"
          subtitle={range.label}
          icon={<TrendingUp />}
          flush
          aside={
            <Link href={reportHref("products", range)} className="text-xs font-semibold text-brand hover:underline">
              Every product
            </Link>
          }
        >
          <div className="overflow-x-auto px-4 pb-4">
            <table className="m-cards w-full tabular-nums" data-best-sellers>
              <thead>
                <tr>
                  <th className="th rounded-l-lg">Product</th>
                  <th className="th text-center">Units Sold</th>
                  <th className="th rounded-r-lg text-right">Revenue (COD)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {best.length === 0 && (
                  <tr>
                    <td colSpan={3} className="td py-4 text-center text-stone-500">
                      No sales in this period.
                    </td>
                  </tr>
                )}
                {best.map((row) => (
                  <tr key={row.id} className="hover:bg-stone-50">
                    <td data-main className="td font-semibold">
                      <Link href={`/inventory/${row.id}`} className="hover:text-brand hover:underline">
                        {row.name}
                      </Link>
                    </td>
                    <td data-label="Units sold" className="td text-center font-bold">{row.units}</td>
                    <td data-label="Revenue (COD)" className="td text-right">{show(row.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Block>

        <Block title="Money in stock" icon={<Coins />}>
          <dl className="space-y-2 text-sm">
            {[
              ["Total paid for stock", show(paid.total), "/accounts/transactions?cat=stock&p=all"],
              ["Units purchased", String(paid.units), "/accounts/transactions?cat=stock&p=all"],
              ["Inventory value (at cost)", show(stock.cost), "/inventory"],
              ["Inventory value (at selling price)", show(stock.selling), "/inventory"],
              ["Items low or out of stock", String(low.items), "/inventory?view=low"],
            ].map(([label, value, href]) => (
              <Link key={label} href={href} className="flex items-center gap-3 hover:text-brand">
                <dt className="min-w-0 flex-1 font-semibold">{label}</dt>
                <dd className="w-36 rounded-lg bg-brand-50 px-3 py-1.5 text-right font-bold tabular-nums">
                  {value}
                </dd>
              </Link>
            ))}
          </dl>
        </Block>
      </div>

      <div className="mt-3">
        <Block
          title="Money from delivery companies"
          subtitle={`Deliveries, returns and cancellations · ${range.label}`}
          icon={<Truck />}
          flush
        >
          <div className="overflow-x-auto px-4 pb-4">
            <table className="m-cards w-full tabular-nums" data-payouts>
              <thead>
                <tr>
                  <th className="th rounded-l-lg">Delivery company</th>
                  <th className="th text-center">Delivered orders</th>
                  <th className="th text-right">Collected from customers</th>
                  <th className="th text-right">Their delivery charges</th>
                  <th className="th rounded-r-lg text-right">You receive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {payouts.length === 0 && (
                  <tr>
                    <td colSpan={5} className="td py-4 text-center text-stone-500">
                      Nothing was delivered, returned or cancelled in this period.
                    </td>
                  </tr>
                )}
                {payouts.map((row) => (
                  <tr key={row.company} className="hover:bg-stone-50">
                    <td data-main className="td font-semibold">{row.company}</td>
                    <td data-label="Delivered orders" className="td text-center font-bold">{row.orders}</td>
                    <td data-label="Collected from customers" className="td text-right">{show(row.cod)}</td>
                    <td data-label="Their delivery charges" className="td text-right">− {show(row.charges)}</td>
                    <td data-label="You receive" className="td text-right font-bold">
                      {show(Number(row.cod) - Number(row.charges))}
                    </td>
                  </tr>
                ))}
              </tbody>
              {payouts.length > 0 && (
                <tfoot>
                  <tr className="bg-brand-100 font-bold">
                    <td className="td rounded-l-lg">Total</td>
                    <td data-label="Delivered orders" className="td text-center">{payoutTotal.orders}</td>
                    <td data-label="Collected from customers" className="td text-right">{show(payoutTotal.cod)}</td>
                    <td data-label="Their delivery charges" className="td text-right">− {show(payoutTotal.charges)}</td>
                    <td data-label="You receive" className="td rounded-r-lg bg-brand text-right text-white">
                      {show(payoutTotal.cod - payoutTotal.charges)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Block>
      </div>

      <div className="mt-3">
        <Block title="Returns" subtitle={range.label} icon={<Undo2 />}>
          <dl className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5" data-returns>
            {[
              ["Returned orders", String(returns.orders)],
              ["Refunds to customers", show(returns.refunds)],
              ["Refunds still to send (all time)", show(owed.unsent)],
              ["Return charges", show(returns.charges)],
              ["Covered by customers", show(returns.covered)],
            ].map(([label, value]) => (
              <Link
                key={label}
                href="/orders?status=returned"
                className="rounded-lg bg-brand-50 px-3 py-2 hover:bg-brand-100"
              >
                <dt className="text-xs font-semibold text-stone-600">{label}</dt>
                <dd className="font-bold tabular-nums">{value}</dd>
              </Link>
            ))}
          </dl>
        </Block>
      </div>
    </>
  );
}
