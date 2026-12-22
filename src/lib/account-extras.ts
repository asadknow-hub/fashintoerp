import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { GENERAL_ADS } from "@/lib/marketing";
import type { Role } from "@/lib/roles";
import { advanceOff, beforeTheyStarted, dueDay, leftToPay, monthToPay, type PayPerson } from "@/lib/salary";

// What the columns of Transactions show besides the payments themselves:
// the salaries due in a month (from the staff profiles), the marketing
// spent so far on each product, the stock and how much of it was sold, and
// whether each monthly cost was paid this month.

export type SalaryDue = {
  id: string;
  name: string;
  salary: number;
  // The pay day in that month, as 2026-12-30.
  due: string;
  paid: number;
  // Advances that come off this month's salary.
  advance: number;
  left: number;
  state: "paid" | "due" | "late";
};

// Who can be paid a salary: everyone who works here (not "left"), with what
// was paid for each month, the advances still to take off, and the month to
// pay next. The people who can sign in, by name; with "everyone", also those
// who left and were ever paid here (their last salary is often paid as they
// go); or only the one asked for, whether they still work here or not.
export async function salaryPeople(
  today: string,
  tx: Pick<typeof db, "execute"> = db,
  who: { only?: string; everyone?: boolean } = {},
): Promise<(PayPerson & { role: Role; startDate: string | null })[]> {
  const rows = await tx.execute<{
    id: string;
    name: string;
    role: Role;
    salary: string | null;
    pay_day: number | null;
    start_date: string | null;
    gone: boolean;
    paid: Record<string, number> | null;
    done: string[] | null;
    advances: string;
  }>(sql`
    select u.id, u.name, u.role, u.salary, u.pay_day, u.start_date::text as start_date,
      (u.employment = 'left' or not u.active) as gone,
      (
        select jsonb_object_agg(m.month, m.paid) from (
          select coalesce(s.month, to_char(s.day, 'YYYY-MM')) as month, sum(s.amount) as paid
          from salary_payments s where s.user_id = u.id and s.kind = 'salary' group by 1
        ) m
      ) as paid,
      (
        select jsonb_agg(distinct coalesce(s.month, to_char(s.day, 'YYYY-MM')))
        from salary_payments s where s.user_id = u.id and s.kind = 'salary' and s.month_done
      ) as done,
      coalesce((
        select sum(s.amount) from salary_payments s
        where s.user_id = u.id and s.kind = 'advance' and s.settled_by_id is null
      ), 0) as advances
    from users u
    where ${
      who.only
        ? sql`u.id = ${who.only}`
        : who.everyone
          ? sql`(u.employment <> 'left' and u.active) or u.salary > 0
              or exists (select 1 from salary_payments s where s.user_id = u.id)`
          : sql`u.employment <> 'left' and u.active`
    }
    order by u.name`);
  return rows.map((row) => {
    const one = {
      id: row.id,
      name: row.name,
      role: row.role,
      salary: row.salary !== null && Number(row.salary) > 0 ? Number(row.salary) : null,
      payDay: row.pay_day,
      startDate: row.start_date,
      gone: row.gone,
      done: row.done ?? [],
      paid: Object.fromEntries(Object.entries(row.paid ?? {}).map(([month, paid]) => [month, Number(paid)])),
      advances: Number(row.advances),
    };
    return { ...one, month: monthToPay(one, row.start_date, today) };
  });
}

// Everyone with a salary and a pay day on their profile who had started by
// that month's pay day: their salary for the month, what was paid of it
// (whatever day it was paid on), and what is left.
export async function salariesDue(month: string, today: string): Promise<SalaryDue[]> {
  const people = await salaryPeople(today);
  return people.flatMap((one) => {
    if (one.salary === null || one.payDay === null) return [];
    if (one.startDate !== null && one.startDate.slice(0, 7) > month) return [];
    if (beforeTheyStarted(one.payDay, one.startDate, month) && !one.paid[month]) return [];
    const due = dueDay(one.payDay, month);
    const left = leftToPay(one, month) ?? 0;
    return [
      {
        id: one.id,
        name: one.name,
        salary: one.salary,
        due,
        paid: one.paid[month] ?? 0,
        advance: advanceOff(one, month),
        left,
        state: left < 0.01 ? ("paid" as const) : due < today ? ("late" as const) : ("due" as const),
      },
    ];
  });
}

// (The line of general ads has no product.)
export type MarketingLine = { productId: string | null; product: string; sku: string | null; amount: number };

// What has been spent on advertising each product so far (Marketing Spend),
// the most first.
export async function marketingSoFar(): Promise<MarketingLine[]> {
  const rows = await db.execute<{ product_id: string | null; product: string; sku: string | null; amount: string }>(sql`
    select m.product_id, coalesce(p.name, ${GENERAL_ADS}) as product, p.sku, m.amount
    from marketing_spend m left join products p on p.id = m.product_id
    where m.amount > 0
    order by m.amount desc, p.name`);
  return rows.map((row) => ({
    productId: row.product_id,
    product: row.product,
    sku: row.sku,
    amount: Number(row.amount),
  }));
}

export type StockLine = {
  productId: string;
  product: string;
  // Pieces on the shelf now, pieces sold (less what came back), and the
  // two together.
  left: number;
  sold: number;
  total: number;
  // What the sold pieces cost to buy: that much can go back into stock.
  soldCost: number;
  leftCost: number;
  // Sold pieces with no cost price.
  unknown: number;
};

// Every product with stock or sales: how much of it is used up.
export async function stockUse(): Promise<StockLine[]> {
  const rows = await db.execute<{
    product_id: string;
    product: string;
    left: number;
    sold: number;
    sold_cost: string;
    left_cost: string;
    unknown: number;
  }>(sql`
    with per as (
      select v.product_id, v.id, greatest(v.stock, 0) as left, v.cost,
        greatest(coalesce((
          select -sum(m.change) from stock_movements m
          where m.variant_id = v.id and m.reason in ('sale', 'return', 'cancelled')
        ), 0), 0) as sold
      from variants v
    )
    select p.id as product_id, p.name as product,
      sum(per.left)::int as left, sum(per.sold)::int as sold,
      coalesce(sum(per.sold * per.cost), 0) as sold_cost,
      coalesce(sum(per.left * per.cost), 0) as left_cost,
      coalesce(sum(per.sold) filter (where per.cost <= 0), 0)::int as unknown
    from per join products p on p.id = per.product_id
    group by p.id, p.name
    having sum(per.left) + sum(per.sold) > 0
    order by sum(per.sold * per.cost) desc, p.name`);
  return rows.map((row) => ({
    productId: row.product_id,
    product: row.product,
    left: row.left,
    sold: row.sold,
    total: row.left + row.sold,
    soldCost: Number(row.sold_cost),
    leftCost: Number(row.left_cost),
    unknown: row.unknown,
  }));
}

export type CostMonth = { total: number; paid: number; day: string } | null;

// Each monthly cost's bill for a month ("2026-12"), with what was paid on it.
export async function monthlyBills(period: string) {
  const rows = await db.execute<{ recurring_id: string; total: string; paid: string; day: string }>(sql`
    select b.recurring_id, b.total, b.day::text as day,
      coalesce((select sum(t.amount) from transactions t where t.bill_id = b.id), 0) as paid
    from bills b
    where b.recurring_id is not null and b.period = ${period}`);
  return new Map(
    rows.map((row) => [row.recurring_id, { total: Number(row.total), paid: Number(row.paid), day: row.day }]),
  );
}
