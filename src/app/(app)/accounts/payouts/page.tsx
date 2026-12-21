import { desc, isNotNull } from "drizzle-orm";
import { Wallet } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { payoutDraws, riderHandovers, transactions } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { dayLabel } from "@/lib/payout-math";
import { billsNow, leftOn, moneyHolders, moneyPeople } from "@/lib/in-hand";
import { bankNow, recentIns, riderTrips } from "@/lib/payouts";
import { getPrefs } from "@/lib/settings";
import { type MadePayout, Payouts, type StockBill } from "./payouts";

// Payouts: the company's bank.
//
// All the money that comes in is here, on one of two sides: from the
// delivery companies (statements whose money arrived) and from our own
// riders (cash handed over, confirmed). Each side has its own profit:
//
//   money received − refunds − stock used − its share of marketing
//
// and its own balance, which "Create a Payout" draws from: an amount is
// typed in, with the reason. Marketing is one total for the business,
// shared between the sides by the money each one received. Only Owners and
// the System Admin can see the page.
export default async function PayoutsPage() {
  "use cache: private";
  heldPage();
  const [me, { currency, timezone }] = await Promise.all([requireOwner(), getPrefs()]);
  const [bank, rows, open, drawn, owners, bills, paidBy, ins, holders] = await Promise.all([
    bankNow(),
    db.select().from(payoutDraws).orderBy(desc(payoutDraws.number)),
    // The riders' trips to pick from at "Create a Payout", and the ones
    // that were picked for a payout.
    riderTrips(db, "open"),
    db
      .select({ drawId: riderHandovers.drawId, rider: riderHandovers.riderName, day: riderHandovers.day })
      .from(riderHandovers)
      .where(isNotNull(riderHandovers.drawId))
      .orderBy(desc(riderHandovers.day), riderHandovers.riderName),
    moneyPeople(),
    // The stock bills: the open ones to pick at "For Stock", and the names
    // of the ones each payout paid.
    billsNow(timezone),
    db
      .select({ payoutId: transactions.payoutId, stockId: transactions.stockPurchaseId })
      .from(transactions)
      .where(isNotNull(transactions.payoutId)),
    // The money that came in lately, and who can be holding it.
    recentIns(timezone),
    moneyHolders(),
  ]);
  const stockNames = new Map(bills.filter((bill) => bill.kind === "stock").map((bill) => [bill.id, bill.name]));
  const stockBills: StockBill[] = bills
    .filter((bill) => bill.kind === "stock" && leftOn(bill) >= 0.01)
    .map((bill) => ({ id: bill.id, name: bill.name, left: leftOn(bill) }));
  const made: MadePayout[] = rows.map((row) => ({
    id: row.id,
    number: row.number,
    side: row.side,
    amount: Number(row.amount),
    note: row.note,
    on: formatDate(row.createdAt, timezone),
    by: row.byName,
    takenBy: row.takenByName,
    purpose: row.purpose,
    paid: paidBy
      .filter((one) => one.payoutId === row.id && one.stockId)
      .map((one) => (stockNames.get(one.stockId!) ?? "a stock bill").replace(/^Stock: /, "")),
    trips: drawn.filter((trip) => trip.drawId === row.id).map((trip) => `${trip.rider} · ${dayLabel(trip.day)}`),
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
            The company&apos;s bank: all the money that comes in is here, and a payout draws from it.
          </p>
        </div>
      </div>
      <Payouts
        bank={bank}
        made={made}
        trips={open.filter((trip) => trip.amount >= 0.01)}
        owners={owners}
        me={me.id}
        stockBills={stockBills}
        ins={ins}
        holders={holders}
        currency={currency}
      />
    </>
  );
}
