import { sql } from "drizzle-orm";
import { ChartColumn } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { within } from "@/lib/order-amount";
import type { Fate, FateDay } from "@/lib/order-fates";
import { type ReportRange, reportHref } from "@/lib/report-range";
import { seriesPlan } from "@/lib/report-series";
import { few, How } from "./report-ui";
import { ScrollEnd } from "./scroll-end";

// The rows of the chart: the two that are not finished yet are one row.
const rows = [
  { key: "delivered", label: "Kept", bar: "bg-emerald-500", text: "text-emerald-700" },
  { key: "exchanged", label: "Exchanged", bar: "bg-amber-400", text: "text-amber-700" },
  { key: "returned", label: "Returned", bar: "bg-violet-500", text: "text-violet-700" },
  { key: "cancelled", label: "Cancelled", bar: "bg-rose-500", text: "text-rose-700" },
  { key: "open", label: "Not delivered yet", bar: "bg-stone-300", text: "text-stone-600" },
] as const;
type Row = (typeof rows)[number]["key"];

// The orders day by day (or by week, or by month): what became of the ones
// taken on each, and how many parcels were delivered on it.
export async function OrdersDays({
  range,
  timezone,
  today,
  found,
}: {
  range: ReportRange;
  timezone: string;
  today: string;
  found: FateDay[];
}) {
  const [[start], delivered] = await Promise.all([
    db.execute<{ first: string | null }>(sql`
      select to_char((min(created_at) at time zone ${timezone})::date, 'YYYY-MM-DD') as first
      from orders where exchange_of_id is null`),
    db.execute<{ day: string; n: number }>(sql`
      select to_char((delivered_at at time zone ${timezone})::date, 'YYYY-MM-DD') as day, count(*)::int as n
      from orders
      where delivered_at is not null and status in ('delivered', 'returned')
        and ${within(sql`delivered_at`, range.since, range.until)}
      group by 1`),
  ]);

  // Day by day (or by week or month, over a long stretch).
  const plan = seriesPlan(range, today, start?.first ?? null, range.by ?? "");
  const pieceOf = (day: string) => {
    let at = plan.keys[0];
    for (const key of plan.keys) {
      if (key <= day) at = key;
      else break;
    }
    return at;
  };
  // (An order swapped and then sent back is with the returned ones.)
  const rowOf = (fate: Fate): Row =>
    fate === "out" || fate === "waiting" ? "open" : fate === "both" ? "returned" : fate;
  const blank = (): Record<Row, number> => ({ delivered: 0, exchanged: 0, returned: 0, cancelled: 0, open: 0 });
  const slots = new Map(plan.keys.map((key) => [key, blank()]));
  for (const row of found) {
    const slot = slots.get(pieceOf(row.day));
    if (slot) slot[rowOf(row.fate)] += row.n;
  }
  const columns = plan.keys.map((key) => {
    const counts = slots.get(key)!;
    return { key, label: plan.label(key), counts, all: rows.reduce((n, row) => n + counts[row.key], 0) };
  });
  const most = Math.max(1, ...columns.map((column) => column.all));
  const inPeriod = blank();
  for (const column of columns) for (const row of rows) inPeriod[row.key] += column.counts[row.key];
  // The parcels that reached a door on each of those days, whenever they were ordered.
  const doors = new Map(plan.keys.map((key) => [key, 0]));
  for (const row of delivered) doors.set(pieceOf(row.day), (doors.get(pieceOf(row.day)) ?? 0) + row.n);

  const cuts = [
    { key: "day", label: "Day" },
    { key: "week", label: "Week" },
    { key: "month", label: "Month" },
  ] as const;
  const pill = (on: boolean) =>
    "rounded-full px-2.5 py-1 text-[11px] font-semibold " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");

  const grid = { gridTemplateColumns: `var(--names) repeat(${columns.length}, minmax(1.7rem, 1fr))` };

  return (
    <div className="card px-4 py-4" data-genius-days>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand">
            <ChartColumn className="size-5" strokeWidth={1.9} />
          </span>
          <div>
            <h3 className="text-base leading-tight font-extrabold tracking-tight whitespace-nowrap" data-genius-days-title>
              Orders by {plan.each === "day" ? "Day" : plan.each === "week" ? "Week" : "Month"}
            </h3>
            <p className="text-[11px] text-stone-500">What became of the orders taken each {plan.each}.</p>
          </div>
        </div>
        {/* How the chart is cut up. */}
        <div className="flex flex-wrap items-center gap-1" data-genius-by aria-label="Show by">
          <span className="mr-0.5 text-[11px] font-semibold text-stone-500">By</span>
          {cuts.map((cut) =>
            plan.allowed.includes(cut.key) ? (
              <Link
                key={cut.key}
                href={reportHref("orders", { ...range, by: cut.key })}
                // (The screen stays where it is.)
                scroll={false}
                aria-current={plan.unit === cut.key ? "true" : undefined}
                className={pill(plan.unit === cut.key)}
              >
                {cut.label}
              </Link>
            ) : (
              <span key={cut.key} title="Too long a stretch to show this way" className="rounded-full bg-stone-100 px-2.5 py-1 text-[11px] font-semibold text-stone-400">
                {cut.label}
              </span>
            ),
          )}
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
          <div className="contents" data-genius-doors>
            <span className="sticky left-0 flex items-center gap-2 border-t border-stone-300 bg-white py-1 text-left text-[11px] font-semibold whitespace-nowrap text-stone-700">
              <span className="min-w-0 flex-1 truncate">Parcels delivered that {plan.each}</span>
              <b className="pr-2 tabular-nums" data-genius-sum>
                {[...doors.values()].reduce((all, n) => all + n, 0).toLocaleString("en")}
              </b>
            </span>
            {columns.map((column) => (
              <span key={column.key} className="border-t border-stone-300 py-1 font-semibold text-stone-700">
                {doors.get(column.key)}
              </span>
            ))}
          </div>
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
        all of it or some pieces (also one that was exchanged first). The last line is by the day of the delivery,
        and counts every parcel that reached the customer, also one sent back later.
      </How>
    </div>
  );
}
