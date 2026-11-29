"use server";

import { eq } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { marketingSpend, marketingSpendLog, products } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { amount, formatMoney, isUuid, text } from "@/lib/format";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";

const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

// Sets what has been spent on advertising a product so far: a new product
// on the list, or the running figure of one that is there already ("it was
// 1,000, it is 1,200 now"). Every change of the figure is written to its
// history, with the day and who made it.
export async function saveMarketingSpend(
  spendId: string | null,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  if (spendId !== null && !isUuid(String(spendId))) return { error: "That line no longer exists." };
  const { timezone } = await getPrefs();
  const today = todayIn(timezone);

  const typed = text(form, "amount");
  const sum = amount(form, "amount");
  if (typed === "" || sum === null) return { error: "Enter the amount spent so far." };
  const since = text(form, "since") || null;
  if (since && !realDay(since)) return { error: "Choose a real date." };
  if (since && since > today) return { error: "The date can't be in the future." };

  const done = await db.transaction(async (tx) => {
    if (spendId === null) {
      const productId = text(form, "productId");
      if (!isUuid(productId)) return { error: "Choose the product." } as const;
      if (Number(sum) <= 0) return { error: "Enter the amount spent so far, more than 0." } as const;
      const [product] = await tx
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(eq(products.id, productId));
      if (!product) return { error: "That product no longer exists." } as const;
      const [made] = await tx
        .insert(marketingSpend)
        .values({ productId, amount: sum, since, updatedByName: me.name })
        .onConflictDoNothing({ target: marketingSpend.productId })
        .returning({ id: marketingSpend.id });
      if (!made) {
        return {
          error: `${product.name} is on the list already. Edit its amount there.`,
        } as const;
      }
      await tx.insert(marketingSpendLog).values({
        spendId: made.id,
        day: today,
        before: "0",
        after: sum,
        userId: me.id,
        userName: me.name,
      });
      return { name: product.name, before: 0, after: Number(sum), fresh: true } as const;
    }

    const [line] = await tx
      .select({
        id: marketingSpend.id,
        amount: marketingSpend.amount,
        since: marketingSpend.since,
        name: products.name,
      })
      .from(marketingSpend)
      .innerJoin(products, eq(products.id, marketingSpend.productId))
      .where(eq(marketingSpend.id, spendId))
      .for("update", { of: marketingSpend });
    if (!line) return { error: "That line no longer exists." } as const;
    const moved = Number(line.amount) !== Number(sum);
    if (!moved && line.since === since) {
      return { name: line.name, before: Number(sum), after: Number(sum), fresh: false } as const;
    }
    await tx
      .update(marketingSpend)
      .set({
        amount: sum,
        since,
        ...(moved && { updatedByName: me.name, updatedAt: new Date() }),
      })
      .where(eq(marketingSpend.id, spendId));
    if (moved) {
      await tx.insert(marketingSpendLog).values({
        spendId,
        day: today,
        before: line.amount,
        after: sum,
        userId: me.id,
        userName: me.name,
      });
    }
    return { name: line.name, before: Number(line.amount), after: Number(sum), fresh: false } as const;
  });
  if ("error" in done) return { error: done.error };

  if (done.fresh || done.before !== done.after) {
    const step = done.after - done.before;
    await audit(me, {
      area: "money",
      action: done.fresh ? "marketing.added" : "marketing.updated",
      subject: done.name,
      summary: done.fresh
        ? `Marketing spend on ${done.name} set to ${formatMoney(done.after)}`
        : `Marketing spend on ${done.name}: ${formatMoney(done.before)} → ${formatMoney(done.after)} (${step > 0 ? "+" : "−"}${formatMoney(Math.abs(step))})`,
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// Takes a product off the marketing list, with its history: its spending
// then no longer counts anywhere.
export async function deleteMarketingSpend(spendId: string): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(spendId)) return { error: "That line no longer exists." };
  const [line] = await db
    .select({ amount: marketingSpend.amount, name: products.name })
    .from(marketingSpend)
    .innerJoin(products, eq(products.id, marketingSpend.productId))
    .where(eq(marketingSpend.id, spendId));
  if (!line) return { error: "That line no longer exists." };
  await db.delete(marketingSpend).where(eq(marketingSpend.id, spendId));
  await audit(me, {
    area: "money",
    action: "marketing.deleted",
    subject: line.name,
    summary: `Took ${line.name} off the marketing spend list (it stood at ${formatMoney(line.amount)})`,
  });
  pagesChanged();
  return { ok: "Deleted." };
}
