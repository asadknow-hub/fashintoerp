import { desc, isNotNull, sql } from "drizzle-orm";
import { Wallet } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { payoutDraws, riderHandovers, salaryPayments, transactions } from "@/db/schema";
import { salaryPeople } from "@/lib/account-extras";
import { todayIn } from "@/lib/account-period";
import { requireOwner } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { dayLabel } from "@/lib/payout-math";
import { billsNow, leftOn, moneyHolders, moneyPeople } from "@/lib/in-hand";
import { bankNow, recentIns, riderTrips } from "@/lib/payouts";
import { getPrefs } from "@/lib/settings";
import { formatMoney } from "@/lib/format";
import { canManage } from "@/lib/roles";
import { monthLabel, payReference } from "@/lib/salary";
import { typedSalaries } from "@/lib/payout-pays";
import type { StockBill } from "./pay-picker";
import { type MadePayout, Payouts } from "./payouts";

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
  const [bank, rows, open, drawn, owners, bills, paidBy, ins, holders, salaries, people, typed] = await Promise.all([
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
      .select({ payoutId: transactions.payoutId, stockId: transactions.stockPurchaseId, amount: transactions.amount })
      .from(transactions)
      .where(isNotNull(transactions.payoutId)),
    // The money that came in lately, and who can be holding it.
    recentIns(timezone),
    moneyHolders(),
    // The salaries payouts paid, and who can be paid one: on this page, or
    // on the Staff page already.
    db
      .select({
        payoutId: salaryPayments.payoutId,
        number: salaryPayments.number,
        kind: salaryPayments.kind,
        name: salaryPayments.staffName,
        month: salaryPayments.month,
        cash: sql<string>`${salaryPayments.amount} - ${salaryPayments.deducted}`,
      })
      .from(salaryPayments)
      .where(isNotNull(salaryPayments.payoutId))
      .orderBy(salaryPayments.number),
    // (Also who left: their last salary is often paid as they go.)
    salaryPeople(todayIn(timezone), db, { everyone: true }),
    typedSalaries(),
  ]);
  const stockOf = new Map(bills.filter((bill) => bill.kind === "stock").map((bill) => [bill.id, bill]));
  const money = (value: string | number) => formatMoney(value, currency);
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
    paid: [
      ...paidBy
        .filter((one) => one.payoutId === row.id)
        .map((one) => {
          const bill = one.stockId ? stockOf.get(one.stockId) : undefined;
          const part = bill && bill.total - Number(one.amount) >= 0.01 ? ` (${money(one.amount)} of ${money(bill.total)})` : "";
          return (bill?.name ?? "a stock bill").replace(/^Stock: /, "") + part;
        }),
      ...salaries
        .filter((one) => one.payoutId === row.id)
        .map(
          (one) =>
            `${one.name}, ${one.kind === "advance" ? "advance" : one.month ? monthLabel(one.month) : "salary"} (${payReference(one.kind, one.number)}, ${Number(one.cash) >= 0.01 ? money(one.cash) : "covered by an advance"})`,
        ),
    ],
    matched:
      Math.round(
        (paidBy.filter((one) => one.payoutId === row.id).reduce((sum, one) => sum + Number(one.amount), 0) +
          salaries.filter((one) => one.payoutId === row.id).reduce((sum, one) => sum + Number(one.cash), 0)) *
          100,
      ) / 100,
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
        payable={{
          bills: stockBills,
          // (An Owner pays Staff and riders, and themselves.)
          people: people
            .filter((one) => one.id === me.id || canManage(me.role, one.role))
            .map(({ id, name, salary, payDay, paid, done, advances, gone, month }) => ({ id, name, salary, payDay, paid, done, advances, gone, month })),
          typed,
          today: todayIn(timezone),
        }}
        ins={ins}
        holders={holders}
        currency={currency}
      />
    </>
  );
}
