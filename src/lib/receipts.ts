import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { orders } from "@/db/schema";
import { orderName } from "@/lib/format";
import { courierCharges, courierCollected } from "@/lib/order-amount";

/* ---------- A line of a statement, set against the order it is for ---------- */

// What the delivery company says happened to the shipment.
export type Kind = "delivered" | "cancelled" | "returned" | "other";

export function kindOf(status: string): Kind {
  if (/cancel/i.test(status)) return "cancelled";
  if (/return|\brto\b/i.test(status)) return "returned";
  if (/deliver/i.test(status) && !/un-?deliver|not\s+deliver/i.test(status)) return "delivered";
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
};

export type Judged = { verdict: Verdict; notes: string[]; fix: Fix };

const open = ["new", "confirmed", "packed", "shipped"];
const same = (a: string | number | null, b: string | number | null) =>
  Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.005;
const aed = (value: string | number | null) => `AED ${Number(value ?? 0).toFixed(2)}`;
const stateName: Record<string, string> = {
  new: "New",
  confirmed: "In portal",
  packed: "In portal",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

// `earlier` is the number of an accepted statement that already carries this
// order with the same kind of line, if there is one.
export function judge(line: LineSide, order: OrderSide | undefined, earlier: string | null): Judged {
  if (!order) {
    return {
      verdict: "missing",
      notes: [
        /^FO\d+$/i.test(line.ref)
          ? `${line.ref} is not an order in the system.`
          : "This line has no FO number, so it can't be matched to an order.",
      ],
      fix: {},
    };
  }
  if (earlier) {
    return {
      verdict: "check",
      notes: [`This order is already on statement ${earlier}. Check it is not being settled twice.`],
      fix: {},
    };
  }
  const kind = kindOf(line.status);
  const notes: string[] = [];
  const fix: Fix = {};
  // What the system expects to be collected: nothing for an order paid beforehand.
  const ourCod = order.payment === "cod" || order.exchangeOfId ? order.codAmount : "0";
  const wasDelivered =
    order.status === "delivered" || (order.status === "returned" && order.deliveredAt !== null);

  if (kind === "delivered") {
    if (order.status === "cancelled") {
      return {
        verdict: "check",
        notes: [
          "You have this order as Cancelled, they say it was delivered. If they are right, use Correct journey on the order.",
        ],
        fix: {},
      };
    }
    let differs = false;
    if (!same(ourCod, line.cod)) {
      differs = true;
      fix.codAmount = line.cod;
      notes.push(`COD: you have ${aed(ourCod)}, they collected ${aed(line.cod)}. Theirs is used.`);
    }
    if (open.includes(order.status)) {
      fix.deliver = true;
      fix.deliveryCharge = line.charges;
      notes.unshift(
        `You have it as ${stateName[order.status]}. It is marked Delivered, delivery charge ${aed(line.charges)}.`,
      );
      return { verdict: differs ? "differs" : "mark", notes, fix };
    }
    if (wasDelivered && !same(order.deliveryCharge, line.charges)) {
      differs = true;
      fix.deliveryCharge = line.charges;
      notes.push(
        `Delivery charge: you have ${aed(order.deliveryCharge)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
    }
    return { verdict: differs ? "differs" : "match", notes, fix };
  }

  if (kind === "cancelled") {
    if (wasDelivered) {
      return {
        verdict: "check",
        notes: [
          `You have this order as ${stateName[order.status]}, they say it was cancelled. If they are right, use Correct journey on the order.`,
        ],
        fix: {},
      };
    }
    const fee = Number(line.charges) > 0 ? line.charges : null;
    if (open.includes(order.status)) {
      fix.cancel = true;
      fix.cancelFee = fee;
      notes.push(
        `You have it as ${stateName[order.status]}. It is marked Cancelled` +
          (fee ? `, ${aed(fee)} charged for the opened parcel.` : ".") +
          " Its pieces are awaited back.",
      );
      return { verdict: "mark", notes, fix };
    }
    if (!same(order.cancelFee, line.charges)) {
      fix.cancelFee = fee;
      notes.push(
        `Opened-parcel charge: you have ${aed(order.cancelFee)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
      return { verdict: "differs", notes, fix };
    }
    return { verdict: "match", notes, fix };
  }

  if (kind === "returned") {
    if (order.status !== "returned") {
      return {
        verdict: "check",
        notes: [
          `They list this as returned, you have it as ${stateName[order.status]}. Create the return on the order (what the customer covers is yours to say); it will match after that.`,
        ],
        fix: {},
      };
    }
    if (!same(order.returnCharge, line.charges)) {
      fix.returnCharge = line.charges;
      notes.push(
        `Return charge: you have ${aed(order.returnCharge)}, they charge ${aed(line.charges)}. Theirs is used.`,
      );
      return { verdict: "differs", notes, fix };
    }
    return { verdict: "match", notes, fix };
  }

  return {
    verdict: "check",
    notes: [`Their status “${line.status}” is not one the system knows. Look at this order yourself.`],
    fix: {},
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
      c.name as customer,
      (substring(o.tracking_number from 3)::numeric)::text as n
    from orders o
    join customers c on c.id = o.customer_id
    where o.tracking_number ~* '^FO[0-9]{1,12}$'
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

/* ---------- What the delivery company still owes ---------- */

// For each order a delivery company handled: what it should pay over (the
// COD it collected less everything it charges), less what accepted
// statements have already settled for that order. An order stays on this
// list until statements cover it in full; a return that comes later puts it
// back with the return charge.
export const expected = sql<string>`(${courierCollected} - ${courierCharges})`;
export const settled = sql<string>`coalesce((
  select sum(l.to_settle) from delivery_receipt_lines l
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
