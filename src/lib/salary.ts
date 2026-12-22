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

/* ---------- The month a salary is for ---------- */

// Months are written "2026-12".
export const isMonth = (month: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(month);
export const stepMonth = (month: string, by: number) => {
  const [year, at] = month.split("-").map(Number);
  const count = year * 12 + (at - 1) + by;
  return `${Math.floor(count / 12)}-${String((count % 12) + 1).padStart(2, "0")}`;
};
export const monthLabel = (month: string) =>
  new Date(month + "-01T00:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

// The day a month's salary is due. A pay day in the first days of a month
// (the 1st to the 10th) pays the month before: November's salary, on
// 5 December. A month shorter than the pay day pays on its last day (the
// 31st in February is the 28th or 29th).
export function dueDay(payDay: number, month: string) {
  const [year, at] = (payDay <= 10 ? stepMonth(month, 1) : month).split("-").map(Number);
  return iso(year, at, Math.min(payDay, lastDayOf(year, at)));
}

// Someone who can be paid a salary, with what was paid for each month (a
// salary counts in full there, the advances it deducted too) and the
// advances not taken off a salary yet.
export type PayPerson = {
  id: string;
  name: string;
  salary: number | null;
  payDay: number | null;
  paid: Record<string, number>;
  // The months that are finished, whatever the salary on their profile is
  // now: paid in full on the day, or an Owner said that was all for it.
  done: string[];
  advances: number;
  // They left, or can't sign in any more.
  gone: boolean;
  // The month to pay next: the oldest one that is not paid.
  month: string;
};

const cents = (value: number) => Math.round(value * 100) / 100;

// What is left of a month's salary before any advance is taken off, or null
// when no salary is on their profile.
export const restOf = (one: Pick<PayPerson, "salary" | "paid" | "done">, month: string) =>
  one.salary === null ? null : one.done.includes(month) ? 0 : Math.max(0, cents(one.salary - (one.paid[month] ?? 0)));

// The oldest month not paid yet: the one after the last month that was paid
// (or that month itself, when a part of it is still open). Nobody paid
// anything yet: this month, or, in the first days of a month whose pay day
// is still to come, the month before; never one from before they started, or
// whose pay day was over by then. With no salary on their profile there is
// nothing to finish: this month.
export function monthToPay(
  one: Pick<PayPerson, "salary" | "payDay" | "paid" | "done">,
  startDate: string | null,
  today: string,
) {
  const now = today.slice(0, 7);
  if (one.salary === null) return now;
  const last = Object.keys(one.paid).sort().at(-1);
  if (last) return (restOf(one, last) ?? 0) >= 0.01 ? last : stepMonth(last, 1);
  const first = startDate?.slice(0, 7) ?? null;
  if (first !== null && first > now) return first;
  const early = Number(today.slice(8, 10)) <= 10 && one.payDay !== null && dueDay(one.payDay, now) > today;
  const before = stepMonth(now, -1);
  if (early && (first === null || first <= before)) return before;
  return beforeTheyStarted(one.payDay, startDate, now) ? stepMonth(now, 1) : now;
}

// The pay day of that month was before their first day.
export const beforeTheyStarted = (payDay: number | null, startDate: string | null, month: string) =>
  payDay !== null && startDate !== null && dueDay(payDay, month) < startDate;

// How much of the advances comes off a month's salary: they come off the
// month that is paid next, and what is more than that off the one after.
export function advanceOff(one: PayPerson, month: string) {
  if (month < one.month) return 0;
  let advances = one.advances;
  for (let at = one.month; at < month && advances >= 0.01; at = stepMonth(at, 1)) {
    advances = Math.max(0, cents(advances - (restOf(one, at) ?? 0)));
  }
  return Math.min(advances, restOf(one, month) ?? 0);
}

// …and what is left to give them then.
export function leftToPay(one: PayPerson, month: string) {
  const rest = restOf(one, month);
  return rest === null ? null : cents(rest - advanceOff(one, month));
}

// The month a payout starts on: the one to pay next, or, when an advance
// covers all of that, the first one with something left to give.
export function monthToGive(one: PayPerson) {
  let month = one.month;
  for (let by = 0; by < 24 && one.advances >= 0.01 && leftToPay(one, month) === 0; by++) month = stepMonth(month, 1);
  return month;
}

// The months a salary can be for: from three before the month to pay (or
// this month, when that is earlier) to one after the later of the two.
export function monthChoices(month: string, today: string) {
  const now = today.slice(0, 7);
  const last = stepMonth(month > now ? month : now, 1);
  const months = [stepMonth(month < now ? month : now, -3)];
  while (months[months.length - 1] < last) months.push(stepMonth(months[months.length - 1], 1));
  return months;
}

// The day the next salary is due: the pay day of the month to pay next.
export const nextPayDay = (one: Pick<PayPerson, "payDay" | "month">) =>
  one.payDay === null ? null : dueDay(one.payDay, one.month);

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
