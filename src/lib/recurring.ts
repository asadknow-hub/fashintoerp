import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

type Db = Pick<typeof db, "execute">;

// The bills of the recurring costs: one for each month from the month a
// cost starts up to this month (by the business's calendar), made once.
// A cost that was stopped makes no more; a month's bill deleted by hand is
// not made again (the cost remembers the last month it made). Two pages
// making them at the same moment make each one once.
export async function makeRecurringBills(timezone: string, tx: Db = db) {
  const thisMonth = sql`date_trunc('month', now() at time zone ${timezone})::date`;
  await tx.execute(sql`
    with due as (
      select r.id, r.name, r.amount, r.category, r.day_of_month, r.created_by, r.created_by_name,
        m::date as month
      from recurring_costs r
      cross join lateral generate_series(
        greatest(r.starts, coalesce((r.made_until || '-01')::date + interval '1 month', r.starts)),
        ${thisMonth},
        interval '1 month'
      ) m
      where r.stopped_at is null
    ),
    made as (
      insert into bills (name, total, day, category, recurring_id, period, created_by, created_by_name)
      select name || ' · ' || to_char(month, 'Mon YYYY'), amount, month + (day_of_month - 1), category,
        id, to_char(month, 'YYYY-MM'), created_by, created_by_name
      from due
      on conflict (recurring_id, period) do nothing
      returning 1
    )
    update recurring_costs r set made_until = to_char(${thisMonth}, 'YYYY-MM')
    where r.stopped_at is null and r.starts <= ${thisMonth}
      and coalesce(r.made_until, '') < to_char(${thisMonth}, 'YYYY-MM')
  `);
}
