import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deliveryCompanies,
  orders,
  products,
  shopifyJobs,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  variants,
} from "@/db/schema";
import { orderName } from "@/lib/format";
import { shopifyConfig } from "./config";
import { ShopifyError, shopifyGraphql } from "./client";

// ERP → Shopify: the stock of each mapped size and color at the chosen
// location, and the fact that an order went out (a fulfillment, with the
// company and FO number as tracking). The database puts a job in line when
// either changes; a job always sends the values as they are when it runs.
//
// In "dry run" a job works out exactly what it would send and keeps that
// (shown on the Shopify page), sending nothing. It sends only when the mode
// is "live", an Owner approved the mappings and test results, and the server
// allows changing the store (SHOPIFY_STORE_WRITES).

const MAX_TRIES = 5;

type Job = typeof shopifyJobs.$inferSelect;
type Outcome = { status: "done" | "dry_run"; sent: Record<string, unknown> };

async function state() {
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  return row;
}

// May this kind of job send to the store now? (Otherwise: why not.)
function mayWrite(row: Awaited<ReturnType<typeof state>>, mode: string) {
  if (mode !== "live") return "dry";
  if (!shopifyConfig().writesOn) return "Changing the store is switched off on the server (SHOPIFY_STORE_WRITES).";
  if (!row?.approvedAt) return "The mappings and test results have not been approved (or a mapping changed since).";
  if (!row.locationId) return "No Shopify location is chosen as the ERP's shelf.";
  return "ok";
}

async function inventoryJob(job: Job, row: Awaited<ReturnType<typeof state>>): Promise<Outcome> {
  const [item] = await db
    .select({
      linkId: shopifyVariantLinks.id,
      inventoryItemId: shopifyVariantLinks.inventoryItemId,
      title: shopifyVariantLinks.title,
      sku: variants.sku,
      stock: variants.stock,
      onShopify: products.onShopify,
    })
    .from(shopifyVariantLinks)
    .innerJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(and(eq(shopifyVariantLinks.variantId, job.subjectId), eq(shopifyVariantLinks.state, "approved")));
  if (!item) return { status: "done", sent: { skipped: "It is no longer mapped to a store variant." } };
  if (!item.inventoryItemId) throw new ShopifyError("The store variant's inventory item is not known: load the products again.");
  // Pieces owed (stock below zero) are none in the store; a product marked
  // "not on Shopify" has none there either.
  const quantity = item.onShopify ? Math.max(0, item.stock) : 0;
  const plan = { variant: item.title, sku: item.sku, location: row?.locationName ?? null, available: quantity };
  const may = mayWrite(row, row?.inventoryMode ?? "off");
  if (may === "dry") return { status: "dry_run", sent: { ...plan, would: `set "available" to ${quantity}` } };
  if (may !== "ok") throw new ShopifyError(may);
  // What the store has now, so the change is made only from that number
  // (a sale in the store at the same moment makes it refuse, then it is read
  // again and tried once more).
  const { data } = await shopifyGraphql<{
    inventoryItem: {
      tracked: boolean;
      inventoryLevel: { quantities: { name: string; quantity: number }[] } | null;
    } | null;
  }>(
    `query ErpLevel($item: ID!, $location: ID!) {
      inventoryItem(id: $item) {
        tracked
        inventoryLevel(locationId: $location) { quantities(names: ["available"]) { name quantity } }
      }
    }`,
    { item: item.inventoryItemId, location: row!.locationId },
  );
  if (!data.inventoryItem) throw new ShopifyError("The store variant no longer exists: load the products again.");
  if (!data.inventoryItem.tracked) {
    throw new ShopifyError(`"${item.title}" does not track quantity in Shopify: turn on "Track quantity" for it there.`);
  }
  if (!data.inventoryItem.inventoryLevel) {
    throw new ShopifyError(`"${item.title}" is not stocked at ${row!.locationName ?? "the chosen location"} in Shopify.`);
  }
  const now = data.inventoryItem.inventoryLevel.quantities.find((one) => one.name === "available")?.quantity ?? 0;
  if (now !== quantity) {
    const { data: done } = await shopifyGraphql<{
      inventorySetQuantities: { userErrors: { code: string | null; field: string[] | null; message: string }[] };
    }>(
      `mutation ErpSetStock($input: InventorySetQuantitiesInput!, $key: String!) {
        inventorySetQuantities(input: $input) @idempotent(key: $key) {
          userErrors { code field message }
        }
      }`,
      {
        input: {
          name: "available",
          reason: "correction",
          referenceDocumentUri: `erp://fashinto/stock/${job.subjectId}`,
          quantities: [
            { inventoryItemId: item.inventoryItemId, locationId: row!.locationId, quantity, changeFromQuantity: now },
          ],
        },
        // The same change asked again (an answer lost on the way) is the
        // same key, so the store makes it only once.
        key: `erp-stock-${job.id}-${now}-${quantity}`,
      },
      { write: "inventory", safeToRepeat: true },
    );
    const errors = done.inventorySetQuantities.userErrors;
    if (errors.length > 0) {
      const stale = errors.some((one) => one.code === "CHANGE_FROM_QUANTITY_STALE");
      throw new ShopifyError(`Shopify refused the stock: ${errors.map((one) => one.message).join(" · ")}`, stale, errors[0].code);
    }
  }
  await db
    .update(shopifyVariantLinks)
    .set({ lastQty: quantity, lastQtyAt: new Date() })
    .where(eq(shopifyVariantLinks.id, item.linkId));
  return { status: "done", sent: { ...plan, was: now, changed: now !== quantity } };
}

