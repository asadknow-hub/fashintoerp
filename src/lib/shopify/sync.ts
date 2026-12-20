import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { shopifyEvents, shopifyOrderLinks, shopifyState } from "@/db/schema";
import { logError } from "@/lib/error-log";
import { shopifyConfig } from "./config";
import { ShopifyError } from "./client";
import { fetchOrder, fetchOrdersPage, syncShopifyOrder } from "./orders";
import { queueMissed, runJobs } from "./push";
import { runExports } from "./send";

// The webhooks this system listens to. (Phase one: orders. Refunds,
// cancellations and products are left for later on purpose.)
export const TOPICS = { "orders/create": "ORDERS_CREATE", "orders/updated": "ORDERS_UPDATED" } as const;

const MAX_TRIES = 6;

// One webhook, kept in the inbox, dealt with: the order it names is read from
// Shopify as it is now (so deliveries that arrive late or out of order do no
// harm) and followed. Safe to run twice: a claimed event is not taken again.
export async function runEvent(id: string) {
  const [claimed] = await db.execute<{ id: string; resource_id: string | null; payload: { updated_at?: string }; attempts: number }>(sql`
    update shopify_events set attempts = attempts + 1, next_at = now() + interval '3 minutes'
    where id = ${id} and status in ('pending', 'failed') and next_at <= now()
    returning id, resource_id, payload, attempts`);
  if (!claimed) return;
  try {
    let status: "done" | "skipped" = "done";
    let said: string | null = null;
    // A delivery older than the version already seen needs no question to Shopify.
    const [link] = claimed.resource_id
      ? await db
          .select({ updatedAt: shopifyOrderLinks.shopifyUpdatedAt })
          .from(shopifyOrderLinks)
          .where(eq(shopifyOrderLinks.shopifyOrderId, claimed.resource_id))
      : [];
    const deliveredVersion = claimed.payload?.updated_at ? new Date(claimed.payload.updated_at) : null;
    if (!claimed.resource_id) {
      status = "skipped";
      said = "It did not name an order.";
    } else if (link?.updatedAt && deliveredVersion && link.updatedAt.getTime() >= deliveredVersion.getTime()) {
      status = "skipped";
      said = "A newer version was already seen.";
    } else {
      const order = await fetchOrder(claimed.resource_id);
      if (!order) {
        status = "skipped";
        said = "Shopify no longer has it (or it is older than 60 days).";
      } else {
        const result = await syncShopifyOrder(order);
        if (result === "off" || result === "too_old" || result === "stale" || result === "ours") status = "skipped";
        said =
          {
            off: "Order import is switched off.",
            too_old: "Made before order import was switched on.",
            stale: "A newer version was already seen.",
            imported: "Made into an ERP order.",
            held: "Held: see the Shopify page.",
            updated: "Changes copied to the ERP order.",
            notice: "A change was left as a notice on the order.",
            statuses: "Its Shopify statuses were updated.",
            gone: "Its ERP order no longer exists.",
            ours: "Sent from the ERP: not imported back.",
          }[result] ?? null;
      }
    }
    await db
      .update(shopifyEvents)
      .set({ status, error: said, doneAt: new Date() })
      .where(eq(shopifyEvents.id, claimed.id));
  } catch (err) {
    const retry = err instanceof ShopifyError ? err.retryable : true;
    const again = retry && claimed.attempts < MAX_TRIES;
    await db
      .update(shopifyEvents)
      .set({
        status: again ? "pending" : "failed",
        error: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
        nextAt: sql`now() + make_interval(mins => ${2 ** Math.max(0, claimed.attempts - 1)})`,
      })
      .where(eq(shopifyEvents.id, claimed.id));
  }
}

export async function runEvents(limit = 20) {
  const due = await db
    .select({ id: shopifyEvents.id })
    .from(shopifyEvents)
    .where(sql`${shopifyEvents.status} = 'pending' and ${shopifyEvents.nextAt} <= now()`)
    .orderBy(shopifyEvents.receivedAt)
    .limit(limit);
  for (const one of due) await runEvent(one.id);
  return due.length;
}

