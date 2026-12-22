import { sql } from "drizzle-orm";

// A payout For Stock or For Salaries, matched to what it paid: the stock
// bills (payments with its payoutId) and the salaries (salary payments with
// its payoutId). Those are the same money as the payout and count once.

// Of the payout `d` in a query: how much of it is matched.
export const matchedOf = sql`(
  coalesce((select sum(x.amount) from transactions x where x.payout_id = d.id), 0)
  + coalesce((select sum(x.amount - x.deducted) from salary_payments x where x.payout_id = d.id), 0)
)`;

export type MatchPurpose = "stock" | "salaries";
export const canMatch = (purpose: string): purpose is MatchPurpose => purpose === "stock" || purpose === "salaries";
