import { and, eq, sql } from "drizzle-orm";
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
import { deliveryCompanies, orders, products, variants } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { countsAsSale, customerRefund, itemShares, periodMoney, soldAmount, within } from "@/lib/order-amount";
import { reportMoney } from "@/lib/report-money";
import { reportNeeds } from "@/lib/report-needs";
import { type ReportRange, reportHref } from "@/lib/report-range";
import { seriesPlan } from "@/lib/report-series";
import { spendKind } from "@/lib/spend-kinds";
import { stockBought } from "@/lib/stock-bought";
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

  const [
    [sales],
    [pieces],
    [stock],
    bought,
    best,
    payouts,
    [returns],
    taken,
    delivered,
    [start],
    sums,
    needs,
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
        unknown: sql<number>`coalesce(sum(greatest(${variants.stock}, 0)) filter (where coalesce(${variants.cost}, 0) = 0), 0)::int`,
      })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(eq(products.archived, false)),
    stockBought(),
    // What each product brought in: its share of what customers pay.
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
        company: sql<string>`case when ${deliveryCompanies.name} is not null then ${deliveryCompanies.name} when (${orders.riderId} is not null or ${orders.riderName} is not null) then 'Our own riders' else 'No company chosen' end`,
        orders: money.deliveredOrders,
        cod: money.collected,
        charges: money.charges,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(money.touched)
      .groupBy(deliveryCompanies.id, deliveryCompanies.name, sql`1`)
      .having(sql`${money.collected} <> 0 or ${money.charges} <> 0 or ${money.deliveredOrders} > 0`)
      .orderBy(deliveryCompanies.name, sql`1`),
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
    db.execute<{ first: string | null }>(sql`
      select to_char((min(created_at) at time zone ${timezone})::date, 'YYYY-MM-DD') as first from orders`),
    reportMoney(range, timezone),
    reportNeeds(currency, timezone, reportHref("delivery", range)),
    // The board at the top: every order of the period, and what became of it.
    OrdersBoard({ range, currency, timezone, today }),
  ]);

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
  const plan = seriesPlan(range, today, start?.first ?? null);
  const pieceOf = (day: string) => {
    let found = plan.keys[0];
    for (const key of plan.keys) {
      if (key <= day) found = key;
      else break;
    }
    return found;
  };
  const slots = new Map(plan.keys.map((key) => [key, { a: 0, b: 0 }]));
  for (const row of taken) {
    const slot = slots.get(pieceOf(row.day));
    if (slot) slot.a += row.n;
  }
  for (const row of delivered) {
    const slot = slots.get(pieceOf(row.day));
    if (slot) slot.b += row.n;
  }
  const series = plan.keys.map((key) => ({ label: plan.label(key), ...slots.get(key)! }));

  const cards = [
    {
      label: "Sales",
      value: show(sales.revenue),
      note: `${few(sales.orders, "order", "orders")} taken, delivered or not. Cancelled and returned ones are left out`,
      icon: TrendingUp,
      tone: "bg-brand-50 border-brand-100",
      iconTone: "bg-brand-100 text-brand",
      href: "/orders",
    },
    {
      label: "Income",
      value: signed(sums.income),
      note: `${few(sums.delivered, "parcel", "parcels")} delivered, less charges and refunds`,
      icon: Wallet,
      tone: "bg-emerald-50 border-emerald-100",
      iconTone: "bg-emerald-100 text-emerald-600",
      href: "/orders?status=delivered",
    },
    {
      label: "Profit",
      value: signed(sums.profit),
      note:
        `Income less ${show(sums.goodsCost)} cost of goods` +
        (sums.unknown > 0 ? `. Too high: ${few(sums.unknown, "piece has", "pieces have")} no cost` : ""),
      icon: PiggyBank,
      tone: "bg-amber-50 border-amber-100",
      iconTone: "bg-amber-100 text-amber-600",
      href: "/accounts/transactions?cat=stock&p=all",
    },
    {
      label: "Units Sold",
      value: `${pieces.units} units`,
      note: "The pieces of the orders in Sales",
      icon: ShoppingCart,
      tone: "bg-rose-50 border-rose-100",
      iconTone: "bg-rose-100 text-rose-600",
      href: "/orders",
    },
    {
      label: "Stock on hand",
      value: `${stock.units} units`,
      note: `${few(needs.low, "size or color", "sizes or colors")} low or out`,
      icon: Package,
      tone: "bg-brand-50 border-brand-100",
      iconTone: "bg-brand-100 text-brand",
      href: "/inventory",
    },
  ];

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
              <span className="block text-[11px] leading-snug text-stone-500">{card.note}</span>
            </span>
          </Link>
        ))}
      </div>
      <p className="mb-3 px-1 text-xs text-stone-600" data-cards-how>
        <b>Sales</b> and <b>Units Sold</b> count the orders taken in this time, also the ones not delivered yet.{" "}
        <b>Income</b> and <b>Profit</b> count the parcels delivered in this time, whenever the order was taken.
      </p>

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
            <SumLine
              name="sales"
              label="Delivered parcels brought in"
              sub={
                few(sums.delivered, "parcel", "parcels") +
                (sums.swaps > 0
                  ? ` (${few(sums.delivered - sums.swaps, "order", "orders")} + ${few(sums.swaps, "exchange", "exchanges")})`
                  : "") +
                (sums.returnedSince > 0 ? `, ${sums.returnedSince} of them returned since` : "")
              }
              value={show(sums.sales)}
            />
            {sums.short >= 0.005 && (
              <SumLine
                name="short"
                label="Cash riders did not collect"
                sub={`${few(sums.shortOrders, "order", "orders")}, for you to decide on Riders`}
                sign="−"
                value={show(sums.short)}
              />
            )}
            <SumLine name="charges" label="Delivery charges" sub="Delivery companies and riders" sign="−" value={show(sums.charges)} />
            <SumLine name="refunds" label="Refunds to customers" sign="−" value={show(sums.refunds)} />
            <SumLine name="income" label="Income" total value={signed(sums.income)} />
            <SumLine
              name="goods"
              label="What those goods cost you"
              sub={sums.unknown > 0 ? `${sums.unknown} pieces have no cost recorded` : undefined}
              sign="−"
              value={show(sums.goodsCost)}
            />
            <SumLine name="gross" label="Profit on the goods" total value={signed(sums.profit)} />
            {(Math.abs(sums.lostGoods) >= 0.005 || sums.damagedUnits !== 0 || sums.goneUnits > 0) && (
              <SumLine
                name="lost"
                label="Goods lost or thrown away"
                sub={[
                  sums.damagedUnits > 0 && `${few(sums.damagedUnits, "piece", "pieces")} damaged`,
                  sums.damagedUnits < 0 && `${few(-sums.damagedUnits, "piece", "pieces")} written off earlier, put back`,
                  sums.goneUnits > 0 && `${few(sums.goneUnits, "piece", "pieces")} of refused parcels`,
                  sums.lostUnknown > 0 && `${sums.lostUnknown} with no cost recorded`,
                ].filter(Boolean).join(" · ") || undefined}
                sign={sums.lostGoods < 0 ? "+" : "−"}
                value={show(Math.abs(sums.lostGoods))}
              />
            )}
            <SumLine name="marketing" label="Marketing" sign="−" value={show(sums.marketing)} />
            <SumLine name="salaries" label="Salaries and advances" sign="−" value={show(sums.salaries)} />
            <SumLine
              name="expenses"
              label="Other expenses"
              sub={sums.expenses.map((one) => `${spendKind(one.kind).label} ${show(one.total)}`).join(" · ") || undefined}
              sign="−"
              value={show(sums.otherOut)}
            />
            {sums.otherIn > 0 && <SumLine name="other-in" label="Other money in" sign="+" value={show(sums.otherIn)} />}
            <SumLine
              name="net"
              label={sums.net < 0 ? "Net loss" : "Net profit"}
              strong={sums.net < 0 ? "bad" : "good"}
              value={signed(sums.net)}
            />
            {(sums.ownersOut >= 0.005 || sums.ownersIn >= 0.005) && (
              <div className="pt-1.5" data-owners-money>
                {sums.ownersOut >= 0.005 && (
                  <SumLine
                    name="owners-out"
                    label="The owners took out"
                    sub="Personal: not a cost of the business"
                    sign="−"
                    value={show(sums.ownersOut)}
                  />
                )}
                {sums.ownersIn >= 0.005 && <SumLine name="owners-in" label="The owners put in" sign="+" value={show(sums.ownersIn)} />}
                <SumLine
                  name="kept"
                  label="Profit after the owners' money"
                  sub="Not cash in hand: stock you bought is not taken off. What you can take is on Payouts."
                  total
                  value={signed(sums.kept)}
                />
              </div>
            )}
          </dl>
          {sums.adsPaid - sums.adsTotal >= 0.005 && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-ads-missing>
              {show(sums.adsPaid)} was paid for marketing in all, but Marketing Spend says {show(sums.adsTotal)}. Type the
              rest on{" "}
              <Link href="/accounts/marketing" className="font-semibold underline">
                Marketing Spend
              </Link>
              , or this profit is too high.
            </p>
          )}
          {sums.sales >= 0.005 && (
            <p className="mt-2 px-3 text-xs text-stone-700" data-money-paid>
              Of the {show(sums.sales)} delivered parcels brought in, <b className="text-emerald-700">{show(sums.paid)}</b> is
              from orders already paid to you and{" "}
              <b className="text-amber-700">{show(sums.sales - sums.paid)}</b> is from orders not paid to you yet.
            </p>
          )}
          <How>
            Each amount is counted on the day it happened: a delivery on the day it was delivered, a
            refund on the day of the return, an expense on its own day. The profit on Payouts is another
            one: before salaries and other expenses, and only for orders already paid to you.
          </How>
        </Block>

        <div className="space-y-3">
          <Block title="Orders taken and delivered" subtitle={`By ${plan.each} · ${range.label}`} icon={<ChartColumn />}>
            <PairBars name="days" rows={series} first="Taken" second="Parcels delivered" />
          </Block>
          <Block title="Needs attention" subtitle="As things stand right now" icon={<BellRing />}>
            {needs.lines.length === 0 ? (
              <p className="text-sm text-stone-600" data-attention-none>
                Nothing is waiting: no order, refund, payout or stock needs a look.
              </p>
            ) : (
              <ul className="space-y-1 text-sm" data-attention>
                {needs.lines.map((line) => (
                  <li key={line.key} data-need={line.key}>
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
                  <th className="th rounded-r-lg text-right">Revenue</th>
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
                    <td data-label="Revenue" className="td text-right">{show(row.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Block>

        <Block title="Money in stock" icon={<Coins />}>
          <dl className="space-y-2 text-sm">
            {[
              ["Stock bought, at cost", show(bought.total), "/accounts/transactions?cat=stock&p=all"],
              ["Still to pay for it", show(bought.left), "/accounts/transactions?cat=stock&p=all"],
              ["Pieces bought", String(bought.units), "/accounts/transactions?cat=stock&p=all"],
              ["Inventory value (at cost)", show(stock.cost), "/inventory"],
              ["Inventory value (at selling price)", show(stock.selling), "/inventory"],
              ["Sizes or colors low or out", String(needs.low), "/inventory?view=low"],
            ].map(([label, value, href]) => (
              <Link key={label} href={href} className="flex items-center gap-3 hover:text-brand">
                <dt className="min-w-0 flex-1 font-semibold">{label}</dt>
                <dd className="w-36 rounded-lg bg-brand-50 px-3 py-1.5 text-right font-bold tabular-nums">
                  {value}
                </dd>
              </Link>
            ))}
          </dl>
          {(bought.unpriced > 0 || stock.unknown > 0) && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-stock-unpriced>
              {bought.unpriced > 0 &&
                `${few(bought.unpriced, "purchase", "purchases")} (${few(bought.unpricedUnits, "piece", "pieces")}) ${bought.unpriced === 1 ? "has" : "have"} no amount typed yet, so the stock cost more than this. `}
              {stock.unknown > 0 &&
                `${stock.unknown} of the ${stock.units} pieces in stock have no cost recorded and count as worth nothing at cost.`}
            </p>
          )}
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
                  <th className="th text-center">Parcels delivered</th>
                  <th className="th text-right">Collected from customers</th>
                  <th className="th text-right">Their delivery charges</th>
                  <th className="th rounded-r-lg text-right">What is left for you</th>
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
                    <td data-label="Parcels delivered" className="td text-center font-bold">{row.orders}</td>
                    <td data-label="Collected from customers" className="td text-right">{show(row.cod)}</td>
                    <td data-label="Their delivery charges" className="td text-right">− {show(row.charges)}</td>
                    <td data-label="What is left for you" className="td text-right font-bold">
                      {signed(Number(row.cod) - Number(row.charges))}
                    </td>
                  </tr>
                ))}
              </tbody>
              {payouts.length > 0 && (
                <tfoot>
                  <tr className="bg-brand-100 font-bold">
                    <td className="td rounded-l-lg">Total</td>
                    <td data-label="Parcels delivered" className="td text-center">{payoutTotal.orders}</td>
                    <td data-label="Collected from customers" className="td text-right">{show(payoutTotal.cod)}</td>
                    <td data-label="Their delivery charges" className="td text-right">− {show(payoutTotal.charges)}</td>
                    <td data-label="What is left for you" className="td rounded-r-lg bg-brand text-right text-white">
                      {signed(payoutTotal.cod - payoutTotal.charges)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Block>
      </div>

      <div className="mt-3">
        <Block title="Returns" subtitle={`Sent back in this time, whenever they were ordered · ${range.label}`} icon={<Undo2 />}>
          <dl className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5" data-returns>
            {[
              ["Parcels returned", String(returns.orders)],
              ["Refunds to customers", show(returns.refunds)],
              ["Refunds still to send (all time)", show(needs.unsent)],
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
