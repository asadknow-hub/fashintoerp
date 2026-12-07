import { desc } from "drizzle-orm";
import { Wallet } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { payouts } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { openPayout } from "@/lib/payouts";
import { getPrefs } from "@/lib/settings";
import { type ClosedPayout, Payouts } from "./payouts";

// Payouts: the books are closed each time money has come in.
//
//   money received   from delivery companies (statements whose money
//                    arrived) and from riders (cash handed over, confirmed)
//   − refunds        sent back to customers
//   − marketing      the total spent so far is typed in; what counts is how
//                    much it rose since the payout before
//   − stock used     what the pieces of the delivered orders that this
//                    money was for cost
//   = profit
//
// The payout on top is the open one: everything that has come in since the
// last one was closed. Closed payouts are kept as they were. Only Owners
// and the System Admin can see the page.
export default async function PayoutsPage() {
  "use cache: private";
  heldPage();
  const [, { currency, timezone }] = await Promise.all([requireOwner(), getPrefs()]);
  const [open, rows] = await Promise.all([
    openPayout(),
    db.select().from(payouts).orderBy(desc(payouts.number)),
  ]);
  const past: ClosedPayout[] = rows.map((row) => ({
    id: row.id,
    number: row.number,
    closed: formatDate(row.createdAt, timezone),
    by: row.closedByName,
    note: row.note,
    received: Number(row.companyMoney) + Number(row.riderMoney),
    refunds: Number(row.refunds),
    marketing: Number(row.marketingTotal) - Number(row.marketingBefore),
    marketingTotal: Number(row.marketingTotal),
    stock: Number(row.stockUsed) - Number(row.stockBack),
    profit: Number(row.profit),
    orders: row.orders,
    pieces: row.pieces,
    unknownPieces: row.unknownPieces,
  }));

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand">
          <Wallet className="size-6" />
        </span>
        <div className="min-w-0 border-l border-stone-300 pl-3">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Payouts</h1>
          <p className="text-xs text-stone-600">
            When money is received, we subtract stock cost and marketing to see the real profit.
          </p>
        </div>
      </div>
      <Payouts open={open} past={past} currency={currency} />
    </>
  );
}
