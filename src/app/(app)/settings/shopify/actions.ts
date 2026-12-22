"use server";

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { headers } from "next/headers";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import {
  shopifyEvents,
  shopifyJobs,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  variants,
} from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid } from "@/lib/format";
import { NEEDED_SCOPES, shopifyConfig } from "@/lib/shopify/config";
import { ShopifyError, shopifyGraphql } from "@/lib/shopify/client";
import { loadStoreVariants, type StoreLocation } from "@/lib/shopify/mapping";
import { fetchOrder, fetchOrdersPage, importPlan, linkToExisting, planOrder, variantMaps } from "@/lib/shopify/orders";
import { queueAllStock, runJobs } from "@/lib/shopify/push";
import { reconcile, runEvent, runEvents, TOPICS } from "@/lib/shopify/sync";

// The Shopify page's buttons. Only an Owner or the System Admin may use them.
// Everything here reads the store, except "Register webhooks" (which tells
// Shopify where to send order news) and the sending of stock and
// fulfillments once switched to "live" after approval.

const said = (err: unknown) =>
  err instanceof ShopifyError ? err.message : `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;

async function getState() {
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  if (row) return row;
  await db.insert(shopifyState).values({ id: 1 }).onConflictDoNothing();
  const [made] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  return made;
}

// A mapping or the location changed: what was approved is no longer what
// is in use, so sending for real stops until it is looked at again.
async function takeBackApproval(why: string, user: { id: string; name: string }) {
  const row = await getState();
  if (!row.approvedAt) return;
  await db
    .update(shopifyState)
    .set({
      approvedAt: null,
      approvedByName: null,
      inventoryMode: sql`case when ${shopifyState.inventoryMode} = 'live' then 'dry_run' else ${shopifyState.inventoryMode} end`,
      fulfillmentMode: sql`case when ${shopifyState.fulfillmentMode} = 'live' then 'dry_run' else ${shopifyState.fulfillmentMode} end`,
    })
    .where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.approval_taken_back",
    subject: "Shopify",
    summary: `The approval of the Shopify mappings was taken back (${why}); live sending is back to a dry run`,
  });
}

export type ConnectionCheck = {
  ok: boolean;
  error?: string;
  shop?: { name: string; domain: string; currency: string; timezone: string };
  granted?: string[];
  missing?: string[];
  locations?: StoreLocation[];
  customerData?: "ok" | "blocked" | "no orders";
  customerNote?: string;
};

// Read only: who the store is, what the app may do there, its locations, and
// whether customer details can be read.
export async function testConnection(): Promise<ActionState> {
  const user = await requireOwner();
  const config = shopifyConfig();
  let check: ConnectionCheck;
  if (!config.ready) {
    check = { ok: false, error: "The environment variables are not all set yet (see the list above)." };
  } else {
    try {
      const { data } = await shopifyGraphql<{
        shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string };
        currentAppInstallation: { accessScopes: { handle: string }[] };
        locations: { nodes: StoreLocation[] };
      }>(`query ErpCheck {
        shop { name myshopifyDomain currencyCode ianaTimezone }
        currentAppInstallation { accessScopes { handle } }
        locations(first: 50) { nodes { id name isActive fulfillsOnlineOrders } }
      }`);
      const granted = data.currentAppInstallation.accessScopes.map((one) => one.handle);
      // write_x includes read_x.
      const has = (scope: string) => granted.includes(scope) || granted.includes(scope.replace(/^read_/, "write_"));
      const missing = NEEDED_SCOPES.map((one) => one.scope).filter((scope) => !has(scope));
      check = {
        ok: missing.filter((scope) => scope.startsWith("read_")).length === 0,
        shop: {
          name: data.shop.name,
          domain: data.shop.myshopifyDomain,
          currency: data.shop.currencyCode,
          timezone: data.shop.ianaTimezone,
        },
        granted,
        missing,
        locations: data.locations.nodes,
      };
      // Customer names, phones and addresses are "protected customer data":
      // the app must be given access to them (Dev Dashboard) to import orders.
      try {
        const { data: one } = await shopifyGraphql<{ orders: { nodes: { name: string; shippingAddress: { phone: string | null } | null }[] } }>(
          `query ErpCustomerData { orders(first: 1, reverse: true) { nodes { name shippingAddress { name phone address1 } } } }`,
        );
        check.customerData = one.orders.nodes.length ? "ok" : "no orders";
      } catch (err) {
        check.customerData = "blocked";
        check.customerNote = said(err);
        check.ok = false;
      }
    } catch (err) {
      check = { ok: false, error: said(err) };
    }
  }
  await getState();
  await db.update(shopifyState).set({ check, checkedAt: new Date() }).where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.checked",
    subject: "Shopify",
    summary: check.ok ? `Tested the Shopify connection: ${check.shop?.name}` : `Tested the Shopify connection: not ready (${check.error ?? check.missing?.join(", ") ?? check.customerNote ?? ""})`,
  });
  pagesChanged();
  return check.ok ? { ok: "Connected. Nothing was changed in the store." } : { error: check.error ?? "Connected, but something is missing: see below." };
}

export async function chooseLocation(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const id = String(form.get("location") ?? "");
  const row = await getState();
  const location = (row.check as ConnectionCheck | null)?.locations?.find((one) => one.id === id);
  if (!location) return { error: "Choose one of the store's locations (test the connection first)." };
  if (row.locationId === location.id) return { ok: "Already chosen." };
  await takeBackApproval("the location changed", user);
  await db
    .update(shopifyState)
    .set({ locationId: location.id, locationName: location.name })
    .where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.location",
    subject: "Shopify",
    summary: `Chose the Shopify location "${location.name}" as the ERP's stock`,
  });
  pagesChanged();
  return { ok: `${location.name} is the ERP's stock in Shopify now.` };
}