async function fulfillmentJob(job: Job, row: Awaited<ReturnType<typeof state>>): Promise<Outcome> {
  const [order] = await db
    .select({
      linkId: shopifyOrderLinks.id,
      shopifyOrderId: shopifyOrderLinks.shopifyOrderId,
      shopifyName: shopifyOrderLinks.name,
      fulfillmentId: shopifyOrderLinks.fulfillmentId,
      sentTracking: shopifyOrderLinks.sentTracking,
      status: orders.status,
      dispatchedAt: orders.dispatchedAt,
      ref: orders.trackingNumber,
      number: orders.number,
      company: deliveryCompanies.name,
      riderId: orders.riderId,
    })
    .from(shopifyOrderLinks)
    .innerJoin(orders, eq(orders.id, shopifyOrderLinks.orderId))
    .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
    .where(and(eq(shopifyOrderLinks.orderId, job.subjectId), eq(shopifyOrderLinks.state, "imported")));
  if (!order) return { status: "done", sent: { skipped: "It is not an order from the store." } };
  if (!order.dispatchedAt || !["shipped", "delivered"].includes(order.status)) {
    return { status: "done", sent: { skipped: "It has not gone out." } };
  }
  const company = order.company ?? (order.riderId ? "Fashinto own delivery" : "Other");
  const number = orderName(order.ref, order.number);
  const tracking = `${company}|${number}`;
  if (order.fulfillmentId && order.sentTracking === tracking) {
    return { status: "done", sent: { skipped: "The store already has this tracking." } };
  }
  const plan = { order: order.shopifyName, company, number, notifyCustomer: false };
  const may = mayWrite(row, row?.fulfillmentMode ?? "off");
  if (may === "dry") {
    return {
      status: "dry_run",
      sent: { ...plan, would: order.fulfillmentId ? "change the tracking of its fulfillment" : "mark it as fulfilled, with this tracking" },
    };
  }
  if (may !== "ok") throw new ShopifyError(may);

  const save = async (fulfillmentId: string) =>
    db
      .update(shopifyOrderLinks)
      .set({ fulfillmentId, sentTracking: tracking, updatedAt: new Date() })
      .where(eq(shopifyOrderLinks.id, order.linkId));

  if (order.fulfillmentId) {
    const { data } = await shopifyGraphql<{
      fulfillmentTrackingInfoUpdate: { userErrors: { field: string[] | null; message: string }[] };
    }>(
      `mutation ErpTracking($id: ID!, $tracking: FulfillmentTrackingInput!) {
        fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $tracking, notifyCustomer: false) {
          userErrors { field message }
        }
      }`,
      { id: order.fulfillmentId, tracking: { company, number } },
      { write: "fulfillment", safeToRepeat: true },
    );
    const errors = data.fulfillmentTrackingInfoUpdate.userErrors;
    if (errors.length > 0) throw new ShopifyError(`Shopify refused the tracking: ${errors.map((one) => one.message).join(" · ")}`);
    await save(order.fulfillmentId);
    return { status: "done", sent: { ...plan, did: "changed the tracking" } };
  }

  // What is still to be sent, and where from.
  const { data } = await shopifyGraphql<{
    order: {
      fulfillments: { id: string; trackingInfo: { number: string | null }[] }[];
      fulfillmentOrders: { nodes: { id: string; status: string; assignedLocation: { location: { id: string; name: string } | null } }[] };
    } | null;
  }>(
    `query ErpToFulfil($id: ID!) {
      order(id: $id) {
        fulfillments(first: 20) { id trackingInfo { number } }
        fulfillmentOrders(first: 20) { nodes { id status assignedLocation { location { id name } } } }
      }
    }`,
    { id: order.shopifyOrderId },
  );
  if (!data.order) throw new ShopifyError("The order is no longer in the store (or is older than 60 days).");
  // Made already by an earlier try whose answer was lost: that one is kept.
  const earlier = data.order.fulfillments.find((one) => one.trackingInfo.some((info) => info.number === number));
  if (earlier) {
    await save(earlier.id);
    return { status: "done", sent: { ...plan, did: "found it already marked as fulfilled" } };
  }
  const open = data.order.fulfillmentOrders.nodes.filter((one) => one.status === "OPEN" || one.status === "IN_PROGRESS");
  if (open.length === 0) {
    // Marked so the regular look for missed updates does not ask again.
    await db
      .update(shopifyOrderLinks)
      .set({ sentTracking: "fulfilled in Shopify", updatedAt: new Date() })
      .where(eq(shopifyOrderLinks.id, order.linkId));
    return { status: "done", sent: { ...plan, skipped: "Nothing is left to fulfil in Shopify (done there by hand?)." } };
  }
  const elsewhere = open.find((one) => one.assignedLocation.location?.id !== row!.locationId);
  if (elsewhere) {
    throw new ShopifyError(
      `In Shopify the order is to be sent from ${elsewhere.assignedLocation.location?.name ?? "another location"}, not ${row!.locationName}: not marked. Move it there, or fulfil it by hand.`,
    );
  }
  const { data: made } = await shopifyGraphql<{
    fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: { field: string[] | null; message: string }[] };
  }>(
    `mutation ErpFulfil($fulfillment: FulfillmentInput!) {
      fulfillmentCreate(fulfillment: $fulfillment) {
        fulfillment { id }
        userErrors { field message }
      }
    }`,
    {
      fulfillment: {
        lineItemsByFulfillmentOrder: open.map((one) => ({ fulfillmentOrderId: one.id })),
        trackingInfo: { company, number },
        notifyCustomer: false,
      },
    },
    // Not sent twice by itself: a lost answer is found above on the next try.
    { write: "fulfillment" },
  );
  const errors = made.fulfillmentCreate.userErrors;
  if (errors.length > 0 || !made.fulfillmentCreate.fulfillment) {
    throw new ShopifyError(`Shopify refused the fulfillment: ${errors.map((one) => one.message).join(" · ") || "no reason given"}`);
  }
  await save(made.fulfillmentCreate.fulfillment.id);
  return { status: "done", sent: { ...plan, did: "marked it as fulfilled" } };
}

