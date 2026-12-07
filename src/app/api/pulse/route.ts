import { getDesk, getRider } from "@/lib/auth";
import { boardPulse, riderPulse, ridersMapPulse, ridersPulse } from "@/lib/pulse";

const noStore = { headers: { "Cache-Control": "no-store" } };

// The mark of what a screen shows right now (see lib/pulse): asked every few
// seconds by a screen that keeps itself up to date.
export async function POST(request: Request) {
  const of = new URL(request.url).searchParams.get("of");
  if (of === "rider") {
    const rider = await getRider();
    if (!rider) return new Response("Please sign in.", { status: 401 });
    return Response.json({ stamp: await riderPulse(rider.id) }, noStore);
  }
  if (!(await getDesk())) return new Response("Please sign in.", { status: 401 });
  if (of === "riders") return Response.json({ stamp: await ridersPulse() }, noStore);
  if (of === "riders-map") return Response.json({ stamp: await ridersMapPulse() }, noStore);
  if (of === "board") return Response.json({ stamp: await boardPulse() }, noStore);
  return new Response("Not found", { status: 404 });
}
