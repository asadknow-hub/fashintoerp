import { after } from "next/server";
import { db } from "@/db";
import { shopifyEvents } from "@/db/schema";
import { shopifyConfig } from "@/lib/shopify/config";
import { webhookSigned } from "@/lib/shopify/verify";
import { runEvent, TOPICS } from "@/lib/shopify/sync";

// Where Shopify delivers its webhooks (orders created and updated).
//
// 1. The signature is checked against the body exactly as it arrived, before
//    anything reads it; anything not from this store and this app is refused.
// 2. The delivery is kept in the inbox under its X-Shopify-Webhook-Id: a
//    second delivery of the same one (Shopify retries for 4 hours when it
//    does not get a 200 in time) is dropped there.
// 3. Shopify gets its 200 at once; the order is dealt with just after, and
//    anything that fails is tried again later (see lib/shopify/sync).
export async function POST(request: Request) {
  const config = shopifyConfig();
  if (!config.secret) return new Response("Not set up", { status: 503 });
  const raw = Buffer.from(await request.arrayBuffer());
  if (!webhookSigned(raw, request.headers.get("x-shopify-hmac-sha256"), config.secret)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const shop = (request.headers.get("x-shopify-shop-domain") ?? "").toLowerCase();
  if (!config.domainOk || shop !== config.domain) return new Response("Unknown shop", { status: 401 });
  const webhookId = request.headers.get("x-shopify-webhook-id");
  const topic = request.headers.get("x-shopify-topic") ?? "";
  if (!webhookId) return new Response("Missing webhook id", { status: 400 });
  // A topic this system does not follow is answered (so Shopify stops
  // sending it again) and otherwise ignored.
  if (!(topic in TOPICS)) return new Response("OK", { status: 200 });
  let payload: { admin_graphql_api_id?: string; updated_at?: string };
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const triggered = Date.parse(request.headers.get("x-shopify-triggered-at") ?? "");
  // Only what is needed is kept of the order (which one, and its version).
  const resourceId = typeof payload.admin_graphql_api_id === "string" ? payload.admin_graphql_api_id.slice(0, 200) : null;
  const [kept] = await db
    .insert(shopifyEvents)
    .values({
      webhookId: webhookId.slice(0, 200),
      eventId: request.headers.get("x-shopify-event-id")?.slice(0, 200) ?? null,
      topic,
      resourceId,
      triggeredAt: Number.isFinite(triggered) ? new Date(triggered) : null,
      payload: { updated_at: typeof payload.updated_at === "string" ? payload.updated_at : undefined },
    })
    .onConflictDoNothing({ target: shopifyEvents.webhookId })
    .returning({ id: shopifyEvents.id });
  if (kept) after(() => runEvent(kept.id));
  return new Response("OK", { status: 200 });
}
