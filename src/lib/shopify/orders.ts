import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  auditLog,
  customers,
  orderItems,
  orderNotes,
  orders,
  prints,
  products,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  variants,
} from "@/db/schema";
import { localPhone, orderName, phoneCore, samePhone, variantLabel } from "@/lib/format";
import { COUNTRIES, UAE_AREAS, UAE_CITIES } from "@/lib/locations";
import { nextRefNumber } from "@/lib/order-ref";
import { getPrefs } from "@/lib/settings";
import { changeStock } from "@/lib/stock";
import { pagesChanged } from "@/lib/changed";
import { areaInLines } from "./area";
import { shopifyGraphql } from "./client";
import { SENT_TAG } from "./sent-tag";

// Screens are told to fetch again when this runs from a button (a Server
// Action). From a webhook or the background sync there is no screen to tell
// (Next refuses it there): open screens catch up by themselves.
function screensChanged() {
  try {
    pagesChanged();
  } catch {}
}

// Shopify → ERP: a new store order becomes an ERP order (status New), the
// same as one typed on Create Order, and later changes to it are followed
// within what Shopify owns (see docs/shopify.md). Nothing is guessed: an order
// whose items are not all mapped, whose address can't be read, or that looks
// like an order someone already typed by hand, is held with the reason, and
// shown on the Shopify page to sort out.

// The order as the system reads it from Shopify (one shape everywhere: a
// webhook only says which order changed; the order itself is then read).
export const ORDER_FIELDS = `
  id name createdAt updatedAt cancelledAt email phone note tags
  displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  totalOutstandingSet { shopMoney { amount } }
  currentShippingPriceSet { shopMoney { amount } }
  customer { firstName lastName }
  shippingAddress { name phone address1 address2 city province country countryCodeV2 }
  lineItems(first: 100) {
    nodes {
      id name sku quantity currentQuantity
      variant { id }
      originalUnitPriceSet { shopMoney { amount } }
      discountAllocations { allocatedAmountSet { shopMoney { amount } } }
      customAttributes { key value }
    }
  }
`;

type Money = { shopMoney: { amount: string; currencyCode?: string } };
export type ShopifyOrder = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  email: string | null;
  phone: string | null;
  note: string | null;
  // (Missing in older stand-ins: read it with ?. )
  tags?: string[];
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string | null;
  paymentGatewayNames: string[];
  currentTotalPriceSet: Money;
  totalOutstandingSet: Money;
  currentShippingPriceSet: Money;
  customer: { firstName: string | null; lastName: string | null } | null;
  shippingAddress: {
    name: string | null;
    phone: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    province: string | null;
    country: string | null;
    countryCodeV2: string | null;
  } | null;
  lineItems: {
    nodes: {
      id: string;
      name: string;
      sku: string | null;
      quantity: number;
      currentQuantity: number;
      variant: { id: string } | null;
      originalUnitPriceSet: Money;
      discountAllocations: { allocatedAmountSet: Money }[];
      // What the customer chose beside the size and color: the print.
      // (Missing in older stand-ins.)
      customAttributes?: { key: string; value: string | null }[];
    }[];
  };
};

export async function fetchOrder(id: string) {
  const { data } = await shopifyGraphql<{ order: ShopifyOrder | null }>(
    `query ErpOrder($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`,
    { id },
  );
  return data.order;
}

