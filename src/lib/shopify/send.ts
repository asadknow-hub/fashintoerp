import "server-only";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLog,
  customers,
  orderItems,
  orders,
  products,
  shopifyExports,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  variants,
} from "@/db/schema";
import { orderName, phoneCore } from "@/lib/format";
import { NO_PRINT } from "@/lib/prints-look";
import { getPrefs } from "@/lib/settings";
import { shopifyConfig } from "./config";
import { ShopifyError, shopifyGraphql } from "./client";
import { SENT_TAG } from "./sent-tag";

// ERP → Shopify, past orders: real, delivered ERP orders are created in the
// store as finished sales (dated as they were taken, paid, fulfilled), so the
// store has an order history (an app such as Zoko asks for one).
//
// Safe by construction:
// - Only an Owner chooses which orders, after a preview; the first few are a
//   trial, and bigger batches are allowed once an Owner says they look right.
// - Never the customer told: no confirmation or shipping emails.
// - Never the store's stock changed by the order ("bypass"); and each sent
//   order's pieces are put in line so the store's stock is set to the ERP's.
// - Each ERP order is sent once (one row each, claimed before sending), and
//   carries the tag "erp-sent" plus its own FO tag: a second try first looks
//   for that tag and takes what is already there. The tag also keeps the
//   order from being imported back.

const MAX_TRIES = 4;

// Where a UAE emirate is, as Shopify writes it.
const PROVINCE: Record<string, string> = {
  Dubai: "DU",
  "Abu Dhabi": "AZ",
  "Al Ain": "AZ",
  Sharjah: "SH",
  Ajman: "AJ",
  "Ras Al Khaimah": "RK",
  Fujairah: "FU",
  "Umm Al Quwain": "UQ",
};

export type ExportPlan = {
  orderId: string;
  ref: string;
  createdAt: string;
  customer: string;
  phone: string;
  place: string;
  payment: string;
  erpTotal: number;
  total: number;
  lines: { title: string; quantity: number; price: number; shopifyTitle: string | null }[];
  blocks: string[];
  warnings: string[];
  input: { order: Record<string, unknown>; options: Record<string, unknown> } | null;
  variantIds: string[];
};

const round = (value: number) => Math.round(value * 100) / 100;
const words = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

