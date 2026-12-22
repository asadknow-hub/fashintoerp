import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { products, salaryPayments, stockPurchases, transactions, users } from "@/db/schema";
import { salaryPeople } from "@/lib/account-extras";
import { formatMoney, isUuid } from "@/lib/format";
import { matchedOf } from "@/lib/payout-match";
import type { MatchPurpose } from "@/lib/payout-math";
import { canManage, type Role } from "@/lib/roles";
import { advanceOff, isMonth, leftToPay, monthLabel, payReference, restOf, stepMonth } from "@/lib/salary";

// What a payout For Stock or For Salaries paid: said when it is made, or
// later. A stock bill gets a payment (all that is left on it, or a part), a
// member of staff a salary payment, both marked with the payout, so the
// money counts once and the bill or the salary no longer shows as due. A
// salary that was typed on the Staff page already is not written down again:
// it is only marked as this payout's money (when the payout paid a part of
// it, that part becomes a line of its own).

const cents = (value: number) => Math.round(value * 100) / 100;

// One thing a payout paid: "stock:<purchase>", "staff:<person>" for a month's
// salary, or "typed:<payment>" for a salary or advance on the Staff page.
// A month's salary comes with what the browser showed as paid for that month
// already (`was`: when it is no longer that, somebody paid in the meantime)
// and whether this is all for the month, though it is less than the salary.
export type Pay = { key: string; amount: number; month?: string; was?: number; done?: boolean };

export class PayRefused extends Error {}
const CHANGED = "The list has changed since it was opened. Close this and open it again.";

// What came from the browser, or null when it is not a list of payments.
export function readPays(input: unknown): Pay[] | null {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > 200) return null;
  const seen = new Set<string>();
  const pays: Pay[] = [];
  for (const one of input) {
    const key = String(one?.key ?? "");
    const [kind, id = ""] = key.split(":");
    const amount = cents(Number(one?.amount));
    if (!["stock", "staff", "typed"].includes(kind) || !isUuid(id) || seen.has(key)) return null;
    if (!Number.isFinite(amount) || amount < 0.01 || amount > 99_999_999) return null;
    const month = one?.month === undefined ? undefined : String(one.month);
    if (kind === "staff" && (month === undefined || !isMonth(month))) return null;
    const was = cents(Number(one?.was ?? 0));
    if (!Number.isFinite(was)) return null;
    seen.add(key);
    pays.push({ key, amount, month, was, done: one?.done === true });
  }
  return pays;
}

