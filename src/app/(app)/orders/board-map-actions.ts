"use server";

import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { customers, deliveryCompanies, orders } from "@/db/schema";
import { itemsInside } from "@/lib/awb";
import { requireDesk } from "@/lib/auth";
import { formatMoney, isUuid, orderName } from "@/lib/format";
import { ridersToChoose } from "@/lib/riders";
import { addressClash, orderSpot } from "@/lib/uae-areas";
import { setOrderProgress } from "./actions";

// "Map" on the Order Board: the orders nobody has yet (the lists New and
// On hold for packing), each where it goes, to be given to a rider or a
// delivery company from the map. A place is the order's area (no house is
// looked up), so the orders of one area are one dot.

export type MapOrder = {
  id: string;
  name: string;
  customer: string;
  cod: string;
  items: string;
  // "Dubai Marina, Dubai", as typed on the order.
  place: string;
  // When the customer wants it, when that was said.
  deliveryTime: string | null;
  // Its packing is on hold.
  hold: boolean;
  // The dot it is in; nothing when its area is not on the map.
  spot: string | null;
  // Its area and its street address name two places far apart: said in
  // words, so someone checks which is right before it is given out.
  clash: string | null;
};

export type MapSpot = {
  key: string;
  lat: number;
  lon: number;
  name: string;
  city: string;
  // The area was not found: this is the middle of its city.
  rough: boolean;
};

export type BoardMapState = {
  orders: MapOrder[];
  spots: MapSpot[];
  riders: { id: string; name: string }[];
  companies: { id: string; name: string }[];
};

// The most orders the map holds, and the most given away at once.
const MAP_MOST = 600;
const ASSIGN_MOST = 200;

export async function boardMapState(): Promise<BoardMapState> {
  await requireDesk();
  const [found, riders, companies] = await Promise.all([
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        payment: orders.payment,
        codAmount: orders.codAmount,
        exchangeOfId: orders.exchangeOfId,
        city: orders.city,
        area: orders.area,
        street: orders.street,
        address: orders.shippingAddress,
        holdAt: orders.packHoldAt,
        deliveryTime: orders.deliveryTime,
        pinLat: orders.pinLat,
        pinLon: orders.pinLon,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(eq(orders.status, "new"))
      .orderBy(asc(orders.createdAt), asc(orders.number))
      .limit(MAP_MOST),
    ridersToChoose(),
    db
      .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.active, true))
      .orderBy(asc(deliveryCompanies.name)),
  ]);
  const inside = await itemsInside(
    db,
    found.map((order) => order.id),
  );
  const spots = new Map<string, MapSpot>();
  const list = found.map((order): MapOrder => {
    const spot = orderSpot(order);
    const key = spot ? `${spot.lat.toFixed(5)},${spot.lon.toFixed(5)}` : null;
    if (spot && key && !spots.has(key)) spots.set(key, { key, ...spot });
    const cod = order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;
    const street = (order.street ?? order.address ?? "").replace(/\s+/g, " ").trim();
    const clash = addressClash(order.city, order.area, street);
    return {
      id: order.id,
      name: orderName(order.ref, order.number),
      customer: order.customer,
      cod: cod > 0 ? formatMoney(cod) : "Paid",
      items: inside.get(order.id) ?? "",
      place: [order.area, order.city].filter(Boolean).join(", "),
      deliveryTime: order.deliveryTime,
      hold: order.holdAt !== null,
      spot: key,
      clash: clash
        ? `The area is ${clash.area}, but the street address (“${street.length > 70 ? street.slice(0, 70) + "…" : street}”) names ${clash.other}, about ${clash.km} km away. Check which one is right.`
        : null,
    };
  });
  return {
    orders: list,
    spots: [...spots.values()],
    riders: riders.map((rider) => ({ id: rider.id, name: rider.name })),
    companies,
  };
}

// Gives the ticked orders to one rider ("r:<id>") or one delivery company
// ("c:<id>"), each the same way its own pop-up does it (so each has its
// line in the Activity Log, and one that someone else moved meanwhile is
// left as it is and said).
export async function assignFromMap(
  orderIds: string[],
  to: string,
): Promise<{ error: string } | { done: number; who: string; errors: string[] }> {
  await requireDesk();
  const ids = Array.isArray(orderIds) ? [...new Set(orderIds.map(String).filter(isUuid))] : [];
  if (ids.length === 0) return { error: "Tick at least one order." };
  if (ids.length > ASSIGN_MOST) {
    return { error: `That is more than ${ASSIGN_MOST} orders at once. Untick some and give the rest after.` };
  }
  const target = String(to ?? "");
  const id = target.slice(2);
  const way = target.startsWith("r:") ? "rider" : target.startsWith("c:") ? "company" : null;
  if (!way || !isUuid(id)) return { error: "Choose a rider or a delivery company." };
  let who: string;
  if (way === "rider") {
    const rider = (await ridersToChoose()).find((one) => one.id === id);
    if (!rider) return { error: "That rider can no longer be chosen." };
    who = rider.name;
  } else {
    const [company] = await db
      .select({ name: deliveryCompanies.name, active: deliveryCompanies.active })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.id, id));
    if (!company?.active) return { error: "That delivery company can no longer be chosen." };
    who = company.name;
  }
  const names = new Map(
    (
      await db
        .select({ id: orders.id, number: orders.number, ref: orders.trackingNumber })
        .from(orders)
        .where(inArray(orders.id, ids))
    ).map((order) => [order.id, orderName(order.ref, order.number)]),
  );
  let done = 0;
  const errors: string[] = [];
  for (const orderId of ids) {
    const name = names.get(orderId);
    if (!name) {
      errors.push("An order is no longer there.");
      continue;
    }
    const form = new FormData();
    // Only an order that is still New is given: one that was moved
    // meanwhile stays where it was put.
    form.set("was", "new");
    if (way === "rider") {
      form.set("rider", "on");
      form.set("riderId", id);
    } else {
      form.set("portal", "on");
      form.set("companyId", id);
    }
    try {
      const result = await setOrderProgress(orderId, null, form);
      if (result?.error) {
        errors.push(
          `${name}: ${result.error.startsWith("Someone else changed") ? "someone else moved it meanwhile, so it was left as it is." : result.error}`,
        );
      }
      else done += 1;
    } catch (err) {
      console.error("Assign from the map failed", err);
      errors.push(`${name}: it could not be saved.`);
    }
  }
  return { done, who, errors };
}
