import "server-only";
import { and, eq, inArray, isNotNull, ne, or, type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { deliveryCompanies, deliveryReceiptLines, deliveryReceipts, orders } from "@/db/schema";
import { orderName } from "@/lib/format";
import { courierCharges, courierCollected } from "@/lib/order-amount";
import { type PrintPiece, samePieces } from "@/lib/same-pieces";

/* ---------- A line of a statement, set against the order it is for ---------- */

// What the delivery company says happened to the shipment.
export type Kind = "delivered" | "cancelled" | "returned" | "other";

export function kindOf(status: string): Kind {
  if (/cancel/i.test(status)) return "cancelled";
  if (/return|\brto\b/i.test(status)) return "returned";
  // "Delivered", and only that: "Delivery Failed" or "Out for Delivery" is not.
  if (/\bdelivered\b/i.test(status) && !/un-?delivered|not\s+delivered/i.test(status)) return "delivered";
  return "other";
}

// How a line reads next to the system:
//   match  – the same on both sides: nothing to do
//   mark   – they say it is done and the system does not know yet: accepting
//            the statement marks the order (delivered, or cancelled)
//   differs – the order is in the same state but a figure is not the same:
//            accepting takes their figure, since that is what they pay
//   check  – it can't be settled by itself: someone has to look
//   missing – the FO number is not an order in the system
export type Verdict = "match" | "mark" | "differs" | "check" | "missing";

export type OrderSide = {
  id: string;
  number: number;
  ref: string | null;
  status: (typeof orders.status.enumValues)[number];
  payment: string;
  codAmount: string;
  exchangeOfId: string | null;
  deliveredAt: Date | null;
  deliveryCharge: string | null;
  cancelFee: string | null;
  returnCharge: string | null;
  companyId: string | null;
  companyName: string | null;
  customer: string;
};

export type LineSide = {
  id: string;
  ref: string;
  status: string;
  cod: string;
  charges: string;
  toSettle: string;
};

// What accepting the statement does to the order of a line.
export type Fix = {
  deliver?: boolean;
  cancel?: boolean;
  // Figures taken from the statement.
  codAmount?: string;
  deliveryCharge?: string;
  cancelFee?: string | null;
  returnCharge?: string;
  // The order is put under the company whose statement this is.
  company?: boolean;
};

// Why a line that needs a person is about money:
//   double  – the same order, or the same shipment, is being billed again
//   short   – they report less COD than the order says
//   over    – they charge more than was agreed
//   missing – a shipment that is not an order in the system
export type Issue = "double" | "short" | "over" | "missing";

export type Judged = {
  verdict: Verdict;
  notes: string[];
  fix: Fix;
  issue: Issue | null;
  // How much there is to ask the company for, because of this line.
  claim: number;
};

// What is known around a line when it is judged.
export type Around = {
  // Said when the same order or shipment is already billed elsewhere.
  twice: string | null;
  // What the company usually charges for a delivery, and for a parcel that
  // was opened and refused.
  rate: number | null;
  openedFee: number | null;
  // Someone looked at the line and said the company's own figure is right.
  okayed: boolean;
  // Whose statement it is.
  company: { id: string; name: string } | null;
};

const open = ["new", "confirmed", "packed", "shipped"];
const same = (a: string | number | null, b: string | number | null) =>
  Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.005;
const aed = (value: string | number | null) => `AED ${Number(value ?? 0).toFixed(2)}`;
const cents = (value: number) => Math.round(value * 100) / 100;
const stateName: Record<string, string> = {
  new: "New",
  confirmed: "In portal",
  packed: "In portal",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};
// What is said on a line whose money needs a person.
const IF_RIGHT = "If they are right, press “Their figure is right”.";

export function judge(line: LineSide, order: OrderSide | undefined, around: Around): Judged {
  const none = { issue: null, claim: 0 } as const;
  // What the line takes out of the payout, when it takes anything.
  const taken = cents(Math.max(-Number(line.toSettle), 0));
  if (around.twice) {
    return { verdict: "check", notes: [around.twice], fix: {}, issue: "double", claim: taken };
  }
  if (!order) {
    return {
      verdict: "missing",
      notes: [
        /^FO\d+$/i.test(line.ref)
          ? `${line.ref} is not an order in the system.`
          : "This line has no FO number, so it can't be matched to an order.",
      ],
      fix: {},
      issue: "missing",
      claim: taken,
    };
  }
  const kind = kindOf(line.status);
  const notes: string[] = [];
  const fix: Fix = {};
  // What the system expects to be collected: nothing for an order paid beforehand.
  const ourCod = order.payment === "cod" || order.exchangeOfId ? order.codAmount : "0";
  const wasDelivered =
    order.status === "delivered" || (order.status === "returned" && order.deliveredAt !== null);
  const isOpen = open.includes(order.status);

  if (kind === "delivered") {
    if (order.status === "cancelled") {
      return {
        verdict: "check",
        notes: [
          "You have this order as Cancelled, they say it was delivered. If they are right, use Correct journey on the order.",
        ],
        fix: {},
        ...none,
      };
    }
    // Less COD than the order says, or a higher charge than agreed (what
    // the order already carries, else the company's usual charge): money
    // that would be lost by simply taking their figure. It waits for a
    // person. The delivery itself is not in doubt, so an order still on its
    // way is marked delivered, with the figures left as they should be.
    const agreed =
      wasDelivered && order.deliveryCharge !== null ? Number(order.deliveryCharge) : around.rate;
    const short = cents(Number(ourCod) - Number(line.cod));
    const over = agreed === null ? 0 : cents(Number(line.charges) - agreed);
    if (!around.okayed && (short > 0.005 || over > 0.005)) {
      if (short > 0.005) {
        notes.push(
          `COD: the order says ${aed(ourCod)}, they report ${aed(line.cod)}: ${aed(short)} less.`,
        );
      }
      if (over > 0.005) {
        notes.push(
          `Delivery charge: ${aed(agreed)} was agreed, they charge ${aed(line.charges)}: ${aed(over)} more.`,
        );
      }
      notes.push(IF_RIGHT);
      if (isOpen) {
        fix.deliver = true;
        fix.deliveryCharge = over > 0.005 ? agreed!.toFixed(2) : line.charges;
        notes.unshift(
          `You have it as ${stateName[order.status]}. It is marked Delivered, with your own figures until this is sorted.`,
        );
      }
      return {
        verdict: "check",
        notes,
        fix,
        issue: short > 0.005 ? "short" : "over",
        claim: cents(Math.max(short, 0) + Math.max(over, 0)),
      };
    }
    let differs = false;
    // It counts as another company's, or as nobody's, in the reports.
    if (around.company && !isOpen && order.companyId !== around.company.id) {
      differs = true;
      fix.company = true;
      notes.push(
        `Delivery company: you have ${order.companyName ?? "none"}. It is put under ${around.company.name}, whose statement this is.`,
      );
    }
    if (!same(ourCod, line.cod)) {
      differs = true;
      fix.codAmount = line.cod;
      notes.push(`COD: you have ${aed(ourCod)}, they collected ${aed(line.cod)}. Theirs is used.`);
    }
    if (isOpen) {
      fix.deliver = true;
      fix.deliveryCharge = line.charges;
      notes.unshift(
        `You have it as ${stateName[order.status]}. It is marked Delivered, delivery charge ${aed(line.charges)}.`,
      );
      return { verdict: differs ? "differs" : "mark", notes, fix, ...none };
    }
    if (wasDelivered && !same(order.deliveryCharge, line.charges)) {
      differs = true;
      fix.deliveryCharge = line.charges;
      notes.push(
        `Delivery charge: you have ${aed(order.deliveryCharge)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
    }
    return { verdict: differs ? "differs" : "match", notes, fix, ...none };
  }

  if (kind === "cancelled") {
    if (wasDelivered) {
      return {
        verdict: "check",
        notes: [
          `You have this order as ${stateName[order.status]}, they say it was cancelled. If they are right, use Correct journey on the order.`,
        ],
        fix: {},
        ...none,
      };
    }
    const fee = Number(line.charges) > 0 ? line.charges : null;
    // More than the opened-parcel charge that was agreed (the one the order
    // carries, else the company's usual one) waits for a person.
    const agreed =
      !isOpen && order.cancelFee !== null ? Number(order.cancelFee) : (around.openedFee ?? null);
    const over = agreed === null ? 0 : cents(Number(line.charges) - agreed);
    if (!around.okayed && over > 0.005) {
      notes.push(
        `Opened-parcel charge: ${aed(agreed)} was agreed, they charge ${aed(line.charges)}: ${aed(over)} more.`,
        IF_RIGHT,
      );
      if (isOpen) {
        fix.cancel = true;
        fix.cancelFee = agreed! > 0 ? agreed!.toFixed(2) : null;
        notes.unshift(
          `You have it as ${stateName[order.status]}. It is marked Cancelled, with the agreed charge until this is sorted. Its pieces are awaited back.`,
        );
      }
      return { verdict: "check", notes, fix, issue: "over", claim: over };
    }
    if (isOpen) {
      fix.cancel = true;
      fix.cancelFee = fee;
      notes.push(
        `You have it as ${stateName[order.status]}. It is marked Cancelled` +
          (fee ? `, ${aed(fee)} charged for the opened parcel.` : ".") +
          " Its pieces are awaited back.",
      );
      return { verdict: "mark", notes, fix, ...none };
    }
    if (!same(order.cancelFee, line.charges)) {
      fix.cancelFee = fee;
      notes.push(
        `Opened-parcel charge: you have ${aed(order.cancelFee)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
      return { verdict: "differs", notes, fix, ...none };
    }
    return { verdict: "match", notes, fix, ...none };
  }

  if (kind === "returned") {
    if (order.status !== "returned") {
      return {
        verdict: "check",
        notes: [
          `They list this as returned, you have it as ${stateName[order.status]}. Create the return on the order (what the customer covers is yours to say); it will match after that.`,
        ],
        fix: {},
        ...none,
      };
    }
    const agreed = order.returnCharge !== null ? Number(order.returnCharge) : around.rate;
    const over = agreed === null ? 0 : cents(Number(line.charges) - agreed);
    if (!around.okayed && over > 0.005) {
      return {
        verdict: "check",
        notes: [
          `Return charge: ${aed(agreed)} was agreed, they charge ${aed(line.charges)}: ${aed(over)} more.`,
          IF_RIGHT,
        ],
        fix: {},
        issue: "over",
        claim: over,
      };
    }
    if (!same(order.returnCharge, line.charges)) {
      fix.returnCharge = line.charges;
      notes.push(
        `Return charge: you have ${aed(order.returnCharge)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
      return { verdict: "differs", notes, fix, ...none };
    }
    return { verdict: "match", notes, fix, ...none };
  }

  return {
    verdict: "check",
    notes: [`Their status “${line.status}” is not one the system knows. Look at this order yourself.`],
    fix: {},
    ...none,
  };
}

/* ---------- Finding the orders of a statement ---------- */

const refNumber = (ref: string) => /^FO(\d{1,12})$/i.exec(ref.trim())?.[1];

// The orders that carry the given FO numbers (FO46 and FO046 are the same
// one), by the number they stand for.
export async function ordersByRef(tx: Tx | typeof db, refs: string[], lock = false) {
  const numbers = [...new Set(refs.map(refNumber).filter((n): n is string => n !== undefined))].map(
    (digits) => String(BigInt(digits)),
  );
  const found = new Map<string, OrderSide>();
  if (numbers.length === 0) return found;
  const rows = await tx.execute<OrderSide & { n: string }>(sql`
    select o.id, o.number, o.tracking_number as ref, o.status, o.payment,
      o.cod_amount as "codAmount", o.exchange_of_id as "exchangeOfId",
      o.delivered_at as "deliveredAt", o.delivery_charge as "deliveryCharge",
      o.cancel_fee as "cancelFee", o.return_charge as "returnCharge",
      o.delivery_company_id as "companyId",
      (select d.name from delivery_companies d where d.id = o.delivery_company_id) as "companyName",
      c.name as customer,
      (substring(o.tracking_number from 3)::numeric)::text as n
    from orders o
    join customers c on c.id = o.customer_id
    where o.tracking_number ~* '^FO[0-9]{1,12}$'
      -- (An order that went out with one of our own riders is no delivery
      -- company's: a statement can't settle or change it.)
      and o.rider_id is null
      and substring(o.tracking_number from 3)::numeric in (${sql.join(
        numbers.map((n) => sql`${n}::numeric`),
        sql`, `,
      )})
    order by o.id
    ${lock ? sql`for update of o` : sql``}`);
  for (const row of rows) {
    found.set(row.n, { ...row, deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : null });
  }
  return found;
}

export const orderFor = (found: Map<string, OrderSide>, ref: string) => {
  const digits = refNumber(ref);
  return digits === undefined ? undefined : found.get(String(BigInt(digits)));
};

export const nameOf = (order: OrderSide) => orderName(order.ref, order.number);

/* ---------- Judging the lines of a statement ---------- */

export type StatementLine = typeof deliveryReceiptLines.$inferSelect;
export type JudgedLine = { line: StatementLine; order: OrderSide | undefined } & Judged;

// Orders that look like the same order entered twice: the same customer and
// exactly the same pieces, taken within three days of each other, neither
// of them cancelled or part of an exchange. Each such order → the name of
// the other one.
export async function lookAlikes(tx: Tx | typeof db, orderIds: string[]) {
  const alike = new Map<string, string>();
  if (orderIds.length === 0) return alike;
  const pieces = (id: SQL) => sql`(
    select string_agg(t.v || ':' || t.q, ',' order by t.v) from (
      select i.variant_id::text as v, sum(i.quantity)::text as q
      from order_items i where i.order_id = ${id} group by 1
    ) t
  )`;
  // (…and what each holds with its prints, to set side by side below.)
  const held = (id: SQL) => sql`(
    select json_agg(json_build_object('variantId', i.variant_id, 'print', i.print, 'quantity', i.quantity))
    from order_items i where i.order_id = ${id}
  )`;
  const rows = await tx.execute<{ id: string; other: string; mine: PrintPiece[]; theirs: PrintPiece[] }>(sql`
    select o.id, coalesce(x.tracking_number, '#' || x.number) as other,
      ${held(sql`o.id`)} as mine, ${held(sql`x.id`)} as theirs
    from orders o
    join orders x on x.customer_id = o.customer_id and x.id <> o.id
      and x.status <> 'cancelled' and x.exchange_of_id is null
      and x.created_at between o.created_at - interval '3 days' and o.created_at + interval '3 days'
    where o.id in (${sql.join(orderIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and o.status <> 'cancelled' and o.exchange_of_id is null
      and not exists (select 1 from orders e where e.exchange_of_id in (o.id, x.id))
      and ${pieces(sql`o.id`)} = ${pieces(sql`x.id`)}
    order by x.created_at`);
  for (const row of rows) if (!alike.has(row.id) && samePieces(row.mine, row.theirs)) alike.set(row.id, row.other);
  return alike;
}

// Sets the lines of a statement against the orders, one by one. `all` is
// every line of the statement; `only` narrows the answer to some of them
// (the others are still looked at, to notice an order that is on the
// statement twice). Looked for, around each line:
//   - the same order, with the same kind of line, on a statement accepted
//     earlier, or further up this one;
//   - the delivery company's own tracking number likewise: the same
//     shipment billed again, whatever FO number it carries;
//   - the company's agreed charges, to notice a higher one;
//   - another order that looks like the same one entered twice.
export async function judgeLines(
  tx: Tx | typeof db,
  receipt: { id: string; companyId: string },
  all: StatementLine[],
  options: { lock?: boolean; only?: Set<string> } = {},
): Promise<JudgedLine[]> {
  const targets = options.only ? all.filter((line) => options.only!.has(line.id)) : all;
  if (targets.length === 0) return [];
  const found = await ordersByRef(
    tx,
    all.map((line) => line.linkedRef ?? line.ref),
    options.lock,
  );
  const orderOf = (line: StatementLine) => orderFor(found, line.linkedRef ?? line.ref);
  const track = (line: { tracking: string | null }) => line.tracking?.trim().toUpperCase() || null;
  const [company] = await tx
    .select({ id: deliveryCompanies.id, name: deliveryCompanies.name, rate: deliveryCompanies.rate, openedFee: deliveryCompanies.openedFee })
    .from(deliveryCompanies)
    .where(eq(deliveryCompanies.id, receipt.companyId));

  const orderIds = [...new Set(targets.flatMap((line) => orderOf(line)?.id ?? []))];
  const trackings = [...new Set(targets.flatMap((line) => track(line) ?? []))];
  // Lines of statements accepted earlier, for the same orders or shipments.
  const before =
    orderIds.length || trackings.length
      ? await tx
          .select({
            orderId: deliveryReceiptLines.orderId,
            status: deliveryReceiptLines.status,
            tracking: deliveryReceiptLines.tracking,
            invoiceNo: deliveryReceipts.invoiceNo,
          })
          .from(deliveryReceiptLines)
          .innerJoin(deliveryReceipts, eq(deliveryReceipts.id, deliveryReceiptLines.receiptId))
          .where(
            and(
              isNotNull(deliveryReceipts.acceptedAt),
              ne(deliveryReceipts.id, receipt.id),
              or(
                orderIds.length ? inArray(deliveryReceiptLines.orderId, orderIds) : undefined,
                trackings.length
                  ? and(
                      eq(deliveryReceipts.companyId, receipt.companyId),
                      inArray(sql`upper(${deliveryReceiptLines.tracking})`, trackings),
                    )
                  : undefined,
              ),
            ),
          )
      : [];
  const alike = await lookAlikes(tx, orderIds);

  return targets.map((line) => {
    const order = orderOf(line);
    const kind = kindOf(line.status);
    const mine = track(line);
    const sameKind = (other: { status: string }) => kindOf(other.status) === kind;
    // Further up this statement: the first of two lines is judged as usual,
    // the later one is the one in doubt.
    const above = all.filter((other) => other.id !== line.id && other.sr < line.sr && sameKind(other));
    let twice: string | null = null;
    if (order) {
      const old = before.find((other) => other.orderId === order.id && sameKind(other));
      const up = above.find((other) => orderOf(other)?.id === order.id);
      if (old) {
        twice = `This order is already on statement ${old.invoiceNo}. Check it is not being settled twice.`;
      } else if (up) {
        twice = `This order is on this statement twice: line ${up.sr} is for it too. Check it is not charged twice.`;
      }
    }
    if (!twice && mine) {
      const old = before.find((other) => track(other) === mine && sameKind(other));
      const up = above.find((other) => track(other) === mine);
      if (old) {
        twice = `Their tracking number ${mine} is already on statement ${old.invoiceNo}: the same shipment, billed again.`;
      } else if (up) {
        twice = `Their tracking number ${mine} is on this statement twice: line ${up.sr} has it too.`;
      }
    }
    const judged = judge(line, order, {
      twice,
      rate: company ? Number(company.rate) : null,
      openedFee: company ? Number(company.openedFee) : null,
      okayed: line.okayedAt !== null,
      company: company ? { id: company.id, name: company.name } : null,
    });
    const other = order && !twice ? alike.get(order.id) : undefined;
    if (other) {
      judged.notes.push(
        `Looks like the same order as ${other}: same customer, same items. Make sure both were really sent, so you are not charged for one parcel twice.`,
      );
    }
    return { line, order, ...judged };
  });
}

/* ---------- What the delivery company still owes ---------- */

// For each order a delivery company handled: what it should pay over (the
// COD it collected less everything it charges), less what accepted
// statements have already settled for that order. An order stays on this
// list until statements cover it in full; a return that comes later puts it
// back with the return charge.
export const expected = sql<string>`(${courierCollected} - ${courierCharges})`;
// (A claim the company paid back outside its statements counts as settled.)
export const settled = sql<string>`coalesce((
  select sum(l.to_settle + case when l.sorted_at is not null then coalesce(l.claim, 0) else 0 end)
  from delivery_receipt_lines l
  join delivery_receipts r on r.id = l.receipt_id
  where l.order_id = "orders"."id" and r.accepted_at is not null
), 0)`;
// The day the last thing happened that the company settles for.
export const eventAt = sql<Date>`coalesce(${orders.returnedAt}, ${orders.cancelledAt}, ${orders.deliveredAt})`;

export function owedWhere(companyId: string | null): SQL {
  return sql`(
    ${companyId ? sql`${orders.deliveryCompanyId} = ${companyId}` : sql`${orders.deliveryCompanyId} is not null`}
    and (
      (${orders.status} in ('delivered', 'returned') and ${orders.deliveredAt} is not null)
      or (${orders.status} = 'cancelled' and coalesce(${orders.cancelFee}, 0) <> 0)
    )
    and abs(${expected} - ${settled}) >= 0.005
  )`;
}

/* ---------- Money and parcels that are late ---------- */

// Money is late when an order was delivered (or charged for) this many days
// ago and no statement has paid for it, or a statement was accepted this
// long ago and its money has not come in. A parcel is late when it was
// sent back this many days ago and its pieces are still not here.
export const LATE_MONEY_DAYS = 10;
export const LATE_PARCEL_DAYS = 14;

export const lateOwed = sql`(${owedWhere(null)} and ${eventAt} < now() - interval '${sql.raw(String(LATE_MONEY_DAYS))} days')`;

// Parcels on their way back for longer than that: a return, a cancelled
// order that had left, or the pieces an exchange brings back. One row for
// each order whose page they are received on.
export async function parcelsNotBack(tx: Tx | typeof db = db) {
  const rows = await tx.execute<{
    id: string;
    number: number;
    ref: string | null;
    customer: string;
    company: string | null;
    pieces: number;
    days: number;
    kind: string;
  }>(sql`
    select h.id, h.number, h.tracking_number as ref, c.name as customer,
      -- (one of our own riders may have it)
      coalesce(d.name, 'Rider · ' || h.rider_name) as company,
      t.pieces, extract(day from now() - t.since)::int as days,
      case when h.status = 'returned' then 'Return'
           when h.status = 'cancelled' then 'Cancelled after it left'
           else 'Exchange' end as kind
    from (
      select w.home, sum(w.quantity)::int as pieces, min(w.since) as since
      from (
        select coalesce(i.back_for, o.id) as home, i.quantity,
          case
            when i.back_for is not null then (
              select case when i.back_return then f.returned_at else f.delivered_at end
              from orders f where f.id = i.back_for
            )
            when o.status = 'returned' then o.returned_at
            when o.status = 'cancelled' and o.dispatched_at is not null then o.cancelled_at
          end as since
        from order_items i
        join orders o on o.id = i.order_id
        where i.back_state is null
          and (
            i.back_for is not null
            or o.status = 'returned'
            or (o.status = 'cancelled' and o.dispatched_at is not null)
          )
      ) w
      where w.since < now() - interval '${sql.raw(String(LATE_PARCEL_DAYS))} days'
      group by w.home
    ) t
    join orders h on h.id = t.home
    join customers c on c.id = h.customer_id
    left join delivery_companies d on d.id = h.delivery_company_id
    order by t.since
    limit 200`);
  return [...rows].map((row) => ({ ...row, pieces: Number(row.pieces), days: Number(row.days) }));
}
