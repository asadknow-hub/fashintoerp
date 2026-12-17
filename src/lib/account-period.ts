// The time an Accounts page shows: a month ("2026-12", the default: this
// month), a year ("2026") or everything ("all"). Days run from `from` up to,
// not including, `to`.

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const pad = (n: number) => String(n).padStart(2, "0");

// "Dec 17, 2026".
export const dayText = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

// Today in the business's time zone, as 2026-12-17.
export const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

export type Period =
  | { kind: "all"; key: string; label: string; from: null; to: null }
  | { kind: "year"; key: string; label: string; from: string; to: string; y: number }
  | { kind: "month"; key: string; label: string; from: string; to: string; y: number; m: number };

export function periodOf(param: string, today: string): Period {
  const [thisYear, thisMonth] = today.split("-").map(Number);
  const month = /^(\d{4})-(\d{2})$/.exec(param);
  const year = /^(\d{4})$/.exec(param);
  if (param === "all") return { kind: "all", key: "all", label: "All time", from: null, to: null };
  if (year && Number(year[1]) >= 2000 && Number(year[1]) <= 2100) {
    const y = Number(year[1]);
    return { kind: "year", key: String(y), label: String(y), from: `${y}-01-01`, to: `${y + 1}-01-01`, y };
  }
  let y = thisYear;
  let m = thisMonth;
  if (
    month &&
    Number(month[1]) >= 2000 &&
    Number(month[1]) <= 2100 &&
    Number(month[2]) >= 1 &&
    Number(month[2]) <= 12
  ) {
    y = Number(month[1]);
    m = Number(month[2]);
  }
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return {
    kind: "month",
    key: `${y}-${pad(m)}`,
    label: `${MONTHS[m - 1]} ${y}`,
    from: `${y}-${pad(m)}-01`,
    to: `${next.y}-${pad(next.m)}-01`,
    y,
    m,
  };
}

// The month (or year) before and after; null for all time.
export function stepOf(period: Period, by: -1 | 1) {
  if (period.kind === "month") {
    const index = period.y * 12 + (period.m - 1) + by;
    return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
  }
  if (period.kind === "year") return String(period.y + by);
  return null;
}

// Whether a step lands after today.
export const isFuture = (key: string, today: string) =>
  (key.length === 4 ? `${key}-01-01` : `${key}-01`) > today;