export async function payFromPayout(
  tx: Tx,
  payout: { id: string; number: number; side: "company" | "riders"; purpose: MatchPurpose; day: string },
  pays: Pay[],
  // Who writes it down, and in whose name the payout's money was spent.
  me: { id: string; name: string; role: Role },
  spender: { id: string; name: string },
  today: string,
): Promise<string[]> {
  const said: string[] = [];
  const of = (kind: string) => pays.filter((one) => one.key.startsWith(kind + ":"));
  const idOf = (one: Pay) => one.key.split(":")[1];
  if (payout.purpose === "stock" ? of("stock").length !== pays.length : of("stock").length > 0) {
    throw new PayRefused(CHANGED);
  }

  // The stock bills: still there, with at least that much left on each.
  const stock = of("stock");
  if (stock.length > 0) {
    // (Held first, and what was paid on them read after that: a payment that
    // was being made on Accounts at the same moment is in the sum.)
    await tx
      .select({ id: stockPurchases.id })
      .from(stockPurchases)
      .where(inArray(stockPurchases.id, stock.map(idOf)))
      .orderBy(stockPurchases.id)
      .for("update");
    const found = await tx
      .select({
        id: stockPurchases.id,
        name: sql<string>`'Stock: ' || ${products.name}
          || case when coalesce(${stockPurchases.note}, '') <> '' then ' · ' || ${stockPurchases.note} else '' end
          || ' (' || ${stockPurchases.units} || ' pcs)'`,
        total: stockPurchases.totalCost,
        paid: sql<string>`coalesce((select sum(t.amount) from transactions t where t.stock_purchase_id = ${stockPurchases.id}), 0)`,
      })
      .from(stockPurchases)
      .innerJoin(products, eq(products.id, stockPurchases.productId))
      .where(inArray(stockPurchases.id, stock.map(idOf)));
    for (const pay of stock) {
      const bill = found.find((one) => one.id === idOf(pay));
      const left = bill ? cents(Number(bill.total ?? 0) - Number(bill.paid)) : 0;
      if (!bill || left < 0.01 || pay.amount > left + 0.005) throw new PayRefused(CHANGED);
      await tx.insert(transactions).values({
        day: payout.day,
        direction: "out",
        amount: pay.amount.toFixed(2),
        purpose: bill.name.slice(0, 200),
        byUserId: spender.id,
        byName: spender.name,
        stockPurchaseId: bill.id,
        category: "stock",
        payoutId: payout.id,
        createdBy: me.id,
      });
      said.push(
        `${bill.name} (${formatMoney(pay.amount)}${left - pay.amount >= 0.01 ? `, ${formatMoney(cents(left - pay.amount))} left` : ""})`,
      );
    }
  }

  // Salaries that are on the Staff page already: the same money.
  const typed = of("typed");
  if (typed.length > 0) {
    const found = await tx
      .select()
      .from(salaryPayments)
      .where(inArray(salaryPayments.id, typed.map(idOf)))
      .orderBy(salaryPayments.id)
      .for("update");
    for (const pay of typed) {
      const line = found.find((one) => one.id === idOf(pay));
      const cash = line ? cents(Number(line.amount) - Number(line.deducted)) : 0;
      if (!line || line.payoutId !== null || pay.amount > cash + 0.005) throw new PayRefused(CHANGED);
      if (cash - pay.amount < 0.01) {
        await tx
          .update(salaryPayments)
          .set({ payoutId: payout.id, payoutMade: false })
          .where(eq(salaryPayments.id, line.id));
      } else {
        // The payout paid a part of it: that part, on a line of its own.
        await tx
          .update(salaryPayments)
          .set({ amount: cents(Number(line.amount) - pay.amount).toFixed(2) })
          .where(eq(salaryPayments.id, line.id));
        await tx.insert(salaryPayments).values({
          userId: line.userId,
          staffName: line.staffName,
          kind: line.kind,
          amount: pay.amount.toFixed(2),
          settledById: line.settledById,
          method: line.method,
          day: line.day,
          month: line.month,
          monthDone: line.monthDone,
          note: `Part of ${payReference(line.kind, line.number)}`,
          payoutId: payout.id,
          createdBy: line.createdBy,
          createdByName: line.createdByName,
          createdAt: line.createdAt,
        });
      }
      said.push(
        `${cash - pay.amount < 0.01 ? "" : "a part of "}${payReference(line.kind, line.number)} of ${line.staffName} (${formatMoney(pay.amount)}, already on the Staff page)`,
      );
    }
  }

  // A month's salary of someone, or a part of it.
  const staff = of("staff");
  if (staff.length > 0) {
    // (One salary of a person at a time.)
    await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, staff.map(idOf)))
      .orderBy(users.id)
      .for("update");
    const people = await salaryPeople(today, tx, { everyone: true });
    for (const pay of staff) {
      const person = people.find((one) => one.id === idOf(pay));
      if (!person) throw new PayRefused(CHANGED);
      if (person.id !== me.id && !canManage(me.role, person.role)) {
        throw new PayRefused(`Only the System Admin can pay ${person.name}.`);
      }
      const month = pay.month!;
      if (Math.abs((person.paid[month] ?? 0) - (pay.was ?? 0)) > 0.005) throw new PayRefused(CHANGED);
      // When it is what is left of the month after the advances, those
      // advances are settled with it. A month before it that they covered is
      // written down as paid with them: no money moved for that one now.
      const rest = restOf(person, month);
      const settles =
        person.advances >= 0.01 &&
        month >= person.month &&
        Math.abs((leftToPay(person, month) ?? 0) - pay.amount) < 0.005;
      const off = settles ? advanceOff(person, month) : 0;
      const same = {
        userId: person.id,
        staffName: person.name,
        kind: "salary" as const,
        method: payout.side === "riders" ? ("cash" as const) : ("bank" as const),
        day: payout.day,
        note: `From Payout ${payout.number}`,
        payoutId: payout.id,
        payoutMade: true,
        createdBy: me.id,
        createdByName: me.name,
      };
      for (let at = person.month; settles && at < month; at = stepMonth(at, 1)) {
        const covered = advanceOff(person, at).toFixed(2);
        if (Number(covered) >= 0.01) {
          await tx.insert(salaryPayments).values({ ...same, amount: covered, deducted: covered, month: at, monthDone: true });
        }
      }
      const amount = cents(pay.amount + off);
      const [made] = await tx
        .insert(salaryPayments)
        .values({
          ...same,
          amount: amount.toFixed(2),
          deducted: off.toFixed(2),
          month,
          monthDone: pay.done || rest === null || amount > rest - 0.005,
        })
        .returning({ id: salaryPayments.id });
      if (settles) {
        await tx
          .update(salaryPayments)
          .set({ settledById: made.id })
          .where(
            and(
              eq(salaryPayments.userId, person.id),
              eq(salaryPayments.kind, "advance"),
              isNull(salaryPayments.settledById),
            ),
          );
      }
      said.push(
        `${person.name}, ${monthLabel(month)} (${formatMoney(pay.amount)}${settles ? `, after ${formatMoney(person.advances)} of advances` : ""})`,
      );
    }
  }
  return said;
}

