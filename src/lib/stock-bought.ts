import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

// All the stock that was ever bought: how many pieces, what it cost, and
// how much of that is still to pay (the same bills that Accounts >
// Transactions lists under "Bills to pay"). A purchase nobody typed the
// amount of is in the pieces but adds nothing to the money, so it is
// counted by itself.
export async function stockBought() {
  const [row] = await db.execute<{ units: number; total: string; left: string; unpriced: number; unpriced_units: number }>(sql`
    select coalesce(sum(p.units), 0)::int as units,
      coalesce(sum(p.total_cost), 0) as total,
      coalesce(sum(greatest(p.total_cost - coalesce((
        select sum(t.amount) from transactions t where t.stock_purchase_id = p.id
      ), 0), 0)), 0) as "left",
      (count(*) filter (where p.total_cost is null))::int as unpriced,
      coalesce(sum(p.units) filter (where p.total_cost is null), 0)::int as unpriced_units
    from stock_purchases p`);
  return {
    units: row.units,
    total: Number(row.total),
    left: Number(row.left),
    unpriced: row.unpriced,
    unpricedUnits: row.unpriced_units,
  };
}
