"use server";

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { pagesChanged } from "@/lib/changed";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { bills, products, recurringCosts, stockPurchases, transactions, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { amount, formatMoney, isUuid, text } from "@/lib/format";
import { moneyPeople } from "@/lib/in-hand";
import { makeRecurringBills } from "@/lib/recurring";
import { isPayKind, type SpendKind, spendKind } from "@/lib/spend-kinds";
import { getPrefs } from "@/lib/settings";

// Accounts: paying (a bill, a stock purchase, all of it or a part, or
// anything else), money received, and the bills themselves. Only Owners
// and the System Admin.

class Refused extends Error {}

const FROM_PAYOUT =
  "This was paid straight from a payout. To undo it, remove that payout on the Payouts page.";

const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const realDay = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day + "T00:00:00Z").toISOString().slice(0, 10) === day;

const cents = (value: number) => Math.round(value * 100) / 100;

// "Pay": what was paid (a bill, a stock purchase, something else) or what
// came in, how much, on which day and by which owner. A bill can be paid in
// parts, never more than is left on it.
export async function savePayment(
  lineId: string | null,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireOwner();
  if (lineId !== null && !isUuid(String(lineId))) return { error: "That line no longer exists." };
  const { timezone } = await getPrefs();

  const what = text(form, "pay");
  const [kind, ref = ""] = what.split(":");
  if (!["bill", "stock", "other", "in", "owner"].includes(kind) || ((kind === "bill" || kind === "stock") && !isUuid(ref))) {
    return { error: "Choose what you pay." };
  }
  const day = text(form, "day");
  if (!realDay(day)) return { error: "Choose the date." };
  if (day > todayIn(timezone)) return { error: "The date can't be in the future." };
  const typed = text(form, "amount");
  const sum = amount(form, "amount");
  if (typed === "" || sum === null || Number(sum) <= 0) return { error: "Enter the amount, more than 0." };
  // Money that came in: of the business, or an owner's own (kind "personal":
  // it is no income, see Reports).
  const incoming = kind === "in" || kind === "owner";
  const typedPurpose = text(form, "purpose").slice(0, 200);
  if ((kind === "other" || incoming) && !typedPurpose) return { error: "Say what it was for." };
  const typedKind = text(form, "kind");
  if (kind === "other" && !isPayKind(typedKind)) return { error: "Choose what kind of spending it is." };

  const byId = text(form, "by");
  if (!isUuid(byId)) return { error: "Choose who paid." };

  let done: { purpose: string; left: number | null; total: number | null; by: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const [line] = lineId
        ? await tx
            .select({ byUserId: transactions.byUserId, payoutId: transactions.payoutId })
            .from(transactions)
            .where(eq(transactions.id, lineId))
            .for("update")
        : [null];
      if (lineId && !line) throw new Refused("That line no longer exists.");
      if (line?.payoutId) throw new Refused(FROM_PAYOUT);
      // An Owner or the System Admin; a line by someone else keeps them.
      const owners = await moneyPeople(tx);
      let by = owners.find((one) => one.id === byId);
      if (!by && line?.byUserId === byId) {
        [by] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, byId));
      }
      if (!by) throw new Refused("Choose an Owner: only they hold the money.");

      let purpose = typedPurpose;
      let category: SpendKind = kind === "other" && isPayKind(typedKind)
          ? typedKind
          : kind === "stock"
            ? "stock"
            : kind === "owner"
              ? "personal"
              : "misc";
      let total: number | null = null;
      let left: number | null = null;
      if (kind === "bill" || kind === "stock") {
        // One payment of a bill at a time, so two can't both take what is left.
        const [bill] =
          kind === "bill"
            ? await tx
                .select({ name: bills.name, total: bills.total, category: bills.category })
                .from(bills)
                .where(eq(bills.id, ref))
                .for("update")
            : await tx
                .select({
                  name: sql<string>`'Stock: ' || ${products.name}
                    || case when coalesce(${stockPurchases.note}, '') <> '' then ' · ' || ${stockPurchases.note} else '' end
                    || ' (' || ${stockPurchases.units} || ' pcs)'`,
                  total: stockPurchases.totalCost,
                  category: sql<string>`'stock'`,
                })
                .from(stockPurchases)
                .innerJoin(products, eq(products.id, stockPurchases.productId))
                .where(eq(stockPurchases.id, ref))
                .for("update", { of: stockPurchases });
        if (!bill) throw new Refused("That bill no longer exists. Close this and open it again.");
        if (bill.total === null || Number(bill.total) <= 0) {
          throw new Refused("This stock purchase has no amount yet: type what it cost on the product page first.");
        }
        const column = kind === "bill" ? transactions.billId : transactions.stockPurchaseId;
        const [{ paid }] = await tx
          .select({ paid: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
          .from(transactions)
          .where(and(eq(column, ref), lineId ? ne(transactions.id, lineId) : undefined));
        total = Number(bill.total);
        const open = cents(total - Number(paid));
        if (Number(sum) > open + 0.005) {
          throw new Refused(
            open > 0
              ? `Only ${formatMoney(open)} is left to pay on this bill. Enter that or less.`
              : "This bill is paid in full already.",
          );
        }
        left = cents(open - Number(sum));
        purpose = bill.name.slice(0, 200);
        category = bill.category as SpendKind;
      }

      const values = {
        day,
        direction: incoming ? "in" : "out",
        amount: sum,
        purpose,
        byUserId: by.id,
        byName: by.name,
        billId: kind === "bill" ? ref : null,
        stockPurchaseId: kind === "stock" ? ref : null,
        category,
      } as const;
      if (lineId) {
        await tx.update(transactions).set(values).where(eq(transactions.id, lineId));
      } else {
        await tx.insert(transactions).values({ ...values, createdBy: user.id });
      }
      done = { purpose, left, total, by: by.name };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const saved = done as { purpose: string; left: number | null; total: number | null; by: string } | null;
  if (!saved) return { error: "It could not be saved. Try again." };
  await audit(user, {
    area: "money",
    action: lineId ? "money.changed" : "money.added",
    subject: saved.purpose,
    summary:
      `${lineId ? "Changed a line in the accounts" : "Added to the accounts"}: ` +
      (incoming
        ? `${kind === "owner" ? "an owner's own money in" : "money in"} ${formatMoney(sum)} for ${saved.purpose}`
        : `paid ${formatMoney(sum)} for ${saved.purpose}`) +
      (saved.total !== null
        ? ` (${saved.left && saved.left > 0 ? `${formatMoney(saved.left)} left of ${formatMoney(saved.total)}` : "paid in full"})`
        : "") +
      `, by ${saved.by}, on ${day}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

export async function deleteTransaction(transactionId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(transactionId))) return { error: "That line no longer exists." };
  const [line] = await db
    .select({ payoutId: transactions.payoutId })
    .from(transactions)
    .where(eq(transactions.id, transactionId));
  if (line?.payoutId) return { error: FROM_PAYOUT };
  const [gone] = await db
    .delete(transactions)
    .where(and(eq(transactions.id, transactionId), isNull(transactions.payoutId)))
    .returning({
      day: transactions.day,
      direction: transactions.direction,
      amount: transactions.amount,
      purpose: transactions.purpose,
      byName: transactions.byName,
    });
  if (gone) {
    await audit(user, {
      area: "money",
      action: "money.deleted",
      subject: gone.purpose,
      summary: `Deleted from the accounts: ${gone.direction === "in" ? "money in" : "money out"} ${formatMoney(gone.amount)} for ${gone.purpose}, by ${gone.byName}, on ${gone.day}`,
    });
  }
  pagesChanged();
  return { ok: "Deleted." };
}

// A bill to pay (rent, packaging, a supplier's invoice…): its name, total
// and day. Its total can't go below what is paid on it already.
export async function saveBill(billId: string | null, _state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  if (billId !== null && !isUuid(String(billId))) return { error: "That bill no longer exists." };
  const name = text(form, "name").replace(/\s+/g, " ").slice(0, 120);
  if (!name) return { error: "Give the bill a name." };
  const typed = text(form, "total");
  const total = amount(form, "total");
  if (typed === "" || total === null || Number(total) <= 0) return { error: "Enter the bill's total, more than 0." };
  const day = text(form, "day");
  if (!realDay(day)) return { error: "Choose the date of the bill." };
  const category = text(form, "kind");
  if (!isPayKind(category)) return { error: "Choose what kind of bill it is." };

  let before: { name: string; total: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      if (!billId) {
        await tx.insert(bills).values({ name, total, day, category, createdBy: user.id, createdByName: user.name });
        return;
      }
      const [was] = await tx
        .select({ name: bills.name, total: bills.total })
        .from(bills)
        .where(eq(bills.id, billId))
        .for("update");
      if (!was) throw new Refused("That bill no longer exists.");
      const [{ paid }] = await tx
        .select({ paid: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
        .from(transactions)
        .where(eq(transactions.billId, billId));
      if (Number(total) < Number(paid) - 0.005) {
        throw new Refused(`${formatMoney(paid)} is paid on this bill already: the total can't be less.`);
      }
      await tx.update(bills).set({ name, total, day, category }).where(eq(bills.id, billId));
      // Its payments count where the bill now does.
      await tx.update(transactions).set({ category }).where(eq(transactions.billId, billId));
      before = was;
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const was = before as { name: string; total: string } | null;
  await audit(user, {
    area: "money",
    action: billId ? "bill.changed" : "bill.added",
    subject: name,
    summary: was
      ? `Changed a bill: ${was.name} (${formatMoney(was.total)}) → ${name} (${formatMoney(total)}), dated ${day}`
      : `Added a bill to pay: ${name}, ${formatMoney(total)}, dated ${day}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// A bill typed by mistake. One with payments stays: they are deleted first.
export async function deleteBill(billId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(billId))) return { error: "That bill no longer exists." };
  let gone: { name: string; total: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const [bill] = await tx
        .select({ name: bills.name, total: bills.total })
        .from(bills)
        .where(eq(bills.id, billId))
        .for("update");
      if (!bill) return;
      const [{ payments }] = await tx
        .select({ payments: sql<number>`count(*)::int` })
        .from(transactions)
        .where(eq(transactions.billId, billId));
      if (payments > 0) {
        throw new Refused(
          `This bill has ${payments === 1 ? "a payment" : `${payments} payments`}. Delete ${payments === 1 ? "it" : "them"} first.`,
        );
      }
      await tx.delete(bills).where(eq(bills.id, billId));
      gone = bill;
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const bill = gone as { name: string; total: string } | null;
  if (bill) {
    await audit(user, {
      area: "money",
      action: "bill.deleted",
      subject: bill.name,
      summary: `Deleted a bill: ${bill.name} (${formatMoney(bill.total)})`,
    });
  }
  pagesChanged();
  return { ok: "Deleted." };
}

// A cost that comes back every month: its name, amount, kind and day of
// the month. It is a bill to pay each month from this month on. A change
// counts from the next bill it makes; the bills made already stay as they are.
export async function saveRecurring(
  recurringId: string | null,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireOwner();
  if (recurringId !== null && !isUuid(String(recurringId))) return { error: "That recurring cost no longer exists." };
  const name = text(form, "name").replace(/\s+/g, " ").slice(0, 120);
  if (!name) return { error: "Give it a name, for example: Shopify." };
  const typed = text(form, "amount");
  const each = amount(form, "amount");
  if (typed === "" || each === null || Number(each) <= 0) return { error: "Enter what it costs each month, more than 0." };
  const category = text(form, "kind");
  if (!isPayKind(category)) return { error: "Choose what kind of cost it is." };
  const dayOfMonth = Number(text(form, "dayOfMonth"));
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
    return { error: "Choose the day of the month it is due (1 to 28)." };
  }
  const { timezone } = await getPrefs();
  const starts = todayIn(timezone).slice(0, 8) + "01";

  let before: { name: string; amount: string } | null = null;
  try {
    if (!recurringId) {
      await db.insert(recurringCosts).values({
        name,
        amount: each,
        category,
        dayOfMonth,
        starts,
        createdBy: user.id,
        createdByName: user.name,
      });
    } else {
      const [was] = await db
        .select({ name: recurringCosts.name, amount: recurringCosts.amount })
        .from(recurringCosts)
        .where(eq(recurringCosts.id, recurringId));
      if (!was) throw new Refused("That recurring cost no longer exists.");
      await db.update(recurringCosts).set({ name, amount: each, category, dayOfMonth }).where(eq(recurringCosts.id, recurringId));
      before = was;
    }
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  await makeRecurringBills(timezone);
  const was = before as { name: string; amount: string } | null;
  await audit(user, {
    area: "money",
    action: recurringId ? "recurring.changed" : "recurring.added",
    subject: name,
    summary: was
      ? `Changed a monthly cost: ${was.name} (${formatMoney(was.amount)}) → ${name} (${formatMoney(each)} a month, due on day ${dayOfMonth})`
      : `Added a monthly cost: ${name}, ${formatMoney(each)} a month, due on day ${dayOfMonth}, ${spendKind(category).label}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Stop a recurring cost (it makes no more bills; the ones made stay), or
// start it again from this month.
export async function stopRecurring(recurringId: string, stop: boolean): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(recurringId))) return { error: "That recurring cost no longer exists." };
  const { timezone } = await getPrefs();
  const thisMonth = todayIn(timezone).slice(0, 7);
  const lastMonth = (() => {
    const [y, m] = thisMonth.split("-").map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  })();
  const [cost] = await db
    .update(recurringCosts)
    .set(
      stop
        ? { stoppedAt: new Date() }
        : // Started again: from this month, not the months it was stopped.
          { stoppedAt: null, madeUntil: sql`greatest(coalesce(${recurringCosts.madeUntil}, ''), ${lastMonth})` },
    )
    .where(eq(recurringCosts.id, recurringId))
    .returning({ name: recurringCosts.name });
  if (!cost) return { error: "That recurring cost no longer exists." };
  if (!stop) await makeRecurringBills(timezone);
  await audit(user, {
    area: "money",
    action: stop ? "recurring.stopped" : "recurring.started",
    subject: cost.name,
    summary: stop ? `Stopped the monthly cost ${cost.name}` : `Started the monthly cost ${cost.name} again`,
  });
  pagesChanged();
  return { ok: stop ? "Stopped." : "Started again." };
}

// A recurring cost made by mistake: it goes, with its bills that have
// nothing paid on them. Bills with a payment stay, as ordinary bills.
export async function deleteRecurring(recurringId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(recurringId))) return { error: "That recurring cost no longer exists." };
  const gone = await db.transaction(async (tx) => {
    const [cost] = await tx
      .select({ name: recurringCosts.name, amount: recurringCosts.amount })
      .from(recurringCosts)
      .where(eq(recurringCosts.id, recurringId))
      .for("update");
    if (!cost) return null;
    await tx.execute(sql`
      delete from bills b
      where b.recurring_id = ${recurringId}
        and not exists (select 1 from transactions t where t.bill_id = b.id)`);
    await tx.delete(recurringCosts).where(eq(recurringCosts.id, recurringId));
    return cost;
  });
  if (gone) {
    await audit(user, {
      area: "money",
      action: "recurring.deleted",
      subject: gone.name,
      summary: `Deleted the monthly cost ${gone.name} (${formatMoney(gone.amount)} a month), and its bills with nothing paid`,
    });
  }
  pagesChanged();
  return { ok: "Deleted." };
}
