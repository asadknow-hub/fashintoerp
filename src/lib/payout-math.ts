// Payouts: the company's bank. Shared by the server (src/lib/payouts.ts)
// and the Payouts page.
//
// Money comes in on one of two sides: from the delivery companies (their
// statements whose money arrived) and from our own riders (the cash they
// handed over). Each side has its own sums:
//
//   profit   = money received − refunds − stock used − its share of marketing
//   balance  = money received − refunds − the payouts drawn from it
//
// Marketing is one total for the business (Marketing Spend). It is shared
// between the two sides by the money each one received.
//
// The profit is before salaries, monthly costs and other expenses: those are
// not of one side. Reports takes them off.

export type Side = "company" | "riders";
export const SIDES: Side[] = ["company", "riders"];
export const SIDE_NAME: Record<Side, string> = {
  company: "Delivery Companies",
  riders: "Private Riders",
};

// A payout For Stock or For Salaries can be matched to the bills or the
// salaries it paid (src/lib/payout-pays.ts).
export type MatchPurpose = "stock" | "salaries";
export const canMatch = (purpose: string): purpose is MatchPurpose => purpose === "stock" || purpose === "salaries";

export type SideSums = {
  // Money that came in, and in how many payments (statements or handovers).
  // For the riders it is the cash of their trips less their pay, which is
  // paid out of that cash when it is received (`pay`: all of that pay).
  received: number;
  payments: number;
  pay: number;
  // Sent back to customers.
  refunds: number;
  refundOrders: number;
  // What the pieces of the delivered orders that money was for cost (less
  // the pieces that came back into stock).
  stock: number;
  orders: number;
  pieces: number;
  unknownPieces: number;
  // Payouts drawn from this side.
  drawn: number;
  draws: number;
};

export type Bank = {
  // The marketing total (src/lib/marketing.ts), and what of it was for no
  // product in particular, and for how many products the rest was.
  marketingTotal: number;
  marketingGeneral: number;
  marketingProducts: number;
} & Record<Side, SideSums>;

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

// A delivered order whose money came in.
export type OrderLine = {
  orderId: string;
  order: string;
  customer: string | null;
  // The statement or the rider the money came through.
  via: string | null;
  // What was collected from the customer, and what the delivery cost.
  cod: number;
  charge: number;
  pieces: number;
  unknownPieces: number;
  // What its pieces cost.
  stock: number;
  // Delivered by one of our riders: who, and on which trip.
  rider: string | null;
  tripId: string | null;
};

// A rider's trip: the cash they gave back, once.
export type TripLine = {
  id: string;
  // Whose it is (the same for all the trips of one rider), and their name.
  rider: string;
  riderName: string;
  // Who took the cash, and the day.
  to: string;
  day: string | null;
  // The delivered orders it was for, and the cancelled ones the rider was
  // paid for.
  orders: number;
  cancelled: number;
  // The cash before the rider's pay, that pay, and what came to the company.
  cash: number;
  pay: number;
  amount: number;
  // The payout this trip was picked for ("Create a Payout"), if any.
  payout: number | null;
};

// Money that came in, for the "Recent money in" of its side: a statement's
// money, or the cash of a rider's trip.
export type InLine = {
  kind: "statement" | "handover";
  id: string;
  // Who it came from: the delivery company, or the rider.
  from: string;
  // The statement it was for, or how many orders the trip had.
  what: string;
  day: string | null;
  amount: number;
  // Who has it now; null when nobody has said.
  holderId: string | null;
  holder: string | null;
  // The payout that drew it (a rider's trip picked for one), and who took it.
  payout: { number: number; takenBy: string } | null;
};

export type RefundLine = { orderId: string; order: string; customer: string | null; amount: number };

// What is behind one side's figures.
export type Breakdown = {
  money: MoneyLine[];
  // The riders' side: their trips, in place of the lines of money.
  trips: TripLine[];
  orders: OrderLine[];
  // How many orders there are in all (the list holds the newest ones).
  orderCount: number;
  refunds: RefundLine[];
};

export const cents = (value: number) => Math.round(value * 100) / 100;

// A calendar day in words: "8 Dec 2026".
export const dayLabel = (day: string | null) =>
  day
    ? new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
        timeZone: "UTC",
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";

// The marketing total, shared by the money each side received (half each
// while nothing has come in). The two shares add up to the total exactly.
export function marketingShares(bank: Pick<Bank, Side | "marketingTotal">): Record<Side, number> {
  const all = bank.company.received + bank.riders.received;
  const company = cents(all > 0 ? (bank.marketingTotal * bank.company.received) / all : bank.marketingTotal / 2);
  return { company, riders: cents(bank.marketingTotal - company) };
}

// One side's profit and what is left in its balance.
export function worked(side: SideSums, marketing: number) {
  return {
    marketing,
    profit: cents(side.received - side.refunds - side.stock - marketing),
    balance: cents(side.received - side.refunds - side.drawn),
  };
}