// Runs the jobs that are due, a few at a time. Two runs at once never take
// the same job (each one is claimed first).
export async function runJobs(limit = 20) {
  const row = await state();
  const claimed = await db.execute<{ id: string }>(sql`
    update shopify_jobs set attempts = attempts + 1, next_at = now() + interval '3 minutes'
    where id in (
      select id from shopify_jobs
      where status = 'waiting' and next_at <= now()
      order by next_at
      limit ${limit}
      for update skip locked
    )
    returning id`);
  let done = 0;
  for (const { id } of claimed) {
    const [job] = await db.select().from(shopifyJobs).where(eq(shopifyJobs.id, id));
    if (!job) continue;
    const mode = job.kind === "inventory" ? row?.inventoryMode : row?.fulfillmentMode;
    try {
      const outcome =
        mode === "off"
          ? ({ status: "done", sent: { skipped: "Switched off." } } as Outcome)
          : job.kind === "inventory"
            ? await inventoryJob(job, row)
            : await fulfillmentJob(job, row);
      await db
        .update(shopifyJobs)
        .set({ status: outcome.status, sent: outcome.sent, error: null, doneAt: new Date() })
        .where(eq(shopifyJobs.id, job.id));
      done++;
    } catch (err) {
      const retry = err instanceof ShopifyError ? err.retryable : true;
      const message = err instanceof Error ? err.message : String(err);
      const again = retry && job.attempts < MAX_TRIES;
      await db
        .update(shopifyJobs)
        .set({
          status: again ? "waiting" : "failed",
          error: message.slice(0, 1000),
          // 1, 2, 4, 8 minutes...
          nextAt: sql`now() + make_interval(mins => ${2 ** Math.max(0, job.attempts - 1)})`,
        })
        .where(eq(shopifyJobs.id, job.id));
    }
  }
  return { claimed: claimed.length, done };
}

