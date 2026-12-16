import { count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { ChartColumn, Coins, Repeat, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Empty, PageHeader, pageNumber, Pager } from "@/components/ui";
import { db } from "@/db";
import { customers, orders } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { formatDate, formatMoney, likeTerm, phoneTerms } from "@/lib/format";
import { countsAsSale, soldAmount } from "@/lib/order-amount";
import { getPrefs } from "@/lib/settings";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

const PAGE_SIZE = 50;

export default async function CustomersPage({
  searchParams,
}: PageProps<"/customers">) {
  "use cache: private";
  heldPage();
  await requireUser();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const { currency, timezone } = await getPrefs();

  const page = pageNumber(params.page);
  const where = q
    ? or(
        ilike(customers.name, likeTerm(q)),
        ilike(customers.phone, likeTerm(q)),
        ...phoneTerms(q).map((term) => ilike(customers.phone, term)),
      )
    : undefined;
  // Where this month starts, by the business's calendar.
  const monthStart = sql`(date_trunc('month', now() at time zone ${timezone}) at time zone ${timezone})`;
  const [[{ total }], rows, [sums]] = await Promise.all([
    db.select({ total: count() }).from(customers).where(where),
    db
      .select({
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
        city: customers.city,
        area: customers.area,
        createdAt: customers.createdAt,
        orderCount: sql<number>`count(${orders.id})::int`,
        // What they paid for goods: not cancelled or returned orders, and not
        // the delivery charge of an exchange.
        spent: sql<string>`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`,
        lastOrder: sql<Date | null>`max(${orders.createdAt})`,
      })
      .from(customers)
      .leftJoin(orders, eq(orders.customerId, customers.id))
      .where(where)
      .groupBy(customers.id)
      .orderBy(desc(customers.createdAt), customers.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    // The whole customer base, for the figures on top.
    db.execute<{ customers: number; buyers: number; repeat: number; fresh: number; spent: string }>(sql`
      with each as (
        select c.id, c.created_at,
          count(*) filter (where ${countsAsSale}) as sales,
          coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0) as spent
        from customers c left join orders on orders.customer_id = c.id
        group by c.id
      )
      select count(*)::int as customers,
        count(*) filter (where sales > 0)::int as buyers,
        count(*) filter (where sales > 1)::int as repeat,
        count(*) filter (where created_at >= ${monthStart})::int as fresh,
        coalesce(sum(spent), 0) as spent
      from each
    `),
  ]);
  const figures = [
    { key: "customers", label: "Customers", value: sums.customers.toLocaleString("en-US"), note: `${sums.fresh} new this month`, icon: <Users /> },
    {
      key: "repeat",
      label: "Repeat customers",
      value: sums.repeat.toLocaleString("en-US"),
      note: sums.buyers > 0 ? `${Math.round((sums.repeat / sums.buyers) * 100)}% of those who bought` : "Bought more than once",
      icon: <Repeat />,
    },
    { key: "spent", label: "Spent by customers", value: formatMoney(sums.spent, currency), note: "On orders that were sold", icon: <Coins /> },
    {
      key: "average",
      label: "Average per customer",
      value: formatMoney(sums.buyers > 0 ? Number(sums.spent) / sums.buyers : 0, currency),
      note: "Of those who bought",
      icon: <ChartColumn />,
    },
  ];
  const pageHref = (target: number) => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (target > 1) query.set("page", String(target));
    const text = query.toString();
    return text ? `/customers?${text}` : "/customers";
  };

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader
        title="Customers"
        subtitle="Added automatically when you create an order. Click a customer to see their orders and stats."
      />
      <section className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4" data-customer-figures>
        {figures.map((one, index) => (
          <div
            key={one.key}
            data-tile={one.key}
            className={
              "flex min-w-0 flex-col gap-1 rounded-xl border px-3.5 py-3 " +
              (index === 0 ? "border-brand-200 bg-brand-50" : "border-stone-200 bg-white")
            }
          >
            <span className="text-brand [&>svg]:size-5">{one.icon}</span>
            <span className="text-xs text-stone-600">{one.label}</span>
            <b className="truncate text-lg leading-tight tabular-nums">{one.value}</b>
            <span className="text-xs text-stone-500">{one.note}</span>
          </div>
        ))}
      </section>
      <form className="mb-2 flex gap-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name or phone"
          className="input w-64"
        />
        <button className="btn-secondary">Search</button>
      </form>

      {rows.length === 0 ? (
        <Empty title={q ? "Nothing found" : "No customers yet"} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="m-cards w-full">
            <thead className="border-b border-stone-200">
              <tr>
                <th className="th">Name</th>
                <th className="th">Phone</th>
                <th className="th">City</th>
                <th className="th">Customer since</th>
                <th className="th">Last order</th>
                <th className="th text-right">Orders</th>
                <th className="th text-right">Spent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((row) => (
                <tr key={row.id} className="relative cursor-pointer hover:bg-stone-50" data-customer-row={row.name}>
                  <td data-main className="td font-medium">
                    <Link
                      href={`/customers/${row.id}`}
                      className="text-brand after:absolute after:inset-0 hover:underline"
                    >
                      {row.name}
                    </Link>
                  </td>
                  <td data-label="Phone" className="td text-stone-600">{row.phone ?? "—"}</td>
                  <td data-label="Area" className="td text-stone-600">{[row.area, row.city].filter(Boolean).join(", ") || "—"}</td>
                  <td data-label="Customer since" className="td text-stone-600">
                    {formatDate(row.createdAt, timezone)}
                  </td>
                  <td data-label="Last order" className="td text-stone-600">
                    {row.lastOrder ? formatDate(new Date(row.lastOrder), timezone) : "—"}
                  </td>
                  <td data-label="Orders" className="td text-right tabular-nums">
                    {row.orderCount}
                  </td>
                  <td data-label="Spent" className="td text-right tabular-nums">
                    {formatMoney(row.spent, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pageSize={PAGE_SIZE} total={total} href={pageHref} />
    </>
  );
}