// The regular look for what the webhooks may have missed: every store order
// that changed since the last look (with a margin), followed as a webhook
// would be; orders held for a reason that may be fixed by now are tried
// again; and jobs the database may have missed are put in line.
export async function reconcile() {
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  if (!row) return { orders: 0, note: "No settings yet." };
  const parts: string[] = [];
  let seen = 0;
  if (row.ordersOn && row.ordersFrom) {
    const fromTime = Math.max(
      row.ordersFrom.getTime(),
      (row.reconcileFrom?.getTime() ?? row.ordersFrom.getTime()) - 15 * 60_000,
    );
    const search = `updated_at:>='${new Date(fromTime).toISOString()}' AND created_at:>='${row.ordersFrom.toISOString()}'`;
    let after: string | null = null;
    let newest = row.reconcileFrom?.getTime() ?? 0;
    const counts = new Map<string, number>();
    for (let page = 0; page < 8; page++) {
      const result = await fetchOrdersPage(search, after);
      for (const order of result.nodes) {
        const outcome = await syncShopifyOrder(order);
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
        newest = Math.max(newest, new Date(order.updatedAt).getTime());
        seen++;
      }
      if (!result.pageInfo.hasNextPage) break;
      after = result.pageInfo.endCursor;
    }
    // Held orders that did not change in Shopify: tried again, in case what
    // held them (a mapping) is fixed now.
    const held = await db
      .select({ id: shopifyOrderLinks.shopifyOrderId })
      .from(shopifyOrderLinks)
      .where(eq(shopifyOrderLinks.state, "held"))
      .orderBy(shopifyOrderLinks.updatedAt)
      .limit(10);
    for (const one of held) {
      const order = await fetchOrder(one.id);
      if (!order) continue;
      const outcome = await syncShopifyOrder(order);
      counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      await db
        .update(shopifyOrderLinks)
        .set({ updatedAt: new Date() })
        .where(eq(shopifyOrderLinks.shopifyOrderId, one.id));
    }
    parts.push(
      `${seen} changed ${seen === 1 ? "order" : "orders"} looked at` +
        (counts.size ? ` (${[...counts].map(([what, count]) => `${count} ${what.replace("_", " ")}`).join(", ")})` : ""),
    );
    await db
      .update(shopifyState)
      .set({ reconcileFrom: newest ? new Date(newest) : row.reconcileFrom })
      .where(eq(shopifyState.id, 1));
  } else {
    parts.push("order import is off");
  }
  const queued = await queueMissed();
  if (queued) parts.push(`${queued} missed ${queued === 1 ? "update" : "updates"} put in line`);
  const note = parts.join("; ") + ".";
  await db.update(shopifyState).set({ reconciledAt: new Date(), reconcileNote: note }).where(eq(shopifyState.id, 1));
  return { orders: seen, note };
}

// Everything that is due: webhooks waiting, updates for the store, and the
// regular look for missed changes. Called in the background whenever a
// screen checks in (every few minutes while someone uses the system), by
// the Shopify page's "Run now", and by /api/shopify/sync for an outside
// timer. Only one runs at a time, at most every 2 minutes.
const looks = globalThis as unknown as { shopifyLookAfter?: number };

export async function shopifyIfDue(force = false) {
  if (!shopifyConfig().ready) return;
  if (!force && performance.now() < (looks.shopifyLookAfter ?? 0)) return;
  looks.shopifyLookAfter = performance.now() + 60_000;
  try {
    const [mine] = await db
      .update(shopifyState)
      .set({ syncTriedAt: sql`now()` })
      .where(
        sql`${shopifyState.id} = 1
          and (${shopifyState.ordersOn} or ${shopifyState.inventoryMode} <> 'off' or ${shopifyState.fulfillmentMode} <> 'off')
          and (${force} or ${shopifyState.syncTriedAt} is null or ${shopifyState.syncTriedAt} < now() - interval '2 minutes')`,
      )
      .returning({ reconciledAt: shopifyState.reconciledAt });
    if (!mine) return;
    await runEvents();
    await runJobs();
    await runExports(4);
    if (force || !mine.reconciledAt || mine.reconciledAt.getTime() < Date.now() - 10 * 60_000) await reconcile();
    // Old finished records go after 60 days.
    await db.execute(sql`delete from shopify_events where status in ('done', 'skipped') and received_at < now() - interval '60 days'`);
    await db.execute(sql`delete from shopify_jobs where status in ('done', 'dry_run') and created_at < now() - interval '60 days'`);
  } catch (err) {
    console.error("The Shopify sync failed", err instanceof Error ? err.message : err);
    await logError({
      path: "Shopify sync",
      message: `The Shopify sync stopped: ${err instanceof Error ? err.message : String(err)}`.slice(0, 1000),
      digest: null,
    }).catch(() => {});
  }
}
