import { and, sql } from "drizzle-orm";
import { CalendarDays, Gauge, MapPin, Route, Timer } from "lucide-react";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { formatMoney } from "@/lib/format";
import { countsAsSale, exchangeCameBack, itemShares, orderAmount, soldAmount, within } from "@/lib/order-amount";
import type { ReportRange } from "@/lib/report-range";
import { few, How, pct, ShareRow, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// Hours as people say them: "5 hours", "1.4 days".
const span = (hours: number | null) =>
  hours === null
    ? "—"
    : hours < 1
      ? "under an hour"
      : hours < 48
        ? `${Math.round(hours)} ${Math.round(hours) === 1 ? "hour" : "hours"}`
        : `${(hours / 24).toFixed(1)} days`;

// The orders taken in the period, and what became of them: how many are
// still on their way, how many reached the customer, how many came back or
// never left. An exchange is not a new order: it is counted by itself.
export async function OrdersTab({
  range,
  currency,
  timezone,
}: {
  range: ReportRange;
  currency: string;
  timezone: string;
}) {
  const taken = within(sql`${orders.createdAt}`, range.since, range.until);
  const mine = sql`${orders.exchangeOfId} is null`;
  const n = (where: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${mine} and ${where}))::int`;
  const left = sql`${orders.dispatchedAt} is not null`;
  // Sent back after delivery: the order itself, or the exchange made of it
  // (the Overview counts both as returned).
  const cameBack = sql`(${orders.status} = 'returned' or (${orders.status} = 'delivered' and ${exchangeCameBack}))`;

  const [[all], [pieces], cities, weekdays] = await Promise.all([
    db
      .select({
        received: n(sql`true`),
        value: sql<string>`coalesce(sum(${orderAmount}) filter (where ${mine}), 0)`,
        exchanges: sql<number>`(count(*) filter (where not (${mine}) and ${orders.status} <> 'cancelled'))::int`,
        fresh: n(sql`${orders.status} = 'new'`),
        portal: n(sql`${orders.status} in ('confirmed', 'packed')`),
        shipped: n(sql`${orders.status} = 'shipped'`),
        delivered: n(sql`${orders.status} = 'delivered'`),
        returnedAll: n(sql`${orders.status} = 'returned' and ${orders.returnAmount} is null`),
        returnedPart: n(sql`${orders.status} = 'returned' and ${orders.returnAmount} is not null`),
        cancelledEarly: n(sql`${orders.status} = 'cancelled' and not (${left})`),
        refused: n(sql`${orders.status} = 'cancelled' and ${left}`),
        opened: n(sql`${orders.status} = 'cancelled' and ${left} and coalesce(${orders.cancelFee}, 0) > 0`),
        exchanged: n(sql`${orders.status} = 'delivered' and exists (
          select 1 from orders x where x.exchange_of_id = "orders"."id" and x.status <> 'cancelled'
        )`),
        swappedBack: n(sql`${orders.status} = 'delivered' and ${exchangeCameBack}`),
        sales: sql<number>`(count(*) filter (where ${countsAsSale}))::int`,
        revenue: sql<string>`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`,
        cod: n(sql`${orders.payment} = 'cod'`),
        toDispatch: sql<number | null>`avg(extract(epoch from (${orders.dispatchedAt} - ${orders.createdAt})) / 3600) filter (where ${mine} and ${left} and ${orders.dispatchedAt} >= ${orders.createdAt})`,
        toDeliver: sql<number | null>`avg(extract(epoch from (${orders.deliveredAt} - ${orders.dispatchedAt})) / 3600) filter (where ${mine} and ${orders.status} in ('delivered', 'returned') and ${orders.deliveredAt} > ${orders.dispatchedAt})`,
      })
      .from(orders)
      .where(taken),
    // The pieces those sales sold, as on the Products tab.
    db.execute<{ pieces: number }>(sql`
      select coalesce(sum(s.quantity), 0)::int as pieces
      from (${itemShares}) s
      where s.counts and ${within(sql`s.created_at`, range.since, range.until)}`),
    db
      .select({
        city: sql<string>`coalesce(nullif(trim(${orders.city}), ''), 'No city')`,
        orders: n(sql`true`),
        reached: n(sql`${orders.status} in ('delivered', 'returned')`),
        refused: n(sql`${orders.status} = 'cancelled' and ${left}`),
        returned: n(cameBack),
        open: n(sql`${orders.status} in ('new', 'confirmed', 'packed', 'shipped')`),
        revenue: sql<string>`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`,
      })
      .from(orders)
      .where(and(taken, mine))
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`)
      .limit(40),
    db.execute<{ day: number; n: number }>(sql`
      select extract(isodow from (created_at at time zone ${timezone}))::int as day, count(*)::int as n
      from orders
      where exchange_of_id is null and ${within(sql`created_at`, range.since, range.until)}
      group by 1`),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  const returned = all.returnedAll + all.returnedPart;
  // Orders that left and are finished one way or the other.
  const finishedOut = all.delivered + returned + all.refused;
  const reached = all.delivered + returned;
  const sentBack = returned + all.swappedBack;
  const revenue = Number(all.revenue);
  const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const mostInADay = Math.max(0, ...weekdays.map((row) => row.n));

  return (
    <div className="space-y-3" data-report-orders>
      <Tiles name="orders">
        <Tile
          name="received"
          label="Orders taken"
          value={String(all.received)}
          note={`worth ${show(all.value)} · ${all.cod} COD, ${all.received - all.cod} paid before`}
          tone="brand"
        />
        <Tile
          name="sales"
          label="Sales that stand"
          value={show(revenue)}
          note={`${few(all.sales, "order", "orders")}: cancelled and returned ones left out`}
          tone="green"
        />
        <Tile
          name="average"
          label="Average order"
          value={all.sales > 0 ? show(revenue / all.sales) : "—"}
          note={all.sales > 0 ? `${(pieces.pieces / all.sales).toFixed(1)} pieces an order` : "no orders"}
        />
        <Tile
          name="reached"
          label="Reached the customer"
          value={`${reached}`}
          note={`${pct(reached, all.received)} of the orders taken so far`}
        />
        <Tile
          name="lost"
          label="Refused or cancelled"
          value={String(all.refused + all.cancelledEarly)}
          note={`${pct(all.refused + all.cancelledEarly, all.received)} of the orders taken`}
          tone={all.refused + all.cancelledEarly > 0 ? "rose" : "plain"}
        />
        <Tile
          name="exchanges"
          label="Exchanges made"
          value={String(all.exchanges)}
          note="replacement orders, counted apart"
        />
      </Tiles>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Block title="What became of the orders taken" subtitle={range.label} icon={<Route />}>
          {all.received === 0 ? (
            <p className="text-sm text-stone-500" data-orders-none>
              No orders were taken in this time.
            </p>
          ) : (
            <ul className="space-y-2" data-funnel>
              <ShareRow name="new" label="New" note="not in the delivery system yet" count={all.fresh} of={all.received} tone="bg-amber-400" />
              <ShareRow name="portal" label="Created in delivery system" note="waiting to be picked up" count={all.portal} of={all.received} tone="bg-brand" />
              <ShareRow name="shipped" label="Dispatched" note="on the way" count={all.shipped} of={all.received} tone="bg-sky-500" />
              <ShareRow name="delivered" label="Delivered" note={all.exchanged ? `${all.exchanged} of them exchanged afterwards` : "and kept"} count={all.delivered} of={all.received} tone="bg-emerald-500" />
              <ShareRow name="returned-part" label="Returned in part" note="some pieces came back" count={all.returnedPart} of={all.received} tone="bg-orange-400" />
              <ShareRow name="returned" label="Returned" note="everything came back" count={all.returnedAll} of={all.received} tone="bg-rose-500" />
              <ShareRow name="refused" label="Refused at the door" note={all.opened ? `${all.opened} after opening the parcel` : "sent out, not accepted"} count={all.refused} of={all.received} tone="bg-rose-500" />
              <ShareRow name="cancelled" label="Cancelled before it left" count={all.cancelledEarly} of={all.received} tone="bg-stone-400" />
            </ul>
          )}
          <How>
            Orders taken in this time, by where they stand today. An order taken at the end of the
            period may simply not have arrived yet.
            {all.swappedBack > 0 &&
              ` ${few(all.swappedBack, "exchanged order was", "exchanged orders were")} sent back in the end: here under Delivered, and counted with the returned ones on the Overview and in the percent beside.`}{" "}
            In &quot;Sales that stand&quot; an order returned in part counts for what the customer
            kept, and one whose exchange came back whole does not count.
          </How>
        </Block>

        <div className="space-y-3">
          <Block title="How well deliveries go" subtitle="Of the orders that left and are finished" icon={<Gauge />}>
            <dl className="grid grid-cols-2 gap-2 text-sm" data-rates>
              {[
                ["success", "Reached the customer", pct(reached, finishedOut), `${reached} of ${finishedOut} that left`],
                ["refusal", "Refused at the door", pct(all.refused, finishedOut), `${all.refused} of ${finishedOut}`],
                ["return", "Returned after delivery", pct(sentBack, reached), `${sentBack} of ${reached} delivered`],
                ["exchange", "Exchanged", pct(all.exchanged, reached), `${all.exchanged} of ${reached} delivered`],
              ].map(([key, label, value, note]) => (
                <div key={key} data-rate={key} className="rounded-lg bg-brand-50 px-3 py-2">
                  <dt className="text-xs font-semibold text-stone-600">{label}</dt>
                  <dd className="text-lg leading-tight font-extrabold tabular-nums">{value}</dd>
                  <dd className="text-[11px] text-stone-500">{note}</dd>
                </div>
              ))}
            </dl>
          </Block>
          <Block title="How fast" subtitle="On average" icon={<Timer />}>
            <dl className="grid grid-cols-2 gap-2 text-sm" data-speed>
              <div className="rounded-lg bg-brand-50 px-3 py-2">
                <dt className="text-xs font-semibold text-stone-600">From order to dispatch</dt>
                <dd className="text-lg leading-tight font-extrabold tabular-nums">{span(all.toDispatch === null ? null : Number(all.toDispatch))}</dd>
              </div>
              <div className="rounded-lg bg-brand-50 px-3 py-2">
                <dt className="text-xs font-semibold text-stone-600">From dispatch to delivery</dt>
                <dd className="text-lg leading-tight font-extrabold tabular-nums">{span(all.toDeliver === null ? null : Number(all.toDeliver))}</dd>
              </div>
            </dl>
            <How>
              A delivery marked from a statement carries the statement&apos;s day, not the hour, so
              the second figure is to the nearest day. Orders marked as sent and as delivered at the
              same moment are left out of it: only one of their two days is known.
            </How>
          </Block>
        </div>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Block title="By city" subtitle={`Orders taken · ${range.label}`} icon={<MapPin />} flush>
          <div className="px-4 pb-4">
            <SortTable
              name="cities"
              empty="No orders were taken in this time."
              columns={[
                { label: "City" },
                { label: "Orders", align: "center" },
                { label: "Reached", align: "center", hint: "Delivered, including those returned afterwards" },
                { label: "Refused", align: "center", hint: "Sent out and not accepted" },
                { label: "Returned", align: "center", hint: "Sent back after delivery, the order or its exchange" },
                { label: "Still open", align: "center" },
                { label: "Success", align: "center", hint: "Reached, of those that left and are finished" },
                { label: "Sales", align: "right", hint: "What the orders that stand bring in" },
              ]}
              rows={cities.map((row) => {
                const done = row.reached + row.refused;
                return {
                  key: row.city,
                  cells: [
                    { text: row.city, sort: row.city },
                    { text: String(row.orders), sort: row.orders },
                    { text: String(row.reached), sort: row.reached },
                    { text: String(row.refused), sort: row.refused, tone: row.refused > 0 ? ("bad" as const) : ("soft" as const) },
                    { text: String(row.returned), sort: row.returned, tone: row.returned > 0 ? ("bad" as const) : ("soft" as const) },
                    { text: String(row.open), sort: row.open },
                    { text: pct(row.reached, done), sort: done > 0 ? row.reached / done : -1 },
                    { text: show(row.revenue), sort: Number(row.revenue) },
                  ],
                };
              })}
            />
          </div>
        </Block>

        <Block title="Busiest days" subtitle={`Orders taken · ${range.label}`} icon={<CalendarDays />}>
          <ul className="space-y-2" data-weekdays>
            {dayNames.map((name, index) => (
              <ShareRow
                key={name}
                name={name}
                label={name}
                count={weekdays.find((row) => row.day === index + 1)?.n ?? 0}
                of={Math.max(1, mostInADay)}
              />
            ))}
          </ul>
          <How>The percent beside each day is against the busiest day.</How>
        </Block>
      </div>
    </div>
  );
}