// What would be created in the store for each of these ERP orders. Reads
// only: nothing is saved or sent.
export async function planExports(orderIds: string[]): Promise<ExportPlan[]> {
  if (orderIds.length === 0) return [];
  const { currency } = await getPrefs();
  const [state] = await db.select({ check: shopifyState.check }).from(shopifyState).where(eq(shopifyState.id, 1));
  const shopCurrency = (state?.check as { shop?: { currency?: string } } | null)?.shop?.currency ?? null;

  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      payment: orders.payment,
      total: orders.total,
      shippingFee: orders.shippingFee,
      country: orders.country,
      city: orders.city,
      area: orders.area,
      street: orders.street,
      createdAt: orders.createdAt,
      name: customers.name,
      phone: customers.phone,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(inArray(orders.id, orderIds));
  const items = await db
    .select({
      orderId: orderItems.orderId,
      variantId: orderItems.variantId,
      quantity: orderItems.quantity,
      unitPrice: orderItems.unitPrice,
      discount: orderItems.discount,
      backState: orderItems.backState,
      backFor: orderItems.backFor,
      name: products.name,
      print: orderItems.print,
    })
    .from(orderItems)
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(inArray(orderItems.orderId, orderIds));
  const links = items.length
    ? await db
        .select({
          variantId: shopifyVariantLinks.variantId,
          shopifyVariantId: shopifyVariantLinks.shopifyVariantId,
          title: shopifyVariantLinks.title,
        })
        .from(shopifyVariantLinks)
        .where(
          and(
            eq(shopifyVariantLinks.state, "approved"),
            inArray(shopifyVariantLinks.variantId, [...new Set(items.map((item) => item.variantId))]),
          ),
        )
    : [];
  const linkOf = new Map(links.map((link) => [link.variantId!, link]));
  const fromShopify = new Set(
    (
      await db
        .select({ orderId: shopifyOrderLinks.orderId })
        .from(shopifyOrderLinks)
        .where(inArray(shopifyOrderLinks.orderId, orderIds))
    ).map((one) => one.orderId),
  );

  return rows.map((order): ExportPlan => {
    const blocks: string[] = [];
    const warnings: string[] = [];
    const ref = orderName(order.ref, order.number);
    if (order.status !== "delivered") blocks.push("Only delivered orders are sent.");
    if (fromShopify.has(order.id)) blocks.push("It came from Shopify.");
    if (shopCurrency && shopCurrency !== currency) blocks.push(`The store's prices are in ${shopCurrency}, the ERP's in ${currency}.`);
    const name = words(order.name);
    if (!name) blocks.push("It has no customer name.");
    const core = phoneCore(order.phone ?? "");
    if (core.length !== 9) blocks.push("The phone number is not a UAE mobile number (9 digits after 0 or +971).");
    if (order.country !== "United Arab Emirates") blocks.push("Only deliveries inside the UAE are sent.");
    const province = PROVINCE[order.city ?? ""];
    if (!province) blocks.push(`The emirate "${order.city ?? "—"}" is not one Shopify can be given.`);
    if (!words(order.street)) blocks.push("The street address is empty.");

    const mine = items.filter((item) => item.orderId === order.id);
    if (mine.length === 0) blocks.push("It has no items.");
    if (mine.some((item) => item.backFor || (item.backState && item.backState !== "kept"))) {
      blocks.push("Some pieces came back (a return or an exchange): not sent.");
    }
    const lines: ExportPlan["lines"] = [];
    const lineInputs: Record<string, unknown>[] = [];
    for (const item of mine) {
      const link = linkOf.get(item.variantId);
      // (What one piece comes to after a multi-piece price.)
      const price = round((Number(item.unitPrice) * item.quantity - Number(item.discount)) / Math.max(1, item.quantity));
      lines.push({ title: item.print && item.print !== NO_PRINT ? `${item.name} (${item.print} print)` : item.name, quantity: item.quantity, price, shopifyTitle: link?.title ?? null });
      if (!link) {
        blocks.push(`"${item.name}" is not linked to a Shopify product (see the product links on the Shopify page).`);
      } else {
        lineInputs.push({
          variantId: link.shopifyVariantId,
          quantity: item.quantity,
          priceSet: { shopMoney: { amount: price.toFixed(2), currencyCode: currency } },
          taxable: false,
          ...(item.print && item.print !== NO_PRINT && { properties: [{ name: "Print", value: item.print }] }),
        });
      }
    }
    const fee = round(Number(order.shippingFee));
    const total = round(lines.reduce((sum, line) => sum + line.price * line.quantity, 0) + fee);
    const erpTotal = round(Number(order.total));
    if (Math.abs(total - erpTotal) > 0.05) {
      warnings.push(`The items and delivery come to ${total.toFixed(2)}, the ERP's total is ${erpTotal.toFixed(2)}.`);
    }

    let input: ExportPlan["input"] = null;
    if (blocks.length === 0) {
      const [first, ...rest] = name.split(" ");
      const person = { firstName: first, ...(rest.length ? { lastName: rest.join(" ") } : {}) };
      const phone = `+971${core}`;
      const money = (amount: number) => ({ shopMoney: { amount: amount.toFixed(2), currencyCode: currency } });
      input = {
        order: {
          currency,
          processedAt: order.createdAt.toISOString(),
          // (No "customer": Shopify wants an email or an id to attach one, and
          // the ERP's customers have a phone number only.)
          phone,
          shippingAddress: {
            ...person,
            phone,
            address1: words(order.street),
            city: words(order.area) || order.city,
            provinceCode: province,
            countryCode: "AE",
          },
          lineItems: lineInputs,
          ...(fee > 0 ? { shippingLines: [{ title: "Delivery", priceSet: money(fee) }] } : {}),
          // (Shopify refuses a payment of 0, so a free order has none.)
          ...(total > 0
            ? {
                transactions: [
                  {
                    kind: "SALE",
                    status: "SUCCESS",
                    gateway: order.payment === "cod" ? "Cash on Delivery (COD)" : "Paid online (ERP)",
                    amountSet: money(total),
                    processedAt: order.createdAt.toISOString(),
                  },
                ],
              }
            : {}),
          financialStatus: "PAID",
          fulfillmentStatus: "FULFILLED",
          tags: [SENT_TAG, `erp-${ref}`],
          note: `Sent from the ERP: order ${ref} (a past, delivered order).`,
        },
        options: { inventoryBehaviour: "BYPASS", sendReceipt: false, sendFulfillmentReceipt: false },
      };
    }
    return {
      orderId: order.id,
      ref,
      createdAt: order.createdAt.toISOString(),
      customer: name,
      phone: order.phone ?? "",
      place: [order.area, order.city].filter(Boolean).join(", "),
      payment: order.payment === "cod" ? "COD (collected)" : "Paid online",
      erpTotal,
      total,
      lines,
      blocks,
      warnings,
      input,
      variantIds: [...new Set(mine.map((item) => item.variantId))],
    };
  });
}

// Delivered ERP orders that could be sent (not from Shopify, not sent or
// queued already), newest first.
export async function exportCandidates(limit = 200) {
  const ids = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, "delivered"),
        notExists(db.select({ one: sql`1` }).from(shopifyOrderLinks).where(eq(shopifyOrderLinks.orderId, orders.id))),
        notExists(db.select({ one: sql`1` }).from(shopifyExports).where(eq(shopifyExports.orderId, orders.id))),
      ),
    )
    .orderBy(sql`${orders.createdAt} desc`)
    .limit(limit);
  return planExports(ids.map((one) => one.id));
}

