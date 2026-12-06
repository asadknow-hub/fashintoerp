"use server";

import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { deliveryCompanies, deliveryReceipts, payoutLines, payouts, riderHandovers } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { formatMoney, isUuid, plainNumber } from "@/lib/format";
import { type MoneyLine, type OrderLine, worked } from "@/lib/payout-math";
import { openPayout } from "@/lib/payouts";

// Closing a payout, undoing the newest one, and the lists behind a closed
// one. Only Owners and the System Admin.

class Refused extends Error {}
const chunks = <T>(rows: T[], size = 500) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
// One payout is closed or undone at a time.
const oneAtATime = sql`select pg_advisory_xact_lock(hashtext('payouts'))`;

// "Close payout": everything that has come in since the last payout is
// counted, with the marketing total typed in, and kept as it is now.
// `seen` is what the page showed: if the figures moved since, nothing is
// closed and the person is asked to look again.
export async function closePayout(input: {
  marketingTotal: string;
  seen: string;
  note?: string;
}): Promise<ActionState> {
  const user = await requireOwner();
  const typed = plainNumber(String(input?.marketingTotal ?? "").trim());
  const total = typed === "" ? NaN : Number(typed);
  if (!Number.isFinite(total) || total < 0 || total > 99_999_999) {
    return { error: "Enter the total marketing spent until now (0 if nothing was spent)." };
  }
  const marketingTotal = Math.round(total * 100) / 100;
  const note = String(input?.note ?? "").trim().slice(0, 300) || null;

  let closed: { number: number; profit: number; received: number } | null = null;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(oneAtATime);
      const open = await openPayout(tx);
      if (open.seen !== String(input?.seen ?? "")) {
        throw new Refused("The figures changed since this page was opened. Check them and close the payout again.");
      }
      if (open.statements.length === 0 && open.handovers.length === 0) {
        throw new Refused("No money has come in since the last payout, so there is nothing to close.");
      }
      if (marketingTotal < open.marketingBefore - 0.005) {
        throw new Refused(
          `The marketing total can't be less than at the last payout (${formatMoney(open.marketingBefore)}). ` +
            "Enter the total spent until now, not only what was spent since.",
        );
      }
      const sums = worked(open.totals, marketingTotal, open.marketingBefore);
      const [made] = await tx
        .insert(payouts)
        .values({
          number: open.number,
          companyMoney: open.totals.companyMoney.toFixed(2),
          riderMoney: open.totals.riderMoney.toFixed(2),
          refunds: open.totals.refunds.toFixed(2),
          marketingTotal: marketingTotal.toFixed(2),
          marketingBefore: open.marketingBefore.toFixed(2),
          stockUsed: open.totals.stockUsed.toFixed(2),
          stockBack: open.totals.stockBack.toFixed(2),
          profit: sums.profit.toFixed(2),
          orders: open.totals.orders,
          pieces: open.totals.pieces,
          unknownPieces: open.totals.unknownPieces,
          note,
          closedBy: user.id,
          closedByName: user.name,
        })
        .returning({ id: payouts.id });

      for (const part of chunks(open.statements.map((line) => line.id))) {
        await tx.update(deliveryReceipts).set({ payoutId: made.id }).where(inArray(deliveryReceipts.id, part));
      }
      for (const part of chunks(open.handovers.map((line) => line.id))) {
        await tx.update(riderHandovers).set({ payoutId: made.id }).where(inArray(riderHandovers.id, part));
      }
      const lines = [
        ...open.used.map((line) => ({ kind: "used" as const, line })),
        ...open.back.map((line) => ({ kind: "back" as const, line })),
        ...open.refunds.map((line) => ({ kind: "refund" as const, line })),
      ];
      for (const part of chunks(lines)) {
        await tx.insert(payoutLines).values(
          part.map(({ kind, line }) => ({
            payoutId: made.id,
            kind,
            orderId: line.orderId,
            orderName: line.order,
            customer: line.customer,
            via: line.via,
            pieces: line.pieces,
            unknownPieces: line.unknownPieces,
            amount: line.amount.toFixed(2),
            backSeen: line.backSeen.toFixed(2),
          })),
        );
      }
      closed = { number: open.number, profit: sums.profit, received: sums.received };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const done = closed as { number: number; profit: number; received: number } | null;
  if (done) {
    await audit(user, {
      area: "money",
      action: "payout.closed",
      subject: `Payout ${done.number}`,
      summary:
        `Closed payout ${done.number}: ${formatMoney(done.received)} received, ` +
        `${done.profit < 0 ? "loss" : "profit"} ${formatMoney(Math.abs(done.profit))} ` +
        `(marketing total ${formatMoney(marketingTotal)})`,
    });
  }
  pagesChanged();
  return { ok: "Payout closed." };
}

