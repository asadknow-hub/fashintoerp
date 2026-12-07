import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { riderPlaces } from "@/db/schema";
import { getRider } from "@/lib/auth";

const noStore = { headers: { "Cache-Control": "no-store" } };

// Where a rider is. Their own screen sends it now and then while it is open
// and they have turned "Share my location" on; the office sees the latest
// one on the Riders page's map. Only the rider's own place can be written,
// and only the latest is kept.
export async function POST(request: Request) {
  const rider = await getRider();
  if (!rider) return new Response("Please sign in.", { status: 401 });
  let said: { lat?: unknown; lon?: unknown; accuracy?: unknown };
  try {
    said = await request.json();
  } catch {
    return new Response("Not understood.", { status: 400 });
  }
  const lat = Number(said.lat);
  const lon = Number(said.lon);
  const accuracy = Number(said.accuracy);
  if (
    typeof said.lat !== "number" ||
    typeof said.lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return new Response("Not understood.", { status: 400 });
  }
  const sure = Number.isFinite(accuracy) && accuracy >= 0 ? Math.min(Math.round(accuracy), 1_000_000) : null;
  await db
    .insert(riderPlaces)
    .values({ riderId: rider.id, lat, lon, accuracy: sure })
    .onConflictDoUpdate({ target: riderPlaces.riderId, set: { lat, lon, accuracy: sure, at: sql`now()` } });
  return Response.json({ ok: true }, noStore);
}

// The rider stopped sharing: the office no longer sees where they were.
export async function DELETE() {
  const rider = await getRider();
  if (!rider) return new Response("Please sign in.", { status: 401 });
  await db.delete(riderPlaces).where(eq(riderPlaces.riderId, rider.id));
  return Response.json({ ok: true }, noStore);
}