// How much of a payout is matched to what it paid.
export async function matchedNow(tx: Tx, payoutId: string): Promise<number> {
  const [row] = await tx.execute<{ matched: string }>(
    sql`select ${matchedOf} as matched from payout_draws d where d.id = ${payoutId}`,
  );
  return cents(Number(row?.matched ?? 0));
}

export type OpenPayout = { id: string; number: number; purpose: MatchPurpose; amount: number; left: number; day: string };

// The payouts For Stock and For Salaries nobody said what they paid (or not
// for all of the money): their bills and salaries still show as due.
export async function openPayouts(timezone: string, tx: Pick<typeof db, "execute"> = db): Promise<OpenPayout[]> {
  const rows = await tx.execute<{ id: string; number: number; purpose: MatchPurpose; amount: string; left: string; day: string }>(sql`
    select * from (
      select d.id, d.number, d.purpose, d.amount, d.amount - ${matchedOf} as left,
        ((d.created_at at time zone ${timezone})::date)::text as day
      from payout_draws d where d.purpose in ('stock', 'salaries')
    ) one where one.left >= 0.01 order by one.number`);
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    purpose: row.purpose,
    amount: Number(row.amount),
    left: Number(row.left),
    day: row.day,
  }));
}

// A salary or advance on the Staff page that is in no payout: it may be the
// same money as a payout For Salaries.
export type TypedSalary = { id: string; name: string; reference: string; kind: "salary" | "advance"; month: string | null; day: string; amount: number };

export async function typedSalaries(): Promise<TypedSalary[]> {
  const rows = await db
    .select({
      id: salaryPayments.id,
      number: salaryPayments.number,
      kind: salaryPayments.kind,
      name: salaryPayments.staffName,
      month: salaryPayments.month,
      day: salaryPayments.day,
      cash: sql<string>`${salaryPayments.amount} - ${salaryPayments.deducted}`,
    })
    .from(salaryPayments)
    .where(sql`${salaryPayments.payoutId} is null and ${salaryPayments.amount} - ${salaryPayments.deducted} >= 0.01`)
    .orderBy(sql`${salaryPayments.day} desc, ${salaryPayments.number} desc`)
    .limit(60);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    reference: payReference(row.kind, row.number),
    kind: row.kind,
    month: row.month,
    day: row.day,
    amount: Number(row.cash),
  }));
}