// May orders be created in the store now? (Otherwise: why not.)
export async function mayExport(): Promise<string | null> {
  if (!shopifyConfig().writesOn) return "Changing the store is switched off on the server (SHOPIFY_STORE_WRITES).";
  const [row] = await db.select({ check: shopifyState.check }).from(shopifyState).where(eq(shopifyState.id, 1));
  const check = row?.check as { ok?: boolean; granted?: string[] } | null;
  if (!check?.ok) return "Test the connection first: it has to pass.";
  if (!check.granted?.includes("write_orders")) {
    return "The app may not create orders yet: add the permission write_orders in the Dev Dashboard (see docs/shopify.md), then test the connection again.";
  }
  return null;
}

type Created = { orderCreate: { order: { id: string; name: string } | null; userErrors: { code: string | null; field: string[] | null; message: string }[] } };

async function sendOne(exportId: string) {
  const [claimed] = await db
    .select({ id: shopifyExports.id, orderId: shopifyExports.orderId, attempts: shopifyExports.attempts })
    .from(shopifyExports)
    .where(eq(shopifyExports.id, exportId));
  if (!claimed) return;
  const fail = async (message: string, again: boolean) =>
    db
      .update(shopifyExports)
      .set({
        state: again && claimed.attempts < MAX_TRIES ? "waiting" : "failed",
        error: message.slice(0, 1000),
        nextAt: sql`now() + make_interval(mins => ${2 ** Math.max(0, claimed.attempts - 1)})`,
      })
      .where(eq(shopifyExports.id, claimed.id));
  try {
    const [plan] = await planExports([claimed.orderId]);
    if (!plan || !plan.input) {
      await fail(plan ? `Not sent: ${plan.blocks.join(" ")}` : "The ERP order no longer exists.", false);
      return;
    }
    // Already in the store from an earlier try whose answer was lost?
    const { data: found } = await shopifyGraphql<{ orders: { nodes: { id: string; name: string }[] } }>(
      `query ErpFindSent($query: String!) { orders(first: 2, query: $query) { nodes { id name } } }`,
      { query: `tag:${SENT_TAG} AND tag:erp-${plan.ref}` },
    );
    let made = found.orders.nodes[0] ?? null;
    if (!made) {
      const { data } = await shopifyGraphql<Created>(
        `mutation ErpSendOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
          orderCreate(order: $order, options: $options) {
            order { id name }
            userErrors { code field message }
          }
        }`,
        plan.input,
        // Not repeated by itself: a lost answer is found above on the next try.
        { write: "orders" },
      );
      const errors = data.orderCreate.userErrors;
      if (errors.length > 0 || !data.orderCreate.order) {
        await fail(`Shopify refused the order: ${errors.map((one) => one.message).join(" · ") || "no reason given"}`, false);
        return;
      }
      made = data.orderCreate.order;
    }
    await db
      .update(shopifyExports)
      .set({ state: "sent", error: null, shopifyOrderId: made.id, shopifyName: made.name, sentAt: new Date() })
      .where(eq(shopifyExports.id, claimed.id));
    // Whatever Shopify did with its stock for this order, the ERP's stock is
    // what the store is set to: each of its pieces is put in line.
    await db.execute(sql`
      insert into shopify_jobs (kind, subject_id)
      select 'inventory', l.variant_id from shopify_variant_links l
      where l.state = 'approved' and l.variant_id in (${sql.join(plan.variantIds.map((id) => sql`${id}::uuid`), sql`, `)})
        and exists (select 1 from shopify_state s where s.id = 1 and s.inventory_mode <> 'off')
      on conflict (kind, subject_id) where status in ('waiting', 'failed')
      do update set status = 'waiting', next_at = now(), attempts = 0`);
    await db.insert(auditLog).values({
      userId: null,
      userName: "Shopify",
      area: "orders",
      action: "order.shopify_sent",
      subject: `Order ${plan.ref}`,
      summary: `Sent to Shopify as a finished sale: ${made.name}`,
      orderId: claimed.orderId,
    });
  } catch (err) {
    const retry = err instanceof ShopifyError ? err.retryable : true;
    await fail(err instanceof Error ? err.message : String(err), retry);
  }
}

// Sends the orders that are waiting (a few at a time: the store allows only
// a few new orders a minute on a trial). Two runs never take the same one.
export async function runExports(limit = 4): Promise<{ sent: number; why: string | null }> {
  const why = await mayExport();
  if (why) return { sent: 0, why };
  const claimed = await db.execute<{ id: string }>(sql`
    update shopify_exports set state = 'sending', attempts = attempts + 1, next_at = now() + interval '3 minutes'
    where id in (
      select id from shopify_exports
      where state in ('waiting', 'sending') and next_at <= now()
      order by next_at
      limit ${limit}
      for update skip locked
    )
    returning id`);
  for (const { id } of claimed) await sendOne(id);
  return { sent: claimed.length, why: null };
}

