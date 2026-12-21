import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders } from "@/db/schema";
import { deliveryStages } from "@/lib/delivery-stages";
import { actionDay, stageOf } from "@/lib/delivery-status";
import { orderName } from "@/lib/format";
import { parcelsBack } from "@/lib/parcels-back";

// The orders behind a number of the Delivery Status table "By delivery
// company and rider": those of one delivery company or rider (or of
// everyone) that are dispatched, delivered or not delivered in the dates
// chosen, or whose parcel is not returned yet, or is back.
//
// Who: "c:" + a delivery company, "r:" + one of our riders, "n:" + the name
// of a rider whose account is gone, "-" nobody, "*" everyone. The same
// reading as the table's own counts, so a number and its list agree.

export const holderKinds = ["dispatched", "delivered", "failed", "pending", "returned"] as const;
export type HolderKind = (typeof holderKinds)[number];

export type HolderOrder = {
  id: string;
  order: string;
  customer: string;
  phone: string | null;
  // What the delivery collects; nothing for an order that is paid.
  cod: number | null;
  // Where it is ("Return · Returned to origin"), or why it comes back.
  what: string;
  // The day it got there, or was sent back; for a parcel that is back, the
  // day it was received.
  day: string | null;
  // (Parcels) the pieces still to come, or received, and the days waited.
  pieces: number | null;
  days: number | null;
};

// The longest list shown. One more is read, to know that there are more.
export const HOLDER_LIMIT = 1000;

export async function holderOrders({
  who,
  kind,
  since,
  until,
  timezone,
}: {
  who: string;
  kind: HolderKind;
  since: string;
  until: string;
  timezone: string;
}): Promise<HolderOrder[]> {
  const id = who.slice(2);
  if (kind === "pending" || kind === "returned") {
    const of =
      who === "*"
        ? sql``
        : who.startsWith("c:")
          ? sql`and h.delivery_company_id = ${id}`
          : who.startsWith("r:")
            ? sql`and h.delivery_company_id is null and h.rider_id = ${id}`
            : who.startsWith("n:")
              ? sql`and h.delivery_company_id is null and h.rider_id is null and h.rider_name = ${id}`
              : sql`and h.delivery_company_id is null and h.rider_id is null and h.rider_name is null`;
    const gotIn = sql`${since ? sql`and (b.got_at at time zone ${timezone})::date >= ${since}::date` : sql``}
      ${until ? sql`and (b.got_at at time zone ${timezone})::date <= ${until}::date` : sql``}`;
    const rows = await db.execute<{
      id: string;
      number: number;
      ref: string | null;
      customer: string;
      phone: string | null;
      payment: string;
      cod: string;
      awaited: number;
      got: number;
      days: number;
      since: string;
      got_day: string | null;
      kind: string;
    }>(sql`
      with back as (${parcelsBack})
      select h.id, h.number, h.tracking_number as ref, c.name as customer, c.phone,
        case when h.payment = 'cod' or h.exchange_of_id is not null then 'cod' else 'paid' end as payment,
        h.cod_amount as cod, b.awaited, b.got,
        extract(day from now() - b.since)::int as days,
        (b.since at time zone ${timezone})::date::text as since,
        (b.got_at at time zone ${timezone})::date::text as got_day,
        case
          when h.status = 'returned' then 'Return'
          when h.status = 'cancelled' then
            case when h.courier_kind = 'opened' or coalesce(h.cancel_fee, 0) > 0 then 'Open and cancel' else 'Cancelled after it left' end
          else 'Exchange'
        end as kind
      from back b
      join orders h on h.id = b.home
      join customers c on c.id = h.customer_id
      where ${kind === "pending" ? sql`b.awaited > 0` : sql`b.awaited = 0 and b.got > 0 ${gotIn}`}
        ${of}
      order by ${kind === "pending" ? sql`b.since, h.number` : sql`b.got_at desc, h.number desc`}
      limit ${HOLDER_LIMIT + 1}`);
    return [...rows].map((row) => ({
      id: row.id,
      order: orderName(row.ref, row.number),
      customer: row.customer,
      phone: row.phone,
      cod: row.payment === "cod" ? Number(row.cod) : null,
      what: row.kind,
      day: kind === "pending" ? row.since : (row.got_day ?? row.since),
      pieces: Number(kind === "pending" ? row.awaited : row.got),
      days: kind === "pending" ? Number(row.days) : null,
    }));
  }

  const nobody = and(isNull(orders.deliveryCompanyId), isNull(orders.riderId));
  const of =
    who === "*"
      ? undefined
      : who.startsWith("c:")
        ? eq(orders.deliveryCompanyId, id)
        : who.startsWith("r:")
          ? and(isNull(orders.deliveryCompanyId), eq(orders.riderId, id))
          : who.startsWith("n:")
            ? and(nobody, eq(orders.riderName, id))
            : and(nobody, isNull(orders.riderName));
  const stages =
    kind === "dispatched" ? ["dispatched"] : kind === "delivered" ? ["delivered", "exchanged"] : ["cancelled", "opened", "returned"];
  const day = actionDay(timezone);
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      customer: customers.name,
      phone: customers.phone,
      payment: sql<string>`case when ${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null then 'cod' else 'paid' end`,
      cod: orders.codAmount,
      stage: sql<string>`${stageOf}`,
      their: orders.courierStatus,
      day: sql<string | null>`${day}::text`,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        inArray(orders.status, ["shipped", "delivered", "cancelled", "returned"]),
        since ? sql`${day} >= ${since}::date` : undefined,
        until ? sql`${day} <= ${until}::date` : undefined,
        of,
        inArray(stageOf, stages),
      ),
    )
    .orderBy(sql`${day} desc nulls last`, desc(orders.number))
    .limit(HOLDER_LIMIT + 1);
  return rows.map((row) => ({
    id: row.id,
    order: orderName(row.ref, row.number),
    customer: row.customer,
    phone: row.phone,
    cod: row.payment === "cod" ? Number(row.cod) : null,
    what:
      (deliveryStages.find((stage) => stage.key === row.stage)?.label ?? row.stage) + (row.their ? ` · ${row.their}` : ""),
    day: row.day,
    pieces: null,
    days: null,
  }));
}
