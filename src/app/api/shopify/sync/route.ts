import { timingSafeEqual } from "node:crypto";
import { shopifyIfDue } from "@/lib/shopify/sync";

// For an outside timer (a Vercel Cron Job, or any scheduler) to run the
// Shopify sync when nobody has the system open. It needs the CRON_SECRET
// environment variable, sent as "Authorization: Bearer <CRON_SECRET>"
// (Vercel's cron jobs send it by themselves).
export async function GET(request: Request) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return new Response("Unauthorized", { status: 401 });
  }
  await shopifyIfDue(true);
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
