import { count, eq, ilike, or, type SQL, sql } from "drizzle-orm";
import { ArrowDown, ArrowUp, ArrowUpDown, ChartColumn, Coins, Repeat, Users } from "lucide-react";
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

// Every column sorts the list. `first` is the way round a column starts
// when it is clicked: names A to Z, dates and amounts newest or largest first.
const spentSum = sql`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`;
const sorts = {
  name: { by: sql`lower(${customers.name})`, first: "asc" },
  phone: { by: sql`${customers.phone}`, first: "asc" },
  city: { by: sql`lower(concat_ws(', ', ${customers.city}, ${customers.area}))`, first: "asc" },
  since: { by: sql`${customers.createdAt}`, first: "desc" },
  last: { by: sql`max(${orders.createdAt})`, first: "desc" },
  orders: { by: sql`count(${orders.id}) filter (where ${countsAsSale})`, first: "desc" },
  spent: { by: spentSum, first: "desc" },
} satisfies Record<string, { by: SQL; first: "asc" | "desc" }>;
type SortKey = keyof typeof sorts;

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
  const sort: SortKey =
    typeof params.sort === "string" && Object.hasOwn(sorts, params.sort) ? (params.sort as SortKey) : "since";
  const dir: "asc" | "desc" = params.dir === "asc" || params.dir === "desc" ? params.dir : sorts[sort].first;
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
        // The orders they kept: not cancelled or returned, and not an
        // exchange (that is part of its order, not one more).
        orderCount: sql<number>`(count(${orders.id}) filter (where ${countsAsSale}))::int`,
        // What they paid for goods: not cancelled or returned orders, and not
        // the delivery charge of an exchange.
        spent: sql<string>`${spentSum}`,
        lastOrder: sql<Date | null>`max(${orders.createdAt})`,
      })
      .from(customers)
      .leftJoin(orders, eq(orders.customerId, customers.id))
      .where(where)
      .groupBy(customers.id)
      .orderBy(
        sql`${sorts[sort].by} ${sql.raw(dir)} nulls last`,
        sql`${customers.createdAt} desc`,
        customers.id,
      )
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
  const listHref = (change: { page?: number; sort?: SortKey; dir?: "asc" | "desc" }) => {
    const next = { page: 1, sort, dir, ...change };
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (next.sort !== "since" || next.dir !== "desc") {
      query.set("sort", next.sort);
      query.set("dir", next.dir);
    }
    if (next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return text ? `/customers?${text}` : "/customers";
  };
  const pageHref = (target: number) => listHref({ page: target });
  // A column heading that sorts the list by that column; again to turn it round.
  const heading = (key: SortKey, label: string, right = false) => {
    const on = sort === key;
    const Arrow = !on ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        className={"th" + (right ? " text-right" : "")}
        aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}
      >
        <Link
          href={listHref({ sort: key, dir: on ? (dir === "asc" ? "desc" : "asc") : sorts[key].first })}
          data-sort={key}
          title={`Sort by ${label.toLowerCase()}`}
          className={"group inline-flex items-center gap-1 hover:text-brand " + (on ? "text-brand" : "")}
        >
          {label}
          <Arrow className={"size-3 " + (on ? "" : "text-stone-400 opacity-60 group-hover:opacity-100")} />
        </Link>
      </th>
    );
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
        {(sort !== "since" || dir !== "desc") && (
          <>
            <input type="hidden" name="sort" value={sort} />
            <input type="hidden" name="dir" value={dir} />
          </>
        )}
        <button className="btn-secondary">Search</button>
      </form>

      {rows.length === 0 ? (
        <Empty title={q ? "Nothing found" : "No customers yet"} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="m-cards w-full">
            <thead className="border-b border-stone-200">
              <tr>
                {heading("name", "Name")}
                {heading("phone", "Phone")}
                {heading("city", "City")}
                {heading("since", "Customer since")}
                {heading("last", "Last order")}
                {heading("orders", "Orders", true)}
                {heading("spent", "Spent", true)}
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
