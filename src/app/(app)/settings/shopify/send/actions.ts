"use server";

import { eq, inArray, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { shopifyExports, shopifyState } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireOwner } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid } from "@/lib/format";
import { mayExport, planExports, runExports } from "@/lib/shopify/send";

// "Send past orders to Shopify": only an Owner or the System Admin, only
// delivered ERP orders, a few at first as a trial.

const TRIAL = 3;
const MOST = 100;

async function stateRow() {
  await db.insert(shopifyState).values({ id: 1 }).onConflictDoNothing();
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  return row;
}

// Puts the chosen orders in line (after looking at each once more), and
// sends the first few at once. The rest follow in the background.
export async function sendOrders(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireOwner();
  const chosen = [...new Set(form.getAll("order").map(String).filter(isUuid))].slice(0, MOST);
  if (chosen.length === 0) return { error: "Tick the orders to send." };
  const why = await mayExport();
  if (why) return { error: why };
  const row = await stateRow();
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(shopifyExports)
    .where(inArray(shopifyExports.state, ["waiting", "sending", "sent"]));
  if (!row.exportsTrialOkAt && count + chosen.length > TRIAL) {
    return {
      error: `Send up to ${TRIAL} orders first, as a trial: check them in Shopify, then press "The trial orders look right". ${count ? `${count} already sent or queued.` : ""}`.trim(),
    };
  }
  // Each order is looked at again just now: only those that can go are queued.
  const plans = await planExports(chosen);
  const ready = plans.filter((one) => one.input && one.blocks.length === 0);
  if (ready.length === 0) return { error: "None of them can be sent: see the reasons in the list." };
  const queued = await db
    .insert(shopifyExports)
    .values(ready.map((one) => ({ orderId: one.orderId, queuedByName: user.name })))
    .onConflictDoNothing({ target: shopifyExports.orderId })
    .returning({ id: shopifyExports.id });
  await audit(user, {
    area: "settings",
    action: "shopify.orders_queued",
    subject: "Shopify",
    summary: `Chose ${queued.length} delivered ERP orders to send to Shopify as finished sales (${ready.map((one) => one.ref).join(", ").slice(0, 300)})`,
  });
  const result = await runExports(5);
  pagesChanged();
  const skipped = chosen.length - queued.length;
  return {
    ok:
      `${queued.length} in line${skipped ? ` (${skipped} could not be, or were already)` : ""}; ${result.sent} sent now. ` +
      (queued.length > result.sent ? 'The rest follow a few at a time (or press "Send the next ones").' : ""),
  };
}

// The next few that are waiting (the store takes only a few new orders a
// minute).
export async function sendNext(): Promise<ActionState> {
  await requireOwner();
  const result = await runExports(5);
  pagesChanged();
  if (result.why) return { error: result.why };
  return { ok: result.sent ? `${result.sent} handled.` : "Nothing is waiting." };
}

export async function retryExport(_state: ActionState, form: FormData): Promise<ActionState> {
  await requireOwner();
  const id = String(form.get("id") ?? "");
  if (!isUuid(id)) return { error: "Not found." };
  await db
    .update(shopifyExports)
    .set({ state: "waiting", attempts: 0, nextAt: new Date(Date.now() - 1000), error: null })
    .where(sql`${shopifyExports.id} = ${id} and ${shopifyExports.state} = 'failed'`);
  const result = await runExports(5);
  pagesChanged();
  if (result.why) return { error: result.why };
  const [now] = await db.select({ state: shopifyExports.state, error: shopifyExports.error }).from(shopifyExports).where(eq(shopifyExports.id, id));
  return now?.state === "sent" ? { ok: "Sent." } : { error: now?.error ?? "Not sent yet." };
}

// An Owner looked at the trial orders in Shopify and they are right.
export async function trialLooksRight(): Promise<ActionState> {
  const user = await requireOwner();
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(shopifyExports)
    .where(eq(shopifyExports.state, "sent"));
  if (!count) return { error: "Send a trial first." };
  await stateRow();
  await db.update(shopifyState).set({ exportsTrialOkAt: new Date() }).where(eq(shopifyState.id, 1));
  await audit(user, {
    area: "settings",
    action: "shopify.orders_trial_ok",
    subject: "Shopify",
    summary: `Said the ${count} trial orders sent to Shopify look right there: bigger batches are allowed`,
  });
  pagesChanged();
  return { ok: `Bigger batches (up to ${MOST} at a time) are allowed now.` };
}