// "Undo" on the newest payout: it is taken out, and everything it counted
// is open again, as if it had not been closed. Older ones can't be undone,
// because the ones after them were worked out from them.
export async function undoPayout(payoutId: string): Promise<ActionState> {
  const user = await requireOwner();
  if (!isUuid(String(payoutId))) return { error: "That payout no longer exists." };
  let gone: { number: number; profit: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(oneAtATime);
      const [last] = await tx
        .select({ id: payouts.id, number: payouts.number, profit: payouts.profit })
        .from(payouts)
        .orderBy(desc(payouts.number))
        .limit(1);
      if (!last) throw new Refused("That payout no longer exists.");
      if (last.id !== payoutId) {
        throw new Refused(`Only the newest payout (Payout ${last.number}) can be undone.`);
      }
      // Its statements, handovers and lines are let go by the database.
      await tx.delete(payouts).where(eq(payouts.id, payoutId));
      gone = { number: last.number, profit: last.profit };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const done = gone as { number: number; profit: string } | null;
  if (done) {
    await audit(user, {
      area: "money",
      action: "payout.undone",
      subject: `Payout ${done.number}`,
      summary: `Undid payout ${done.number} (it showed ${formatMoney(done.profit)}): what it counted is open again`,
    });
  }
  pagesChanged();
  return { ok: "Payout undone." };
}

export type PayoutReport = {
  statements: MoneyLine[];
  handovers: MoneyLine[];
  used: OrderLine[];
  back: OrderLine[];
  refunds: OrderLine[];
};

// What a closed payout counted: the money that came in, and its orders.
export async function payoutReport(payoutId: string): Promise<PayoutReport | null> {
  await requireOwner();
  if (!isUuid(String(payoutId))) return null;
  const [statementRows, handoverRows, lineRows] = await Promise.all([
    db
      .select({
        id: deliveryReceipts.id,
        invoiceNo: deliveryReceipts.invoiceNo,
        company: deliveryCompanies.name,
        day: deliveryReceipts.receivedOn,
        amount: sql<string>`coalesce(${deliveryReceipts.receivedAmount}, ${deliveryReceipts.statedTotal})`,
      })
      .from(deliveryReceipts)
      .innerJoin(deliveryCompanies, eq(deliveryCompanies.id, deliveryReceipts.companyId))
      .where(eq(deliveryReceipts.payoutId, payoutId))
      .orderBy(asc(deliveryReceipts.receivedOn), asc(deliveryReceipts.receivedAt)),
    db
      .select()
      .from(riderHandovers)
      .where(eq(riderHandovers.payoutId, payoutId))
      .orderBy(asc(riderHandovers.day), asc(riderHandovers.confirmedAt)),
    db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutId, payoutId))
      .orderBy(asc(payoutLines.orderName)),
  ]);
  const of = (kind: "used" | "back" | "refund"): OrderLine[] =>
    lineRows
      .filter((row) => row.kind === kind)
      .map((row) => ({
        orderId: row.orderId,
        order: row.orderName,
        customer: row.customer,
        via: row.via,
        pieces: row.pieces,
        unknownPieces: row.unknownPieces,
        amount: Number(row.amount),
        backSeen: Number(row.backSeen),
      }));
  return {
    statements: statementRows.map((row) => ({
      id: row.id,
      name: `Statement ${row.invoiceNo}`,
      from: row.company,
      day: row.day,
      amount: Number(row.amount),
      href: `/accounts/receipts/${row.id}`,
    })),
    handovers: handoverRows.map((row) => ({
      id: row.id,
      name: `Cash from ${row.riderName}`,
      from: `given to ${row.toName}`,
      day: row.day,
      amount: Number(row.amount),
      href: null,
    })),
    used: of("used"),
    back: of("back"),
    refunds: of("refund"),
  };
}
