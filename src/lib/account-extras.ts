import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { pad } from "@/lib/account-period";
import { GENERAL_ADS } from "@/lib/marketing";

// What the columns of Transactions show besides the payments themselves:
// the salaries due in a month (from the staff profiles), the marketing
// spent so far on each product, the stock and how much of it was sold, and
// whether each monthly cost was paid this month.

const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export type SalaryDue = {
  id: string;
  name: string;
  salary: number;
  // The pay day in that month, as 2026-12-30.
  due: string;
  paid: number;
  left: number;
  state: "paid" | "due" | "late";
};

// Everyone with a salary and a pay day on their profile, who works here
// (not "left"), and had started by the end of that month: their salary for
// the month, and what was paid as salary in it.
export async function salariesDue(year: number, month: number, today: string): Promise<SalaryDue[]> {
  const from = `${year}-${pad(month)}-01`;
  const to = month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`;
  const rows = await db.execute<{ id: string; name: string; salary: string; pay_day: number; paid: string }>(sql`
    select u.id, u.name, u.salary, u.pay_day,
      coalesce((
        select sum(s.amount) from salary_payments s
        where s.user_id = u.id and s.kind = 'salary' and s.day >= ${from}::date and s.day < ${to}::date
      ), 0) as paid
    from users u
    where u.salary is not null and u.salary > 0 and u.pay_day is not null
      and u.employment <> 'left' and u.active
      and (u.start_date is null or u.start_date < ${to}::date)
    order by u.name`);
  return rows.map((row) => {
    const due = `${year}-${pad(month)}-${pad(Math.min(row.pay_day, lastDayOf(year, month)))}`;
    const salary = Number(row.salary);
    const paid = Number(row.paid);
    const left = Math.max(0, Math.round((salary - paid) * 100) / 100);
    return {
      id: row.id,
      name: row.name,
      salary,
      due,
      paid,
      left,
      state: left < 0.01 ? "paid" : due < today ? "late" : "due",
    };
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
