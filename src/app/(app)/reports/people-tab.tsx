import { eq, sql } from "drizzle-orm";
import { Crown, UserCog, Users } from "lucide-react";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { orders, users } from "@/db/schema";
import { refusedParcel } from "@/lib/delivery-status";
import { formatMoney } from "@/lib/format";
import { countsAsSale, exchangeCameBack, orderAmount, soldAmount, within } from "@/lib/order-amount";
import type { ReportRange } from "@/lib/report-range";
import { How, pct, ShareRow, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// The people: the customers who ordered in the period (new ones, and the
// ones who came back), the best of them, and what each member of staff took.
export async function PeopleTab({ range, currency }: { range: ReportRange; currency: string }) {
  const { since, until } = range;
  const taken = within(sql`${orders.createdAt}`, since, until);
  const mine = sql`${orders.exchangeOfId} is null`;

  const [[buyers], [ever], best, staff] = await Promise.all([
    // The customers who ordered in the period. One who had ordered before
    // it started came back; the others are new.
    db.execute<{ buyers: number; fresh: number; again: number; twice: number; orders: number; from_again: number }>(sql`
      select
        count(*)::int as buyers,
        (count(*) filter (where not t.before))::int as fresh,
        (count(*) filter (where t.before))::int as again,
        (count(*) filter (where t.n > 1))::int as twice,
        coalesce(sum(t.n), 0)::int as orders,
        coalesce(sum(t.n) filter (where t.before), 0)::int as from_again
      from (
        select orders.customer_id, count(*) as n,
          ${
            since === null
              ? sql`false`
              : sql`exists (
                  select 1 from orders earlier
                  where earlier.customer_id = orders.customer_id
                    and earlier.exchange_of_id is null and earlier.created_at < ${since}
                )`
          } as before
        from orders
        where ${mine} and ${taken}
        group by orders.customer_id
      ) t`),
    // Everyone who ever ordered; how many of them bought (an order that was
    // not cancelled or returned), and how many did so more than once. The
    // same count as on the Customers page.
    db.execute<{ customers: number; bought: number; repeat: number }>(sql`
      select count(*)::int as customers, (count(*) filter (where t.n > 0))::int as bought, (count(*) filter (where t.n > 1))::int as repeat
      from (
        select orders.customer_id, count(*) filter (where ${countsAsSale}) as n
        from orders where ${mine} group by 1
      ) t`),
    db.execute<{ id: string; name: string; phone: string | null; orders: number; revenue: string }>(sql`
      select c.id, c.name, c.phone, t.n::int as orders, t.revenue
      from (
        select orders.customer_id, count(*) filter (where ${countsAsSale}) as n,
          coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0) as revenue
        from orders
        where ${mine} and ${taken}
        group by orders.customer_id
      ) t
      join customers c on c.id = t.customer_id
      where t.n > 0
      order by t.revenue desc, t.n desc, c.name
      limit 15`),
    db
      .select({
        // (Nobody took an order that came in by itself.)
        name: sql<string>`case when ${users.name} is not null then ${users.name}
          when ${orders.source} = 'Shopify' then 'Online store' else 'Someone no longer here' end`,
        orders: sql<number>`(count(*) filter (where ${mine}))::int`,
        value: sql<string>`coalesce(sum(${orderAmount}) filter (where ${mine}), 0)`,
        sales: sql<string>`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`,
        reached: sql<number>`(count(*) filter (where ${mine} and ${orders.status} in ('delivered', 'returned')))::int`,
        refused: sql<number>`(count(*) filter (where ${mine} and ${refusedParcel}))::int`,
        cancelled: sql<number>`(count(*) filter (where ${mine} and ${orders.status} = 'cancelled' and not ${refusedParcel}))::int`,
        // (the order itself, or the exchange made of it: as on the Overview)
        returned: sql<number>`(count(*) filter (where ${mine} and (${orders.status} = 'returned' or (${orders.status} = 'delivered' and ${exchangeCameBack}))))::int`,
        exchanges: sql<number>`(count(*) filter (where not (${mine}) and ${orders.status} <> 'cancelled'))::int`,
      })
      .from(orders)
      .leftJoin(users, eq(users.id, orders.createdBy))
      .where(taken)
      .groupBy(users.id, sql`1`),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  const allOrders = staff.reduce((sum, row) => sum + row.orders, 0);

  return (
    <div className="space-y-3" data-report-people>
      <Tiles name="people">
        <Tile name="buyers" label="Customers who ordered" value={String(buyers.buyers)} note={`${buyers.orders} ${buyers.orders === 1 ? "order" : "orders"} · ${range.label}`} tone="brand" />
        <Tile name="fresh" label="New customers" value={String(buyers.fresh)} note={`${pct(buyers.fresh, buyers.buyers)} of them: their first order`} tone="green" />
        <Tile name="again" label="Came back" value={String(buyers.again)} note={range.since === null ? "pick a time to see who came back" : `had ordered before · ${buyers.from_again} of the orders`} />
        <Tile name="twice" label="Ordered more than once" value={String(buyers.twice)} note="within this time" />
        <Tile name="ever" label="Customers in all" value={String(ever.customers)} note="everyone who ever ordered" />
        <Tile name="repeat" label="Repeat customers" value={pct(ever.repeat, ever.bought)} note={`${ever.repeat} of the ${ever.bought} who ever bought came back for more`} tone="amber" />
      </Tiles>

      {/* (The staff table is wide: beside the others only on a wide screen.) */}
      <div className="grid items-start gap-3 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
        <div className="grid items-start gap-3 lg:grid-cols-2 2xl:grid-cols-1">
          <Block title="New and returning" subtitle={range.label} icon={<Users />}>
            {buyers.buyers === 0 ? (
              <p className="text-sm text-stone-500">No customer ordered in this time.</p>
            ) : (
              <ul className="space-y-2" data-new-returning>
                <ShareRow name="fresh" label="New customers" note="their first order" count={buyers.fresh} of={buyers.buyers} tone="bg-emerald-500" />
                <ShareRow name="again" label="Returning customers" note="had ordered before" count={buyers.again} of={buyers.buyers} tone="bg-brand" />
              </ul>
            )}
            <How>
              A customer is known by their mobile number. Exchanges are not counted as orders here.
            </How>
          </Block>

          <Block title="Best customers" subtitle={range.label} icon={<Crown />} flush>
            <div className="px-4 pb-4">
              <SortTable
                name="customers"
                by={2}
                empty="No customer bought in this time."
                columns={[
                  { label: "Customer" },
                  { label: "Orders", align: "center", hint: "Without cancelled and returned ones" },
                  { label: "Sales", align: "right", hint: "What those orders are worth, delivered or not yet" },
                ]}
                rows={best.map((row) => ({
                  key: row.id,
                  // Their orders, found by their number.
                  href: `/orders?q=${encodeURIComponent(row.phone ?? row.name)}`,
                  cells: [
                    { text: row.name, sort: row.name },
                    { text: String(row.orders), sort: row.orders },
                    { text: show(row.revenue), sort: Number(row.revenue) },
                  ],
                }))}
              />
            </div>
          </Block>
        </div>

        <Block title="Staff" subtitle={`Orders each one took · ${range.label}`} icon={<UserCog />} flush>
          <div className="px-4 pb-4">
            <SortTable
              name="staff"
              by={1}
              empty="No orders were taken in this time."
              columns={[
                { label: "Taken by" },
                { label: "Orders", align: "center" },
                { label: "Share", align: "center", hint: "Of all the orders taken in this time" },
                { label: "Worth", align: "right", hint: "All those orders, COD and paid before" },
                { label: "Sales", align: "right", hint: "Without cancelled and returned orders; delivered or not yet" },
                { label: "Reached", align: "center", hint: "Delivered, including those returned afterwards" },
                { label: "Refused", align: "center" },
                { label: "Cancelled", align: "center", hint: "Before it left" },
                { label: "Returned", align: "center", hint: "Sent back after delivery, the order or its exchange" },
                { label: "Exchanges", align: "center", hint: "Replacement orders they made" },
              ]}
              rows={staff.map((row) => ({
                key: row.name,
                cells: [
                  { text: row.name, sort: row.name },
                  { text: String(row.orders), sort: row.orders },
                  { text: pct(row.orders, allOrders), sort: row.orders },
                  { text: show(row.value), sort: Number(row.value) },
                  { text: show(row.sales), sort: Number(row.sales) },
                  { text: String(row.reached), sort: row.reached },
                  { text: String(row.refused), sort: row.refused, tone: row.refused > 0 ? ("bad" as const) : ("soft" as const) },
                  { text: String(row.cancelled), sort: row.cancelled, tone: row.cancelled > 0 ? undefined : ("soft" as const) },
                  { text: String(row.returned), sort: row.returned, tone: row.returned > 0 ? ("bad" as const) : ("soft" as const) },
                  { text: String(row.exchanges), sort: row.exchanges },
                ],
              }))}
            />
            <How>
              Each order counts for whoever entered it. &quot;Sales&quot; leaves out cancelled and returned
              orders, and includes the ones not delivered yet. A refused or returned order is not
              necessarily their doing; a pattern over many orders is what is worth a look.
            </How>
          </div>
        </Block>
      </div>
    </div>
  );
}
