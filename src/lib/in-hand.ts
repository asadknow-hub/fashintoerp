import "server-only";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import type { SpendKind } from "@/lib/spend-kinds";

// Money in hand, owner by owner, the bills it pays, and what was spent on
// what (Accounts).
//
// A payout takes money out of the company's bank (Payouts). Made "To hold",
// it is in the hand of the owner who took it; what that owner then pays (a
// bill, a part of a stock purchase, a salary, anything else) comes out of
// it again, and money received that is not from an order goes in. Made
// "For" something (stock, marketing…), it was spent on that at once.
// Counted from the very first payout and the very first payment.

type Db = Pick<typeof db, "execute" | "select">;

// The people who can hold the business's money: the Owners and the System
// Admin.
export function moneyPeople(tx: Db = db) {
  return tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, ["admin", "owner"])))
    .orderBy(asc(users.name));
}

// The people who can be holding money that came in: everyone of the office
// (cash can be handed to any of them), the Owners and the System Admin first.
export async function moneyHolders(tx: Db = db) {
  const people = await tx
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.active, true), ne(users.role, "rider")))
    .orderBy(asc(users.name));
  const owner = (role: string) => role === "admin" || role === "owner";
  return people
    .sort((a, b) => Number(owner(b.role)) - Number(owner(a.role)))
    .map(({ id, name }) => ({ id, name }));
}

export type Bill = {
  // "bill:<id>" for a bill typed in, "stock:<id>" for a stock purchase.
  key: string;
  kind: "bill" | "stock";
  id: string;
  name: string;
  // As 2026-11-28.
  day: string;
  total: number;
  paid: number;
  // For a stock purchase, the product it is on.
  productId: string | null;
  // The kind of spending its payments count as.
  category: SpendKind;
};

const cents = (value: number) => Math.round(value * 100) / 100;
export const leftOn = (bill: Pick<Bill, "total" | "paid">) => cents(bill.total - bill.paid);

// Every bill, with what is paid on it so far. A stock purchase with no
// amount yet is not a bill: there is nothing to pay against.
export async function billsNow(timezone: string, tx: Db = db): Promise<Bill[]> {
  const rows = await tx.execute<{
    kind: "bill" | "stock";
    id: string;
    name: string;
    day: string;
    total: string;
    paid: string;
    product_id: string | null;
    category: SpendKind;
  }>(sql`
    select 'bill' as kind, b.id, b.name, b.day::text as day, b.total,
      coalesce((select sum(t.amount) from transactions t where t.bill_id = b.id), 0) as paid,
      null::uuid as product_id, b.category
    from bills b
    union all
    select 'stock', p.id,
      'Stock: ' || pr.name
        || case when coalesce(p.note, '') <> '' then ' · ' || p.note else '' end
        || ' (' || p.units || ' pcs)',
      ((p.created_at at time zone ${timezone})::date)::text, p.total_cost,
      coalesce((select sum(t.amount) from transactions t where t.stock_purchase_id = p.id), 0),
      p.product_id, 'stock'
    from stock_purchases p
    join products pr on pr.id = p.product_id
    where p.total_cost is not null and p.total_cost > 0
    order by day, name`);
  return rows.map((row) => ({
    key: `${row.kind}:${row.id}`,
    kind: row.kind,
    id: row.id,
    name: row.name,
    day: row.day,
    total: Number(row.total),
    paid: Number(row.paid),
    productId: row.product_id,
    category: row.category,
  }));
}

export type Hand = {
  // The person's account; empty for money of accounts that are gone.
  id: string | null;
  name: string;
  // Not an Owner or the System Admin (any more).
  other: boolean;
  taken: number;
  received: number;
  paid: number;
  held: number;
};

// What each one holds now: payouts taken and money received, less what
// was paid. Every Owner and the System Admin is listed, even with nothing;
// anyone else only with something.
export async function moneyInHand(tx: Db = db): Promise<Hand[]> {
  const [rows, people] = await Promise.all([
    tx.execute<{ who: string | null; name: string; taken: string; received: string; paid: string }>(sql`
      with moves as (
        -- Only a payout "To hold" is in a hand: one "For" something was
        -- spent on that at once.
        select coalesce(d.taken_by_id, d.by_id) as who, coalesce(d.taken_by_name, d.by_name) as name,
          d.amount as taken, 0 as received, 0 as paid
        from payout_draws d
        where d.purpose = 'hold'
        union all
        -- What was paid from a hand (not straight from a payout), and money
        -- received.
        select t.by_user_id, t.by_name, 0,
          case when t.direction = 'in' then t.amount else 0 end,
          case when t.direction = 'out' then t.amount else 0 end
        from transactions t
        where t.payout_id is null
        union all
        select s.created_by, s.created_by_name, 0, 0, s.amount - s.deducted
        from salary_payments s
        where s.amount - s.deducted > 0 and s.payout_id is null
      )
      select who, min(name) as name, sum(taken) as taken, sum(received) as received, sum(paid) as paid
      from moves
      group by who`),
    moneyPeople(tx),
  ]);
  const known = new Map(rows.filter((row) => row.who).map((row) => [row.who as string, row]));
  const names = new Map(
    (
      await (known.size > 0
        ? tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...known.keys()]))
        : Promise.resolve([]))
    ).map((one) => [one.id, one.name]),
  );
  const hand = (id: string | null, name: string, other: boolean, row?: (typeof rows)[number]): Hand => {
    const taken = Number(row?.taken ?? 0);
    const received = Number(row?.received ?? 0);
    const paid = Number(row?.paid ?? 0);
    return { id, name, other, taken, received, paid, held: cents(taken + received - paid) };
  };
  const listed = people.map((person) => hand(person.id, person.name, false, known.get(person.id)));
  const owners = new Set(people.map((person) => person.id));
  const moved = (row: (typeof rows)[number]) =>
    Math.abs(Number(row.taken)) + Math.abs(Number(row.received)) + Math.abs(Number(row.paid)) >= 0.005;
  const others = rows
    .filter((row) => row.who && !owners.has(row.who) && moved(row))
    .map((row) => hand(row.who, names.get(row.who as string) ?? row.name, true, row))
    .sort((a, b) => a.name.localeCompare(b.name));
  const gone = rows.find((row) => !row.who && moved(row));
  return [...listed, ...others, ...(gone ? [hand(null, "Accounts removed", true, gone)] : [])];
}
