// The kinds of spending Accounts adds up, each in its own column.
//
// Salaries come from the Staff pages; Stock from paying stock purchases;
// the others from what is paid on Accounts (a bill or anything else) and
// from payouts made "For" them.
export const SPEND_KINDS = [
  { key: "salaries", label: "Salaries", hint: "Staff salaries and advances" },
  { key: "marketing", label: "Marketing", hint: "Ads and campaigns" },
  { key: "stock", label: "Stock", hint: "Stock purchases and supplies" },
  { key: "subscriptions", label: "Subscriptions", hint: "Software and subscriptions" },
  { key: "personal", label: "Personal", hint: "The owners' own use" },
  { key: "misc", label: "Miscellaneous", hint: "Everything else" },
] as const;

export type SpendKind = (typeof SPEND_KINDS)[number]["key"];

export const spendKind = (key: string | null | undefined) =>
  SPEND_KINDS.find((kind) => kind.key === key) ?? SPEND_KINDS[SPEND_KINDS.length - 1];

// What a payout can be for. "hold": the money is in the hand of who took
// it, to pay bills with on Accounts. Salaries are not here: they are paid
// on the Staff pages, from money held.
export const PAYOUT_PURPOSES = [
  { key: "hold", label: "To hold (pay bills from it later)" },
  { key: "salaries", label: "For Salaries" },
  { key: "stock", label: "For Stock" },
  { key: "marketing", label: "For Marketing" },
  { key: "subscriptions", label: "For Subscriptions" },
  { key: "personal", label: "For Personal" },
  { key: "misc", label: "For Miscellaneous" },
] as const;

export type PayoutPurpose = (typeof PAYOUT_PURPOSES)[number]["key"];

export const isPayoutPurpose = (value: unknown): value is PayoutPurpose =>
  PAYOUT_PURPOSES.some((one) => one.key === value);

// What something paid on Accounts (not a stock purchase) can be.
export const PAY_KINDS = ["marketing", "subscriptions", "personal", "misc"] as const;
export const isPayKind = (value: unknown): value is (typeof PAY_KINDS)[number] =>
  PAY_KINDS.some((one) => one === value);
