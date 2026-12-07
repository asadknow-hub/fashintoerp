import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Live } from "@/components/live";
import { db } from "@/db";
import { customers, orders, riderPlaces, users } from "@/db/schema";
import { formatDateTime, orderName } from "@/lib/format";
import { ridersMapPulse } from "@/lib/pulse";
import { areaSpot } from "@/lib/uae-areas";
import { type MapRider, RidersMap } from "./riders-map";

// One colour for each rider, the same on their pin, their stops and their
// line of the list.
const COLOURS = ["#4f46e5", "#0d9488", "#db2777", "#d97706", "#2563eb", "#7c3aed", "#059669", "#dc2626"];

// A place seen this long ago still counts as where the rider is now.
const FRESH_SECONDS = 300;

// The Riders page's map: where each rider is (the place their phone last
// shared, see src/app/api/rider-place), and the places of the orders that
// are with them now. It follows the riders by itself.
export async function RidersMapView({ timezone }: { timezone: string }) {
  const [stamp, riders, rows] = await Promise.all([
    ridersMapPulse(),
    db
      .select({
        id: users.id,
        name: users.name,
        active: users.active,
        lat: riderPlaces.lat,
        lon: riderPlaces.lon,
        accuracy: riderPlaces.accuracy,
        at: riderPlaces.at,
        // Worked out by the database, so it does not depend on any clock
        // but its own.
        ago: sql<number | null>`extract(epoch from (now() - ${riderPlaces.at}))::int`,
      })
      .from(users)
      .leftJoin(riderPlaces, eq(riderPlaces.riderId, users.id))
      .where(eq(users.role, "rider"))
      .orderBy(desc(users.active), asc(users.name)),
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        riderId: orders.riderId,
        city: orders.city,
        area: orders.area,
        street: orders.street,
        address: orders.shippingAddress,
        failedAt: orders.riderFailedAt,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(and(isNotNull(orders.riderId), inArray(orders.status, ["confirmed", "packed", "shipped"])))
      .orderBy(asc(orders.portalAt), asc(orders.number))
      .limit(800),
  ]);

  const seen = (ago: number, at: Date) =>
    ago < 90
      ? "now"
      : ago < 3600
        ? `${Math.round(ago / 60)} min ago`
        : formatDateTime(at, timezone);

  const shown: MapRider[] = [];
  riders.forEach((rider, index) => {
    const mine = rows.filter((row) => row.riderId === rider.id);
    const place =
      rider.lat !== null && rider.lon !== null && rider.at !== null && rider.ago !== null
        ? {
            lat: rider.lat,
            lon: rider.lon,
            accuracy: rider.accuracy,
            seen: seen(rider.ago, rider.at),
            fresh: rider.ago <= FRESH_SECONDS,
          }
        : null;
    // A rider whose access is off shows only while something is still theirs.
    if (!rider.active && mine.length === 0 && !place) return;
    const stops = new Map<string, MapRider["stops"][number]>();
    let off = 0;
    for (const row of mine) {
      const spot = areaSpot(row.city, row.area, row.street ?? row.address);
      if (!spot) {
        off += 1;
        continue;
      }
      const key = `${spot.lat.toFixed(5)},${spot.lon.toFixed(5)}`;
      const stop = stops.get(key) ?? { key, lat: spot.lat, lon: spot.lon, name: spot.name, city: spot.city, rough: spot.rough, orders: [] };
      stop.orders.push({
        id: row.id,
        name: orderName(row.ref, row.number),
        customer: row.customer,
        out: row.status === "shipped",
        failed: row.failedAt !== null,
      });
      stops.set(key, stop);
    }
    shown.push({
      id: rider.id,
      name: rider.name,
      colour: COLOURS[index % COLOURS.length],
      active: rider.active,
      place,
      out: mine.filter((row) => row.status === "shipped").length,
      toPick: mine.filter((row) => row.status !== "shipped").length,
      off,
      stops: [...stops.values()],
    });
  });

  return (
    <>
      <Live of="riders-map" stamp={stamp} every={8000} />
      <RidersMap riders={shown} />
    </>
  );
}
