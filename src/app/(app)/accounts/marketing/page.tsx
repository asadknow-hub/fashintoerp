import { asc, desc, eq, sql } from "drizzle-orm";
import { Megaphone } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { Empty, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { marketingSpend, marketingSpendLog, products } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatMoney } from "@/lib/format";
import { countsAsSale } from "@/lib/order-amount";
import { builtAt, heldPage } from "@/lib/page-life";
import { dayLabel } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { SpendButton, type SpendLine } from "./spend-form";

// Marketing Spend: what has been spent on advertising each product so far,
// and what winning one order has cost (the CPA, cost per acquisition).
//
//   - One running figure per product. It is updated as the spending goes on
//     ("1,000 until today", "1,200" tomorrow); every change is kept.
//   - CPA = spent so far ÷ the orders taken for that product.
//   - Next to it, the same per order that was delivered and kept, since an
//     order that is cancelled or returned brought nothing in.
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

  const [lines, logs, counts, all] = await Promise.all([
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
          where orders.status = 'delivered' and ${countsAsSale}
        )::int as kept
      from marketing_spend m
      join variants v on v.product_id = m.product_id
      join order_items i on i.variant_id = v.id
      join orders on orders.id = i.order_id
      where m.since is null or (orders.created_at at time zone ${timezone})::date >= m.since
      group by m.id`),
    db
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(eq(products.archived, false))
      .orderBy(asc(products.name)),
  ]);

  const rows = lines.map((line) => {
    const count = counts.find((one) => one.id === line.id);
    const spent = Number(line.amount);
    const taken = count?.taken ?? 0;
    const kept = count?.kept ?? 0;
    const log: SpendLine["log"] = logs
      .filter((entry) => entry.spendId === line.id)
      .map((entry) => ({
        id: entry.id,
        day: entry.day,
        before: Number(entry.before),
        after: Number(entry.after),
        by: entry.userName,
      }));
    return { ...line, spent, taken, kept, log };
  });
  const listed = new Set(lines.map((line) => line.productId));
  const free = all.filter((product) => !listed.has(product.id));
  const totalSpent = rows.reduce((sum, row) => sum + row.spent, 0);
  const totalTaken = rows.reduce((sum, row) => sum + row.taken, 0);
  const totalKept = rows.reduce((sum, row) => sum + row.kept, 0);
  const per = (spent: number, orders: number) =>
    orders > 0 ? formatMoney(spent / orders, currency) : "—";

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <PageHeader
          title="Marketing Spend"
          subtitle="What has been spent on advertising each product so far, and what one order has cost."
        />
        <SpendButton products={free} currency={currency} today={today} />
      </div>

      <dl
        data-marketing-totals
        className="card mb-3 grid grid-cols-2 gap-px overflow-hidden bg-stone-200 text-sm lg:grid-cols-4"
      >
        {[
          ["Spent so far", formatMoney(totalSpent, currency)],
          ["Orders taken", String(totalTaken)],
          ["CPA (cost per order)", per(totalSpent, totalTaken)],
          ["Cost per delivered order", per(totalSpent, totalKept)],
        ].map(([label, value]) => (
          <div key={label} className="bg-white px-3 py-2">
            <dt className="text-xs text-stone-500">{label}</dt>
            <dd className="font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {rows.length === 0 ? (
        <Empty title="No marketing spend yet">
          Use New to pick a product and say what has been spent on advertising it so far.
        </Empty>
      ) : (
        <div className="card overflow-x-auto" data-marketing>
          <table className="w-full text-sm tabular-nums">
            <thead className="border-b border-stone-200">
              <tr>
                <th className="th">Product</th>
                <th className="th text-right">Spent so far</th>
                <th className="th text-right">Orders</th>
                <th className="th text-right">CPA</th>
                <th className="th text-right">Delivered</th>
                <th className="th text-right whitespace-nowrap">Per delivered order</th>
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
                    <td className="td">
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
                    </td>
                    <td className="td text-right font-bold whitespace-nowrap" data-spent>
                      {formatMoney(row.spent, currency)}
                    </td>
                    <td className="td text-right" data-orders>
                      {row.taken}
                    </td>
                    <td className="td text-right font-bold whitespace-nowrap text-brand" data-cpa>
                      {per(row.spent, row.taken)}
                    </td>
                    <td className="td text-right" data-kept>
                      {row.kept}
                    </td>
                    <td className="td text-right whitespace-nowrap" data-cpa-kept>
                      {per(row.spent, row.kept)}
                    </td>
                    <td className="td text-xs whitespace-nowrap text-stone-600" data-last>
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
                        currency={currency}
                        today={today}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-xs text-stone-500" data-marketing-notes>
        CPA is what was spent so far, divided by the orders taken for that product (an exchange is
        not counted as a new order). “Per delivered order” divides it by the orders that were
        delivered and kept instead. Each time an amount is raised, the rise counts as an expense in
        the P&amp;L on that day, so don&apos;t type the same advertising again under Transactions.
      </p>
    </>
  );
}