// Puts a job in line for each mapped size and color (after the mappings are
// approved, or to make sure the store has the ERP's stock).
export async function queueAllStock() {
  const rows = await db.execute(sql`
    insert into shopify_jobs (kind, subject_id)
    select 'inventory', l.variant_id from shopify_variant_links l
    where l.state = 'approved' and l.variant_id is not null
    on conflict (kind, subject_id) where status in ('waiting', 'failed')
    do update set status = 'waiting', next_at = now(), attempts = 0
    returning id`);
  return rows.length;
}

// What the database's own triggers would have put in line but may have
// missed (a trigger never stops a change from being saved): sizes and colors
// whose stock is not what was last sent, and store orders that went out but
// were not marked (also those that went out during a dry run). Only when
// sending for real (in a dry run nothing is "last sent").
export async function queueMissed() {
  const row = await state();
  let queued = 0;
  if (row?.inventoryMode === "live") {
    const rows = await db.execute(sql`
      insert into shopify_jobs (kind, subject_id)
      select 'inventory', l.variant_id from shopify_variant_links l
      join variants v on v.id = l.variant_id
      join products p on p.id = v.product_id
      where l.state = 'approved' and l.last_qty is distinct from (case when p.on_shopify then greatest(v.stock, 0) else 0 end)
        and not exists (select 1 from shopify_jobs j where j.kind = 'inventory' and j.subject_id = l.variant_id and j.status in ('waiting', 'failed'))
      on conflict do nothing
      returning id`);
    queued += rows.length;
  }
  if (row?.fulfillmentMode === "live") {
    const rows = await db.execute(sql`
      insert into shopify_jobs (kind, subject_id)
      select 'fulfillment', o.id from shopify_order_links l
      join orders o on o.id = l.order_id
      where l.state = 'imported' and o.dispatched_at is not null and o.status in ('shipped', 'delivered')
        and l.sent_tracking is null
        and o.dispatched_at > now() - interval '30 days'
        and not exists (select 1 from shopify_jobs j where j.kind = 'fulfillment' and j.subject_id = o.id and j.status in ('waiting', 'failed'))
      on conflict do nothing
      returning id`);
    queued += rows.length;
  }
  return queued;
}
