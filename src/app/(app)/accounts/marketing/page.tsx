import { asc, desc, eq, isNull, sql } from "drizzle-orm";
import { Megaphone } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { Empty, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { marketingSpend, marketingSpendLog, products } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatMoney } from "@/lib/format";
import { countsAsSale, soldAmount } from "@/lib/order-amount";
import { builtAt, heldPage } from "@/lib/page-life";
import { dayLabel } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { ListPaste } from "./list-paste";
import { SpendButton, type SpendLine } from "./spend-form";

// Marketing Spend: what has been spent on advertising each product so far,
// and what winning one order has cost (the CPA, cost per acquisition).
//
//   - One running figure per product. It is updated as the spending goes on
//     ("1,000 until today", "1,200" tomorrow); every change is kept.
//   - One line more for general ads, that were not for one product. All the
//     lines together are the marketing total of the business: Payouts,
//     Transactions and Reports take it from here (src/lib/marketing.ts).
//   - CPA = spent so far ÷ the orders taken for that product.
//   - Next to it, the same per order that was delivered and kept, since an
//     order that is cancelled or returned brought nothing in.
//   - Profit per delivered order: what the customer paid for the product,
//     less the delivery charge, less what the pieces cost, less the
//     marketing. The marketing is spread over the delivered orders only:
//     the ads that brought the cancelled ones had to be paid for as well.
//
// Only Owners and the System Admin can see it.
export default async function MarketingPage() {
  "use cache: private";
  heldPage();
  const [, { currency, timezone }] = await Promise.all([requireOwner(), getPrefs()]);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // A line of an order that was delivered and kept: on a delivered order
  // every line, on an order returned in part the lines the customer kept.
  const keptHere = sql`(
    orders.status = 'delivered'
    or (orders.status = 'returned' and orders.return_amount is not null and i.back_state = 'kept')
  )`;
  const [lines, logs, counts, [overall], earned, all, [ads]] = await Promise.all([
    db
      .select({
        id: marketingSpend.id,
        productId: marketingSpend.productId,
        product: products.name,
        amount: marketingSpend.amount,
        since: marketingSpend.since,
      })
      .from(marketingSpend)
      .innerJoin(products, eq(products.id, marketingSpend.productId))
      .orderBy(desc(marketingSpend.amount), asc(products.name)),
    db.select().from(marketingSpendLog).orderBy(desc(marketingSpendLog.createdAt)),
    // The orders each product was on (an exchange is not a new order), and
    // how many of them were delivered and kept.
    db.execute<{ id: string; taken: number; kept: number }>(sql`
      select m.id,
        count(distinct orders.id) filter (where orders.exchange_of_id is null)::int as taken,
        count(distinct orders.id) filter (
          where ${keptHere} and ${countsAsSale}
        )::int as kept
      from marketing_spend m
      join variants v on v.product_id = m.product_id
      join order_items i on i.variant_id = v.id
      join orders on orders.id = i.order_id
      where m.since is null or (orders.created_at at time zone ${timezone})::date >= m.since
      group by m.id`),
    // The same over all advertised products together. An order is one order
    // however many advertised products (or pieces) are on it: the marketing
    // was spent to win the order.
    db.execute<{ taken: number; kept: number }>(sql`
      select
        count(distinct orders.id) filter (where orders.exchange_of_id is null)::int as taken,
        count(distinct orders.id) filter (
          where ${keptHere} and ${countsAsSale}
        )::int as kept
      from marketing_spend m
      join variants v on v.product_id = m.product_id
      join order_items i on i.variant_id = v.id
      join orders on orders.id = i.order_id
      where m.since is null or (orders.created_at at time zone ${timezone})::date >= m.since`),
    // What the delivered-and-kept orders brought in for each product: its
    // part of what the customers paid and of the delivery charge (an order
    // with other products too is split by the value of its lines), and what
    // its pieces cost.
    db.execute<{ id: string; sale: string; delivery: string; goods: string; unknown: number }>(sql`
      select spend_id as id,
        coalesce(sum(paid * part), 0) as sale,
        coalesce(sum(delivery * part), 0) as delivery,
        coalesce(sum(quantity * coalesce(unit_cost, 0)), 0) as goods,
        coalesce(sum(quantity) filter (where unit_cost is null), 0)::int as unknown
      from (
        select m.id as spend_id, m.since, orders.created_at, i.quantity, i.unit_cost,
          ${soldAmount} as paid,
          -- (a return of some pieces also cost the trip back, less what the
          -- customer covered of it)
          coalesce(orders.delivery_charge, 0)
            + case when orders.status = 'returned'
                then coalesce(orders.return_charge, 0) - coalesce(orders.return_fee, 0) else 0 end
            as delivery,
          (case
            when sum(i.quantity * i.unit_price - i.discount) over w > 0
              then (i.quantity * i.unit_price - i.discount)
                / sum(i.quantity * i.unit_price - i.discount) over w
            else i.quantity::numeric / nullif(sum(i.quantity) over w, 0)
          end) as part
        from order_items i
        join orders on orders.id = i.order_id
        join variants v on v.id = i.variant_id
        left join marketing_spend m on m.product_id = v.product_id
        where ${keptHere} and ${countsAsSale}
        window w as (partition by i.order_id)
      ) kept
      where spend_id is not null
        and (since is null or (created_at at time zone ${timezone})::date >= since)
      group by spend_id`),
    db
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(eq(products.archived, false))
      .orderBy(asc(products.name)),
    // The general ads.
    db
      .select({ id: marketingSpend.id, amount: marketingSpend.amount })
      .from(marketingSpend)
      .where(isNull(marketingSpend.productId)),
  ]);
  const general = Number(ads?.amount ?? 0);
  const logOf = (id: string): SpendLine["log"] =>
    logs
      .filter((entry) => entry.spendId === id)
      .map((entry) => ({
        id: entry.id,
        day: entry.day,
        before: Number(entry.before),
        after: Number(entry.after),
        by: entry.userName,
      }));

  const rows = lines.map((line) => {
    const count = counts.find((one) => one.id === line.id);
    const spent = Number(line.amount);
    const taken = count?.taken ?? 0;
    const kept = count?.kept ?? 0;
    const log = logOf(line.id);
    const money = earned.find((one) => one.id === line.id);
    const sale = Number(money?.sale ?? 0);
    const delivery = Number(money?.delivery ?? 0);
    const goods = Number(money?.goods ?? 0);
    return {
      ...line,
      spent,
      taken,
      kept,
      log,
      sale,
      delivery,
      goods,
      unknown: money?.unknown ?? 0,
      // What is left of the delivered orders once the marketing is paid.
      profit: sale - delivery - goods - spent,
    };
  });
  const listed = new Set(lines.map((line) => line.productId));
  const free = all.filter((product) => !listed.has(product.id));
  const totalSpent = rows.reduce((sum, row) => sum + row.spent, 0);
  const totalTaken = Number(overall?.taken ?? 0);
  const totalKept = Number(overall?.kept ?? 0);
  const totalProfit = rows.reduce((sum, row) => sum + row.profit, 0);
  const per = (spent: number, orders: number) =>
    orders > 0 ? formatMoney(spent / orders, currency) : "—";
  // An amount that may be below zero: "− AED 12.00".
  const signed = (value: number) =>
    `${value < -0.004 ? "− " : ""}${formatMoney(Math.abs(value), currency)}`;

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <PageHeader
          title="Marketing Spend"
          subtitle="What has been spent on advertising each product so far, and what one order has cost."
        />
        <div className="flex flex-wrap items-center gap-2">
          <ListPaste general={general} currency={currency} />
          <SpendButton products={free} general={general} currency={currency} today={today} />
        </div>
      </div>

      <dl
        data-marketing-totals
        className="card mb-3 grid grid-cols-2 gap-px overflow-hidden bg-stone-200 text-sm lg:grid-cols-5"
      >
        {[
          ["Spent so far", formatMoney(totalSpent + general, currency), ""],
          ["Orders taken", String(totalTaken), ""],
          ["CPA (cost per order)", per(totalSpent, totalTaken), ""],
          ["Cost per delivered order", per(totalSpent, totalKept), ""],
          [
            "Profit per delivered order",
            totalKept > 0 ? signed(totalProfit / totalKept) : "—",
            totalKept > 0 ? (totalProfit < 0 ? "text-rose-700" : "text-emerald-700") : "",
          ],
        ].map(([label, value, tone]) => (
          <div key={label} className="bg-white px-3 py-2">
            <dt className="text-xs text-stone-500">{label}</dt>
            <dd className={"font-bold tabular-nums " + tone}>{value}</dd>
          </div>
        ))}
      </dl>
      {general >= 0.005 && (
        <p className="card mb-3 border-brand-100 bg-brand-50 px-3 py-2 text-sm" data-general-note>
          {formatMoney(general, currency)} of this is <b>General ads</b>: spending that was not put on one product. It
          counts in Payouts and Reports, but not in the cost per order here. Give it to the products to see what an
          order of each one really costs.
        </p>
      )}

      {rows.length === 0 && general < 0.005 ? (
        <Empty title="No marketing spend yet">
          Use New to pick a product and say what has been spent on advertising it so far.
        </Empty>
      ) : (
        <div className="card overflow-x-auto" data-marketing>
          <table className="m-cards w-full text-sm tabular-nums">
            <thead className="border-b border-stone-200">
              <tr>
                <th className="th">Product</th>
                <th className="th text-right">Spent so far</th>
                <th className="th text-right">Orders</th>
                <th className="th text-right">CPA</th>
                <th className="th text-right">Delivered</th>
                <th className="th text-right whitespace-nowrap">Per delivered order</th>
                <th className="th text-right whitespace-nowrap">Profit per order</th>
                <th className="th">Last update</th>
                <th className="th w-px" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((row) => {
                const last = row.log[0];
                const step = last ? last.after - last.before : 0;
                return (
                  <tr key={row.id} data-spend={row.product} className="hover:bg-stone-50">
                    <td data-main className="td">
                      <span className="flex items-center gap-2 font-semibold">
                        <Megaphone className="size-4 shrink-0 text-brand" />
                        <Link href={`/inventory/${row.productId}`} className="hover:text-brand hover:underline">
                          {row.product}
                        </Link>
                      </span>
                      {row.since && (
                        <span className="block pl-6 text-xs text-stone-500">
                          orders counted from {dayLabel(row.since)}
                        </span>
                      )}
                      {/* How the profit per delivered order comes about. */}
                      {row.kept > 0 && (
                        <span
                          data-profit-sum
                          className="mt-0.5 block pl-6 text-xs font-normal text-stone-600"
                        >
                          Per delivered order: paid {formatMoney(row.sale / row.kept, currency)} −
                          delivery {formatMoney(row.delivery / row.kept, currency)} − stock cost{" "}
                          {formatMoney(row.goods / row.kept, currency)} − marketing{" "}
                          {formatMoney(row.spent / row.kept, currency)} ={" "}
                          <b className={row.profit < 0 ? "text-rose-700" : "text-emerald-700"}>
                            {signed(row.profit / row.kept)}
                          </b>
                          {row.unknown > 0 && (
                            <span className="block text-amber-700">
                              {row.unknown} {row.unknown === 1 ? "piece has" : "pieces have"} no cost
                              recorded, so the real profit is lower.
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td data-label="Spent so far" className="td text-right font-bold whitespace-nowrap" data-spent>
                      {formatMoney(row.spent, currency)}
                    </td>
                    <td data-label="Orders" className="td text-right" data-orders>
                      {row.taken}
                    </td>
                    <td data-label="CPA" className="td text-right font-bold whitespace-nowrap text-brand" data-cpa>
                      {per(row.spent, row.taken)}
                    </td>
                    <td data-label="Delivered" className="td text-right" data-kept>
                      {row.kept}
                    </td>
                    <td data-label="Per delivered order" className="td text-right whitespace-nowrap" data-cpa-kept>
                      {per(row.spent, row.kept)}
                    </td>
                    <td data-label="Profit per order"
                      className={
                        "td text-right font-bold whitespace-nowrap " +
                        (row.kept === 0 ? "" : row.profit < 0 ? "text-rose-700" : "text-emerald-700")
                      }
                      data-profit
                    >
                      {row.kept > 0 ? signed(row.profit / row.kept) : "—"}
                    </td>
                    <td data-label="Last update" className="td text-xs whitespace-nowrap text-stone-600" data-last>
                      {last && (
                        <>
                          {dayLabel(last.day)} · {step >= 0 ? "+" : "−"}
                          {formatMoney(Math.abs(step), currency)}
                          <span className="block text-stone-500">
                            by {last.by}
                            {row.log.length > 1 && ` · ${row.log.length} updates`}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="td text-right">
                      <SpendButton
                        line={{
                          id: row.id,
                          product: row.product,
                          amount: row.spent,
                          since: row.since,
                          log: row.log,
                        }}
                        products={[]}
                        general={general}
                        currency={currency}
                        today={today}
                      />
                    </td>
                  </tr>
                );
              })}
              {ads && general >= 0.005 && (
                <tr data-spend="General ads" className="bg-stone-50/70 hover:bg-stone-50">
                  <td data-main className="td">
                    <span className="flex items-center gap-2 font-semibold">
                      <Megaphone className="size-4 shrink-0 text-stone-500" /> General ads
                    </span>
                    <span className="block pl-6 text-xs text-stone-500">not for one product</span>
                  </td>
                  <td data-label="Spent so far" className="td text-right font-bold whitespace-nowrap" data-spent>
                    {formatMoney(general, currency)}
                  </td>
                  <td colSpan={6} className="td max-sm:hidden" />
                  <td className="td text-right">
                    <SpendButton
                      line={{
                        id: ads.id,
                        general: true,
                        product: "General ads",
                        amount: general,
                        since: null,
                        log: logOf(ads.id),
                      }}
                      products={[]}
                      general={general}
                      currency={currency}
                      today={today}
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-xs text-stone-500" data-marketing-notes>
        CPA is what was spent so far, divided by the orders taken for that product (an exchange is
        not counted as a new order). “Per delivered order” divides it by the orders that were
        delivered and kept instead. Profit per order is for those delivered orders: what the
        customer paid for the product, less the delivery charge, less what the pieces cost, less the
        marketing per delivered order (the ads behind cancelled orders had to be paid too). This is the one place for what
        ads cost: each time an amount is raised, the rise counts as marketing in Reports on that day. Paying for the ads
        (a payout For Marketing, or a payment on Transactions) is not counted a second time.
      </p>
    </>
  );
}
