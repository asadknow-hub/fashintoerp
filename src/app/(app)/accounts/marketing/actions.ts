"use server";

import { eq, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import { marketingSpend, marketingSpendLog, products } from "@/db/schema";
import { todayIn } from "@/lib/account-period";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { amount, formatMoney, isUuid, text } from "@/lib/format";
import { GENERAL_ADS, marketingOneAtATime, marketingTotals, setGeneralAds } from "@/lib/marketing";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";

// A product's figure went up while there are general ads: is that new
// spending, or money that was counted in the general ads until now (the
// total typed on Payouts, being shared out over the products)? Only the
// person typing it knows, so it has to be said.
const NEW_OR_GENERAL = "Say whether this is new spending, or was already counted in General ads.";
async function outOfGeneral(tx: Tx, raised: number, from: string, me: { id: string; name: string }, today: string) {
  if (raised < 0.005) return { taken: 0 } as const;
  const { general } = await marketingTotals(tx);
  if (general < 0.005) return { taken: 0 } as const;
  if (from === "new") return { taken: 0 } as const;
  if (from !== "general") return { error: NEW_OR_GENERAL } as const;
  const taken = Math.min(raised, general);
  await setGeneralAds(tx, general - taken, me, today);
  return { taken } as const;
}

// Refused after something was already written: everything is taken back.
class Refused extends Error {}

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

  const from = text(form, "from");
  const done = await db.transaction(async (tx) => {
    await tx.execute(marketingOneAtATime);
    if (spendId === null && text(form, "productId") === "general") {
      if (Number(sum) <= 0) return { error: "Enter the amount spent so far, more than 0." } as const;
      const { general } = await marketingTotals(tx);
      if (general >= 0.005) return { error: `${GENERAL_ADS} are on the list already. Edit the amount there.` } as const;
      await setGeneralAds(tx, Number(sum), me, today);
      return { name: GENERAL_ADS, before: 0, after: Number(sum), fresh: true, taken: 0 } as const;
    }
    if (spendId === null) {
      const productId = text(form, "productId");
      if (!isUuid(productId)) return { error: "Choose the product." } as const;
      if (Number(sum) <= 0) return { error: "Enter the amount spent so far, more than 0." } as const;
      const [product] = await tx
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(eq(products.id, productId));
      if (!product) return { error: "That product no longer exists." } as const;
      const moved = await outOfGeneral(tx, Number(sum), from, me, today);
      if ("error" in moved) return { error: moved.error } as const;
      const [made] = await tx
        .insert(marketingSpend)
        .values({ productId, amount: sum, since, updatedByName: me.name })
        .onConflictDoNothing({ target: marketingSpend.productId })
        .returning({ id: marketingSpend.id });
      if (!made) throw new Refused(`${product.name} is on the list already. Edit its amount there.`);
      await tx.insert(marketingSpendLog).values({
        spendId: made.id,
        day: today,
        before: "0",
        after: sum,
        userId: me.id,
        userName: me.name,
      });
      return { name: product.name, before: 0, after: Number(sum), fresh: true, taken: moved.taken } as const;
    }

    const [line] = await tx
      .select({
        id: marketingSpend.id,
        amount: marketingSpend.amount,
        since: marketingSpend.since,
        productId: marketingSpend.productId,
        name: sql<string>`coalesce(${products.name}, ${GENERAL_ADS})`,
      })
      .from(marketingSpend)
      .leftJoin(products, eq(products.id, marketingSpend.productId))
      .where(eq(marketingSpend.id, spendId))
      .for("update", { of: marketingSpend });
    if (!line) return { error: "That line no longer exists." } as const;
    const moved = Number(line.amount) !== Number(sum);
    if (!moved && line.since === since) {
      return { name: line.name, before: Number(sum), after: Number(sum), fresh: false, taken: 0 } as const;
    }
    const outOf = line.productId
      ? await outOfGeneral(tx, Number(sum) - Number(line.amount), from, me, today)
      : ({ taken: 0 } as const);
    if ("error" in outOf) return { error: outOf.error } as const;
    await tx
      .update(marketingSpend)
      .set({
        amount: sum,
        since: line.productId ? since : null,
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
    return {
      name: line.name,
      before: Number(line.amount),
      after: Number(sum),
      fresh: false,
      taken: outOf.taken,
    } as const;
  }).catch((err) => {
    if (err instanceof Refused) return { error: err.message } as const;
    throw err;
  });
  if ("error" in done) return { error: done.error };

  if (done.fresh || done.before !== done.after) {
    const step = done.after - done.before;
    await audit(me, {
      area: "money",
      action: done.fresh ? "marketing.added" : "marketing.updated",
      subject: done.name,
      summary:
        (done.fresh
          ? `Marketing spend on ${done.name} set to ${formatMoney(done.after)}`
          : `Marketing spend on ${done.name}: ${formatMoney(done.before)} → ${formatMoney(done.after)} (${step > 0 ? "+" : "−"}${formatMoney(Math.abs(step))})`) +
        (done.taken >= 0.005 ? `; ${formatMoney(done.taken)} of it taken out of ${GENERAL_ADS}` : ""),
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// Takes a product off the marketing list, with its history: its spending
// then no longer counts anywhere.
// `back`: the money was spent, only not on this product: it goes (back) to
// the general ads.
export async function deleteMarketingSpend(spendId: string, back = false): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(spendId)) return { error: "That line no longer exists." };
  const { timezone } = await getPrefs();
  const line = await db.transaction(async (tx) => {
    await tx.execute(marketingOneAtATime);
    const [one] = await tx
      .select({
        amount: marketingSpend.amount,
        productId: marketingSpend.productId,
        name: sql<string>`coalesce(${products.name}, ${GENERAL_ADS})`,
      })
      .from(marketingSpend)
      .leftJoin(products, eq(products.id, marketingSpend.productId))
      .where(eq(marketingSpend.id, spendId));
    if (!one) return null;
    const moved = back === true && one.productId !== null;
    if (moved) {
      const { general } = await marketingTotals(tx);
      await setGeneralAds(tx, general + Number(one.amount), me, todayIn(timezone));
    }
    await tx.delete(marketingSpend).where(eq(marketingSpend.id, spendId));
    return { ...one, moved };
  });
  if (!line) return { error: "That line no longer exists." };
  await audit(me, {
    area: "money",
    action: "marketing.deleted",
    subject: line.name,
    summary: `Took ${line.name} off the marketing spend list (it stood at ${formatMoney(line.amount)}${line.moved ? `, now in ${GENERAL_ADS}` : ""})`,
  });
  pagesChanged();
  return { ok: "Deleted." };
}

export type ListLine = {
  // The line as it was typed.
  line: string;
  product?: string;
  before?: number;
  after?: number;
  problem?: string;
};

// A line of a pasted list (or a small CSV): the product's SKU or name, then
// the total spent on it so far, e.g. "LS-01, 1,200" or "Linen Shirt	1200".
const LINE = /^(.+?)(?:\s*[\t,;:|]\s*|\s+)(?:AED\s*)?([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:AED)?$/i;

// A whole list of products at once: what has been spent on each so far.
// `save` false only checks it (which product each line is, and how its
// figure changes); true saves every line that was understood, each change
// in the product's history like one typed in by hand. With general ads on
// the list, `from` says where the rises come from, as for one product.
export async function marketingFromList(
  typed: string,
  save: boolean,
  from = "",
): Promise<{ lines: ListLine[]; saved?: number; error?: string }> {
  const me = await requireOwner();
  const raw = String(typed ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/"/g, "").trim())
    .filter(Boolean);
  // A heading on top ("SKU, Amount") is not a line.
  if (raw.length > 0 && !/\d/.test(raw[0])) raw.shift();
  if (raw.length === 0) return { lines: [], error: "Paste a list first: one product on each line." };
  if (raw.length > 500) return { lines: [], error: "That is a long list: paste up to 500 lines at a time." };

  const [items, spends] = await Promise.all([
    db.execute<{ id: string; name: string; sku: string | null; skus: string[] | null }>(sql`
      select p.id, p.name, p.sku, array_agg(v.sku) filter (where v.sku is not null) as skus
      from products p left join variants v on v.product_id = p.id
      group by p.id, p.name, p.sku`),
    db.select({ productId: marketingSpend.productId, amount: marketingSpend.amount }).from(marketingSpend),
  ]);
  const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const byKey = new Map<string, { id: string; name: string }>();
  // A product's own code first, then its name, then the code of one of its
  // sizes and colors.
  for (const item of items) for (const sku of item.skus ?? []) byKey.set(key(sku), item);
  for (const item of items) byKey.set(key(item.name), item);
  for (const item of items) if (item.sku) byKey.set(key(item.sku), item);
  const was = new Map(spends.map((one) => [one.productId, Number(one.amount)]));

  const seen = new Set<string>();
  const found: { id: string; name: string; after: number }[] = [];
  const lines: ListLine[] = raw.map((line) => {
    const match = LINE.exec(line);
    if (!match) return { line, problem: "No amount at the end of the line." };
    const item = byKey.get(key(match[1].replace(/[\t,;:|]+$/, "")));
    if (!item) return { line, problem: `No product with the SKU or name “${match[1].trim()}”.` };
    const after = Number(match[2].replace(/,/g, ""));
    if (!Number.isFinite(after) || after < 0 || after > 99_999_999)
      return { line, product: item.name, problem: "That amount can't be right." };
    if (seen.has(item.id)) return { line, product: item.name, problem: "This product is on the list twice." };
    seen.add(item.id);
    const before = was.get(item.id) ?? 0;
    if (!was.has(item.id) && after <= 0)
      return { line, product: item.name, problem: "Nothing spent on it: leave it out." };
    found.push({ id: item.id, name: item.name, after });
    return { line, product: item.name, before, after };
  });
  if (!save) return { lines };
  if (found.length === 0) return { lines, error: "No line could be saved." };

  const { timezone } = await getPrefs();
  const today = todayIn(timezone);
  const changes: string[] = [];
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(marketingOneAtATime);
    const nowRows = await tx
      .select({ productId: marketingSpend.productId, amount: marketingSpend.amount })
      .from(marketingSpend);
    const now = new Map(nowRows.map((one) => [one.productId, Number(one.amount)]));
    // What the list adds in all (a product that goes down gives back).
    const raised = found.reduce((sum, one) => sum + one.after - (now.get(one.id) ?? 0), 0);
    const outOf = await outOfGeneral(tx, raised, from, me, today);
    if ("error" in outOf) return { error: outOf.error } as const;
    if (outOf.taken >= 0.005) changes.push(`${formatMoney(outOf.taken)} out of ${GENERAL_ADS}`);
    for (const one of found) {
      const [line] = await tx
        .select({ id: marketingSpend.id, amount: marketingSpend.amount })
        .from(marketingSpend)
        .where(eq(marketingSpend.productId, one.id))
        .for("update");
      const value = one.after.toFixed(2);
      if (!line) {
        const [made] = await tx
          .insert(marketingSpend)
          .values({ productId: one.id, amount: value, updatedByName: me.name })
          .returning({ id: marketingSpend.id });
        await tx.insert(marketingSpendLog).values({
          spendId: made.id, day: today, before: "0", after: value, userId: me.id, userName: me.name,
        });
        changes.push(`${one.name} ${formatMoney(one.after)}`);
      } else if (Math.abs(Number(line.amount) - one.after) >= 0.005) {
        await tx
          .update(marketingSpend)
          .set({ amount: value, updatedByName: me.name, updatedAt: new Date() })
          .where(eq(marketingSpend.id, line.id));
        await tx.insert(marketingSpendLog).values({
          spendId: line.id, day: today, before: line.amount, after: value, userId: me.id, userName: me.name,
        });
        changes.push(`${one.name} ${formatMoney(line.amount)} → ${formatMoney(one.after)}`);
      }
    }
    return { taken: outOf.taken } as const;
  });
  if ("error" in outcome) return { lines, error: outcome.error };
  const saved = changes.length - (outcome.taken >= 0.005 ? 1 : 0);
  if (changes.length > 0) {
    await audit(me, {
      area: "money",
      action: "marketing.list",
      subject: `${saved} ${saved === 1 ? "product" : "products"}`,
      summary: `Marketing spend from a list: ${changes.join("; ")}`.slice(0, 2000),
    });
  }
  pagesChanged();
  return { lines, saved };
}
