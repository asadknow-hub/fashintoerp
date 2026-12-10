import type { ReportRange } from "@/lib/report-range";

// How a stretch of time is cut up for a chart: by day while it is short,
// by week (starting Monday) for a few months, by month beyond that. Gives
// every piece in order, so a day on which nothing happened still has its
// place.

export type SeriesUnit = "day" | "week" | "month";

const utc = (day: string) => new Date(day + "T00:00:00Z");
const text = (date: Date) => date.toISOString().slice(0, 10);
const plus = (day: string, days: number) => {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + days);
  return text(date);
};

// `wanted` asks for one cut ("by week"): it is given where the stretch is
// not too long for it (at most some 400 pieces), else the usual one.
export function seriesPlan(range: ReportRange, today: string, firstDay: string | null, wanted: SeriesUnit | "" = "") {
  const start = range.from || (range.days ? plus(today, -(range.days - 1)) : (firstDay ?? today));
  const end = range.to || today;
  const span = Math.max(1, Math.round((utc(end).getTime() - utc(start).getTime()) / 86_400_000) + 1);
  const usual: SeriesUnit = span <= 62 ? "day" : span <= 400 ? "week" : "month";
  // The cuts this stretch can be shown in.
  const allowed: SeriesUnit[] = [...(span <= 400 ? (["day"] as const) : []), ...(span <= 2800 ? (["week"] as const) : []), "month"];
  const unit: SeriesUnit = wanted && allowed.includes(wanted) ? wanted : usual;
  // Where the piece that holds a day starts.
  const startOf = (day: string) => {
    if (unit === "day") return day;
    if (unit === "month") return day.slice(0, 8) + "01";
    const date = utc(day);
    return plus(day, -((date.getUTCDay() + 6) % 7));
  };
  const keys: string[] = [];
  for (let at = startOf(start); at <= end && keys.length < 800; ) {
    keys.push(at);
    if (unit === "day") at = plus(at, 1);
    else if (unit === "week") at = plus(at, 7);
    else {
      const date = utc(at);
      date.setUTCMonth(date.getUTCMonth() + 1);
      at = text(date);
    }
  }
  const label = (key: string) =>
    utc(key).toLocaleDateString("en-GB", {
      timeZone: "UTC",
      ...(unit === "month" ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }),
    });
  return { unit, allowed, keys, label, each: unit === "day" ? "day" : unit === "week" ? "week" : "month" };
}
