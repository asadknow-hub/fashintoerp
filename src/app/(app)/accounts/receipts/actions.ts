"use server";

import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { pagesChanged } from "@/lib/changed";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import {
  auditLog,
  deliveryCompanies,
  deliveryReceiptLines,
  deliveryReceipts,
  orderItems,
  orders,
} from "@/db/schema";
import { audit } from "@/lib/audit";
import { isOurUrl, removeFile } from "@/lib/media";
import { paidOnFirstOrderIs, undoExchange } from "@/lib/held-pieces";
import { requireUser } from "@/lib/auth";
import { formatMoney, isUuid } from "@/lib/format";
import {
  judge,
  type Judged,
  kindOf,
  nameOf,
  orderFor,
  ordersByRef,
  type OrderSide,
} from "@/lib/receipts";
import { getPrefs } from "@/lib/settings";

const NOT_FOR_STAFF = { error: "Only an Owner or the System Admin can do this." };

// Lists of values are sent to the database in pieces of this many rows.
const chunks = <T,>(rows: T[], size = 400) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, index) =>
    rows.slice(index * size, (index + 1) * size),
  );

type Judgement = {
  line: typeof deliveryReceiptLines.$inferSelect;
  order: OrderSide | undefined;
} & Judged;

// Does to the orders what the judged lines call for, stamps each line with
// what it turned out to be, and writes each changed order's history. Used
// when a whole statement is accepted, and when one line of an accepted
// statement is given its order afterwards.
async function applyJudged(
  tx: Tx,
  receipt: { companyId: string; invoiceNo: string },
  judged: Judgement[],
  timezone: string,
  user: { id: string; name: string },
) {
  // The day a step is dated: the day on the statement (at noon, in the
  // business's time zone), never before the order was taken or after now.
  const dated = (day: SQL, created: SQL) =>
    sql`least(now(), greatest(${created}, coalesce((${day}::date + time '12:00') at time zone ${timezone}, now())))`;

  const delivered = judged.filter((row) => row.order && row.fix.deliver);
  for (const part of chunks(delivered)) {
    await tx.execute(sql`
      update orders o set
        status = 'delivered',
        portal_at = coalesce(o.portal_at, ${dated(sql`v.day`, sql`o.created_at`)}),
        dispatched_at = coalesce(o.dispatched_at, ${dated(sql`v.day`, sql`o.created_at`)}),
        delivered_at = coalesce(o.delivered_at, ${dated(sql`v.day`, sql`o.created_at`)}),
        delivery_company_id = ${receipt.companyId},
        delivery_charge = v.charge,
        cod_amount = coalesce(v.cod, o.cod_amount),
        payment = case when v.cod > 0 then 'cod' else o.payment end
      from (values ${sql.join(
        part.map(
          (row) =>
            sql`(${row.order!.id}::uuid, ${row.line.day}::text, ${row.fix.deliveryCharge ?? row.line.charges}::numeric, ${row.fix.codAmount ?? null}::numeric)`,
        ),
        sql`, `,
      )}) as v(id, day, charge, cod)
      where o.id = v.id`);
  }

  const cancelled = judged.filter((row) => row.order && row.fix.cancel);
  for (const part of chunks(cancelled)) {
    await tx.execute(sql`
      update orders o set
        status = 'cancelled',
        cancelled_at = ${dated(sql`v.day`, sql`o.created_at`)},
        cancel_fee = v.fee,
        portal_at = coalesce(o.portal_at, ${dated(sql`v.day`, sql`o.created_at`)}),
        dispatched_at = coalesce(o.dispatched_at, ${dated(sql`v.day`, sql`o.created_at`)}),
        delivery_company_id = coalesce(o.delivery_company_id, ${receipt.companyId})
      from (values ${sql.join(
        part.map(
          (row) => sql`(${row.order!.id}::uuid, ${row.line.day}::text, ${row.fix.cancelFee ?? null}::numeric)`,
        ),
        sql`, `,
      )}) as v(id, day, fee)
      where o.id = v.id`);
    // The parcel is on its way back: every piece is awaited.
    await tx
      .update(orderItems)
      .set({ backState: null, backAt: null })
      .where(
        and(
          inArray(
            orderItems.orderId,
            part.map((row) => row.order!.id),
          ),
          sql`${orderItems.backState} in ('none', 'kept')`,
        ),
      );
    // A cancelled exchange brings nothing back from the order it replaced.
    const exchanges = await tx
      .select({ id: orders.id, replaced: orders.exchangeOfId })
      .from(orders)
      .where(
        and(
          inArray(
            orders.id,
            part.map((row) => row.order!.id),
          ),
          isNotNull(orders.exchangeOfId),
        ),
      );
    for (const exchange of exchanges) {
      if (exchange.replaced) await undoExchange(tx, exchange.id, exchange.replaced);
    }
  }

  // An order already in the right state, with a figure that differs.
  const corrected = judged.filter(
    (row) => row.order && row.verdict === "differs" && !row.fix.deliver && !row.fix.cancel,
  );
  for (const part of chunks(corrected)) {
    await tx.execute(sql`
      update orders o set
        delivery_charge = coalesce(v.charge, o.delivery_charge),
        -- (an order returned in part: what comes back follows what was paid)
        return_amount = case
          when v.cod is not null and o.exchange_of_id is null
            and o.status = 'returned' and o.return_amount is not null then
            least(
              greatest(
                v.cod - ((case when o.payment = 'cod' then o.cod_amount else o.total end) - o.return_amount),
                0
              ),
              v.cod
            )
          else o.return_amount end,
        cod_amount = coalesce(v.cod, o.cod_amount),
        payment = case when v.cod > 0 then 'cod' else o.payment end,
        cancel_fee = case when v.fee_given then v.fee else o.cancel_fee end,
        return_charge = coalesce(v.back, o.return_charge)
      from (values ${sql.join(
        part.map(
          (row) =>
            sql`(${row.order!.id}::uuid, ${row.fix.deliveryCharge ?? null}::numeric, ${row.fix.codAmount ?? null}::numeric, ${row.fix.cancelFee !== undefined}::boolean, ${row.fix.cancelFee ?? null}::numeric, ${row.fix.returnCharge ?? null}::numeric)`,
        ),
        sql`, `,
      )}) as v(id, charge, cod, fee_given, fee, back)
      where o.id = v.id`);
  }
  // A corrected COD is also what a return of an exchange made for that
  // order gives back.
  for (const row of judged) {
    if (!row.order || row.fix.codAmount === undefined || row.order.exchangeOfId) continue;
    await paidOnFirstOrderIs(tx, row.order.id, row.fix.codAmount);
  }

  for (const part of chunks(judged)) {
    await tx.execute(sql`
      update delivery_receipt_lines l set outcome = v.outcome, note = v.note, order_id = v.order_id
      from (values ${sql.join(
        part.map(
          (row) =>
            sql`(${row.line.id}::uuid, ${row.verdict}::text, ${row.notes.join(" ") || null}::text, ${row.order?.id ?? null}::uuid)`,
        ),
        sql`, `,
      )}) as v(id, outcome, note, order_id)
      where l.id = v.id`);
  }
  // One line in the record for every order that was changed, so each
  // order's own history says where the change came from.
  const changed = [...delivered, ...cancelled, ...corrected];
  for (const part of chunks(changed)) {
    await tx.insert(auditLog).values(
      part.map((row) => ({
        userId: user.id,
        userName: user.name,
        area: "orders",
        action: row.fix.deliver
          ? "order.delivered"
          : row.fix.cancel
            ? "order.cancelled"
            : "order.delivery_updated",
        subject: `Order ${nameOf(row.order!)}`,
        summary: (
          (row.fix.deliver
            ? `Marked as delivered from delivery statement ${receipt.invoiceNo}, delivery charge ${formatMoney(row.fix.deliveryCharge ?? row.line.charges)}`
            : row.fix.cancel
              ? `Marked as cancelled from delivery statement ${receipt.invoiceNo}` +
                (row.fix.cancelFee ? `, ${formatMoney(row.fix.cancelFee)} charged for the opened parcel` : "") +
                "; its pieces are on their way back"
              : `Corrected from delivery statement ${receipt.invoiceNo}`) +
          (row.verdict === "differs" ? `. ${row.notes.join(" ")}` : "")
        ).slice(0, 1000),
        orderId: row.order!.id,
      })),
    );
  }
  return { delivered: delivered.length, cancelled: cancelled.length };
}