// Orders by the time they last changed, oldest first, from a moment on.
export async function fetchOrdersPage(search: string, after: string | null, first = 25) {
  const { data } = await shopifyGraphql<{
    orders: { nodes: ShopifyOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  }>(
    `query ErpOrders($first: Int!, $after: String, $query: String) {
      orders(first: $first, after: $after, sortKey: UPDATED_AT, query: $query) {
        nodes { ${ORDER_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    { first, after, query: search },
  );
  return data.orders;
}

const money = (value: Money | null | undefined) => {
  const amount = Number(value?.shopMoney?.amount ?? 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
};
const words = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const key = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");

// "Ras al-Khaimah" is the ERP's "Ras Al Khaimah"; nothing more is guessed.
function uaeCity(value: string | null | undefined) {
  const wanted = key(words(value));
  return wanted ? (UAE_CITIES.find((city) => key(city) === wanted) ?? null) : null;
}
function knownArea(city: string, value: string) {
  const wanted = key(value);
  return (UAE_AREAS[city] ?? []).find((area) => key(area) === wanted) ?? null;
}

const AREA_MISSING = "The area could not be read from the address: set it on the order.";
const PRINT_MISSING =
  "The print is not known for all its pieces: ask the customer, then set it on the order with Edit items.";

// The print the customer picked on the product page.
const printPicked = (line: ShopifyOrder["lineItems"]["nodes"][number]) =>
  words((line.customAttributes ?? []).find((one) => one.key.trim().toLowerCase() === "print")?.value).slice(0, 60);

export type PlanLine = {
  title: string;
  sku: string | null;
  quantity: number;
  unitPrice: number;
  discount: number;
  shopifyVariantId: string | null;
  variantId: string | null;
  erpItem: string | null;
  // The print the customer picked for it.
  print: string | null;
};

export type Plan = {
  shopifyId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  // The FO number it will have: the store's own when its order names are FO
  // numbers, otherwise the next free one when it is made.
  ref: string | null;
  customerName: string;
  phone: string;
  email: string | null;
  country: string;
  city: string;
  area: string;
  // The area could not be read (the customer typed the emirate as the city
  // and no known area is in the street lines): the order comes in without
  // one, with a notice to set it.
  areaMissing: boolean;
  printMissing: boolean;
  // Prints the customer picked that the ERP does not have (or no longer).
  printsUnknown: string[];
  street: string;
  payment: "cod" | "prepaid";
  cod: number;
  shippingFee: number;
  total: number;
  shopifyTotal: number;
  financialStatus: string | null;
  fulfillmentStatus: string | null;
  cancelledAt: string | null;
  note: string | null;
  lines: PlanLine[];
  // Why it can't be made into an ERP order as it is (held), and what is
  // worth a look although it can.
  blocks: string[];
  warnings: string[];
  // An ERP order that may be this same order, typed by hand.
  lookalike: { orderId: string; ref: string; why: string } | null;
};

type VariantMaps = Map<
  string,
  { state: string; note: string | null; variantId: string | null; label: string | null; archived: boolean; offShopify: boolean; printed: boolean; price: string | null }
>;

// What is known of the store's variants, for the lines of some orders.
export async function variantMaps(shopifyVariantIds: string[]): Promise<VariantMaps> {
  if (shopifyVariantIds.length === 0) return new Map();
  const rows = await db
    .select({
      shopifyVariantId: shopifyVariantLinks.shopifyVariantId,
      state: shopifyVariantLinks.state,
      note: shopifyVariantLinks.note,
      variantId: shopifyVariantLinks.variantId,
      name: products.name,
      size: variants.size,
      color: variants.color,
      sku: variants.sku,
      price: variants.price,
      archived: products.archived,
      onShopify: products.onShopify,
      printed: products.printed,
    })
    .from(shopifyVariantLinks)
    .leftJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
    .leftJoin(products, eq(products.id, variants.productId))
    .where(inArray(shopifyVariantLinks.shopifyVariantId, shopifyVariantIds));
  return new Map(
    rows.map((row) => [
      row.shopifyVariantId,
      {
        state: row.state,
        note: row.note,
        variantId: row.state === "approved" ? row.variantId : null,
        label: row.name ? `${row.name} · ${variantLabel(row)} (${row.sku})` : null,
        archived: Boolean(row.archived),
        offShopify: row.onShopify === false,
        printed: row.printed === true,
        price: row.price,
      },
    ]),
  );
}

// What the ERP order would be. Reads only: nothing is saved.
export async function planOrder(
  order: ShopifyOrder,
  options: { maps?: VariantMaps; ignoreLookalike?: boolean } = {},
): Promise<Plan> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const address = order.shippingAddress;
  const customerName =
    words(address?.name) || words([order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(" "));
  const phone = localPhone(words(address?.phone) || words(order.phone));
  if (!address) blocks.push("It has no shipping address (a pickup or digital order?).");
  if (!customerName) blocks.push("It has no customer name (or the app may not read customer data yet).");
  if (!phone) blocks.push("It has no phone number (or the app may not read customer data yet).");

  // The country, the emirate (the ERP's "city") and the area.
  let country = words(address?.country);
  if (address?.countryCodeV2 === "AE") country = "United Arab Emirates";
  const knownCountry = (COUNTRIES as readonly string[]).find((one) => key(one) === key(country));
  if (address && !knownCountry) blocks.push(`The country "${country || "—"}" is not one the ERP delivers to.`);
  let city = "";
  let area = "";
  let areaMissing = false;
  let street = [words(address?.address1), words(address?.address2)].filter(Boolean).join(", ");
  if (address && knownCountry === "United Arab Emirates") {
    const fromCity = uaeCity(address.city);
    const fromProvince = uaeCity(address.province);
    // Al Ain is a city of its own in the ERP, inside Abu Dhabi in Shopify.
    city = (fromCity === "Al Ain" ? fromCity : fromProvince ?? fromCity) ?? "";
    if (!city) blocks.push(`The emirate could not be read ("${words(address.province) || "—"}", "${words(address.city) || "—"}").`);
    if (city) {
      const typed = fromCity ? "" : words(address.city);
      const fromLine2 = words(address.address2);
      // Most customers type the emirate as the city ("Dubai"): the area is
      // then looked for in the street lines, among the ERP's own areas.
      const named = typed ? null : areaInLines(city, [address.address1, address.address2]);
      if (typed) {
        area = knownArea(city, typed) ?? typed;
        if (!knownArea(city, typed)) warnings.push(`The area "${typed}" is not in the ERP's list for ${city}: check it.`);
      } else if (named) {
        area = named;
        // A second line that is only the area is not part of the street.
        if (fromLine2 && knownArea(city, fromLine2) === named && words(address.address1)) street = words(address.address1);
        warnings.push(`The area "${named}" was read from the street address: check it.`);
      } else if (fromLine2) {
        area = knownArea(city, fromLine2) ?? fromLine2;
        street = words(address.address1);
        warnings.push(`The area was taken from the second address line ("${fromLine2}"): check it.`);
      } else {
        // Not a reason to keep the order out: it comes in without an area,
        // with a notice for someone to set it on the order.
        areaMissing = true;
        warnings.push(AREA_MISSING);
      }
    }
  } else if (address && knownCountry) {
    city = words(address.province) || words(address.city);
    area = words(address.city) || city;
    if (!city) blocks.push("The city could not be read from the address.");
    warnings.push(`Delivery outside the UAE (${knownCountry}).`);
  }
  if (address && !street) blocks.push("The street address is empty.");

  // Payment: what is still to be paid is what the courier collects.
  const { currency } = await getPrefs();
  const storeCurrency = order.currentTotalPriceSet?.shopMoney?.currencyCode ?? currency;
  if (storeCurrency !== currency) {
    blocks.push(`The store's prices are in ${storeCurrency}, the ERP's in ${currency}.`);
  }
  const outstanding = money(order.totalOutstandingSet);
  const payment: "cod" | "prepaid" = outstanding > 0.004 ? "cod" : "prepaid";
  if (order.displayFinancialStatus === "PARTIALLY_PAID") {
    warnings.push(`Partly paid already: the courier collects only what is left (${outstanding.toFixed(2)}).`);
  }
  if (order.cancelledAt) blocks.push("It was cancelled in Shopify.");
  if (order.tags?.includes(SENT_TAG)) blocks.push("It was sent from the ERP: it is not imported back.");

  // The items, each through its approved mapping only.
  const maps =
    options.maps ??
    (await variantMaps(order.lineItems.nodes.map((line) => line.variant?.id).filter((id): id is string => Boolean(id))));
  const lines: PlanLine[] = [];
  let printMissing = false;
  const printsUnknown: string[] = [];
  const known = order.lineItems.nodes.some(printPicked) ? await db.select({ name: prints.name }).from(prints) : [];
  for (const line of order.lineItems.nodes) {
    if (line.currentQuantity <= 0) continue;
    const unitPrice = money(line.originalUnitPriceSet);
    const allocated = line.discountAllocations.reduce((sum, one) => sum + money(one.allocatedAmountSet), 0);
    // A discount is for all the units first ordered; removed ones take their part with them.
    const discount = Math.round(((allocated * line.currentQuantity) / Math.max(1, line.quantity)) * 100) / 100;
    const map = line.variant ? maps.get(line.variant.id) : undefined;
    // Which print, by the ERP's own list, whether or not the product still is
    // one to choose a print for: the customer did, on a page or in a cart from
    // before. A text that is not one of them (or none at all) never holds the
    // order: it comes in with the print still to be asked for, and its note
    // says what was picked.
    const picked = printPicked(line);
    const print = known.find((one) => one.name.toLowerCase() === picked.toLowerCase())?.name ?? null;
    if (picked && !print) {
      warnings.push(`"${picked}" on "${words(line.name)}" is not a print of the ERP.`);
      if (!printsUnknown.includes(picked)) printsUnknown.push(picked);
    }
    if (map?.printed && !print) {
      if (!printMissing) warnings.push(PRINT_MISSING);
      printMissing = true;
    }
    lines.push({
      title: words(line.name),
      sku: line.sku,
      quantity: line.currentQuantity,
      unitPrice,
      discount: Math.min(discount, unitPrice * line.currentQuantity),
      shopifyVariantId: line.variant?.id ?? null,
      variantId: map?.variantId ?? null,
      erpItem: map?.variantId ? map.label : null,
      print,
    });
    if (!line.variant) {
      blocks.push(`"${words(line.name)}" is not a product of the store (a custom item): it can't be mapped.`);
    } else if (!map) {
      blocks.push(`"${words(line.name)}" (SKU ${line.sku || "none"}) is not mapped yet: load the products on the Shopify page.`);
    } else if (!map.variantId) {
      blocks.push(`"${words(line.name)}" (SKU ${line.sku || "none"}) is not mapped to an ERP size and color (${map.state}${map.note ? `: ${map.note}` : ""}).`);
    } else if (map.archived) {
      blocks.push(`"${words(line.name)}" is mapped to a product that is archived in the ERP.`);
    } else if (map.offShopify) {
      // Still imported: a customer bought it, so the order is real.
      warnings.push(`"${words(line.name)}" is marked "On Shopify: No" in the ERP, yet it was ordered: check the stock.`);
    }
  }
  if (lines.length === 0) blocks.push("It has no items left.");
  const shippingFee = money(order.currentShippingPriceSet);
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unitPrice - line.discount, 0);
  const total = Math.round((subtotal + shippingFee) * 100) / 100;
  const shopifyTotal = money(order.currentTotalPriceSet);
  if (Math.abs(total - shopifyTotal) > 0.01) {
    warnings.push(`The items and delivery come to ${total.toFixed(2)}, Shopify's total is ${shopifyTotal.toFixed(2)} (tax, duties or a tip?).`);
  }

  // Its FO number, when the store names its orders that way.
  const named = order.name.replace(/^#/, "").toUpperCase().replace(/\s+/g, "");
  const ref = /^FO\d{1,12}$/.test(named) ? named : null;

  // An ERP order that may be this one, typed by hand: the same FO number, or
  // the same phone number within two days of it.
  let lookalike: Plan["lookalike"] = null;
  if (!options.ignoreLookalike) {
    if (ref) {
      const digits = ref.slice(2);
      const [same] = await db
        .select({ id: orders.id, ref: orders.trackingNumber, number: orders.number })
        .from(orders)
        .where(sql`${orders.trackingNumber} ~ '^FO[0-9]+$' and substring(${orders.trackingNumber} from 3)::numeric = ${digits}::numeric`)
        .limit(1);
      if (same) lookalike = { orderId: same.id, ref: orderName(same.ref, same.number), why: `the FO number ${ref} is already used` };
    }
    const core = phoneCore(phone);
    if (!lookalike && core.length >= 8) {
      const near = await db
        .select({ id: orders.id, ref: orders.trackingNumber, number: orders.number, phone: customers.phone, at: orders.createdAt })
        .from(orders)
        .innerJoin(customers, eq(customers.id, orders.customerId))
        .leftJoin(shopifyOrderLinks, eq(shopifyOrderLinks.orderId, orders.id))
        .where(
          sql`${shopifyOrderLinks.id} is null
            and ${orders.status} not in ('cancelled', 'returned')
            and ${orders.createdAt} between ${order.createdAt}::timestamptz - interval '2 days' and ${order.createdAt}::timestamptz + interval '2 days'
            and regexp_replace(coalesce(${customers.phone}, ''), '\\D', '', 'g') like ${"%" + core}`,
        )
        .limit(5);
      const same = near.find((one) => samePhone(one.phone ?? "", phone));
      if (same) {
        lookalike = { orderId: same.id, ref: orderName(same.ref, same.number), why: "an ERP order for the same phone number was taken within 2 days" };
      }
    }
    if (lookalike) blocks.push(`It may already be in the ERP as ${lookalike.ref} (${lookalike.why}).`);
  }

  return {
    shopifyId: order.id,
    name: order.name,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    ref,
    customerName,
    phone,
    email: words(order.email) || null,
    country: knownCountry ?? country,
    city,
    area,
    areaMissing,
    printMissing,
    printsUnknown,
    street,
    payment,
    cod: payment === "cod" ? outstanding : 0,
    shippingFee,
    total,
    shopifyTotal,
    financialStatus: order.displayFinancialStatus,
    fulfillmentStatus: order.displayFulfillmentStatus,
    cancelledAt: order.cancelledAt,
    note: words(order.note) || null,
    lines,
    blocks,
    warnings,
    lookalike,
  };
}