export async function loadProducts(): Promise<ActionState> {
  const user = await requireOwner();
  try {
    const result = await loadStoreVariants();
    await audit(user, {
      area: "settings",
      action: "shopify.products_loaded",
      subject: "Shopify",
      summary:
        `Loaded ${result.store} store variants for mapping` +
        (result.gone ? `; ${result.gone} no longer in the store ${result.gone === 1 ? "was" : "were"} unlinked` : ""),
    });
    pagesChanged();
    const c = result.counts as Record<string, number>;
    return {
      ok: `Loaded ${result.store} variants: ${c.approved ?? 0} approved, ${c.suggested ?? 0} suggested, ${(c.ambiguous ?? 0) + (c.unmatched ?? 0)} to look at.${result.gone ? ` ${result.gone} ${result.gone === 1 ? "is" : "are"} no longer in the store and ${result.gone === 1 ? "is" : "are"} not linked any more.` : ""}`,
    };
  } catch (err) {
    return { error: said(err) };
  }
}

export async function approveSuggested(): Promise<ActionState> {
  const user = await requireOwner();
  const done = await db
    .update(shopifyVariantLinks)
    .set({ state: "approved", approvedAt: new Date(), approvedByName: user.name, note: null })
    .where(
      and(
        eq(shopifyVariantLinks.state, "suggested"),
        isNotNull(shopifyVariantLinks.variantId),
        // (Never two store variants on one ERP size and color.)
        sql`not exists (select 1 from shopify_variant_links o where o.variant_id = ${shopifyVariantLinks.variantId} and o.state = 'approved')`,
      ),
    )
    .returning({ id: shopifyVariantLinks.id });
  if (done.length === 0) return { error: "There is nothing suggested to approve." };
  await takeBackApproval("mappings were approved", user);
  await audit(user, {
    area: "settings",
    action: "shopify.mapped",
    subject: "Shopify",
    summary: `Approved ${done.length} suggested variant mappings (same SKU)`,
  });
  pagesChanged();
  return { ok: `Approved ${done.length} ${done.length === 1 ? "mapping" : "mappings"}.` };
}

