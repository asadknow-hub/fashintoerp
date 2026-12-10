import { sql } from "drizzle-orm";
import { ChartColumn, Check, CircleX, Coins, Layers, RefreshCw, ShoppingCart, Truck, Undo2 } from "lucide-react";
import { db } from "@/db";
import { formatMoney } from "@/lib/format";
import { within } from "@/lib/order-amount";
import type { ReportRange } from "@/lib/report-range";
import { seriesPlan } from "@/lib/report-series";
import { few, How } from "./report-ui";
import { ScrollEnd } from "./scroll-end";

// The board at the top of the reports: every order the customers placed in
// the period, counted once, and what became of it.
//
// An exchange makes a new order in the system, but it is not a new order
// from a customer: it is never counted here. It makes the order it replaced
// "exchanged" instead. A return stays on its own order. So each order is in
// exactly one of these, on the day it was taken:
//   cancelled – it was cancelled (before or after it left)
//   returned  – it, or an exchange that followed it, was sent back (all of
//               it or some pieces)
//   exchanged – it was swapped for another parcel (and not sent back)
//   delivered – delivered, and nothing came back: a clean sale
//   out       – on its way to the customer right now
//   waiting   – not sent out yet
const fates = ["delivered", "exchanged", "returned", "cancelled", "out", "waiting"] as const;
type Fate = (typeof fates)[number];

// The rows of the chart: the two that are not finished yet are one row.
const rows = [
  { key: "delivered", label: "Successful / Delivered", bar: "bg-emerald-500", text: "text-emerald-700" },
  { key: "exchanged", label: "Exchanged", bar: "bg-amber-400", text: "text-amber-700" },
  { key: "returned", label: "Returned", bar: "bg-violet-500", text: "text-violet-700" },
  { key: "cancelled", label: "Cancelled", bar: "bg-rose-500", text: "text-rose-700" },
  { key: "open", label: "Not delivered yet", bar: "bg-stone-300", text: "text-stone-600" },
] as const;
type Row = (typeof rows)[number]["key"];