class Held extends Error {}

const SYSTEM = "Shopify";

async function note(tx: Tx | typeof db, entry: { action: string; subject: string; summary: string; orderId?: string | null }) {
  await tx.insert(auditLog).values({
    userId: null,
    userName: SYSTEM,
    area: "orders",
    action: entry.action,
    subject: entry.subject.slice(0, 200),
    summary: entry.summary.slice(0, 1000),
    orderId: entry.orderId ?? null,
  });
}

// A free FO number, held (locked) until the end of the transaction, the same
// way Create Order holds the one it saves.
async function freeRef(tx: Tx, wanted: string | null) {
  for (let tries = 0; tries < 5; tries++) {
    const ref = wanted ?? `FO${await nextRefNumber("00000000-0000-0000-0000-000000000000")}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`FO${BigInt(ref.slice(2))}`}))`);
    const [taken] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(sql`${orders.trackingNumber} ~ '^FO[0-9]+$' and substring(${orders.trackingNumber} from 3)::numeric = ${ref.slice(2)}::numeric`)
      .limit(1);
    if (!taken) return ref;
    if (wanted) throw new Held(`The FO number ${wanted} is already used by another order.`);
  }
  throw new Held("No free FO number could be found just now. It will be tried again.");
}

async function customerFor(tx: Tx, plan: Plan) {
  const where = { country: plan.country, city: plan.city, area: plan.area, address: plan.street };
  let [found]: ({ id: string } | undefined)[] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.phone, plan.phone))
    .limit(1);
  if (!found) {
    const core = phoneCore(plan.phone);
    if (core.length >= 8) {
      const others = await tx
        .select({ id: customers.id, phone: customers.phone })
        .from(customers)
        .where(sql`regexp_replace(coalesce(${customers.phone}, ''), '\\D', '', 'g') like ${"%" + core}`)
        .orderBy(sql`${customers.createdAt} desc`)
        .limit(5);
      found = others.find((other) => samePhone(other.phone ?? "", plan.phone));
    }
  }
  if (found) {
    // A returning customer's details follow their latest order (as on Create Order).
    await tx
      .update(customers)
      .set({ name: plan.customerName, ...where, ...(plan.email && { email: plan.email }) })
      .where(eq(customers.id, found.id));
    return found.id;
  }
  const [created] = await tx
    .insert(customers)
    .values({ name: plan.customerName, phone: plan.phone, email: plan.email, ...where })
    .returning({ id: customers.id });
  return created.id;
}