// One store variant: approve its suggestion, map it to the ERP SKU typed,
// ignore it, or take its approval back.
export async function mapVariant(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const id = String(form.get("link") ?? "");
  const how = String(form.get("how") ?? "");
  if (!isUuid(id)) return { error: "That variant was not found." };
  const [link] = await db.select().from(shopifyVariantLinks).where(eq(shopifyVariantLinks.id, id));
  if (!link) return { error: "That variant was not found." };
  let set: Partial<typeof shopifyVariantLinks.$inferInsert>;
  let what: string;
  if (how === "ignore") {
    set = { state: "ignored", variantId: null, note: `Ignored by ${user.name}.` };
    what = "ignored";
  } else if (how === "unapprove") {
    set = { state: "unmatched", variantId: null, note: `Taken back by ${user.name}: load the products again for a suggestion.`, approvedAt: null, approvedByName: null };
    what = "taken back";
  } else {
    let variantId = link.variantId;
    if (how === "sku") {
      const typed = String(form.get("sku") ?? "").trim();
      if (!typed) return { error: "Type the ERP SKU of the size and color it is." };
      const found = await db.select({ id: variants.id }).from(variants).where(sql`lower(${variants.sku}) = lower(${typed})`);
      if (found.length !== 1) return { error: found.length ? "Several ERP sizes and colors have that SKU." : `No ERP size and color has the SKU ${typed}.` };
      variantId = found[0].id;
    } else if (how !== "approve" || !variantId) {
      return { error: "Choose what to do." };
    }
    const [other] = await db
      .select({ title: shopifyVariantLinks.title })
      .from(shopifyVariantLinks)
      .where(and(eq(shopifyVariantLinks.variantId, variantId!), eq(shopifyVariantLinks.state, "approved"), sql`${shopifyVariantLinks.id} <> ${id}`));
    if (other) return { error: `That ERP size and color is already mapped to "${other.title}".` };
    set = { state: "approved", variantId, note: null, approvedAt: new Date(), approvedByName: user.name };
    what = "approved";
  }
  await db.update(shopifyVariantLinks).set(set).where(eq(shopifyVariantLinks.id, id));
  await takeBackApproval("a mapping changed", user);
  await audit(user, {
    area: "settings",
    action: "shopify.mapped",
    subject: "Shopify",
    summary: `Mapping of the store variant "${link.title}" (SKU ${link.sku ?? "none"}): ${what}`,
  });
  pagesChanged();
  return { ok: `"${link.title}": ${what}.` };
}

export type PreviewOrder = {
  name: string;
  createdAt: string;
  customer: string;
  phone: string;
  place: string;
  payment: string;
  total: number;
  shopifyTotal: number;
  ref: string | null;
  lines: { title: string; quantity: number; erpItem: string | null }[];
  blocks: string[];
  warnings: string[];
  already: string | null;
};

// Read only: the store's recent orders, and what the ERP would make of each.
// Nothing is saved but this list itself (on this page).
export async function previewOrders(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const days = Math.min(30, Math.max(1, Math.round(Number(form.get("days")) || 3)));
  try {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const found = [];
    let after: string | null = null;
    for (let page = 0; page < 2; page++) {
      const result = await fetchOrdersPage(`created_at:>='${since}'`, after, 25);
      found.push(...result.nodes);
      if (!result.pageInfo.hasNextPage) break;
      after = result.pageInfo.endCursor;
    }
    const maps = await variantMaps(
      found.flatMap((order) => order.lineItems.nodes.map((line) => line.variant?.id)).filter((id): id is string => Boolean(id)),
    );
    const linked = found.length
      ? await db
          .select({ id: shopifyOrderLinks.shopifyOrderId, state: shopifyOrderLinks.state })
          .from(shopifyOrderLinks)
          .where(inArray(shopifyOrderLinks.shopifyOrderId, found.map((order) => order.id)))
      : [];
    const preview: PreviewOrder[] = [];
    for (const order of found.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      const plan = await planOrder(order, { maps });
      preview.push({
        name: plan.name,
        createdAt: plan.createdAt,
        customer: plan.customerName,
        phone: plan.phone,
        place: [plan.area, plan.city].filter(Boolean).join(", "),
        payment: plan.payment === "cod" ? `COD ${plan.cod.toFixed(2)}` : "Paid online",
        total: plan.total,
        shopifyTotal: plan.shopifyTotal,
        ref: plan.ref,
        lines: plan.lines.map((line) => ({ title: line.title, quantity: line.quantity, erpItem: line.erpItem })),
        blocks: plan.blocks,
        warnings: plan.warnings,
        already: linked.find((one) => one.id === order.id)?.state ?? null,
      });
    }
    await getState();
    await db
      .update(shopifyState)
      .set({ preview: { days, orders: preview }, previewAt: new Date() })
      .where(eq(shopifyState.id, 1));
    await audit(user, {
      area: "settings",
      action: "shopify.preview",
      subject: "Shopify",
      summary: `Previewed the import of ${preview.length} Shopify orders of the last ${days} days (nothing imported)`,
    });
    pagesChanged();
    const ready = preview.filter((one) => one.blocks.length === 0).length;
    return { ok: `${preview.length} orders read: ${ready} could be imported as they are. Nothing was imported.` };
  } catch (err) {
    return { error: said(err) };
  }
}

