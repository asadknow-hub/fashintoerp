import { formatMoney } from "@/lib/format";

// Cash that is missing on an order one of our riders delivered: they took
// less than its COD. The rider says why; an Owner says what it is:
//   discount – it was agreed: the COD becomes what was collected;
//   paid     – the customer paid the rest to the office another way (a bank
//              transfer): the COD stays, and nobody owes anything;
//   owes     – the rider owes it: it counts as cash with them, and comes in
//              with the next cash they give.
// Until then it is missing: Reports takes it off, and it is listed on Riders.
// (The same sum in the database: riderShort in src/lib/order-amount.ts.)

export type ShortDecision = "discount" | "paid" | "owes";

export const SHORT_REASONS = [
  { key: "agreed", label: "The office agreed to a lower price" },
  { key: "paid", label: "The customer paid the office another way" },
  { key: "less", label: "The customer did not have it all" },
  { key: "other", label: "Something else" },
] as const;
export const isShortReason = (key: string) => SHORT_REASONS.some((one) => one.key === key);

// The reason in words, as the rider gave it.
export function shortWhy(reason: string | null, note: string | null) {
  const said = SHORT_REASONS.find((one) => one.key === reason);
  if (!said) return note || null;
  if (said.key === "other") return note || said.label;
  return note ? `${said.label}: ${note}` : said.label;
}

const cents = (value: number) => Math.round(value * 100) / 100;

// How much is missing on an order (0: nothing, or it is decided).
export function missingCash(order: {
  payment: string;
  exchangeOfId: string | null;
  codAmount: string | number;
  riderCash: string | number | null;
  riderShortDecision: string | null;
  riderShortAmount: string | number | null;
}) {
  if (order.riderCash === null || (order.payment !== "cod" && order.exchangeOfId === null)) return 0;
  const settled = order.riderShortDecision === "paid" ? Number(order.riderShortAmount ?? 0) : 0;
  return Math.max(0, cents(Number(order.codAmount) - Number(order.riderCash) - settled));
}

// Nothing was decided yet (or the cash was changed since).
export const shortUndecided = {
  riderShortDecision: null,
  riderShortAmount: null,
  riderShortByName: null,
  riderShortAt: null,
};
// The delivery it was about is not this one any more.
export const noShort = { ...shortUndecided, riderShortReason: null, riderShortNote: null };

// What was decided, for the order's page and the rider.
export function shortDecided(decision: string | null, amount: string | number | null, currency: string) {
  if (decision === null || amount === null) return null;
  const sum = formatMoney(amount, currency);
  if (decision === "discount") return `${sum} less was agreed: the COD is what was collected`;
  if (decision === "paid") return `${sum} of it was paid to the office another way`;
  return `${sum} of it was not collected: the rider owes it to the office`;
}
