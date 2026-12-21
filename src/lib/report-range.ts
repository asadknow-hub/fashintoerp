import { type SQL, sql } from "drizzle-orm";
import { periodStart } from "@/lib/order-amount";
import { realDay } from "@/lib/salary";

// The stretch of time a report looks at: one of the usual ones ("last 30
// days"), or a day or range of days picked on the calendar. Whole days, by
// the business's own calendar.

export const reportPeriods = [
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "all", label: "All time", days: null },
] as const;

// The details under the report, closed until one is asked for.
export const reportMore = [
  { key: "orders", label: "Orders in detail", hint: "Day by day, by city, how fast they go out" },
  { key: "products", label: "Products and stock", hint: "Best sellers, profit, sizes, what is running out" },
  { key: "people", label: "Customers and staff", hint: "New and repeat customers, orders by staff" },
  { key: "returns", label: "Returns", hint: "What comes back, why, and what it costs" },
] as const;
export type ReportMore = (typeof reportMore)[number]["key"];

// Which detail an address opens. (The report used to be seven tabs: their
// old addresses open the detail that has them now.)
export function moreOf(params: Record<string, string | string[] | undefined>): ReportMore | null {
  const asked = params.more ?? (params.tab === "stock" ? "products" : params.tab);
  return reportMore.find((option) => option.key === asked)?.key ?? null;
}

export type ReportRange = {
  // The usual stretch chosen ("30"), or "custom" for picked days.
  key: string;
  label: string;
  // Where it starts and where it stops (the first moment after it); nothing
  // means no limit on that side.
  since: SQL | null;
  until: SQL | null;
  // The days picked on the calendar, when they were.
  from: string;
  to: string;
  // How many days it covers, to work out "a day"; nothing for all time.
  days: number | null;
  // How the board's chart is cut up, when that was chosen ("day", "week" or
  // "month"); nothing leaves it to the length of the stretch.
  by?: "" | "day" | "week" | "month";
};

const dayText = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export function reportRange(
  params: Record<string, string | string[] | undefined>,
  timezone: string,
): ReportRange {
  const day = (key: string) =>
    typeof params[key] === "string" && realDay(params[key] as string) ? (params[key] as string) : "";
  const by = params.by === "day" || params.by === "week" || params.by === "month" ? params.by : "";
  let from = day("from");
  let to = day("to");
  if (from && to && from > to) [from, to] = [to, from];
  if (from || to) {
    const span =
      from && to
        ? Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000) + 1
        : null;
    return {
      key: "custom",
      label: from && to ? (from === to ? dayText(from) : `${dayText(from)} – ${dayText(to)}`) : from ? `From ${dayText(from)}` : `Until ${dayText(to)}`,
      since: from ? sql`(${from}::date::timestamp at time zone ${timezone})` : null,
      until: to ? sql`((${to}::date + 1)::timestamp at time zone ${timezone})` : null,
      from,
      to,
      days: span,
      by,
    };
  }
  const period = reportPeriods.find((option) => option.key === params.period) ?? reportPeriods[1];
  return {
    key: period.key,
    label: period.label,
    since: periodStart(period.days, timezone),
    until: null,
    from: "",
    to: "",
    days: period.days,
    by,
  };
}

// The first and last day of the stretch as days ("2026-12-01"), for the
// lists that go by the calendar; nothing means no limit on that side.
export function rangeDays(range: ReportRange, today: string) {
  if (range.key === "custom") return { since: range.from, until: range.to };
  return {
    since: range.days
      ? new Date(Date.parse(today + "T00:00:00Z") - (range.days - 1) * 86_400_000).toISOString().slice(0, 10)
      : "",
    until: "",
  };
}

// The address of the report for a stretch of time, with a detail open or not.
export function reportHref(more: ReportMore | null, range: Pick<ReportRange, "key" | "from" | "to" | "by">) {
  const query = new URLSearchParams();
  if (range.key === "custom") {
    if (range.from) query.set("from", range.from);
    if (range.to) query.set("to", range.to);
  } else if (range.key !== "30") {
    query.set("period", range.key);
  }
  if (more) query.set("more", more);
  if (range.by) query.set("by", range.by);
  const text = query.toString();
  return "/reports" + (text ? `?${text}` : "");
}