const linkValues = (plan: Plan) => ({
  name: plan.name,
  shopifyCreatedAt: new Date(plan.createdAt),
  shopifyUpdatedAt: new Date(plan.updatedAt),
  financialStatus: plan.financialStatus,
  fulfillmentStatus: plan.fulfillmentStatus,
  cancelledAt: plan.cancelledAt ? new Date(plan.cancelledAt) : null,
  updatedAt: new Date(),
});

// Keeps a store order that can't be made safely, with the reason.
async function hold(plan: Plan, reason: string) {
  await db
    .insert(shopifyOrderLinks)
    .values({ shopifyOrderId: plan.shopifyId, state: "held", heldReason: reason.slice(0, 1000), ...linkValues(plan) })
    .onConflictDoUpdate({
      target: shopifyOrderLinks.shopifyOrderId,
      set: { heldReason: reason.slice(0, 1000), ...linkValues(plan) },
      where: sql`${shopifyOrderLinks.state} = 'held'`,
    });
}

// Makes the ERP order. One store order is only ever made once: the link is
// locked on its Shopify id first.
export async function importPlan(plan: Plan): Promise<{ orderId: string } | { held: string }> {
  if (plan.blocks.length > 0) {
    await hold(plan, plan.blocks.join(" "));
    return { held: plan.blocks.join(" ") };
  }
  try {
    const orderId = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"shopify-order:" + plan.shopifyId}))`);
      const [link] = await tx
        .select({ orderId: shopifyOrderLinks.orderId, state: shopifyOrderLinks.state })
        .from(shopifyOrderLinks)
        .where(eq(shopifyOrderLinks.shopifyOrderId, plan.shopifyId));
      if (link?.state === "imported" && link.orderId) return link.orderId;

      const wanted = new Map<string, number>();
      for (const line of plan.lines) wanted.set(line.variantId!, (wanted.get(line.variantId!) ?? 0) + line.quantity);
      const found = await tx
        .select({
          id: variants.id,
          cost: variants.cost,
          price: variants.price,
          price2: products.price2,
          price3: products.price3,
          price4: products.price4,
          name: products.name,
          archived: products.archived,
        })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(inArray(variants.id, [...wanted.keys()]))
        .orderBy(variants.id)
        .for("update", { of: variants });
      if (found.length !== wanted.size) throw new Held("One of its mapped ERP items no longer exists.");
      if (found.some((item) => item.archived)) throw new Held("One of its mapped ERP products is archived.");
      const ref = await freeRef(tx, plan.ref);
      const customerId = await customerFor(tx, plan);
      const [made] = await tx
        .insert(orders)
        .values({
          customerId,
          payment: plan.payment,
          source: "Shopify",
          shippingAddress: [plan.street, plan.area, plan.city, plan.country].filter(Boolean).join(", "),
          country: plan.country,
          city: plan.city,
          area: plan.area,
          street: plan.street,
          shippingFee: plan.shippingFee.toFixed(2),
          codAmount: plan.cod.toFixed(2),
          total: plan.total.toFixed(2),
          trackingNumber: ref,
          createdAt: new Date(plan.createdAt),
        })
        .returning({ id: orders.id, number: orders.number });
      const item = new Map(found.map((one) => [one.id, one]));
      await tx.insert(orderItems).values(
        plan.lines.map((line) => {
          const erp = item.get(line.variantId!)!;
          // A price other than the ERP's own for one piece is "its own price",
          // outside the ERP's prices for several pieces (as on Create Order).
          const ownPrice = Math.abs(line.unitPrice - Number(erp.price)) > 0.004;
          return {
            orderId: made.id,
            variantId: line.variantId!,
            quantity: line.quantity,
            print: line.print,
            unitPrice: line.unitPrice.toFixed(2),
            discount: line.discount.toFixed(2),
            unitCost: Number(erp.cost) > 0 ? erp.cost : null,
            ownPrice,
            price2: ownPrice ? null : erp.price2,
            price3: ownPrice ? null : erp.price3,
            price4: ownPrice ? null : erp.price4,
          };
        }),
      );
      // The store sold these pieces already: they leave the ERP's stock too,
      // even below zero (what is owed shows, as on Create Order).
      for (const line of plan.lines) {
        await changeStock(tx, {
          variantId: line.variantId!,
          change: -line.quantity,
          reason: "sale",
          note: `Order ${ref} (Shopify ${plan.name})`,
          orderId: made.id,
          short: true,
        });
      }
      const toDo = [plan.areaMissing ? AREA_MISSING : "", plan.printMissing ? PRINT_MISSING : ""].filter(Boolean);
      await tx.insert(orderNotes).values({
        orderId: made.id,
        userName: SYSTEM,
        body:
          `From the online store: Shopify order ${plan.name}.` +
          (plan.note ? `\nCustomer's note: ${plan.note}` : "") +
          (plan.printsUnknown.length
            ? `\nPicked on the store, but not a print of the ERP: ${plan.printsUnknown.map((one) => `"${one}"`).join(", ")}.`
            : "") +
          toDo.map((one) => `\n${one}`).join(""),
      });
      // An order that came in without its area or a print is listed on the
      // Shopify page for someone to look at, until they say it is dealt with.
      const missing = toDo.length ? { notice: toDo.join(" "), noticeAt: new Date() } : {};
      await tx
        .insert(shopifyOrderLinks)
        .values({ shopifyOrderId: plan.shopifyId, orderId: made.id, state: "imported", ...linkValues(plan), ...missing })
        .onConflictDoUpdate({
          target: shopifyOrderLinks.shopifyOrderId,
          set: { orderId: made.id, state: "imported", heldReason: null, ...linkValues(plan), ...missing },
        });
      const pieces = plan.lines.reduce((sum, line) => sum + line.quantity, 0);
      await note(tx, {
        action: "order.created",
        subject: `Order ${ref}`,
        summary:
          `Made from Shopify order ${plan.name} for ${plan.customerName}: ${pieces} ${pieces === 1 ? "piece" : "pieces"}, ` +
          (plan.payment === "cod" ? `COD ${plan.cod.toFixed(2)}` : "paid online"),
        orderId: made.id,
      });
      return made.id;
    });
    screensChanged();
    return { orderId };
  } catch (err) {
    if (err instanceof Held) {
      await hold(plan, err.message);
      return { held: err.message };
    }
    throw err;
  }
}