// "Accept" on a statement that was uploaded and checked. In one go:
//   - orders the delivery company says are done, and the system did not know
//     yet, are marked (delivered with their charge, or cancelled with their
//     opened-parcel charge);
//   - where a figure differs, theirs is taken (it is what they pay) and the
//     line keeps a note of what it was;
//   - every line is stamped with what it turned out to be, and from now on
//     counts as settled.
// Lines that need a person (an order that is not in the system, one the two
// sides disagree about) are left alone and stay marked "to check".
export async function acceptReceipt(receiptId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(receiptId))) return { error: "That statement no longer exists." };
  const { timezone } = await getPrefs();

  type Done = { invoiceNo: string; lines: number; marked: number; corrected: number; toCheck: number; total: string };
  let done: Done | null = null;
  try {
    await db.transaction(async (tx) => {
      const [receipt] = await tx
        .select()
        .from(deliveryReceipts)
        .where(eq(deliveryReceipts.id, receiptId))
        .for("update");
      if (!receipt) throw new Refused("That statement no longer exists.");
      if (receipt.acceptedAt) throw new Refused("This statement was already accepted.");
      const lines = await tx
        .select()
        .from(deliveryReceiptLines)
        .where(eq(deliveryReceiptLines.receiptId, receiptId))
        .orderBy(deliveryReceiptLines.sr);

      // The orders are held still while they are compared and changed.
      const found = await ordersByRef(
        tx,
        lines.map((line) => line.linkedRef ?? line.ref),
        true,
      );
      const orderIds = [...found.values()].map((order) => order.id);
      // Lines of statements accepted earlier, for the same orders.
      const before = orderIds.length
        ? await tx
            .select({
              orderId: deliveryReceiptLines.orderId,
              status: deliveryReceiptLines.status,
              invoiceNo: deliveryReceipts.invoiceNo,
            })
            .from(deliveryReceiptLines)
            .innerJoin(deliveryReceipts, eq(deliveryReceipts.id, deliveryReceiptLines.receiptId))
            .where(
              and(
                inArray(deliveryReceiptLines.orderId, orderIds),
                isNotNull(deliveryReceipts.acceptedAt),
                ne(deliveryReceipts.id, receiptId),
              ),
            )
        : [];

      const judged = lines.map((line) => {
        const order = orderFor(found, line.linkedRef ?? line.ref);
        const earlier =
          order &&
          before.find(
            (old) => old.orderId === order.id && kindOf(old.status) === kindOf(line.status),
          );
        return { line, order, ...judge(line, order, earlier?.invoiceNo ?? null) };
      });

      const applied = await applyJudged(tx, receipt, judged, timezone, user);
      await tx
        .update(deliveryReceipts)
        .set({ acceptedAt: sql`now()`, acceptedByName: user.name })
        .where(eq(deliveryReceipts.id, receiptId));

      done = {
        invoiceNo: receipt.invoiceNo,
        lines: judged.length,
        marked: applied.delivered + applied.cancelled,
        corrected: judged.filter((row) => row.verdict === "differs").length,
        toCheck: judged.filter((row) => row.verdict === "check" || row.verdict === "missing").length,
        total: receipt.statedTotal,
      };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const result = done as Done | null;
  if (result) {
    await audit(user, {
      area: "money",
      action: "money.receipt_accepted",
      subject: `Delivery receipt ${result.invoiceNo}`,
      summary:
        `Accepted the statement: ${result.lines} shipments, net ${formatMoney(result.total)}; ` +
        `${result.marked} marked, ${result.corrected} taken at their figure, ${result.toCheck} left to check`,
    });
  }
  pagesChanged();
  return { ok: "Statement accepted." };
}

// Gives one line of a statement its order by hand: for a line the statement
// printed without an FO number ("n/a"), or with one that is not an order.
// The order has to exist (create it first if it does not).
//   - Before the statement is accepted this only ties the two together; the
//     line is then judged like any other.
//   - After it was accepted, the line is settled there and then: the order
//     is marked or corrected exactly as accepting would have done.
// An empty FO number takes a hand-given link off again (before accepting).
export async function linkReceiptLine(lineId: string, refTyped: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(lineId))) return { error: "That line no longer exists." };
  const typed = String(refTyped ?? "").toUpperCase().replace(/\s+/g, "");
  const digits = /^(?:FO)?(\d{1,12})$/.exec(typed)?.[1];
  if (typed !== "" && digits === undefined) {
    return { error: "Type the order's FO number, like FO046." };
  }
  const { timezone } = await getPrefs();

  let linked: { invoiceNo: string; what: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const [line] = await tx
        .select()
        .from(deliveryReceiptLines)
        .where(eq(deliveryReceiptLines.id, lineId))
        .for("update");
      if (!line) throw new Refused("That line no longer exists.");
      const [receipt] = await tx
        .select()
        .from(deliveryReceipts)
        .where(eq(deliveryReceipts.id, line.receiptId));
      if (!receipt) throw new Refused("That statement no longer exists.");
      const accepted = receipt.acceptedAt !== null;
      const label = line.tracking ?? `line ${line.sr}`;

      if (digits === undefined) {
        if (accepted) {
          throw new Refused("This statement was accepted, so the line keeps the order it has.");
        }
        // Back to whatever the statement itself says.
        const own = orderFor(await ordersByRef(tx, [line.ref]), line.ref);
        await tx
          .update(deliveryReceiptLines)
          .set({ linkedRef: null, orderId: own?.id ?? null })
          .where(eq(deliveryReceiptLines.id, lineId));
        linked = { invoiceNo: receipt.invoiceNo, what: `Took the hand-given order off ${label}` };
        return;
      }

      const ref = `FO${digits}`;
      const order = orderFor(await ordersByRef(tx, [ref], true), ref);
      if (!order) {
        throw new Refused(`${ref} is not an order in the system. Create the order first, then link it.`);
      }
      if (!accepted) {
        await tx
          .update(deliveryReceiptLines)
          .set({ linkedRef: nameOf(order), orderId: order.id })
          .where(eq(deliveryReceiptLines.id, lineId));
        linked = { invoiceNo: receipt.invoiceNo, what: `Linked ${label} to Order ${nameOf(order)}` };
        return;
      }

      if (line.outcome !== "missing") throw new Refused("This line already has its order.");
      // Is the order already settled by another line of an accepted statement?
      const [earlier] = await tx
        .select({ invoiceNo: deliveryReceipts.invoiceNo, status: deliveryReceiptLines.status })
        .from(deliveryReceiptLines)
        .innerJoin(deliveryReceipts, eq(deliveryReceipts.id, deliveryReceiptLines.receiptId))
        .where(
          and(
            eq(deliveryReceiptLines.orderId, order.id),
            isNotNull(deliveryReceipts.acceptedAt),
            ne(deliveryReceiptLines.id, lineId),
          ),
        );
      const sameKind = earlier && kindOf(earlier.status) === kindOf(line.status);
      const judged = judge(line, order, sameKind ? earlier.invoiceNo : null);
      await tx
        .update(deliveryReceiptLines)
        .set({ linkedRef: nameOf(order) })
        .where(eq(deliveryReceiptLines.id, lineId));
      await applyJudged(tx, receipt, [{ line, order, ...judged }], timezone, user);
      linked = {
        invoiceNo: receipt.invoiceNo,
        what: `Linked ${label} to Order ${nameOf(order)} and settled it`,
      };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  const result = linked as { invoiceNo: string; what: string } | null;
  if (result) {
    await audit(user, {
      area: "money",
      action: "money.receipt_line_linked",
      subject: `Delivery receipt ${result.invoiceNo}`,
      summary: result.what,
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// "Check again" on a statement. One that is still to be checked is simply
// read against the orders afresh (the page does that every time it opens).
// On one that was accepted, the lines left "to look at" are judged again:
// if the order was created, linked or put right since, the line is settled
// now, exactly as accepting would have done.
export async function recheckReceipt(receiptId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(receiptId))) return { error: "That statement no longer exists." };
  const { timezone } = await getPrefs();
  let said = "Checked again against your orders.";
  try {
    await db.transaction(async (tx) => {
      const [receipt] = await tx
        .select()
        .from(deliveryReceipts)
        .where(eq(deliveryReceipts.id, receiptId))
        .for("update");
      if (!receipt) throw new Refused("That statement no longer exists.");
      if (!receipt.acceptedAt) return;
      const open = await tx
        .select()
        .from(deliveryReceiptLines)
        .where(
          and(
            eq(deliveryReceiptLines.receiptId, receiptId),
            inArray(deliveryReceiptLines.outcome, ["check", "missing"]),
          ),
        );
      if (open.length === 0) {
        said = "Checked again: every line is already settled.";
        return;
      }
      const found = await ordersByRef(
        tx,
        open.map((line) => line.linkedRef ?? line.ref),
        true,
      );
      const orderIds = [...found.values()].map((order) => order.id);
      const openIds = open.map((line) => line.id);
      // Other settled lines for the same orders, on this statement or another.
      const before = orderIds.length
        ? await tx
            .select({
              orderId: deliveryReceiptLines.orderId,
              status: deliveryReceiptLines.status,
              invoiceNo: deliveryReceipts.invoiceNo,
            })
            .from(deliveryReceiptLines)
            .innerJoin(deliveryReceipts, eq(deliveryReceipts.id, deliveryReceiptLines.receiptId))
            .where(
              and(
                inArray(deliveryReceiptLines.orderId, orderIds),
                isNotNull(deliveryReceipts.acceptedAt),
                sql`${deliveryReceiptLines.id} not in (${sql.join(
                  openIds.map((one) => sql`${one}::uuid`),
                  sql`, `,
                )})`,
              ),
            )
        : [];
      const judged = open.map((line) => {
        const order = orderFor(found, line.linkedRef ?? line.ref);
        const earlier =
          order &&
          before.find(
            (old) => old.orderId === order.id && kindOf(old.status) === kindOf(line.status),
          );
        return { line, order, ...judge(line, order, earlier?.invoiceNo ?? null) };
      });
      await applyJudged(tx, receipt, judged, timezone, user);
      const still = judged.filter((row) => row.verdict === "check" || row.verdict === "missing").length;
      const count = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;
      said =
        `Checked again: ${count(judged.length - still)} settled now` +
        (still ? `, ${count(still)} still ${still === 1 ? "needs" : "need"} you.` : ".");
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.message };
    throw err;
  }
  pagesChanged();
  return { ok: said };
}

class Refused extends Error {}
type SQL = ReturnType<typeof sql>;

// Recorded once the money of an accepted statement has arrived: the day it
// came in, how (bank transfer or cash) and, if there is one, a picture that
// proves it. Saving again changes those. `paid: false` takes it all back
// (the money did not arrive after all).
export async function setReceiptPaid(
  receiptId: string,
  paid: boolean,
  details?: { day?: string; method?: string; proofUrl?: string | null },
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(receiptId))) return { error: "That statement no longer exists." };
  const { timezone } = await getPrefs();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const day = String(details?.day ?? "") || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day + "T00:00:00Z"))) {
    return { error: "Choose the day the money was received." };
  }
  if (day > today) return { error: "The day the money was received can't be in the future." };
  const method = details?.method === "cash" ? "cash" : "bank";
  // A proof is a file in our own storage, or none; left out, the one that
  // is there stays.
  const proof = details?.proofUrl;
  if (typeof proof === "string" && !isOurUrl(proof)) return { error: "Unknown file." };

  const [before] = await db
    .select({ proofUrl: deliveryReceipts.proofUrl })
    .from(deliveryReceipts)
    .where(eq(deliveryReceipts.id, receiptId));
  const [receipt] = await db
    .update(deliveryReceipts)
    .set(
      paid === true
        ? {
            receivedAt: sql`coalesce(${deliveryReceipts.receivedAt}, now())`,
            receivedOn: day,
            paymentMethod: method,
            ...(proof !== undefined && { proofUrl: proof }),
          }
        : { receivedAt: null, receivedOn: null, paymentMethod: null, proofUrl: null },
    )
    .where(and(eq(deliveryReceipts.id, receiptId), isNotNull(deliveryReceipts.acceptedAt)))
    .returning({ invoiceNo: deliveryReceipts.invoiceNo, total: deliveryReceipts.statedTotal });
  if (!receipt) return { error: "Accept the statement first." };
  // A proof that was replaced or taken away is not kept in storage.
  const gone = paid === true ? (proof !== undefined && before?.proofUrl !== proof ? before?.proofUrl : null) : before?.proofUrl;
  if (gone) await removeFile(gone);
  await audit(user, {
    area: "money",
    action: "money.receipt_paid",
    subject: `Delivery receipt ${receipt.invoiceNo}`,
    summary:
      paid === true
        ? `Marked ${formatMoney(receipt.total)} as received from the delivery company on ${day}, by ${method === "cash" ? "cash" : "bank transfer"}` +
          (proof ? ", with a receipt proof" : "")
        : "Marked the money as not received yet",
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Takes a statement out again. One that was only uploaded simply goes. One
// that was accepted stops counting as settled: its orders show as owed
// again. What accepting it marked on the orders stays as it is.
export async function deleteReceipt(receiptId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(receiptId))) return { error: "That statement no longer exists." };
  const [gone] = await db
    .delete(deliveryReceipts)
    .where(eq(deliveryReceipts.id, receiptId))
    .returning({
      invoiceNo: deliveryReceipts.invoiceNo,
      companyId: deliveryReceipts.companyId,
      accepted: deliveryReceipts.acceptedAt,
      proofUrl: deliveryReceipts.proofUrl,
    });
  if (gone?.proofUrl) await removeFile(gone.proofUrl);
  if (gone) {
    const [company] = await db
      .select({ name: deliveryCompanies.name })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.id, gone.companyId));
    await audit(user, {
      area: "money",
      action: "money.receipt_deleted",
      subject: `Delivery receipt ${gone.invoiceNo}`,
      summary: `Deleted the ${company?.name ?? "delivery"} statement${gone.accepted ? " (it had been accepted: its orders count as owed again)" : ""}`,
    });
  }
  pagesChanged();
  return { go: "/accounts/receipts" };
}