// The approval that live sending needs: the mappings and the dry-run results
// were looked at by an Owner.
export async function approveForLive(): Promise<ActionState> {
  const user = await requireOwner();
  const row = await getState();
  if (!(row.check as ConnectionCheck | null)?.ok) return { error: "Test the connection first: it has to pass." };
  if (!row.locationId) return { error: "Choose the Shopify location that is the ERP's stock first." };
  const [mapped] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(shopifyVariantLinks)
    .where(eq(shopifyVariantLinks.state, "approved"));
  if (!mapped?.count) return { error: "Approve at least one variant mapping first." };
  await db
    .update(shopifyState)
    .set({ approvedAt: new Date(), approvedByName: user.name })
    .where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.approved",
    subject: "Shopify",
    summary: `Approved the Shopify mappings (${mapped.count} variants, location ${row.locationName}) and the test results for live sending`,
  });
  pagesChanged();
  return { ok: "Approved. Stock and fulfillments can be switched to live now." };
}

export async function setOrderImport(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const on = form.get("on") === "1";
  const row = await getState();
  if (on && !(row.check as ConnectionCheck | null)?.ok) return { error: "Test the connection first: it has to pass." };
  if (on === row.ordersOn) return { ok: on ? "Already on." : "Already off." };
  await db
    .update(shopifyState)
    .set(on ? { ordersOn: true, ordersFrom: new Date(), reconcileFrom: new Date() } : { ordersOn: false })
    .where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.orders",
    subject: "Shopify",
    summary: on
      ? "Switched on the import of new Shopify orders (orders made from now on)"
      : "Switched off the import of Shopify orders",
  });
  pagesChanged();
  return { ok: on ? "New Shopify orders from now on become ERP orders." : "Order import is off." };
}

export async function setSendMode(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const kind = String(form.get("kind") ?? "");
  const mode = String(form.get("mode") ?? "");
  if (kind !== "inventory" && kind !== "fulfillment") return { error: "Choose what to change." };
  if (!["off", "dry_run", "live"].includes(mode)) return { error: "Choose off, dry run or live." };
  const row = await getState();
  if (mode !== "off" && !row.locationId) return { error: "Choose the Shopify location that is the ERP's stock first." };
  if (mode === "live") {
    if (!shopifyConfig().writesOn) return { error: "The server does not allow changing the store yet: set SHOPIFY_STORE_WRITES to on (see the set-up steps)." };
    if (!row.approvedAt) return { error: "Approve the mappings and the dry-run results first." };
  }
  // Stock in the store follows the ERP's, which only knows the store's sales
  // once their orders are imported: sending it before that would put back
  // pieces the store already sold.
  if (kind === "inventory" && mode === "live" && !row.ordersOn) {
    return { error: "Switch on the order import first: the ERP's stock only counts store sales once their orders are imported." };
  }
  await db
    .update(shopifyState)
    .set(kind === "inventory" ? { inventoryMode: mode } : { fulfillmentMode: mode })
    .where(eq(shopifyState.id, 1));
  const label = { off: "off", dry_run: "dry run (nothing is sent)", live: "live (sent to the store)" }[mode];
  await audit(user, {
    area: "settings",
    action: "shopify.mode",
    subject: "Shopify",
    summary: `Set sending ${kind === "inventory" ? "stock" : "fulfillments and tracking"} to Shopify: ${label}`,
  });
  pagesChanged();
  return { ok: `${kind === "inventory" ? "Stock" : "Fulfillments"}: ${label}.` };
}

