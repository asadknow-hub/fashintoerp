// What a payout is made of, and the sum behind it. Shared by the server
// (src/lib/payouts.ts) and the Payouts page.
//
//   money received − refunds − marketing since the last payout − stock used
//   = profit

export type MoneyLine = {
  id: string;
  // "Statement CP200021741" or "Cash from Ali".
  name: string;
  from: string;
  day: string | null;
  amount: number;
  // Where it opens.
  href: string | null;
};

export type OrderLine = {
  orderId: string | null;
  order: string;
  customer: string | null;
  // The statement or the rider the money came through.
  via: string | null;
  pieces: number;
  unknownPieces: number;
  amount: number;
  backSeen: number;
};

export type Totals = {
  companyMoney: number;
  riderMoney: number;
  refunds: number;
  stockUsed: number;
  stockBack: number;
  orders: number;
  pieces: number;
  unknownPieces: number;
};

export type OpenPayout = {
  number: number;
  marketingBefore: number;
  statements: MoneyLine[];
  handovers: MoneyLine[];
  used: OrderLine[];
  back: OrderLine[];
  refunds: OrderLine[];
  totals: Totals;
  // What the figures were when they were shown, to be sent back on closing:
  // if anything changed in between, the payout is not closed on old figures.
  seen: string;
};

export const cents = (value: number) => Math.round(value * 100) / 100;

// Marketing since the last payout, and what is left.
export function worked(totals: Totals, marketingTotal: number, marketingBefore: number) {
  const marketing = cents(marketingTotal - marketingBefore);
  const received = cents(totals.companyMoney + totals.riderMoney);
  const stock = cents(totals.stockUsed - totals.stockBack);
  return { received, marketing, stock, profit: cents(received - totals.refunds - marketing - stock) };
}