export async function OrdersBoard({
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
  const [found, [start]] = await Promise.all([
    db.execute<{
      day: string;
      fate: Fate;
      n: number;
      worth: string;
      cost: string;
      charge: string;
      unknown: number;
    }>(sql`
      with recursive first as (
        select o.id, o.status, o.created_at, coalesce(o.delivery_charge, 0) as charge,
          (case when o.payment = 'cod' then o.cod_amount else o.total end) as worth
        from orders o
        where o.exchange_of_id is null and ${within(sql`o.created_at`, since, until)}
      ),
      -- the exchanges that followed each of them, all the way down
      after as (
        select f.id as root, x.id, x.status
        from first f join orders x on x.exchange_of_id = f.id
        where x.status <> 'cancelled'
        union all
        select a.root, y.id, y.status
        from after a join orders y on y.exchange_of_id = a.id
        where y.status <> 'cancelled'
      ),
      swapped as (
        select root, bool_or(status = 'returned') as back from after group by root
      ),
      fated as (
        select f.*,
          case
            when f.status = 'cancelled' then 'cancelled'
            when f.status = 'returned' or coalesce(s.back, false) then 'returned'
            when s.root is not null then 'exchanged'
            when f.status = 'delivered' then 'delivered'
            when f.status = 'shipped' then 'out'
            else 'waiting'
          end as fate
        from first f left join swapped s on s.root = f.id
      )
      select
        to_char((f.created_at at time zone ${timezone})::date, 'YYYY-MM-DD') as day,
        f.fate,
        count(*)::int as n,
        coalesce(sum(f.worth), 0) as worth,
        coalesce(sum(c.cost), 0) as cost,
        coalesce(sum(f.charge), 0) as charge,
        coalesce(sum(c.unknown), 0)::int as unknown
      from fated f
      left join lateral (
        select
          coalesce(sum(i.quantity * i.unit_cost), 0) as cost,
          coalesce(sum(i.quantity) filter (where i.unit_cost is null), 0) as unknown
        from order_items i where i.order_id = f.id
      ) c on true
      group by 1, 2`),
    db.execute<{ first: string | null }>(sql`
      select to_char((min(created_at) at time zone ${timezone})::date, 'YYYY-MM-DD') as first
      from orders where exchange_of_id is null`),
  ]);

  // Each fate over the whole period.
  const sum = Object.fromEntries(
    fates.map((fate) => [fate, { n: 0, worth: 0, cost: 0, charge: 0, unknown: 0 }]),
  ) as Record<Fate, { n: number; worth: number; cost: number; charge: number; unknown: number }>;
  for (const row of found) {
    const into = sum[row.fate];
    if (!into) continue;
    into.n += row.n;
    into.worth += Number(row.worth);
    into.cost += Number(row.cost);
    into.charge += Number(row.charge);
    into.unknown += row.unknown;
  }
  const total = fates.reduce((all, fate) => ({ n: all.n + sum[fate].n, worth: all.worth + sum[fate].worth }), {
    n: 0,
    worth: 0,
  });
  const show = (value: number) => formatMoney(value, currency);
  const done = sum.delivered;

  // Day by day (or by week or month, over a long stretch).
  const plan = seriesPlan(range, today, start?.first ?? null);
  const pieceOf = (day: string) => {
    let at = plan.keys[0];
    for (const key of plan.keys) {
      if (key <= day) at = key;
      else break;
    }
    return at;
  };
  const blank = (): Record<Row, number> => ({ delivered: 0, exchanged: 0, returned: 0, cancelled: 0, open: 0 });
  const slots = new Map(plan.keys.map((key) => [key, blank()]));
  for (const row of found) {
    const slot = slots.get(pieceOf(row.day));
    if (slot) slot[row.fate === "out" || row.fate === "waiting" ? "open" : row.fate] += row.n;
  }
  const columns = plan.keys.map((key) => {
    const counts = slots.get(key)!;
    return { key, label: plan.label(key), counts, all: rows.reduce((n, row) => n + counts[row.key], 0) };
  });
  const most = Math.max(1, ...columns.map((column) => column.all));
  const inPeriod: Record<Row, number> = {
    delivered: sum.delivered.n,
    exchanged: sum.exchanged.n,
    returned: sum.returned.n,
    cancelled: sum.cancelled.n,
    open: sum.out.n + sum.waiting.n,
  };

  const cards = [
    { key: "total", label: "Total Orders", n: total.n, worth: total.worth, icon: ShoppingCart, tone: "bg-brand-50 text-brand" },
    { key: "cancelled", label: "Cancelled Orders", n: sum.cancelled.n, worth: sum.cancelled.worth, icon: CircleX, tone: "bg-rose-50 text-rose-600" },
    { key: "exchanged", label: "Exchanged Orders", n: sum.exchanged.n, worth: sum.exchanged.worth, icon: RefreshCw, tone: "bg-amber-50 text-amber-600" },
    { key: "returned", label: "Returns", n: sum.returned.n, worth: sum.returned.worth, icon: Undo2, tone: "bg-violet-50 text-violet-600" },
  ];
  const grid = { gridTemplateColumns: `var(--names) repeat(${columns.length}, minmax(1.7rem, 1fr))` };

  return (
    <section className="mb-4 space-y-3" data-genius>
      <header className="flex flex-wrap items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand">
          <ShoppingCart className="size-6" strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-xl leading-tight font-extrabold tracking-tight">Orders Genius Board</h2>
          <p className="text-xs text-stone-600">A complete view of your orders, deliveries, exchanges, and returns.</p>
        </div>
        <span className="rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700" data-genius-period>
          {range.label}
        </span>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-genius-cards>
        {cards.map((card) => (
          <div key={card.key} className="card flex items-center gap-3 px-4 py-3" data-genius-card={card.key}>
            <span className={"flex size-11 shrink-0 items-center justify-center rounded-xl " + card.tone}>
              <card.icon className="size-5" strokeWidth={1.9} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold text-stone-700">{card.label}</span>
              <span className="block text-2xl leading-tight font-extrabold tabular-nums" data-genius-n>
                {card.n.toLocaleString("en")}
              </span>
              <span className="block truncate text-xs text-stone-500 tabular-nums" data-genius-worth>
                {show(card.worth)}
              </span>
            </span>
          </div>
        ))}
      </div>

      <div className="card px-4 py-4" data-genius-live>
        <div className="mb-3 flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand-50 text-brand">
            <Truck className="size-5" strokeWidth={1.9} />
          </span>
          <div>
            <h3 className="text-base leading-tight font-extrabold tracking-tight">Live Delivery View</h3>
            <p className="text-[11px] text-stone-500">Where these orders are right now, and what the delivered ones brought in and cost.</p>
          </div>
        </div>
        <div className="grid items-center gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              {
                key: "out",
                label: "Being Delivered Right Now",
                value: sum.out.n.toLocaleString("en"),
                note: sum.waiting.n > 0 ? `+ ${few(sum.waiting.n, "order", "orders")} not sent out yet` : "On the way to customers",
                icon: Truck,
                tone: "bg-emerald-50 text-emerald-600",
              },
              {
                key: "delivered",
                label: "Fully Delivered",
                value: done.n.toLocaleString("en"),
                note: "Delivered, nothing came back",
                icon: Check,
                tone: "bg-emerald-50 text-emerald-600",
              },
              {
                key: "revenue",
                label: "Delivered Revenue",
                value: show(done.worth),
                note: "What those orders brought in",
                icon: Coins,
                tone: "bg-brand-50 text-brand",
              },
            ].map((one) => (
              <div key={one.key} className="flex items-center gap-3" data-genius-stat={one.key}>
                <span className={"flex size-10 shrink-0 items-center justify-center rounded-lg " + one.tone}>
                  <one.icon className="size-5" strokeWidth={1.9} />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-stone-700">{one.label}</span>
                  <span className="block text-xl leading-tight font-extrabold tabular-nums" data-genius-value>
                    {one.value}
                  </span>
                  <span className="block text-[11px] text-stone-500">{one.note}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="lg:border-l lg:border-stone-200 lg:pl-4" data-genius-cost>
            <p className="mb-1.5 flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-1.5 text-sm font-bold text-brand">
              <Layers className="size-4" />
              Delivered Cost Breakdown
            </p>
            <dl className="text-sm tabular-nums">
              <div className="flex justify-between px-3 py-1" data-genius-line="stock">
                <dt>
                  Stock Cost
                  {done.unknown > 0 && (
                    <span className="block text-[11px] text-stone-500">{few(done.unknown, "piece has", "pieces have")} no cost recorded</span>
                  )}
                </dt>
                <dd className="font-semibold">{show(done.cost)}</dd>
              </div>
              <div className="flex justify-between px-3 py-1" data-genius-line="delivery">
                <dt>Delivery Cost</dt>
                <dd className="font-semibold">{show(done.charge)}</dd>
              </div>
              <div className="mt-1 flex justify-between rounded-lg bg-brand-100 px-3 py-1.5 font-extrabold text-brand" data-genius-line="total">
                <dt>Total Delivered Cost</dt>
                <dd>{show(done.cost + done.charge)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      <div className="card px-4 py-4" data-genius-days>
        <div className="mb-3 flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand-50 text-brand">
            <ChartColumn className="size-5" strokeWidth={1.9} />
          </span>
          <div>
            <h3 className="text-base leading-tight font-extrabold tracking-tight">
              Orders by {plan.each === "day" ? "Day" : plan.each === "week" ? "Week" : "Month"}
            </h3>
            <p className="text-[11px] text-stone-500">What became of the orders taken each {plan.each}.</p>
          </div>
        </div>
        <ScrollEnd className="overflow-x-auto pb-1">
          <div
            className="grid w-max min-w-full items-end gap-x-0.5 text-center text-[11px] tabular-nums [--names:8.5rem] sm:[--names:12rem]"
            style={grid}
            data-genius-chart
          >
            {/* The bars. */}
            <span className="sticky left-0 self-stretch bg-white" />
            {columns.map((column) => (
              <div
                key={column.key}
                className="flex h-28 flex-col-reverse items-center"
                title={`${column.label}: ${few(column.all, "order", "orders")}`}
                data-genius-bar={column.key}
              >
                {rows.map(
                  (row) =>
                    column.counts[row.key] > 0 && (
                      <span
                        key={row.key}
                        className={"w-[62%] max-w-9 first:rounded-b-sm last:rounded-t-md " + row.bar}
                        style={{ height: `${(column.counts[row.key] * 100) / most}%` }}
                      />
                    ),
                )}
              </div>
            ))}
            {/* The days. */}
            <span className="sticky left-0 self-stretch border-t border-stone-200 bg-white" />
            {columns.map((column) => {
              // ("13 Jan" on two lines, so a month of days fits side by side.)
              const [top, ...rest] = column.label.split(" ");
              return (
                <span key={column.key} className="border-t border-stone-200 pt-1 pb-1.5 leading-tight font-semibold text-stone-700">
                  {top}
                  <span className="block text-[10px] font-medium text-stone-500">{rest.join(" ")}</span>
                </span>
              );
            })}
            {/* The numbers, a line for each outcome. */}
            {rows.map((row) => (
              <div key={row.key} className="contents" data-genius-row={row.key}>
                <span className="sticky left-0 flex items-center gap-2 border-t border-stone-100 bg-white py-1 text-left text-[11px] font-semibold whitespace-nowrap text-stone-700">
                  <span className={"size-2 shrink-0 rounded-full " + row.bar} />
                  <span className="min-w-0 flex-1 truncate">{row.label}</span>
                  <b className={"pr-2 tabular-nums " + row.text} data-genius-sum>
                    {inPeriod[row.key].toLocaleString("en")}
                  </b>
                </span>
                {columns.map((column) => (
                  <span
                    key={column.key}
                    className={
                      "border-t border-stone-100 py-1 font-semibold " +
                      (column.counts[row.key] > 0 ? row.text : "text-stone-300")
                    }
                  >
                    {column.counts[row.key]}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </ScrollEnd>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 rounded-lg bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-700">
          {rows.map((row) => (
            <span key={row.key} className="flex items-center gap-1.5">
              <span className={"size-3 rounded-sm " + row.bar} />
              {row.label}
            </span>
          ))}
        </div>
        <How>
          Every order a customer placed is counted once, on the day it was taken. The new order an exchange makes is
          never counted as an order: it turns the order it replaced into Exchanged. Returned is an order sent back,
          all of it or some pieces. The amount under each number is what those orders were worth.
        </How>
      </div>
    </section>
  );
}