// An order someone already typed by hand is this store order: they are
// linked, and nothing else changes.
export async function linkToExisting(order: ShopifyOrder, orderId: string, byName: string) {
  const plan = await planOrder(order, { ignoreLookalike: true });
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"shopify-order:" + order.id}))`);
    const [taken] = await tx
      .select({ name: shopifyOrderLinks.name })
      .from(shopifyOrderLinks)
      .where(eq(shopifyOrderLinks.orderId, orderId));
    if (taken) return { error: `That ERP order is already linked to Shopify order ${taken.name}.` };
    const [erp] = await tx
      .select({ ref: orders.trackingNumber, number: orders.number })
      .from(orders)
      .where(eq(orders.id, orderId));
    if (!erp) return { error: "That ERP order no longer exists." };
    // (Only a print the ERP order does not have yet is taken from the store.)
    for (const line of plan.lines) {
      if (!line.print || !line.variantId || plan.lines.some((one) => one !== line && one.variantId === line.variantId)) continue;
      await tx
        .update(orderItems)
        .set({ print: line.print })
        .where(and(eq(orderItems.orderId, orderId), eq(orderItems.variantId, line.variantId), isNull(orderItems.print)));
    }
    await tx
      .insert(shopifyOrderLinks)
      .values({ shopifyOrderId: order.id, orderId, state: "imported", ...linkValues(plan) })
      .onConflictDoUpdate({
        target: shopifyOrderLinks.shopifyOrderId,
        set: { orderId, state: "imported", heldReason: null, ...linkValues(plan) },
        where: sql`${shopifyOrderLinks.state} = 'held'`,
      });
    await tx.insert(auditLog).values({
      userId: null,
      userName: byName,
      area: "orders",
      action: "order.shopify_linked",
      subject: `Order ${orderName(erp.ref, erp.number)}`,
      summary: `Said this is Shopify order ${order.name} (typed by hand before): linked, nothing else changed`,
      orderId,
    });
    return { ok: `Linked ${order.name} to ${orderName(erp.ref, erp.number)}.` };
  });
}

// A later version of an order that is already in the ERP. Shopify's own
// statuses are always kept. Its address, phone and payment are copied while
// the order is still New and not handed to a courier or rider; after that,
// or for a change of items or a cancellation, only a notice is left for
// someone to act on (the ERP's work on the order is never undone from here).
async function followUpdate(order: ShopifyOrder, link: { id: string; orderId: string; cancelledAt: Date | null }) {
  const plan = await planOrder(order, { ignoreLookalike: true });
  const [erp] = await db
    .select({
      status: orders.status,
      portalAt: orders.portalAt,
      awbExportedAt: orders.awbExportedAt,
      riderId: orders.riderId,
      deliveryCompanyId: orders.deliveryCompanyId,
      city: orders.city,
      area: orders.area,
      street: orders.street,
      country: orders.country,
      payment: orders.payment,
      codAmount: orders.codAmount,
      customerId: orders.customerId,
      phone: customers.phone,
      ref: orders.trackingNumber,
      number: orders.number,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(eq(orders.id, link.orderId));
  if (!erp) return "gone";
  const notices: string[] = [];
  if (order.cancelledAt && !link.cancelledAt) {
    notices.push("It was cancelled in Shopify. Cancellations are not copied: cancel it in the ERP if it should be.");
  }
  // The items, as ERP sizes and colors.
  const have = await db
    .select({ variantId: orderItems.variantId, quantity: sql<number>`sum(${orderItems.quantity})::int` })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, link.orderId), isNull(orderItems.backFor)))
    .groupBy(orderItems.variantId);
  const want = new Map<string, number>();
  for (const line of plan.lines) {
    const id = line.variantId ?? `?${line.shopifyVariantId}`;
    want.set(id, (want.get(id) ?? 0) + line.quantity);
  }
  const sameItems = have.length === want.size && have.every((line) => want.get(line.variantId) === line.quantity);
  if (!sameItems && !order.cancelledAt) {
    notices.push("Its items changed in Shopify. Items are not changed by themselves: change them on the order if needed.");
  }
  const changes: string[] = [];
  const addressChanged =
    plan.city !== (erp.city ?? "") || plan.area !== (erp.area ?? "") || plan.street !== (erp.street ?? "");
  const phoneChanged = plan.phone !== "" && !samePhone(plan.phone, erp.phone ?? "");
  const payChanged = plan.payment !== erp.payment || Math.abs(plan.cod - Number(erp.codAmount)) > 0.004;
  const readable = plan.city && plan.area && plan.street;
  if (addressChanged && readable) changes.push(`address: ${plan.street}, ${plan.area}, ${plan.city}`);
  if (phoneChanged) changes.push(`phone: ${plan.phone}`);
  if (payChanged) changes.push(plan.payment === "cod" ? `COD ${plan.cod.toFixed(2)}` : "paid online (no COD)");
  const stillOpen = erp.status === "new" && !erp.portalAt && !erp.awbExportedAt && !erp.riderId && !erp.deliveryCompanyId;
  const ref = orderName(erp.ref, erp.number);
  if (changes.length > 0 && stillOpen && !order.cancelledAt) {
    await db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({
          ...(addressChanged &&
            readable && {
              city: plan.city,
              area: plan.area,
              street: plan.street,
              country: plan.country,
              shippingAddress: [plan.street, plan.area, plan.city, plan.country].filter(Boolean).join(", "),
            }),
          ...(payChanged && { payment: plan.payment, codAmount: plan.cod.toFixed(2) }),
        })
        .where(eq(orders.id, link.orderId));
      if (phoneChanged) await tx.update(customers).set({ phone: plan.phone }).where(eq(customers.id, erp.customerId));
      await note(tx, {
        action: "order.edited",
        subject: `Order ${ref}`,
        summary: `Updated from Shopify order ${order.name}: ${changes.join("; ")}`,
        orderId: link.orderId,
      });
    });
  } else if (changes.length > 0 && !order.cancelledAt) {
    notices.push(`Changed in Shopify after work on it started (${changes.join("; ")}): not copied, change it here if needed.`);
  }
  await db
    .update(shopifyOrderLinks)
    .set({
      ...linkValues(plan),
      ...(notices.length > 0 && { notice: notices.join(" ").slice(0, 1000), noticeAt: new Date() }),
    })
    .where(eq(shopifyOrderLinks.id, link.id));
  if (notices.length > 0) {
    await note(db, {
      action: "order.shopify_notice",
      subject: `Order ${ref}`,
      summary: `Shopify order ${order.name}: ${notices.join(" ")}`,
      orderId: link.orderId,
    });
  }
  screensChanged();
  return changes.length > 0 && stillOpen ? "updated" : notices.length > 0 ? "notice" : "statuses";
}

export type SyncResult = "off" | "too_old" | "stale" | "imported" | "held" | "updated" | "notice" | "statuses" | "gone" | "ours";

// One store order, as it is now: made into an ERP order, or followed. Safe to
// run as often as wanted for the same order (an older version is ignored).
export async function syncShopifyOrder(order: ShopifyOrder): Promise<SyncResult> {
  // An order the ERP itself sent (see send.ts) is never brought back.
  if (order.tags?.includes(SENT_TAG)) return "ours";
  const [state] = await db
    .select({ ordersOn: shopifyState.ordersOn, ordersFrom: shopifyState.ordersFrom })
    .from(shopifyState)
    .where(eq(shopifyState.id, 1));
  const [link] = await db
    .select({
      id: shopifyOrderLinks.id,
      state: shopifyOrderLinks.state,
      orderId: shopifyOrderLinks.orderId,
      updatedAt: shopifyOrderLinks.shopifyUpdatedAt,
      cancelledAt: shopifyOrderLinks.cancelledAt,
    })
    .from(shopifyOrderLinks)
    .where(eq(shopifyOrderLinks.shopifyOrderId, order.id));
  if (link?.state === "imported" && link.orderId) {
    if (link.updatedAt && link.updatedAt.getTime() >= new Date(order.updatedAt).getTime()) return "stale";
    return followUpdate(order, { id: link.id, orderId: link.orderId, cancelledAt: link.cancelledAt });
  }
  if (!state?.ordersOn) return "off";
  // Orders from before the import was switched on are never brought in.
  if (!state.ordersFrom || new Date(order.createdAt).getTime() < state.ordersFrom.getTime()) return "too_old";
  if (link?.state === "held" && link.updatedAt && link.updatedAt.getTime() > new Date(order.updatedAt).getTime()) {
    return "stale";
  }
  const result = await importPlan(await planOrder(order));
  return "orderId" in result ? "imported" : "held";
}
