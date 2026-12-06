import "server-only";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orderItems, orders } from "@/db/schema";
import { itemsInside } from "@/lib/awb";
import { formatDateTime, formatMoney, orderName, ownAwbNumber } from "@/lib/format";
import { getSettings } from "@/lib/settings";

// "Create AWB" on the Order Board: our own airway bills, for the parcels
// our own riders deliver. One is a label for the parcel, printed two to an
// A4 sheet (one stays on the parcel, one is signed and comes back), laid
// out like the delivery company's.
//
// The number on it is made from the order's own number, so an order has
// one airway bill number for good and it never has to be stored.

// Where our own parcels are sent from, until it is typed in.
const HOME = "Ajman, United Arab Emirates";

export type Shipper = { name: string; phone: string; address: string };
export async function shipper(): Promise<Shipper> {
  const business = await getSettings();
  return {
    name: business?.businessName?.trim() || "",
    phone: business?.shipperPhone?.trim() || "",
    address: business?.shipperAddress?.trim() || HOME,
  };
}

// The cash to take at the door, as the label writes it: "99.00".
const codOf = (order: { payment: string; exchangeOfId: string | null; codAmount: string }) =>
  order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;

export type OwnAwbChoice = {
  id: string;
  awb: string;
  name: string;
  customer: string;
  place: string;
  cod: string;
  items: string;
  // Who it is with: one of our riders, or nobody yet (still New).
  rider: string | null;
  // When its label was last made, and by whom.
  made: string | null;
  madeBy: string | null;
};

// The orders a label can be made for: the ones with our riders that are
// not delivered yet, then the ones still New.
export async function ownAwbChoices(timezone: string): Promise<OwnAwbChoice[]> {
  const found = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      payment: orders.payment,
      codAmount: orders.codAmount,
      exchangeOfId: orders.exchangeOfId,
      city: orders.city,
      area: orders.area,
      riderId: orders.riderId,
      riderName: orders.riderName,
      madeAt: orders.ownAwbAt,
      madeBy: orders.ownAwbByName,
      customer: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      or(
        and(isNotNull(orders.riderId), inArray(orders.status, ["new", "confirmed", "packed", "shipped"])),
        eq(orders.status, "new"),
      ),
    )
    .orderBy(sql`${orders.riderId} is null`, asc(orders.riderName), asc(orders.createdAt), asc(orders.number))
    .limit(500);
  const inside = await itemsInside(
    db,
    found.map((order) => order.id),
  );
  return found.map((order) => ({
    id: order.id,
    awb: ownAwbNumber(order.number),
    name: orderName(order.ref, order.number),
    customer: order.customer,
    place: [order.area, order.city].filter(Boolean).join(", "),
    cod: codOf(order) > 0 ? formatMoney(codOf(order)) : "Paid",
    items: inside.get(order.id) ?? "",
    rider: order.riderId ? (order.riderName ?? "Rider") : null,
    made: order.madeAt ? formatDateTime(order.madeAt, timezone) : null,
    madeBy: order.madeBy,
  }));
}

export type OwnAwbLabel = {
  id: string;
  awb: string;
  name: string;
  cod: string;
  customer: string;
  mobile: string;
  area: string;
  address: string;
  items: string;
  instruction: string;
  day: string;
  service: string;
  payment: string;
  rider: string;
  pieces: number;
};

// At most this many labels in one go (each is a sheet of paper).
export const OWN_AWB_MOST = 200;

// Everything the labels of some orders say, in the order they were asked
// for. Orders that are not there (or were cancelled) are left out.
export async function ownAwbLabels(orderIds: string[], timezone: string): Promise<OwnAwbLabel[]> {
  const ids = [...new Set(orderIds)].slice(0, OWN_AWB_MOST);
  if (ids.length === 0) return [];
  // Today's date where the business is: "2026-12-05".
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
  const [found, counts] = await Promise.all([
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        payment: orders.payment,
        codAmount: orders.codAmount,
        exchangeOfId: orders.exchangeOfId,
        country: orders.country,
        city: orders.city,
        area: orders.area,
        street: orders.street,
        shippingAddress: orders.shippingAddress,
        phone2: orders.phone2,
        instruction: orders.instruction,
        riderId: orders.riderId,
        riderName: orders.riderName,
        customer: customers.name,
        phone: customers.phone,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(and(inArray(orders.id, ids), sql`${orders.status} <> 'cancelled'`)),
    db
      .select({ orderId: orderItems.orderId, pieces: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
      .from(orderItems)
      .where(inArray(orderItems.orderId, ids))
      .groupBy(orderItems.orderId),
  ]);
  const inside = await itemsInside(db, ids);
  const pieces = new Map(counts.map((row) => [row.orderId, row.pieces]));
  const byId = new Map(found.map((order) => [order.id, order]));
  return ids.flatMap((id) => {
    const order = byId.get(id);
    if (!order) return [];
    const cod = codOf(order);
    return [
      {
        id,
        awb: ownAwbNumber(order.number),
        name: orderName(order.ref, order.number),
        cod: cod.toFixed(2),
        customer: order.customer,
        mobile: [order.phone, order.phone2].filter(Boolean).join(", "),
        area: order.area?.trim() ?? "",
        // The street first; the one-line address when there is no street.
        address: order.street?.trim()
          ? [order.street.trim(), order.area?.trim(), order.city?.trim(), order.country?.trim()].filter(Boolean).join(", ")
          : (order.shippingAddress?.trim() ?? ""),
        items: inside.get(id) ?? "",
        instruction: order.instruction?.trim() ?? "",
        day,
        service: order.exchangeOfId ? "Exchange Delivery" : "Home Delivery",
        payment: cod > 0 ? "Cash on Delivery" : "Prepaid",
        rider: order.riderId ? (order.riderName ?? "") : "",
        pieces: pieces.get(id) ?? 0,
      },
    ];
  });
}
