import "server-only";
import { eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { marketingSpend, marketingSpendLog } from "@/db/schema";

// The money spent on marketing. It is written down in one place, Marketing
// Spend: a running total for each product, and one line of general ads that
// were not for one product. All of them together are the marketing total of
// the business: Payouts, Transactions and Reports all take it from here.
//
// Paying for ads (a payout For Marketing, a payment of that kind on
// Transactions) is how that total was paid, not a cost on top of it.

export const GENERAL_ADS = "General ads";

const cents = (value: number) => Math.round(value * 100) / 100;

export type MarketingTotals = {
  total: number;
  // For no product in particular.
  general: number;
  // For the products on the list, and how many those are.
  products: number;
  lines: number;
};

export async function marketingTotals(tx: Tx | typeof db = db): Promise<MarketingTotals> {
  const [row] = await tx
    .select({
      general: sql<string>`coalesce(sum(${marketingSpend.amount}) filter (where ${marketingSpend.productId} is null), 0)`,
      products: sql<string>`coalesce(sum(${marketingSpend.amount}) filter (where ${marketingSpend.productId} is not null), 0)`,
      lines: sql<number>`(count(*) filter (where ${marketingSpend.productId} is not null and ${marketingSpend.amount} > 0))::int`,
    })
    .from(marketingSpend);
  const general = cents(Number(row?.general ?? 0));
  const products = cents(Number(row?.products ?? 0));
  return { total: cents(general + products), general, products, lines: row?.lines ?? 0 };
}

type Who = { id: string; name: string };

// Sets what the general ads come to so far, with a line in the history when
// it moved. Returns what it was.
export async function setGeneralAds(tx: Tx, amount: number, who: Who, today: string): Promise<number> {
  const [line] = await tx
    .select({ id: marketingSpend.id, amount: marketingSpend.amount })
    .from(marketingSpend)
    .where(isNull(marketingSpend.productId))
    .for("update");
  const before = line ? Number(line.amount) : 0;
  const after = cents(amount);
  if (Math.abs(after - before) < 0.005) return before;
  let id = line?.id;
  if (id) {
    await tx
      .update(marketingSpend)
      .set({ amount: after.toFixed(2), updatedByName: who.name, updatedAt: new Date() })
      .where(eq(marketingSpend.id, id));
  } else {
    [{ id }] = await tx
      .insert(marketingSpend)
      .values({ productId: null, amount: after.toFixed(2), updatedByName: who.name })
      .returning({ id: marketingSpend.id });
  }
  await tx.insert(marketingSpendLog).values({
    spendId: id,
    day: today,
    before: before.toFixed(2),
    after: after.toFixed(2),
    userId: who.id,
    userName: who.name,
  });
  return before;
}

// One change of the marketing figures at a time: two of them sharing out the
// general ads together would take the same money out twice.
export const marketingOneAtATime = sql`select pg_advisory_xact_lock(hashtext('marketing'))`;
