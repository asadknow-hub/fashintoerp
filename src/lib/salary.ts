// Small rules shared by the Staff pages and the salary actions.

export const employmentLabel = {
  active: "Active",
  on_leave: "On leave",
  left: "Left",
} as const;
export type Employment = keyof typeof employmentLabel;

export const methodLabel = { bank: "Bank Transfer", cash: "Cash" } as const;
export type PayMethod = keyof typeof methodLabel;

// "PAY-1038" for a salary payment, "ADV-1041" for an advance.
export const payReference = (kind: "salary" | "advance", number: number) =>
  `${kind === "salary" ? "PAY" : "ADV"}-${number}`;

// "30th of every month".
export function payDayLabel(day: number) {
  const tens = day % 100;
  const end =
    tens >= 11 && tens <= 13 ? "th" : day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
  return `${day}${end} of every month`;
}

const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const iso = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

// The next day a salary is due: this month's pay day if it has not passed
// and this month has not been paid yet, otherwise next month's. A month
// shorter than the pay day pays on its last day (the 31st in February is
// the 28th or 29th).
//
// `today` and `lastPaid` are calendar days ("2026-11-29").
export function nextPayDay(payDay: number | null, today: string, lastPaid: string | null) {
  if (!payDay) return null;
  let [year, month] = today.split("-").map(Number);
  const due = () => iso(year, month, Math.min(payDay, lastDayOf(year, month)));
  const paidThisMonth = lastPaid !== null && lastPaid.slice(0, 7) === today.slice(0, 7);
  if (due() < today || paidThisMonth) {
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
  return due();
}

// A calendar day as "30 Nov 2026".
export function dayLabel(day: string) {
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// "2026-11-29" is a real calendar day.
// (Of our own time: the database knows no year 0.)
export const realDay = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  day >= "2000-01-01" &&
  day <= "2100-12-31" &&
  new Date(day + "T00:00:00Z").toISOString().slice(0, 10) === day;