// Every mapped size and color's stock is worked out again (and, live, sent).
export async function sendAllStock(): Promise<ActionState> {
  const user = await requireOwner();
  const row = await getState();
  if (row.inventoryMode === "off") return { error: "Stock sending is off: choose dry run or live first." };
  const queued = await queueAllStock();
  await runJobs(50);
  await audit(user, {
    area: "settings",
    action: "shopify.stock_all",
    subject: "Shopify",
    summary: `Put the stock of ${queued} mapped variants in line for Shopify (${row.inventoryMode === "live" ? "live" : "dry run"})`,
  });
  pagesChanged();
  return { ok: `${queued} in line; the first ones are done. The rest follow in the background.` };
}

// Tells Shopify to deliver order news to this system. (This only sets up
// the store's notifications: no order, product or stock is changed.)
export async function registerWebhooks(): Promise<ActionState> {
  const user = await requireOwner();
  const head = await headers();
  const host = head.get("x-forwarded-host") ?? head.get("host") ?? "";
  const proto = head.get("x-forwarded-proto") ?? "https";
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  if (!host || (proto !== "https" && !local)) return { error: "Open the system at its https address to do this." };
  const uri = `${local ? proto : "https"}://${host}/api/shopify/webhooks`;
  try {
    const { data } = await shopifyGraphql<{ webhookSubscriptions: { nodes: { id: string; topic: string; uri: string }[] } }>(
      `query ErpHooks { webhookSubscriptions(first: 50) { nodes { id topic uri } } }`,
    );
    const made: string[] = [];
    for (const topic of Object.values(TOPICS)) {
      if (data.webhookSubscriptions.nodes.some((one) => one.topic === topic && one.uri === uri)) continue;
      const { data: done } = await shopifyGraphql<{
        webhookSubscriptionCreate: { userErrors: { message: string }[] };
      }>(
        `mutation ErpHook($topic: WebhookSubscriptionTopic!, $uri: String!) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri }) {
            webhookSubscription { id }
            userErrors { message }
          }
        }`,
        { topic, uri },
        { write: "webhooks" },
      );
      if (done.webhookSubscriptionCreate.userErrors.length) {
        return { error: `Shopify refused the ${topic} webhook: ${done.webhookSubscriptionCreate.userErrors.map((one) => one.message).join(" · ")}` };
      }
      made.push(topic);
    }
    await getState();
    await db.update(shopifyState).set({ webhooksAt: new Date() }).where(eq(shopifyState.id, 1));
    await audit(user, {
      area: "settings",
      action: "shopify.webhooks",
      subject: "Shopify",
      summary: made.length ? `Registered the Shopify webhooks ${made.join(", ")} to ${uri}` : `Checked the Shopify webhooks to ${uri}: already there`,
    });
    pagesChanged();
    return { ok: made.length ? `Registered: ${made.join(", ")}.` : "Already registered." };
  } catch (err) {
    return { error: said(err) };
  }
}

export async function runNow(): Promise<ActionState> {
  await requireOwner();
  try {
    await runEvents(50);
    await runJobs(50);
    const result = await reconcile();
    // What the look for missed updates put in line goes at once too.
    await runJobs(50);
    pagesChanged();
    return { ok: `Done: ${result.note}` };
  } catch (err) {
    pagesChanged();
    return { error: said(err) };
  }
}

export async function retryEvent(_state: ActionState, form: FormData): Promise<ActionState> {
  await requireOwner();
  const id = String(form.get("id") ?? "");
  if (!isUuid(id)) return { error: "Not found." };
  await db
    .update(shopifyEvents)
    .set({ status: "pending", attempts: 0, nextAt: new Date(Date.now() - 1000), error: null })
    .where(and(eq(shopifyEvents.id, id), inArray(shopifyEvents.status, ["failed", "pending"])));
  await runEvent(id);
  pagesChanged();
  const [now] = await db.select({ status: shopifyEvents.status, error: shopifyEvents.error }).from(shopifyEvents).where(eq(shopifyEvents.id, id));
  return now?.status === "done" || now?.status === "skipped" ? { ok: now.error ?? "Done." } : { error: now?.error ?? "It failed again." };
}

export async function retryJob(_state: ActionState, form: FormData): Promise<ActionState> {
  await requireOwner();
  const id = String(form.get("id") ?? "");
  if (!isUuid(id)) return { error: "Not found." };
  await db
    .update(shopifyJobs)
    .set({ status: "waiting", attempts: 0, nextAt: new Date(Date.now() - 1000), error: null })
    .where(and(eq(shopifyJobs.id, id), eq(shopifyJobs.status, "failed")));
  await runJobs(20);
  pagesChanged();
  const [now] = await db.select({ status: shopifyJobs.status, error: shopifyJobs.error }).from(shopifyJobs).where(eq(shopifyJobs.id, id));
  return now?.status === "failed" || now?.status === "waiting" ? { error: now.error ?? "It failed again." } : { ok: "Done." };
}

// A held order that may be one already typed by hand: it is that one (link),
// or it is a new order after all (import, when nothing else holds it).
export async function resolveHeld(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const id = String(form.get("link") ?? "");
  const how = String(form.get("how") ?? "");
  if (!isUuid(id)) return { error: "Not found." };
  const [link] = await db.select().from(shopifyOrderLinks).where(eq(shopifyOrderLinks.id, id));
  if (!link || link.state !== "held") return { error: "That order is no longer held." };
  try {
    const order = await fetchOrder(link.shopifyOrderId);
    if (!order) return { error: "Shopify no longer has that order." };
    if (how === "link") {
      const plan = await planOrder(order);
      if (!plan.lookalike) return { error: "No ERP order looks like it any more." };
      const result = await linkToExisting(order, plan.lookalike.orderId, user.name);
      pagesChanged();
      return result;
    }
    if (how === "new") {
      const plan = await planOrder(order, { ignoreLookalike: true });
      if (plan.blocks.length) return { error: `It can't be imported yet: ${plan.blocks.join(" ")}` };
      const result = await importPlan(plan);
      await audit(user, {
        area: "orders",
        action: "shopify.import_as_new",
        subject: `Shopify ${order.name}`,
        summary: `Said Shopify order ${order.name} is a new order (not one typed by hand) and imported it`,
        orderId: "orderId" in result ? result.orderId : null,
      });
      pagesChanged();
      return "orderId" in result ? { ok: `Imported ${order.name}.` } : { error: result.held };
    }
    return { error: "Choose what to do." };
  } catch (err) {
    return { error: said(err) };
  }
}

export async function clearNotice(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const id = String(form.get("link") ?? "");
  if (!isUuid(id)) return { error: "Not found." };
  const [link] = await db
    .update(shopifyOrderLinks)
    .set({ notice: null, noticeAt: null })
    .where(eq(shopifyOrderLinks.id, id))
    .returning({ name: shopifyOrderLinks.name, orderId: shopifyOrderLinks.orderId });
  if (link) {
    await audit(user, {
      area: "orders",
      action: "order.shopify_notice_seen",
      subject: `Shopify ${link.name}`,
      summary: `Marked the Shopify notice of order ${link.name} as dealt with`,
      orderId: link.orderId,
    });
  }
  pagesChanged();
  return { ok: "Done." };
}
