"use server";

import { and, eq, inArray, isNotNull, isNull, like, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { pagesChanged } from "@/lib/changed";
import { ShopifyError } from "@/lib/shopify/client";
import { createInStore, finishPhotos, mayCreateProducts, planProduct, type ProductPlan } from "@/lib/shopify/products";
import { sendPrints } from "@/lib/shopify/prints";
import { runJobs } from "@/lib/shopify/push";
import type { ActionState } from "@/components/action-form";
import { db, type Tx } from "@/db";
import {
  orderItems,
  productMedia,
  prints,
  products,
  shopifyVariantLinks,
  stockCountLines,
  stockCounts,
  stockMovements,
  stockPurchaseLines,
  stockPurchases,
  transactions,
  variants,
} from "@/db/schema";
import { audit, productSubject } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { amount, isUuid, optional, text, variantLabel, wholeNumber } from "@/lib/format";
import { inFolder, isOurUrl, removeFile, sameStore } from "@/lib/media";
import { ownAddress } from "@/lib/own-address";
import { openOrders, shelfHeld } from "@/lib/shelf";
import { cleanTag } from "@/lib/media-rules";
import { offerTotal } from "@/lib/offer";
import { manages } from "@/lib/roles";
import { changeStock, putBackDamaged, StockError } from "@/lib/stock";

// Products, prices and stock are looked after by Owners and the System
// Admin. Staff can look at them, and can save a fresh count of the shelf for
// an Owner to use; everything else here is refused for them.
const NOT_FOR_STAFF = { error: "Only an Owner or the System Admin can do this." };

const code = (value: string, length: number) =>
  value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, length);

// A short code made from the product's name, e.g. "Linen Shirt" → LINSHI.
function productCode(name: string) {
  const words = name.split(/\s+/).filter(Boolean);
  const made =
    words.length > 1
      ? words
          .slice(0, 3)
          .map((w) => code(w, 3))
          .join("")
      : code(name, 6);
  return made || "ITEM";
}

// The SKU of one size and color: the product's code plus the color and size.
function skuFor(base: string, size: string | null, color: string | null) {
  return [base, color && code(color, 3), size && code(size, 4)].filter(Boolean).join("-");
}

// Makes sure a SKU isn't already used by adding -2, -3… when needed.
async function uniqueSku(base: string, taken: Set<string>) {
  const existing = await db
    .select({ sku: variants.sku })
    .from(variants)
    .where(like(variants.sku, base + "%"));
  for (const row of existing) taken.add(row.sku);
  let sku = base;
  for (let n = 2; taken.has(sku); n++) sku = `${base}-${n}`;
  taken.add(sku);
  return sku;
}

const isDuplicate = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: string }).code === "23505" ||
    (err as { cause?: { code?: string } }).cause?.code === "23505");

export type NewProduct = {
  name: string;
  category: string;
  description: string;
  price: string;
  cost: string;
  lowStockAt: string;
  // What all of the opening stock was bought for, if known.
  totalPaid: string;
  // One entry per size and color combination, with its opening stock.
  variants: { size: string | null; color: string | null; stock: number }[];
  media: {
    url: string;
    thumbUrl: string | null;
    kind: "image" | "video";
    tag: string;
    color?: string | null;
    fileName: string | null;
  }[];
};

// A file that is already attached to a product: it shows where our file
// store is, so new files can be checked against it.
async function knownFile() {
  const [row] = await db
    .select({ url: productMedia.url })
    .from(productMedia)
    .where(like(productMedia.url, "https://%"))
    .limit(1);
  return row?.url ?? null;
}
const addresses = (items: { url: string; thumbUrl?: string | null }[]) =>
  items.flatMap((item) => (item.thumbUrl ? [item.url, item.thumbUrl] : [item.url]));

// A preview picture is optional, but when given it must be one of our files.
const validThumb = (value: unknown) =>
  value === null || value === undefined || (typeof value === "string" && isOurUrl(value));

const label = (value: unknown) => {
  const cleaned = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return cleaned ? cleaned.slice(0, 40) : null;
};

const money = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "0";
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n.toFixed(2) : null;
};

// Called by the "Add product" screen with everything typed there.
export async function createProduct(
  input: NewProduct,
): Promise<{ error: string } | { id: string }> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  const name = typeof input?.name === "string" ? input.name.trim().slice(0, 120) : "";
  const price = money(input?.price);
  let cost = money(input?.cost);
  const totalPaid = String(input?.totalPaid ?? "").trim() === "" ? null : money(input.totalPaid);
  const lowRaw = String(input?.lowStockAt ?? "").trim();
  const lowStockAt = lowRaw === "" ? 5 : Number(lowRaw);

  if (!name) return { error: "Give the product a name." };
  if (price === null || cost === null) return { error: "Prices must be numbers." };
  if (String(input?.totalPaid ?? "").trim() !== "" && totalPaid === null) {
    return { error: "Total paid must be a number." };
  }
  if (!Number.isInteger(lowStockAt) || lowStockAt < 0) {
    return { error: "Low stock alert must be a whole number, 0 or more." };
  }

  const combos: { size: string | null; color: string | null; stock: number }[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(input?.variants) ? input.variants : []) {
    const size = label(item?.size);
    const color = label(item?.color);
    const stock = Number(item?.stock ?? 0);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
      return { error: "Stock must be whole numbers, 0 or more." };
    }
    const key = JSON.stringify([size?.toLowerCase(), color?.toLowerCase()]);
    if (seen.has(key)) continue;
    seen.add(key);
    combos.push({ size, color, stock });
  }
  if (combos.length === 0) combos.push({ size: null, color: null, stock: 0 });
  if (combos.length > 200) return { error: "That is too many sizes × colors." };

  const pieces = combos.reduce((sum, combo) => sum + combo.stock, 0);
  if (totalPaid !== null && pieces === 0) {
    return { error: "Enter the stock before the total paid for it." };
  }
  // With only a total given, the cost of one piece is worked out from it.
  if (totalPaid !== null && Number(cost) === 0) cost = (Number(totalPaid) / pieces).toFixed(2);

  const media = Array.isArray(input?.media) ? input.media.slice(0, 40) : [];
  for (const item of media) {
    if (typeof item?.url !== "string" || !isOurUrl(item.url) || !validThumb(item.thumbUrl)) {
      return { error: "One of the files did not come from our storage." };
    }
    if (item.kind !== "image" && item.kind !== "video") return { error: "Unknown file type." };
  }
  if (media.length && !sameStore(addresses(media), await knownFile())) {
    return { error: "One of the files did not come from our storage." };
  }

  // (A photo is only ever of a color the product has, written as it is there.)
  const colorNamed = (value: unknown) =>
    combos.find((combo) => combo.color && combo.color.toLowerCase() === (label(value) ?? "").toLowerCase())?.color ?? null;

  const taken = new Set<string>();
  const rows: { size: string | null; color: string | null; stock: number; sku: string }[] = [];
  for (const combo of combos) {
    rows.push({
      ...combo,
      sku: await uniqueSku(skuFor(productCode(name), combo.size, combo.color), taken),
    });
  }

  const productId = await db.transaction(async (tx) => {
    const [product] = await tx
      .insert(products)
      .values({
        name,
        sku: productCode(name),
        category: String(input.category ?? "").trim().slice(0, 80) || null,
        description: String(input.description ?? "").trim().slice(0, 2000) || null,
      })
      .returning({ id: products.id });
    // Each item gets a slightly later time, so colors and sizes stay in the
    // order they were entered.
    const startedAt = Date.now();
    const opening: { variantId: string; quantity: number }[] = [];
    for (const [index, row] of rows.entries()) {
      const [variant] = await tx
        .insert(variants)
        .values({
          productId: product.id,
          sku: row.sku,
          size: row.size,
          color: row.color,
          price,
          cost,
          lowStockAt,
          createdAt: new Date(startedAt + index),
        })
        .returning({ id: variants.id });
      await changeStock(tx, {
        variantId: variant.id,
        change: row.stock,
        reason: "opening",
        userId: user.id,
      });
      if (row.stock > 0) opening.push({ variantId: variant.id, quantity: row.stock });
    }
    if (pieces > 0) {
      const [batch] = await tx
        .insert(stockPurchases)
        .values({
          productId: product.id,
          units: pieces,
          totalCost: totalPaid,
          note: "Opening stock",
          createdBy: user.id,
        })
        .returning({ id: stockPurchases.id });
      await tx
        .insert(stockPurchaseLines)
        .values(opening.map((line) => ({ ...line, purchaseId: batch.id })));
      // One cost rule from the first day: what was paid for the batch,
      // spread over its pieces.
      if (totalPaid !== null) await recost(tx, product.id);
    }
    if (media.length) {
      await tx.insert(productMedia).values(
        media.map((item) => ({
          productId: product.id,
          kind: item.kind,
          url: item.url,
          thumbUrl: item.thumbUrl ?? null,
          tag: cleanTag(String(item.tag ?? "")) || "Gallery",
          color: item.kind === "image" ? colorNamed(item.color) : null,
          fileName: String(item.fileName ?? "").slice(0, 200) || null,
        })),
      );
    }
    return product.id;
  });

  await audit(user, {
    area: "products",
    action: "product.created",
    subject: name,
    summary: `Added the product with ${rows.length} sizes and colors and ${pieces} pieces of opening stock`,
    productId,
  });
  pagesChanged();
  return { id: productId };
}

// Removes a file that was uploaded on the "Add product" screen and then
// taken off again before saving. Files already attached to a product are
// left alone.
export async function discardUpload(url: string, thumbUrl?: string | null): Promise<ActionState> {
  if ((await requireUser()).role === "staff") return NOT_FOR_STAFF;
  if (typeof url !== "string" || !isOurUrl(url) || !validThumb(thumbUrl)) {
    return { error: "Unknown file." };
  }
  // Neither address may belong to a product, as its file or as its preview.
  const both = thumbUrl ? [url, thumbUrl] : [url];
  if (!sameStore(both, await knownFile())) return { error: "Unknown file." };
  // (Only a product's photo: never a payment proof or a backup.)
  if (!both.every((one) => inFolder(one, "products"))) return { error: "Unknown file." };
  const [attached] = await db
    .select({ id: productMedia.id })
    .from(productMedia)
    .where(or(inArray(productMedia.url, both), inArray(productMedia.thumbUrl, both)))
    .limit(1);
  // (Nor to a print.)
  const [print] = await db.select({ id: prints.id }).from(prints).where(inArray(prints.url, both)).limit(1);
  if (!attached && !print) {
    await removeFile(url);
    if (thumbUrl) await removeFile(thumbUrl);
  }
  return null;
}

// Saves the "Product information" card: the name and details, the product's
// code, and the selling price (which applies to every size and color).
export async function updateProduct(
  productId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  const name = text(form, "name");
  const sku = code(text(form, "sku"), 24) || null;
  const priceTyped = text(form, "price");
  const price = priceTyped === "" ? null : amount(form, "price");
  if (!name) return { error: "Give the product a name." };
  if (priceTyped !== "" && price === null) return { error: "Selling price must be a number." };
  // What 2, 3 and 4 pieces cost together. Empty means "no special price".
  const tiers: Partial<Record<"price2" | "price3" | "price4", string | null>> = {};
  for (const key of ["price2", "price3", "price4"] as const) {
    if (!form.has(key)) continue;
    const typed = text(form, key);
    const value = typed === "" ? null : amount(form, key);
    if (typed !== "" && value === null) return { error: "Prices must be numbers." };
    tiers[key] = value;
  }

  try {
    await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ sku: products.sku })
        .from(products)
        .where(eq(products.id, productId))
        .for("update");
      if (!before) throw new StockError("Product not found.");

      await tx
        .update(products)
        .set({
          name: name.slice(0, 120),
          sku,
          category: optional(form, "category"),
          description: optional(form, "description"),
          ...tiers,
        })
        .where(eq(products.id, productId));

      const items = await tx
        .select({ id: variants.id, sku: variants.sku, price: variants.price })
        .from(variants)
        .where(eq(variants.productId, productId));

      // More pieces can't cost less than fewer pieces.
      const [now] = await tx
        .select({ price2: products.price2, price3: products.price3, price4: products.price4 })
        .from(products)
        .where(eq(products.id, productId));
      const one =
        price !== null ? Number(price) : Math.max(0, ...items.map((item) => Number(item.price)));
      const offer = {
        price2: now.price2 === null ? null : Number(now.price2),
        price3: now.price3 === null ? null : Number(now.price3),
        price4: now.price4 === null ? null : Number(now.price4),
      };
      for (const [index, key] of (["price2", "price3", "price4"] as const).entries()) {
        const pieces = index + 2;
        if (offer[key] !== null && offer[key] < offerTotal(one, offer, pieces - 1)) {
          throw new StockError(
            `${pieces} pieces can't cost less than ${pieces - 1} ${pieces === 2 ? "piece" : "pieces"}. These are prices for all the pieces together.`,
          );
        }
      }
      for (const item of items) {
        const change: { price?: string; sku?: string } = {};
        if (price !== null) change.price = price;
        // A new product code carries through to every item built on the old one.
        if (sku && before.sku && sku !== before.sku) {
          if (item.sku === before.sku) change.sku = sku;
          else if (item.sku.startsWith(before.sku + "-")) {
            change.sku = sku + item.sku.slice(before.sku.length);
          }
        }
        if (Object.keys(change).length) {
          await tx.update(variants).set(change).where(eq(variants.id, item.id));
        }
      }
    });
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    if (isDuplicate(err)) return { error: "Another product already uses that SKU." };
    throw err;
  }
  await audit(user, {
    area: "products",
    action: "product.edited",
    subject: name,
    summary:
      "Edited the product's details" +
      (price !== null ? `, selling price ${price}` : "") +
      (Object.keys(tiers).length
        ? `, prices for 2/3/4 pieces ${[tiers.price2, tiers.price3, tiers.price4].map((value) => value ?? "none").join(" / ")}`
        : ""),
    productId,
  });
  pagesChanged();
  return { ok: "Saved" };
}

export async function setArchived(productId: string, archived: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || typeof archived !== "boolean") {
    return { error: "Product not found." };
  }
  await db.update(products).set({ archived }).where(eq(products.id, productId));
  await audit(user, {
    area: "products",
    action: archived ? "product.archived" : "product.restored",
    subject: await productSubject(productId),
    summary: archived ? "Archived the product" : "Restored the product",
    productId,
  });
  pagesChanged();
  return { ok: archived ? "Archived" : "Restored" };
}

// "On Shopify" yes/no for a product. No: the online store is sent 0 pieces
// of it (it can't be bought there). Yes: its real stock is sent again.
// Nothing is deleted or hidden in Shopify itself.
export async function setOnShopify(productId: string, on: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || typeof on !== "boolean") return { error: "Product not found." };
  await db.update(products).set({ onShopify: on }).where(eq(products.id, productId));
  // Every linked size and color is put in line to be sent again.
  const queued = await db.execute(sql`
    insert into shopify_jobs (kind, subject_id)
    select 'inventory', l.variant_id from shopify_variant_links l
    join variants v on v.id = l.variant_id
    where l.state = 'approved' and v.product_id = ${productId}
      and exists (select 1 from shopify_state s where s.id = 1 and s.inventory_mode <> 'off')
    on conflict (kind, subject_id) where status in ('waiting', 'failed')
    do update set status = 'waiting', next_at = now(), attempts = 0
    returning id`);
  await audit(user, {
    area: "products",
    action: on ? "product.shopify_on" : "product.shopify_off",
    subject: await productSubject(productId),
    summary: on ? "Put the product on Shopify (its stock is sent again)" : "Took the product off Shopify (the store is sent 0 pieces)",
    productId,
  });
  pagesChanged();
  // Sent at once (in the background), not at the next regular round.
  if (queued.length > 0) after(() => runJobs(50).catch(() => {}));
  return {
    ok: on
      ? "On Shopify: its stock is sent to the store."
      : "Off Shopify: the store is sent 0 pieces, so it can't be bought there.",
  };
}

// "Create in Shopify": what would be made there, to look at first. Nothing is
// saved or sent.
export async function shopifyPlan(productId: string): Promise<{ error: string } | { plan: ProductPlan }> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  const [plan, why] = await Promise.all([planProduct(productId), mayCreateProducts()]);
  if (!plan) return { error: "Product not found." };
  // (What only the sending needs stays here.)
  const { name, description, category, brand, colors, sizes, variants: pieces, price, pieces: total, photos, blocks, notes, shown } = plan;
  return {
    plan: {
      name, description, category, brand, colors, sizes, variants: pieces, price, pieces: total, photos, notes, shown,
      blocks: why ? [why, ...blocks] : blocks,
    },
  };
}

// …and making it, as a draft no customer sees. `shown` stands for what the
// pop-up showed: a product changed since then is not sent.
export async function createInShopify(productId: string, shown: string): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  let result: Awaited<ReturnType<typeof createInStore>>;
  try {
    result = await createInStore(productId, String(shown ?? ""), user);
  } catch (err) {
    result = { error: err instanceof ShopifyError ? err.message : "Something went wrong. Nothing is linked: try again in a few minutes." };
  }
  pagesChanged();
  if ("error" in result) return { error: result.error };
  const made = result;
  const site = await ownAddress();
  // Shopify fetches the photos meanwhile: looked at in the background. So
  // are the prints, for a product whose customers choose one.
  after(async () => {
    await runJobs(50).catch(() => {});
    await finishPhotos(productId, made);
    if (site) await sendPrints(productId, site);
  });
  return { ok: made.ok };
}

// "Done" beside what was to be done by hand in Shopify. (What was added to the
// note since it was read stays: it is shown then.)
export async function clearShopifyNote(productId: string, read: string): Promise<ActionState> {
  if ((await requireUser()).role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  await db.update(products).set({ shopifyNote: null }).where(and(eq(products.id, productId), eq(products.shopifyNote, String(read ?? ""))));
  pagesChanged();
  return { ok: "Done." };
}

// "Stop orders at zero" for a product: Staff can then only take orders for
// pieces that are in stock.
export async function setStopAtZero(productId: string, on: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || typeof on !== "boolean") return { error: "Product not found." };
  await db.update(products).set({ stopAtZero: on }).where(eq(products.id, productId));
  await audit(user, {
    area: "products",
    action: on ? "product.stop_at_zero_on" : "product.stop_at_zero_off",
    subject: await productSubject(productId),
    summary: on
      ? "Switched on: orders stop when a size is out of stock"
      : "Switched off: orders stop when a size is out of stock",
    productId,
  });
  pagesChanged();
  return {
    ok: on
      ? "On: Staff can't take orders for a size or color of this product that is out of stock."
      : "Off: orders can be taken for this product even when it is out of stock.",
  };
}

// Adds sizes and/or colors. A new size is added for every existing color,
// a new color for every existing size, and both together add just that one.
export async function addVariants(
  productId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  const size = label(form.get("size"));
  const color = label(form.get("color"));
  const stock = text(form, "stock") ? wholeNumber(form, "stock") : 0;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  if (!size && !color) return { error: "Enter a size or a color." };
  if (!(stock >= 0) || stock > 1_000_000) {
    return { error: "Stock must be a whole number, 0 or more." };
  }

  const [product] = await db
    .select({ name: products.name, sku: products.sku })
    .from(products)
    .where(eq(products.id, productId));
  if (!product) return { error: "Product not found." };

  const found = await db
    .select()
    .from(variants)
    .where(eq(variants.productId, productId))
    .orderBy(variants.createdAt);
  // A product made with no sizes (or no colors) has blank pieces. While
  // they hold nothing (no stock, never ordered, in no purchase batch), the
  // first size (or color) it gets names them, so no blank piece is left
  // beside the new ones.
  const nameSize = !!size && found.length > 0 && found.every((v) => v.size === null);
  const nameColor = !!color && found.length > 0 && found.every((v) => v.color === null);
  let naming = false;
  if (nameSize || nameColor) {
    const ids = found.map((v) => v.id);
    const [onOrders] = await db
      .select({ lines: sql<number>`count(*)::int` })
      .from(orderItems)
      .where(inArray(orderItems.variantId, ids));
    const [inBatches] = await db
      .select({ lines: sql<number>`count(*)::int` })
      .from(stockPurchaseLines)
      .where(inArray(stockPurchaseLines.variantId, ids));
    naming = found.every((v) => v.stock === 0) && onOrders.lines === 0 && inBatches.lines === 0;
  }
  const existing = naming
    ? found.map((v) => ({ ...v, size: nameSize ? size : v.size, color: nameColor ? color : v.color }))
    : found;
  const sizes = [...new Set(existing.map((v) => v.size))];
  const colors = [...new Set(existing.map((v) => v.color))];
  const combos =
    size && color
      ? [{ size, color }]
      : size
        ? (colors.length ? colors : [null]).map((c) => ({ size, color: c }))
        : (sizes.length ? sizes : [null]).map((s) => ({ size: s, color }));
  const same = (a: string | null, b: string | null) =>
    (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  const fresh = combos.filter(
    (combo) =>
      !existing.some((v) => same(v.size, combo.size) && same(v.color, combo.color)),
  );
  if (fresh.length === 0 && !naming) return { error: "That size and color already exists." };

  // New items start with the same prices as the first existing one.
  const template = existing[0];
  const taken = new Set<string>();
  // (A blank piece that gets its name gets the SKU that goes with it.)
  const named: { id: string; size: string | null; color: string | null; sku: string }[] = [];
  if (naming) {
    for (const piece of existing) {
      named.push({
        id: piece.id,
        size: piece.size,
        color: piece.color,
        sku: await uniqueSku(skuFor(product.sku || productCode(product.name), piece.size, piece.color), taken),
      });
    }
  }
  const rows: (typeof variants.$inferInsert)[] = [];
  for (const combo of fresh) {
    rows.push({
      ...combo,
      productId,
      sku: await uniqueSku(
        skuFor(product.sku || productCode(product.name), combo.size, combo.color),
        taken,
      ),
      price: template?.price ?? "0",
      cost: template?.cost ?? "0",
      lowStockAt: template?.lowStockAt ?? 5,
    });
  }

  await db.transaction(async (tx) => {
    for (const piece of named) {
      await tx
        .update(variants)
        .set({ size: piece.size, color: piece.color, sku: piece.sku })
        .where(and(eq(variants.id, piece.id), eq(variants.productId, productId)));
    }
    const added = rows.length
      ? await tx.insert(variants).values(rows).returning({ id: variants.id })
      : [];
    for (const variant of added) {
      await changeStock(tx, {
        variantId: variant.id,
        change: stock,
        reason: "opening",
        userId: user.id,
      });
    }
    // (The named pieces are this product's new size or color too.)
    if (stock > 0) {
      for (const piece of named) {
        await changeStock(tx, { variantId: piece.id, change: stock, reason: "opening", userId: user.id });
      }
    }
    const created = [...named.map((piece) => ({ id: piece.id })), ...added];
    // Stock that arrives with a new size or color gets a purchase record too,
    // so its cost can be filled in.
    if (stock > 0) {
      const [batch] = await tx
        .insert(stockPurchases)
        .values({
          productId,
          units: stock * created.length,
          note: "Opening stock",
          createdBy: user.id,
        })
        .returning({ id: stockPurchases.id });
      // Which pieces the batch brought, like every other batch: changing or
      // deleting it later then moves the stock with it.
      await tx
        .insert(stockPurchaseLines)
        .values(created.map((variant) => ({ purchaseId: batch.id, variantId: variant.id, quantity: stock })));
    }
  });
  await audit(user, {
    area: "products",
    action: "product.variants_added",
    subject: product.name,
    summary: `Added ${[size && `size ${size}`, color && `color ${color}`].filter(Boolean).join(" and ")}${stock > 0 ? ` with ${stock} pieces each` : ""}`,
    productId,
  });
  pagesChanged();
  return { ok: "Added." };
}

// Saves the whole "Prices & codes" table in one go.
// Puts a color's (or a size's) name right on every piece of a product that
// carries it: "Bleu" becomes "Blue". Orders, stock and history follow by
// themselves, as they point at the pieces. (The SKUs stay as they are: they
// may already be on labels.)
export async function renameOption(
  productId: string,
  part: "color" | "size",
  from: string,
  toTyped: string,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || (part !== "color" && part !== "size")) {
    return { error: "Product not found." };
  }
  const to = String(toTyped ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const was = String(from ?? "");
  const what = part === "color" ? "color" : "size";
  if (!to) return { error: `Type the new name of the ${what}.` };
  if (to === was) return { ok: "Nothing to change." };
  const column = part === "color" ? variants.color : variants.size;
  const others = await db
    .selectDistinct({ name: column })
    .from(variants)
    .where(eq(variants.productId, productId));
  if (!others.some((other) => other.name === was)) {
    return { error: `That ${what} is no longer on this product.` };
  }
  // Two names that only differ in capitals are the same one being fixed;
  // any other name already in use would merge two colors into one.
  if (others.some((other) => other.name !== was && (other.name ?? "").toLowerCase() === to.toLowerCase())) {
    return { error: `This product already has a ${what} called "${to}".` };
  }
  await db
    .update(variants)
    .set(part === "color" ? { color: to } : { size: to })
    .where(and(eq(variants.productId, productId), eq(column, was)));
  // (Its photos stay the photos of that color.)
  if (part === "color") {
    await db
      .update(productMedia)
      .set({ color: to })
      .where(and(eq(productMedia.productId, productId), sql`lower(${productMedia.color}) = lower(${was})`));
  }
  await audit(user, {
    area: "products",
    action: "product.option_renamed",
    subject: await productSubject(productId),
    summary: `Renamed the ${what} "${was}" to "${to}"`,
    productId,
  });
  pagesChanged();
  return { ok: "Renamed." };
}

// The cross beside a size or a color: takes it off the product, with every
// piece that carries it ("XS" in all colors, or "Grey" in all sizes). Only
// one that holds nothing can go: no piece of it in stock, none recorded in a
// purchase batch, and none ever on an order (an order needs its pieces to
// stay readable). Anything else has to be emptied first, or simply left.
export async function removeOption(
  productId: string,
  part: "color" | "size",
  nameTyped: string,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || (part !== "color" && part !== "size")) {
    return { error: "Product not found." };
  }
  const name = String(nameTyped ?? "");
  const what = part === "color" ? "color" : "size";
  // (The blank one has no name of its own.)
  const said = name || (part === "color" ? "No color" : "One size");
  let removed = 0;
  // The store is told first that it has none left, when that is still to be
  // sent: once it is taken off, nothing is sent for it any more.
  const [waiting] = await db.execute<{ yes: boolean }>(sql`
    select true as yes from shopify_jobs j
    join variants v on v.id = j.subject_id
    where j.kind = 'inventory' and j.status = 'waiting' and v.product_id = ${productId}
      and coalesce(${part === "color" ? sql`v.color` : sql`v.size`}, '') = ${name} and v.stock = 0
    limit 1`);
  if (waiting) await runJobs(50).catch(() => {});
  try {
    await db.transaction(async (tx) => {
      const all = await tx
        .select({ id: variants.id, size: variants.size, color: variants.color, stock: variants.stock })
        .from(variants)
        .where(eq(variants.productId, productId))
        .orderBy(variants.id)
        .for("update");
      // (An empty name is the blank one: "One size", or no color.)
      const mine = all.filter((piece) => ((part === "color" ? piece.color : piece.size) ?? "") === name);
      if (mine.length === 0) throw new StockError(`That ${what} is no longer on this product.`);
      if (mine.length === all.length) {
        throw new StockError(`"${said}" is the only ${what} this product has. A product needs at least one.`);
      }
      const ids = mine.map((piece) => piece.id);
      const inStock = mine.reduce((sum, piece) => sum + Math.abs(piece.stock), 0);
      if (inStock > 0) {
        throw new StockError(
          `"${said}" still has stock (${mine.reduce((sum, piece) => sum + piece.stock, 0)} pieces). Bring it to 0 first, then remove it.`,
        );
      }
      const [onOrders] = await tx
        .select({ lines: sql<number>`count(*)::int` })
        .from(orderItems)
        .where(inArray(orderItems.variantId, ids));
      if (onOrders.lines > 0) {
        throw new StockError(
          `"${said}" is on orders (${onOrders.lines} order ${onOrders.lines === 1 ? "line" : "lines"}), so it can't be removed: those orders need it. It can stay with 0 stock.`,
        );
      }
      const [inBatches] = await tx
        .select({ units: sql<number>`coalesce(sum(${stockPurchaseLines.quantity}), 0)::int` })
        .from(stockPurchaseLines)
        .where(inArray(stockPurchaseLines.variantId, ids));
      if (inBatches.units > 0) {
        throw new StockError(
          `"${said}" is in a purchase batch with ${inBatches.units} ${inBatches.units === 1 ? "unit" : "units"}. Set those to 0 in the batch and save, then remove it.`,
        );
      }
      // Its links to the online store go with it (the others stay as they were
      // approved).
      const unlinked = await tx
        .update(shopifyVariantLinks)
        .set({ state: "unmatched", variantId: null, approvedAt: null, approvedByName: null, note: "Its size or color was removed from the ERP." })
        .where(and(inArray(shopifyVariantLinks.variantId, ids), eq(shopifyVariantLinks.state, "approved")))
        .returning({ lastQty: shopifyVariantLinks.lastQty });
      if (unlinked.length > 0) {
        const todo = unlinked.every((one) => one.lastQty === 0)
          ? `The ${what} "${said}" was removed from the ERP but is still in Shopify: remove it from the product there too.`
          : `The ${what} "${said}" was removed from the ERP but is still in Shopify, and customers may still be able to buy it: remove it from the product there now.`;
        await tx
          .update(products)
          .set({ shopifyNote: sql`concat_ws(' ', ${products.shopifyNote}, ${todo}::text)` })
          .where(eq(products.id, productId));
      }
      // (A photo that showed it shows no color in particular any more.)
      if (part === "color" && name) {
        await tx
          .update(productMedia)
          .set({ color: null })
          .where(and(eq(productMedia.productId, productId), sql`lower(${productMedia.color}) = lower(${name})`));
      }
      await tx.delete(variants).where(inArray(variants.id, ids));
      removed = ids.length;
    });
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "products",
    action: "product.option_removed",
    subject: await productSubject(productId),
    summary: `Removed the ${what} "${said}" (${removed} ${removed === 1 ? "piece" : "pieces"} of the product, none in stock or on an order)`,
    productId,
  });
  pagesChanged();
  return { ok: "Removed." };
}

export async function updateVariants(
  productId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  const rows = await db
    .select({ id: variants.id, color: variants.color })
    .from(variants)
    .where(eq(variants.productId, productId));

  const changes: {
    id: string;
    sku: string;
    size: string | null;
    color: string | null;
    price: string;
    cost: string;
    lowStockAt: number;
  }[] = [];
  for (const row of rows) {
    const sku = text(form, `sku:${row.id}`);
    const price = amount(form, `price:${row.id}`);
    const cost = amount(form, `cost:${row.id}`);
    const lowStockAt = wholeNumber(form, `low:${row.id}`);
    if (!sku) return { error: "SKU can't be empty." };
    if (price === null || cost === null) return { error: "Prices must be numbers." };
    if (!(lowStockAt >= 0)) return { error: "Low stock alert must be 0 or more." };
    changes.push({
      id: row.id,
      sku,
      size: optional(form, `size:${row.id}`)?.replace(/\s+/g, " ").slice(0, 40) ?? null,
      color: optional(form, `color:${row.id}`)?.replace(/\s+/g, " ").slice(0, 40) ?? null,
      price,
      cost,
      lowStockAt,
    });
  }
  if (new Set(changes.map((c) => c.sku.toLowerCase())).size !== changes.length) {
    return { error: "Two rows have the same SKU." };
  }
  // Two rows with the same size and color would be one box in the stock
  // grid: the stock of the second could no longer be seen or changed.
  const pair = (c: { size: string | null; color: string | null }) =>
    `${(c.color ?? "").toLowerCase()}\u0000${(c.size ?? "").toLowerCase()}`;
  if (new Set(changes.map(pair)).size !== changes.length) {
    return { error: "Two rows have the same size and color. Each row needs its own." };
  }

  try {
    await db.transaction(async (tx) => {
      for (const { id, ...values } of changes) {
        await tx.update(variants).set(values).where(eq(variants.id, id));
      }
      // A color that got another name on every one of its rows: its photos stay
      // the photos of that color. (All worked out from the old names first, so
      // two colors can swap names.)
      const low = (color: string | null) => (color ?? "").trim().toLowerCase();
      const names = new Map(changes.map((one) => [one.id, one.color]));
      const moved: { from: string; to: string }[] = [];
      for (const from of new Set(rows.map((row) => low(row.color)).filter(Boolean))) {
        const to = [...new Set(rows.filter((row) => low(row.color) === from).map((row) => names.get(row.id) ?? null))];
        if (to.length === 1 && to[0] && to[0].toLowerCase() !== from) moved.push({ from, to: to[0] });
      }
      if (moved.length) {
        const photos = await tx
          .select({ id: productMedia.id, color: productMedia.color })
          .from(productMedia)
          .where(eq(productMedia.productId, productId));
        for (const photo of photos) {
          const to = moved.find((one) => one.from === low(photo.color))?.to;
          if (to) await tx.update(productMedia).set({ color: to }).where(eq(productMedia.id, photo.id));
        }
      }
    });
  } catch (err) {
    if (isDuplicate(err)) return { error: "Another product already uses one of those SKUs." };
    throw err;
  }
  await audit(user, {
    area: "products",
    action: "product.prices",
    subject: await productSubject(productId),
    summary: "Changed the prices, costs, codes or low-stock levels of its sizes and colors",
    productId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Pieces that come back from customers are put back on their order's page,
// so the only thing typed straight into the grid is what was damaged or lost.
const adjustments = {
  damaged: { sign: -1 },
  // Typed by mistake, or found again. (Not the other way of putting a stock
  // number right, a fresh count: that says nothing about what was lost.)
  undamaged: { sign: 1 },
} as const;

// Adds or removes the numbers typed into the stock grid, all together or not
// at all.
export async function adjustStockGrid(
  productId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  const kindName = text(form, "kind");
  if (!isUuid(String(productId))) return { error: "Product not found." };
  if (!Object.hasOwn(adjustments, kindName)) return { error: "Choose what happened." };
  const kind = adjustments[kindName as keyof typeof adjustments];
  const note = optional(form, "note");
  try {
    const changed = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: variants.id, size: variants.size, color: variants.color })
        .from(variants)
        .where(eq(variants.productId, productId))
        .orderBy(variants.id)
        .for("update");
      let count = 0;
      for (const row of rows) {
        if (text(form, `qty:${row.id}`) === "") continue;
        const quantity = wholeNumber(form, `qty:${row.id}`);
        if (!(quantity >= 0) || quantity > 1_000_000) {
          throw new StockError("Use whole numbers, 0 or more.");
        }
        if (quantity === 0) continue;
        if (kind.sign < 0) {
          await changeStock(tx, { variantId: row.id, change: -quantity, reason: "damage", note, userId: user.id });
        } else {
          const back = await putBackDamaged(tx, { variantId: row.id, pieces: quantity, note, userId: user.id });
          if (back < quantity) {
            throw new StockError(
              back === 0
                ? `No pieces of ${variantLabel(row)} were taken off as damaged or lost.`
                : `Only ${back} of ${variantLabel(row)} ${back === 1 ? "was" : "were"} taken off as damaged or lost.`,
            );
          }
        }
        count++;
      }
      return count;
    });
    if (changed === 0) return { error: "Type a number in at least one box." };
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "stock",
    action: "stock." + kindName,
    subject: await productSubject(productId),
    summary:
      (kindName === "damaged" ? "Took pieces off stock as damaged or lost" : "Put pieces back that were taken off as damaged or lost") +
      (note ? ` (${note})` : ""),
    productId,
  });
  pagesChanged();
  return { ok: "Stock updated." };
}

/* ---------- What stock was bought for ---------- */

// One cost rule, used by every page: a piece of a product costs what its
// purchase batches cost on average (all the money paid ÷ all the pieces
// bought, over the batches that have an amount). Every size and color of the
// product is given that cost, each time a batch is added, changed or
// deleted. While no batch has an amount, costs typed by hand stay.
async function recost(tx: Tx, productId: string) {
  const [paid] = await tx
    .select({
      total: sql<string | null>`sum(${stockPurchases.totalCost})`,
      units: sql<number | null>`sum(${stockPurchases.units})::int`,
    })
    .from(stockPurchases)
    .where(and(eq(stockPurchases.productId, productId), isNotNull(stockPurchases.totalCost)));
  if (!paid?.units || paid.total === null) return;
  const cost = (Number(paid.total) / paid.units).toFixed(2);
  // (Damaged or lost pieces no cost was kept for: what was known until now,
  // typed by hand say, is theirs, not what this stock costs.)
  await tx
    .update(stockMovements)
    .set({ unitCost: sql`(select v.cost from variants v where v.id = ${stockMovements.variantId})` })
    .where(
      and(
        eq(stockMovements.reason, "damage"),
        isNull(stockMovements.unitCost),
        sql`${stockMovements.variantId} in (select id from variants where product_id = ${productId} and cost > 0)`,
      ),
    );
  await tx.update(variants).set({ cost }).where(eq(variants.productId, productId));
  // Pieces sold while the product had no cost yet (an order taken before its
  // first stock was bought) take this cost, instead of staying "cost unknown".
  if (Number(cost) > 0) {
    await tx
      .update(orderItems)
      .set({ unitCost: cost })
      .where(
        and(
          isNull(orderItems.unitCost),
          sql`${orderItems.variantId} in (select id from variants where product_id = ${productId})`,
        ),
      );
    // (And so do pieces that were damaged or lost before it was known.)
    await tx
      .update(stockMovements)
      .set({ unitCost: cost })
      .where(
        and(
          eq(stockMovements.reason, "damage"),
          isNull(stockMovements.unitCost),
          sql`${stockMovements.variantId} in (select id from variants where product_id = ${productId})`,
        ),
      );
  }
}

// Saves a purchase batch from its pop-up: who it came from, what was paid,
// and how many pieces of each size and color. A new batch adds those pieces
// to stock. Changing the numbers of a saved batch moves stock by the
// difference, so the batches always add up to what was really bought.
//
// Old batches that have no size-and-color breakdown are money records: for
// those only the pieces, the amount and the name can be corrected.
export async function saveBatch(
  productId: string,
  batchId: string | null,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(productId) || (batchId !== null && !isUuid(batchId))) {
    return { error: "That record no longer exists." };
  }
  const note = optional(form, "note");
  const paid = text(form, "totalPaid");
  const totalCost = paid === "" ? null : amount(form, "totalPaid");
  if (paid !== "" && totalCost === null) return { error: "The cost must be a number." };
  // Sizes and colors added in the form itself, with what arrived of them.
  const added = readAdded(text(form, "added"));
  if (added === null) return { error: "Something is wrong with the new sizes or colors. Add them again." };
  const addedNames = [
    ...added.sizes.map((size) => `size ${size}`),
    ...added.colors.map((color) => `color ${color}`),
  ];
  // Sold pieces left with no stock behind them by what was taken out.
  let leftPending = 0;

  try {
    await db.transaction(async (tx) => {
      const items = await tx
        .select({ id: variants.id, cost: variants.cost })
        .from(variants)
        .where(eq(variants.productId, productId))
        .orderBy(variants.id)
        .for("update");
      // The pieces of a size or color that is new with this batch: they are
      // made first (a new size for every color, a new color for every
      // size), then filled like the others.
      const arrived = new Map<string, number>();
      if (addedNames.length > 0) {
        const made = await addOptions(tx, productId, added);
        for (const piece of made) {
          items.push({ id: piece.id, cost: piece.cost });
          const quantity = added.quantities.find(
            (one) => one.size === piece.size && one.color === piece.color,
          )?.quantity;
          if (quantity) arrived.set(piece.id, quantity);
        }
      }

      const [batch] = batchId
        ? await tx
            .select({ id: stockPurchases.id, note: stockPurchases.note })
            .from(stockPurchases)
            .where(and(eq(stockPurchases.id, batchId), eq(stockPurchases.productId, productId)))
            .for("update")
        : [];
      if (batchId && !batch) throw new StockError("That batch no longer exists.");
      const before = batch
        ? await tx
            .select({
              variantId: stockPurchaseLines.variantId,
              quantity: stockPurchaseLines.quantity,
            })
            .from(stockPurchaseLines)
            .where(eq(stockPurchaseLines.purchaseId, batch.id))
        : [];

      // A money-only record from before batches kept their sizes and colors.
      if (batch && before.length === 0) {
        const units = wholeNumber(form, "units");
        if (!(units >= 1) || units > 10_000_000) {
          throw new StockError("Pieces must be a whole number, 1 or more.");
        }
        await tx
          .update(stockPurchases)
          .set({ units, totalCost, note })
          .where(eq(stockPurchases.id, batch.id));
        await recost(tx, productId);
        return;
      }

      const lines: { variantId: string; quantity: number }[] = [];
      for (const item of items) {
        const typed = text(form, `qty:${item.id}`);
        // A size the pop-up did not show (added to the batch by someone
        // else while it was open) keeps what the batch has of it.
        const unseen = batch && !form.has(`qty:${item.id}`) && form.get("shown") === "all";
        const quantity =
          arrived.get(item.id) ??
          (unseen
            ? (before.find((line) => line.variantId === item.id)?.quantity ?? 0)
            : typed === ""
              ? 0
              : wholeNumber(form, `qty:${item.id}`));
        if (!(quantity >= 0) || quantity > 1_000_000) {
          throw new StockError("Use whole numbers, 0 or more.");
        }
        if (quantity > 0) lines.push({ variantId: item.id, quantity });
      }
      const units = lines.reduce((sum, line) => sum + line.quantity, 0);
      if (units === 0) {
        throw new StockError(
          batch
            ? "Type a number in at least one box. To remove the batch, use Delete."
            : "Type how many pieces came in, in at least one box.",
        );
      }

      const name = note ?? (batch ? null : "Stock received");
      // What the batch has less of than before. Taking pieces out follows
      // the rules of deleting a batch (see batchRemoval): the ones already
      // sold on orders stay as pending allocation, and the next stock that
      // comes in covers them first. That is done only when it was asked for:
      // the pop-up says what will happen and gets a yes first.
      const less = items.flatMap((item) => {
        const was = before.find((line) => line.variantId === item.id)?.quantity ?? 0;
        const now = lines.find((line) => line.variantId === item.id)?.quantity ?? 0;
        return now < was ? [{ variantId: item.id, quantity: was - now }] : [];
      });
      const effect = await batchRemoval(tx, productId, less, true);
      const goesShort = effect.some((line) => line.pending > 0 || line.dropped > 0 || line.short);
      if (goesShort && text(form, "short") !== "yes") {
        throw new StockError(
          "Some of the pieces you are taking out were already sold or taken off. Press Save changes again and say yes to the question: the sold ones then stay as pending allocation.",
        );
      }
      const corrected = `Batch corrected${name ? `: ${name}` : ""}`;
      for (const line of effect) {
        await changeStock(tx, {
          variantId: line.variantId,
          change: -line.quantity,
          reason: "purchase",
          note: corrected,
          userId: user.id,
          short: true,
        });
        await dropWrittenOff(tx, line, `${corrected}: pieces written off from it no longer count`, user.id);
      }
      leftPending = sumOf(effect, (line) => line.pending);
      for (const item of items) {
        const was = before.find((line) => line.variantId === item.id)?.quantity ?? 0;
        const now = lines.find((line) => line.variantId === item.id)?.quantity ?? 0;
        if (now <= was) continue;
        await changeStock(tx, {
          variantId: item.id,
          change: now - was,
          reason: "purchase",
          note: batch ? corrected : name,
          userId: user.id,
        });
      }

      let purchaseId = batch?.id;
      if (purchaseId) {
        await tx
          .update(stockPurchases)
          .set({ units, totalCost, note: name })
          .where(eq(stockPurchases.id, purchaseId));
        await tx.delete(stockPurchaseLines).where(eq(stockPurchaseLines.purchaseId, purchaseId));
      } else {
        const [created] = await tx
          .insert(stockPurchases)
          .values({ productId, units, totalCost, note: name, createdBy: user.id })
          .returning({ id: stockPurchases.id });
        purchaseId = created.id;
      }
      await tx
        .insert(stockPurchaseLines)
        .values(lines.map((line) => ({ ...line, purchaseId: purchaseId! })));

      await recost(tx, productId);
    });
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "stock",
    action: batchId ? "stock.batch_changed" : "stock.batch_added",
    subject: await productSubject(productId),
    summary:
      (batchId ? "Changed a purchase batch" : "Added a purchase batch (stock received)") +
      (note ? `: ${note}` : "") +
      (totalCost !== null ? `, total cost ${totalCost}` : "") +
      (addedNames.length ? `; added ${addedNames.join(", ")}` : "") +
      (leftPending
        ? `; ${leftPending} ${leftPending === 1 ? "piece" : "pieces"} sold on orders ${leftPending === 1 ? "is" : "are"} pending allocation`
        : ""),
    productId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// What the batch form says was added in it: the new sizes and colors, and
// how many pieces arrived of each new size-and-color. Null if it is not that.
type Added = {
  sizes: string[];
  colors: string[];
  quantities: { size: string | null; color: string | null; quantity: number }[];
};
function readAdded(raw: string): Added | null {
  if (raw === "") return { sizes: [], colors: [], quantities: [] };
  let sent: unknown;
  try {
    sent = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof sent !== "object" || sent === null) return null;
  const { sizes, colors, quantities } = sent as Record<string, unknown>;
  const names = (list: unknown) => {
    if (!Array.isArray(list) || list.length > 30) return null;
    const clean: string[] = [];
    for (const one of list) {
      if (typeof one !== "string") return null;
      const name = one.trim().replace(/\s+/g, " ").slice(0, 40);
      if (!name || clean.some((other) => other.toLowerCase() === name.toLowerCase())) return null;
      clean.push(name);
    }
    return clean;
  };
  const [newSizes, newColors] = [names(sizes ?? []), names(colors ?? [])];
  if (!newSizes || !newColors) return null;
  if (!Array.isArray(quantities ?? []) || (quantities as unknown[] | undefined ?? []).length > 2000) return null;
  const counted: Added["quantities"] = [];
  for (const one of (quantities as unknown[] | undefined) ?? []) {
    if (typeof one !== "object" || one === null) return null;
    const { size, color, quantity } = one as Record<string, unknown>;
    if (size !== null && typeof size !== "string") return null;
    if (color !== null && typeof color !== "string") return null;
    if (!Number.isInteger(quantity) || (quantity as number) < 0 || (quantity as number) > 1_000_000) return null;
    counted.push({ size: size as string | null, color: color as string | null, quantity: quantity as number });
  }
  return { sizes: newSizes, colors: newColors, quantities: counted };
}

// Makes the pieces of new sizes and colors of a product: a new size for
// every color there is (and every new color), a new color for every size.
// They start with the prices of the product's first piece and no stock.
async function addOptions(tx: Tx, productId: string, added: Added) {
  const [product] = await tx
    .select({ name: products.name, sku: products.sku })
    .from(products)
    .where(eq(products.id, productId));
  if (!product) throw new StockError("Product not found.");
  const existing = await tx
    .select()
    .from(variants)
    .where(eq(variants.productId, productId))
    .orderBy(variants.createdAt);
  const sizes = [...new Set(existing.map((v) => v.size))];
  const colors = [...new Set(existing.map((v) => v.color))];
  const taken = (list: (string | null)[], name: string) =>
    list.some((other) => (other ?? "").toLowerCase() === name.toLowerCase());
  for (const size of added.sizes) {
    if (taken(sizes, size)) throw new StockError(`This product already has the size "${size}".`);
  }
  for (const color of added.colors) {
    if (taken(colors, color)) throw new StockError(`This product already has the color "${color}".`);
  }
  const combos: { size: string | null; color: string | null }[] = [];
  for (const size of added.sizes) {
    for (const color of [...(colors.length ? colors : [null]), ...added.colors]) combos.push({ size, color });
  }
  for (const color of added.colors) {
    for (const size of sizes.length ? sizes : [null]) combos.push({ size, color });
  }
  const template = existing[0];
  const used = new Set<string>();
  const rows: (typeof variants.$inferInsert)[] = [];
  for (const combo of combos) {
    rows.push({
      ...combo,
      productId,
      sku: await uniqueSku(skuFor(product.sku || productCode(product.name), combo.size, combo.color), used),
      price: template?.price ?? "0",
      cost: template?.cost ?? "0",
      lowStockAt: template?.lowStockAt ?? 5,
    });
  }
  if (rows.length === 0) return [];
  return tx
    .insert(variants)
    .values(rows)
    .returning({ id: variants.id, size: variants.size, color: variants.color, cost: variants.cost });
}

// What deleting a batch does to each size and color it brought in.
//
// Its pieces go out of stock. Pieces of it that were already sold on orders
// can't go: the stock of that size then goes below zero by those, which is
// what "pending allocation" means. The next stock that comes in covers them
// first (10 received on -2 leave 8).
//
// Only orders can leave a size below zero, and only by the pieces that no
// other stock on record covers: 10 sold with another batch of 10 still on
// record leave nothing pending. Pieces that were written off (damaged, or
// corrected by a count) from stock that is no longer on record stop
// counting: `dropped` are those.
async function batchRemoval(
  tx: Tx,
  productId: string,
  lines: { variantId: string; quantity: number }[],
  lock: boolean,
) {
  if (lines.length === 0) return [];
  const ids = lines.map((line) => line.variantId);
  const query = tx
    .select({ id: variants.id, stock: variants.stock })
    .from(variants)
    .where(eq(variants.productId, productId));
  const items = lock ? await query.orderBy(variants.id).for("update") : await query;
  // For each size: the pieces that went out on orders and did not come back,
  // and every piece that was ever brought in (this batch among them).
  const sold = await tx
    .select({
      variantId: stockMovements.variantId,
      pieces: sql<number>`coalesce(-sum(${stockMovements.change}) filter (where ${stockMovements.reason} in ('sale', 'return', 'cancelled')), 0)::int`,
      cameIn: sql<number>`coalesce(sum(${stockMovements.change}) filter (where ${stockMovements.reason} in ('opening', 'purchase')), 0)::int`,
    })
    .from(stockMovements)
    .where(inArray(stockMovements.variantId, ids))
    .groupBy(stockMovements.variantId);
  const held = await shelfHeld({ variantIds: ids });
  const below = (stock: number) => Math.max(0, -stock);
  return lines.flatMap((line) => {
    const item = items.find((one) => one.id === line.variantId);
    if (!item) return [];
    // Pieces that went out on orders and did not come back.
    const moved = sold.find((row) => row.variantId === line.variantId);
    const out = Math.max(0, moved?.pieces ?? 0);
    // What is still on record once this batch is gone.
    const otherIn = Math.max(0, (moved?.cameIn ?? 0) - line.quantity);
    const plain = item.stock - line.quantity;
    const after = Math.max(plain, Math.min(item.stock, -Math.max(0, out - otherIn)));
    const waiting = held.get(line.variantId) ?? 0;
    return [
      {
        variantId: line.variantId,
        quantity: line.quantity,
        // More is taken out than there is.
        short: plain < 0 && plain < item.stock,
        dropped: after - plain,
        // Pieces that came in with other stock and did not go out on orders:
        // as many written-off ones can be of those.
        still: Math.max(0, otherIn - out),
        // Sold pieces this leaves with no stock behind them.
        pending: below(after) - below(item.stock),
        // Of those, the ones on orders that have not been sent out.
        waiting: Math.min(waiting, below(after)) - Math.min(waiting, below(item.stock)),
      },
    ];
  });
}

// The written-off pieces a batch takes with it (`dropped`) are no loss any
// more. The damaged or lost ones are put back as such, but only as far as
// they can't be of the stock that stays on record: a count can have taken
// pieces off too, that never came. The rest is a correction.
async function dropWrittenOff(
  tx: Tx,
  line: { variantId: string; dropped: number; still: number },
  note: string,
  userId: string,
) {
  const back = await putBackDamaged(tx, {
    variantId: line.variantId,
    pieces: line.dropped,
    keep: line.still,
    note,
    userId,
  });
  await changeStock(tx, {
    variantId: line.variantId,
    change: line.dropped - back,
    reason: "adjustment",
    note,
    userId,
  });
}

const sumOf = <T,>(rows: T[], pick: (row: T) => number) =>
  rows.reduce((sum, row) => sum + pick(row), 0);

// What deleting this batch would do, for the question that is asked first.
// Changes nothing.
export async function batchDeleteEffect(
  purchaseId: string,
): Promise<{ units: number; pending: number; waiting: number; dropped: number } | null> {
  const user = await requireUser();
  if (user.role === "staff" || !isUuid(String(purchaseId))) return null;
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select({ productId: stockPurchases.productId, units: stockPurchases.units })
      .from(stockPurchases)
      .where(eq(stockPurchases.id, purchaseId));
    if (!batch) return null;
    const lines = await tx
      .select({
        variantId: stockPurchaseLines.variantId,
        quantity: stockPurchaseLines.quantity,
      })
      .from(stockPurchaseLines)
      .where(eq(stockPurchaseLines.purchaseId, purchaseId));
    const effect = await batchRemoval(tx, batch.productId, lines, false);
    return {
      units: batch.units,
      pending: sumOf(effect, (line) => line.pending),
      waiting: sumOf(effect, (line) => line.waiting),
      dropped: sumOf(effect, (line) => line.dropped),
    };
  });
}

// What saving a batch with these numbers would do to the pieces it has less
// of, for the question that is asked first. Changes nothing. `asks` says
// whether there is anything to ask about.
export async function batchChangeEffect(
  purchaseId: string,
  quantities: Record<string, number>,
): Promise<{ out: number; pending: number; waiting: number; dropped: number; asks: boolean } | null> {
  const user = await requireUser();
  if (user.role === "staff" || !isUuid(String(purchaseId))) return null;
  if (typeof quantities !== "object" || quantities === null) return null;
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select({ productId: stockPurchases.productId })
      .from(stockPurchases)
      .where(eq(stockPurchases.id, purchaseId));
    if (!batch) return null;
    const before = await tx
      .select({ variantId: stockPurchaseLines.variantId, quantity: stockPurchaseLines.quantity })
      .from(stockPurchaseLines)
      .where(eq(stockPurchaseLines.purchaseId, purchaseId));
    const less = before.flatMap((line) => {
      const typed = Number(quantities[line.variantId]);
      // (A size that was not sent keeps what it has.)
      const now = Object.hasOwn(quantities, line.variantId) && Number.isInteger(typed) && typed >= 0 ? typed : line.quantity;
      return now < line.quantity ? [{ variantId: line.variantId, quantity: line.quantity - now }] : [];
    });
    const effect = await batchRemoval(tx, batch.productId, less, false);
    return {
      out: sumOf(effect, (line) => line.quantity),
      pending: sumOf(effect, (line) => line.pending),
      waiting: sumOf(effect, (line) => line.waiting),
      dropped: sumOf(effect, (line) => line.dropped),
      asks: effect.some((line) => line.pending > 0 || line.dropped > 0 || line.short),
    };
  });
}

// Deleting a batch takes its pieces back out of stock. Pieces of it that
// were already sold on orders stay as pending allocation: see batchRemoval.
// (An old money-only record has no pieces to take out.)
export async function deletePurchase(purchaseId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(purchaseId))) return { error: "That record no longer exists." };
  type Removed = { productId: string; note: string | null; units: number; pending: number };
  let removed: Removed | null = null;
  await db.transaction(async (tx) => {
    const [batch] = await tx
      .select({
        id: stockPurchases.id,
        note: stockPurchases.note,
        productId: stockPurchases.productId,
        units: stockPurchases.units,
      })
      .from(stockPurchases)
      .where(eq(stockPurchases.id, purchaseId))
      .for("update");
    if (!batch) return;
    const lines = await tx
      .select({
        variantId: stockPurchaseLines.variantId,
        quantity: stockPurchaseLines.quantity,
      })
      .from(stockPurchaseLines)
      .where(eq(stockPurchaseLines.purchaseId, batch.id));
    const effect = await batchRemoval(tx, batch.productId, lines, true);
    const name = batch.note ? `: ${batch.note}` : "";
    for (const line of effect) {
      await changeStock(tx, {
        variantId: line.variantId,
        change: -line.quantity,
        reason: "purchase",
        note: `Batch deleted${name}`,
        userId: user.id,
        short: true,
      });
      await dropWrittenOff(tx, line, `Batch deleted${name}: pieces written off from it no longer count`, user.id);
    }
    // What a payout paid on it goes with it: the payout can then be put on
    // the batch that is typed in its place.
    await tx
      .delete(transactions)
      .where(and(eq(transactions.stockPurchaseId, batch.id), isNotNull(transactions.payoutId)));
    await tx.delete(stockPurchases).where(eq(stockPurchases.id, batch.id));
    await recost(tx, batch.productId);
    removed = {
      productId: batch.productId,
      note: batch.note,
      units: batch.units,
      pending: sumOf(effect, (line) => line.pending),
    };
  });
  const batchGone = removed as Removed | null;
  const left = batchGone?.pending
    ? `${batchGone.pending} ${batchGone.pending === 1 ? "piece" : "pieces"} sold on orders ${batchGone.pending === 1 ? "is" : "are"} pending allocation`
    : null;
  if (batchGone) {
    await audit(user, {
      area: "stock",
      action: "stock.batch_deleted",
      subject: await productSubject(batchGone.productId),
      summary:
        `Deleted a purchase batch of ${batchGone.units} pieces${batchGone.note ? ` (${batchGone.note})` : ""}` +
        (left ? `; ${left}` : ""),
      productId: batchGone.productId,
    });
  }
  pagesChanged();
  return { ok: left ? `Batch deleted. ${left[0].toUpperCase()}${left.slice(1)}.` : "Batch deleted." };
}

/* ---------- Fresh counts ---------- */

// A fresh count is of the shelf, as it is: whatever the system had, the
// shelf holds what was counted. An Owner's count sets the stock to it at
// once; a count by Staff is kept for an Owner to do that.
//
// The stock number is what is free to sell: the shelf, less the pieces on it
// that belong to orders not sent out yet. So a count is set against "what
// the system had on the shelf" (the stock plus those pieces), and the
// stock moves by the difference. Pieces already packed in parcels are not
// on the shelf and not in the count.

// What a count found, in words: "27 on the shelf (1 more and 2 fewer than
// the system had)".
const tally = (lines: { counted: number; system: number }[]) => {
  const counted = lines.reduce((sum, line) => sum + line.counted, 0);
  const more = lines.reduce((sum, line) => sum + Math.max(0, line.counted - line.system), 0);
  const fewer = lines.reduce((sum, line) => sum + Math.max(0, line.system - line.counted), 0);
  const gap = [more ? `${more} more` : null, fewer ? `${fewer} fewer` : null].filter(Boolean).join(" and ");
  return `${counted} on the shelf (${gap ? `${gap} than the system had` : "the same as the system had"})`;
};

// A count older than this is no longer a fair picture of the shelf.
const COUNT_DAYS = 3;
const tooOld = (createdAt: Date) => Date.now() - createdAt.getTime() > COUNT_DAYS * 24 * 60 * 60 * 1000;

// A count moves the stock by the gap it found against what the system had
// when it was taken. If the stock of one of those sizes and colors was
// corrected since (another count was used, pieces were written off, the
// stock was set by hand), that gap is no longer true: using the count as
// well would take the same pieces off twice. (Sales and deliveries since
// are no corrections; a count that was used and undone leaves nothing.)
async function refuseIfCorrectedSince(
  tx: Tx,
  lines: { variantId: string; counted: number; expected: number }[],
  since: Date,
) {
  const moving = lines.filter((line) => line.counted !== line.expected).map((line) => line.variantId);
  if (moving.length === 0) return;
  const corrected = await tx
    .select({ variantId: stockMovements.variantId })
    .from(stockMovements)
    .where(
      and(
        inArray(stockMovements.variantId, moving),
        sql`${stockMovements.createdAt} > ${since.toISOString()}::timestamptz`,
        or(
          inArray(stockMovements.reason, ["adjustment", "damage"]),
          and(eq(stockMovements.reason, "purchase"), like(stockMovements.note, "Batch corrected from a fresh count%")),
        ),
      ),
    )
    .groupBy(stockMovements.variantId)
    .having(sql`sum(${stockMovements.change}) <> 0`)
    .limit(1);
  if (corrected.length > 0) {
    throw new StockError(
      "The stock of this product was corrected after this count was taken (by another count, or by hand). Count again and use the new count.",
    );
  }
}

// Makes the stock follow a count: each size and color moves by what the
// count found (counted, less what the system had on the shelf then), so
// what was sold or received since the count stays counted. Answers how many
// sizes and colors changed.
async function setStockFrom(
  tx: Tx,
  lines: { variantId: string; counted: number; expected: number; stock: number }[],
  heldNow: Map<string, number>,
  userId: string,
) {
  let changed = 0;
  for (const line of lines) {
    const change = line.counted - line.expected;
    if (change === 0) continue;
    // Stock may be below zero (orders taken for pieces that are not there),
    // so a count that found fewer may take it further below. What it may
    // not do is leave the shelf itself (the stock plus the pieces waiting to
    // be sent out) below zero: then too much was sold and sent out since
    // the count.
    if (change < 0 && line.stock + (heldNow.get(line.variantId) ?? 0) + change < 0) {
      throw new StockError(
        "Too much of this product was sold since the count was taken. Count again and use the new count.",
      );
    }
    await changeStock(tx, {
      variantId: line.variantId,
      change,
      reason: "adjustment",
      note: `Fresh count: ${line.counted} on the shelf`,
      userId,
      short: true,
    });
    changed++;
  }
  return changed;
}

// Saves a fresh count, or the changes to one that is waiting. An Owner's
// count sets the stock in the same step.
//
// The form says which orders not sent out yet are packed in parcels (their
// pieces are not on the shelf, so not in the count); when it does not, the
// "Packed" tick of each order says it.
export async function saveCount(
  productId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const sets = user.role !== "staff";
  const countId = text(form, "countId");
  const note = optional(form, "note")?.slice(0, 500) ?? null;
  if (!isUuid(productId) || (countId && !isUuid(countId))) {
    return { error: "Product not found." };
  }
  // The tick on the count: from this count on, orders are taken only for
  // what is in stock ("1"), or as before ("0"). Only an Owner's count says it.
  const stopSaid = sets ? form.get("stopAtZero") : null;
  const stopAtZero = stopSaid === "1" ? true : stopSaid === "0" ? false : null;
  const parcelsSaid = form.get("parcelsSaid") === "1";
  const parcels = new Set(text(form, "parcels").split(",").filter(isUuid));

  let result: { lines: { counted: number; systemStock: number }[]; changed: number };
  try {
    result = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: variants.id, stock: variants.stock })
        .from(variants)
        .where(eq(variants.productId, productId))
        .orderBy(variants.id)
        .for("update");
      const typed: { variantId: string; counted: number; stock: number }[] = [];
      for (const row of rows) {
        if (text(form, `qty:${row.id}`) === "") continue;
        const counted = wholeNumber(form, `qty:${row.id}`);
        if (!(counted >= 0) || counted > 1_000_000) throw new StockError("Use whole numbers, 0 or more.");
        typed.push({ variantId: row.id, counted, stock: row.stock });
      }
      if (typed.length === 0) throw new StockError("Type what you counted in at least one box.");

      // The pieces of orders not sent out yet: still on the shelf (in the
      // count), or packed in a parcel.
      const onShelf = new Map<string, number>();
      const packed = new Map<string, number>();
      for (const order of await openOrders(productId, tx)) {
        const into = (parcelsSaid ? parcels.has(order.orderId) : order.packed) ? packed : onShelf;
        for (const line of order.lines) into.set(line.variantId, (into.get(line.variantId) ?? 0) + line.quantity);
      }

      // When editing, each item keeps what it was first compared with.
      const before = new Map<string, { systemStock: number; packed: number }>();
      // (A count that waited: when it was taken.)
      let takenAt: Date | null = null;
      let id = countId;
      if (id) {
        const [existing] = await tx
          .select({
            appliedAt: stockCounts.appliedAt,
            createdBy: stockCounts.createdBy,
            createdAt: stockCounts.createdAt,
          })
          .from(stockCounts)
          .where(and(eq(stockCounts.id, id), eq(stockCounts.productId, productId)))
          .for("update");
        if (!existing) throw new StockError("That count no longer exists.");
        // A count keeps the name of who made it: staff can only change their own.
        if (user.role === "staff" && existing.createdBy !== user.id) {
          throw new StockError("This count was saved by someone else. Save a new count of your own instead.");
        }
        if (existing.appliedAt) {
          throw new StockError("The stock was already set from that count, so it can't be changed. Undo it first, or count again.");
        }
        if (sets && tooOld(existing.createdAt)) {
          throw new StockError(`This count is more than ${COUNT_DAYS} days old. Count again instead.`);
        }
        takenAt = existing.createdAt;
        const old = await tx
          .select({
            variantId: stockCountLines.variantId,
            systemStock: stockCountLines.systemStock,
            packed: stockCountLines.packed,
          })
          .from(stockCountLines)
          .where(eq(stockCountLines.countId, id));
        for (const line of old) before.set(line.variantId, line);
        await tx.update(stockCounts).set({ note }).where(eq(stockCounts.id, id));
        await tx.delete(stockCountLines).where(eq(stockCountLines.countId, id));
      } else {
        const [created] = await tx
          .insert(stockCounts)
          .values({ productId, note, createdBy: user.id })
          .returning({ id: stockCounts.id });
        id = created.id;
      }
      const lines = typed.map((entry) => ({
        countId: id,
        variantId: entry.variantId,
        counted: entry.counted,
        systemStock: before.get(entry.variantId)?.systemStock ?? entry.stock + (onShelf.get(entry.variantId) ?? 0),
        packed: before.get(entry.variantId)?.packed ?? packed.get(entry.variantId) ?? 0,
      }));
      await tx.insert(stockCountLines).values(lines);

      let changed = 0;
      if (sets) {
        const heldNow = new Map(
          typed.map((entry) => [
            entry.variantId,
            (onShelf.get(entry.variantId) ?? 0) + (packed.get(entry.variantId) ?? 0),
          ]),
        );
        if (takenAt) {
          await refuseIfCorrectedSince(
            tx,
            lines.map((line) => ({ variantId: line.variantId, counted: line.counted, expected: line.systemStock })),
            takenAt,
          );
        }
        changed = await setStockFrom(
          tx,
          lines.map((line, index) => ({
            variantId: line.variantId,
            counted: line.counted,
            expected: line.systemStock,
            stock: typed[index].stock,
          })),
          heldNow,
          user.id,
        );
        await tx.update(stockCounts).set({ appliedAt: new Date() }).where(eq(stockCounts.id, id));
        if (stopAtZero !== null) {
          await tx.update(products).set({ stopAtZero }).where(eq(products.id, productId));
        }
      }
      return { lines, changed };
    });
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }

  const summary = tally(result.lines.map((line) => ({ counted: line.counted, system: line.systemStock })));
  await audit(user, {
    area: "stock",
    action: sets ? "stock.count_applied" : countId ? "stock.count_changed" : "stock.count_saved",
    subject: await productSubject(productId),
    summary:
      (sets ? "Counted the shelf and set the stock to the count" : countId ? "Changed a stock count" : "Saved a stock count") +
      `: ${summary}` +
      (sets ? `; ${result.changed} sizes and colors changed` : "") +
      (note ? ` (${note})` : ""),
    productId,
  });
  pagesChanged();
  const stopNote =
    stopAtZero === true ? " Orders for this product now stop when a size is out of stock." : "";
  return {
    ok: !sets
      ? `Count saved: ${summary}. The stock changes when an Owner sets it from this count.`
      : (result.changed === 0
          ? `Your count is what the system had: ${summary}. Nothing needed changing.`
          : `Stock set to your count: ${summary}.`) + stopNote,
  };
}

export async function deleteCount(countId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(countId))) return { error: "That count no longer exists." };
  const [gone] = await db
    .delete(stockCounts)
    .where(eq(stockCounts.id, countId))
    .returning({ productId: stockCounts.productId });
  if (gone) {
    await audit(user, {
      area: "stock",
      action: "stock.count_deleted",
      subject: await productSubject(gone.productId),
      summary: "Deleted a stock count",
      productId: gone.productId,
    });
  }
  pagesChanged();
  return { ok: "Count deleted. Stock was not changed." };
}

// The lines of a count with each piece's stock, the pieces held still.
async function countLines(tx: Tx, countId: string) {
  return tx
    .select({
      variantId: stockCountLines.variantId,
      counted: stockCountLines.counted,
      expected: stockCountLines.systemStock,
      stock: variants.stock,
    })
    .from(stockCountLines)
    .innerJoin(variants, eq(variants.id, stockCountLines.variantId))
    .where(eq(stockCountLines.countId, countId))
    .orderBy(variants.id)
    .for("update", { of: variants });
}

// A count saved by Staff: an Owner makes the stock follow it.
export async function applyCount(countId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(countId))) return { error: "That count no longer exists." };

  try {
    const done = await db.transaction(async (tx) => {
      const [count] = await tx
        .select({
          appliedAt: stockCounts.appliedAt,
          createdAt: stockCounts.createdAt,
          productId: stockCounts.productId,
        })
        .from(stockCounts)
        .where(eq(stockCounts.id, countId))
        .for("update");
      if (!count) throw new StockError("That count no longer exists.");
      if (count.appliedAt) throw new StockError("The stock was already set from that count.");
      if (tooOld(count.createdAt)) {
        throw new StockError(`This count is more than ${COUNT_DAYS} days old. Count again and use the new count.`);
      }
      const lines = await countLines(tx, countId);
      await refuseIfCorrectedSince(tx, lines, count.createdAt);
      const heldNow = await shelfHeld({ variantIds: lines.map((line) => line.variantId) });
      const changed = await setStockFrom(tx, lines, heldNow, user.id);
      await tx.update(stockCounts).set({ appliedAt: new Date() }).where(eq(stockCounts.id, countId));
      return { changed, productId: count.productId };
    });
    await audit(user, {
      area: "stock",
      action: "stock.count_applied",
      subject: await productSubject(done.productId),
      summary: `Set the stock from a count (${done.changed} sizes and colors changed)`,
      productId: done.productId,
    });
    pagesChanged();
    return {
      ok:
        done.changed === 0
          ? "The stock already matched this count, so nothing changed."
          : "Stock set from this count.",
    };
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
}

// "Undo" on the last count the stock was set from (a number was typed
// wrong, say): the stock moves back by what the count changed, and the
// count waits again, to be put right or deleted.
export async function undoCount(countId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(countId))) return { error: "That count no longer exists." };
  try {
    const productId = await db.transaction(async (tx) => {
      const [count] = await tx
        .select({
          appliedAt: stockCounts.appliedAt,
          appliedBatch: stockCounts.appliedBatch,
          productId: stockCounts.productId,
        })
        .from(stockCounts)
        .where(eq(stockCounts.id, countId))
        .for("update");
      if (!count) throw new StockError("That count no longer exists.");
      if (!count.appliedAt) throw new StockError("The stock was not set from that count.");
      if (count.appliedBatch) {
        throw new StockError("That count was put into a purchase batch. Change the batch itself instead.");
      }
      const [later] = await tx
        .select({ id: stockCounts.id })
        .from(stockCounts)
        .where(
          and(
            eq(stockCounts.productId, count.productId),
            sql`${stockCounts.id} <> ${countId}`,
            sql`${stockCounts.appliedAt} > ${count.appliedAt.toISOString()}::timestamptz`,
          ),
        )
        .limit(1);
      if (later) {
        throw new StockError("The stock was set from a later count since. Only the last count can be undone: count again instead.");
      }
      for (const line of await countLines(tx, countId)) {
        const change = line.counted - line.expected;
        if (change === 0) continue;
        await changeStock(tx, {
          variantId: line.variantId,
          change: -change,
          reason: "adjustment",
          note: "Fresh count undone",
          userId: user.id,
          short: true,
        });
      }
      await tx.update(stockCounts).set({ appliedAt: null }).where(eq(stockCounts.id, countId));
      return count.productId;
    });
    await audit(user, {
      area: "stock",
      action: "stock.count_undone",
      subject: await productSubject(productId),
      summary: "Undid a count: the stock is back to what it was before it",
      productId,
    });
    pagesChanged();
    return { ok: "Count undone: the stock is back to what it was before it. Edit the count, or delete it." };
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
}

// A count set against one purchase batch, for when that batch was counted
// wrong on the day it came in: the batch's numbers move by what the count
// found, as a correction of what was bought, not as pieces lost or found.
// What one piece cost stays as it was, so the batch's total follows its
// pieces.
//
// Where the stock was already set from the count, the stock stays as it
// is: what the count changed is no longer a correction, but part of the
// batch. Where it was not (a count by Staff), the stock moves with the
// batch.
//
// `shown` is the difference the pop-up showed for each size and color. If
// they no longer agree, nothing is changed: what was confirmed is what is
// done.
export async function fixBatchFromCount(
  productId: string,
  batchId: string,
  input: { countId: string; shown: Record<string, number> },
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  const countId = input?.countId;
  if (!isUuid(String(productId)) || !isUuid(String(batchId)) || !isUuid(String(countId))) {
    return { error: "That record no longer exists." };
  }
  const shown = input?.shown && typeof input.shown === "object" ? input.shown : {};

  let done: { name: string; from: number; to: number; stockWasSet: boolean };
  try {
    done = await db.transaction(async (tx) => {
      const items = await tx
        .select({ id: variants.id, stock: variants.stock, size: variants.size, color: variants.color })
        .from(variants)
        .where(eq(variants.productId, productId))
        .orderBy(variants.id)
        .for("update");
      const [batch] = await tx
        .select({
          id: stockPurchases.id,
          note: stockPurchases.note,
          units: stockPurchases.units,
          totalCost: stockPurchases.totalCost,
        })
        .from(stockPurchases)
        .where(and(eq(stockPurchases.id, batchId), eq(stockPurchases.productId, productId)))
        .for("update");
      if (!batch) throw new StockError("That batch no longer exists.");
      const inBatch = new Map(
        (
          await tx
            .select({ variantId: stockPurchaseLines.variantId, quantity: stockPurchaseLines.quantity })
            .from(stockPurchaseLines)
            .where(eq(stockPurchaseLines.purchaseId, batch.id))
        ).map((line) => [line.variantId, line.quantity]),
      );
      if (inBatch.size === 0) {
        throw new StockError("This batch has no sizes and colors recorded, so a count can't be set against it.");
      }

      const [count] = await tx
        .select({
          appliedAt: stockCounts.appliedAt,
          appliedBatch: stockCounts.appliedBatch,
          createdAt: stockCounts.createdAt,
        })
        .from(stockCounts)
        .where(and(eq(stockCounts.id, countId), eq(stockCounts.productId, productId)))
        .for("update");
      if (!count) throw new StockError("That count no longer exists.");
      if (count.appliedBatch) throw new StockError("That count was already put into a batch.");
      const stockWasSet = count.appliedAt !== null;
      if (!stockWasSet && tooOld(count.createdAt)) {
        throw new StockError(`This count is more than ${COUNT_DAYS} days old. Count again and use the new count.`);
      }
      const lines = await tx
        .select({
          variantId: stockCountLines.variantId,
          counted: stockCountLines.counted,
          expected: stockCountLines.systemStock,
        })
        .from(stockCountLines)
        .where(eq(stockCountLines.countId, countId));
      if (!stockWasSet) await refuseIfCorrectedSince(tx, lines, count.createdAt);
      const held = await shelfHeld({ variantIds: items.map((item) => item.id) });
      const name = batch.note ?? "Stock received";

      let moved = 0;
      for (const line of lines) {
        const item = items.find((one) => one.id === line.variantId);
        if (!item) throw new StockError("One of the sizes or colors no longer exists. Count again.");
        const change = line.counted - line.expected;
        if (Number(shown[line.variantId] ?? 0) !== change) {
          throw new StockError(
            "This count changed while the pop-up was open. Nothing was changed: look at the numbers again.",
          );
        }
        if (change === 0) continue;
        const had = inBatch.get(line.variantId) ?? 0;
        if (had + change < 0) {
          throw new StockError(
            `This batch only had ${had} of ${variantLabel(item)}, and the count found ${-change} fewer. Pick another batch.`,
          );
        }
        if (stockWasSet) {
          // What the count changed leaves the corrections, and comes back
          // as part of the batch: the stock itself stays.
          await changeStock(tx, {
            variantId: line.variantId,
            change: -change,
            reason: "adjustment",
            note: `Fresh count put into the batch: ${name}`,
            userId: user.id,
            short: true,
          });
        } else if (change < 0 && item.stock + (held.get(item.id) ?? 0) + change < 0) {
          // As with a count the stock is set from: the shelf itself (the
          // stock plus the pieces waiting to be sent out) can't be left
          // below zero.
          throw new StockError(
            "Too much of this product was sold since the count was taken. Count again and use the new count.",
          );
        }
        await changeStock(tx, {
          variantId: line.variantId,
          change,
          reason: "purchase",
          note: `Batch corrected from a fresh count${batch.note ? `: ${batch.note}` : ""}`,
          userId: user.id,
          short: true,
        });
        inBatch.set(line.variantId, had + change);
        moved++;
      }
      if (moved === 0) {
        throw new StockError("This count found what the system had, so there is nothing to correct in a batch.");
      }
      const kept = [...inBatch].filter(([, quantity]) => quantity > 0);
      const units = kept.reduce((sum, [, quantity]) => sum + quantity, 0);
      if (units === 0) {
        throw new StockError("That would leave the batch with no pieces at all. Delete the batch instead.");
      }
      // What one piece cost stays; the total follows the pieces.
      const totalCost =
        batch.totalCost === null || batch.units <= 0
          ? batch.totalCost
          : ((Number(batch.totalCost) / batch.units) * units).toFixed(2);
      await tx.update(stockPurchases).set({ units, totalCost }).where(eq(stockPurchases.id, batch.id));
      await tx.delete(stockPurchaseLines).where(eq(stockPurchaseLines.purchaseId, batch.id));
      await tx
        .insert(stockPurchaseLines)
        .values(kept.map(([variantId, quantity]) => ({ purchaseId: batch.id, variantId, quantity })));
      await recost(tx, productId);

      // The count is kept, marked with the batch it put right.
      await tx
        .update(stockCounts)
        .set({ appliedAt: count.appliedAt ?? new Date(), appliedBatch: name })
        .where(eq(stockCounts.id, countId));
      return { name, from: batch.units, to: units, stockWasSet };
    });
  } catch (err) {
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "stock",
    action: "stock.count_into_batch",
    subject: await productSubject(productId),
    summary: `Corrected the purchase batch "${done.name}" from a fresh count: ${done.from} → ${done.to} pieces`,
    productId,
  });
  pagesChanged();
  return {
    ok:
      `Batch "${done.name}" corrected by what the count found: ${done.from} → ${done.to} pieces. ` +
      (done.stockWasSet ? "The stock stays as it was counted." : "The stock was corrected with it."),
  };
}

/* ---------- Photos and videos ---------- */

// Called by the browser after a file has finished uploading.
export async function addMedia(input: {
  productId: string;
  url: string;
  thumbUrl: string | null;
  kind: "image" | "video";
  tag: string;
  fileName: string | null;
}): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  const tag = cleanTag(String(input.tag ?? ""));
  if (!isUuid(String(input.productId))) return { error: "Product not found." };
  if (input.kind !== "image" && input.kind !== "video") return { error: "Unknown file type." };
  if (!tag) return { error: "Choose a tag." };
  if (typeof input.url !== "string" || !isOurUrl(input.url) || !validThumb(input.thumbUrl)) {
    return { error: "That file did not come from our storage." };
  }
  if (!sameStore(addresses([input]), await knownFile())) {
    return { error: "That file did not come from our storage." };
  }

  const [product] = await db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.id, input.productId));
  if (!product) return { error: "Product not found." };

  await db.insert(productMedia).values({
    productId: product.id,
    kind: input.kind,
    url: input.url,
    thumbUrl: input.thumbUrl ?? null,
    tag,
    fileName: String(input.fileName ?? "").slice(0, 200) || null,
  });
  await audit(user, {
    area: "products",
    action: "product.media_added",
    subject: await productSubject(product.id),
    summary: `Added a ${input.kind === "video" ? "video" : "photo"} (${tag})`,
    productId: product.id,
  });
  pagesChanged();
  return { ok: "Added." };
}

export async function setMediaTag(mediaId: string, value: string): Promise<ActionState> {
  if ((await requireUser()).role === "staff") return NOT_FOR_STAFF;
  const tag = cleanTag(String(value ?? ""));
  if (!isUuid(String(mediaId)) || !tag) return { error: "Choose a tag." };
  await db.update(productMedia).set({ tag }).where(eq(productMedia.id, mediaId));
  pagesChanged();
  return { ok: "Saved." };
}

// Which of the product's colors a photo shows (or none in particular).
export async function setMediaColor(mediaId: string, value: string | null): Promise<ActionState> {
  if ((await requireUser()).role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(mediaId))) return { error: "Not found." };
  const wanted = typeof value === "string" ? value.trim() : "";
  const [photo] = await db
    .select({ productId: productMedia.productId })
    .from(productMedia)
    .where(eq(productMedia.id, mediaId));
  if (!photo) return { error: "Not found." };
  let color: string | null = null;
  if (wanted) {
    const [known] = await db
      .select({ color: variants.color })
      .from(variants)
      .where(and(eq(variants.productId, photo.productId), sql`lower(trim(${variants.color})) = lower(${wanted})`))
      .limit(1);
    if (!known) return { error: "This product has no such color." };
    color = known.color;
  }
  await db.update(productMedia).set({ color }).where(eq(productMedia.id, mediaId));
  pagesChanged();
  return { ok: "Saved." };
}

export async function deleteMedia(mediaId: string): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return NOT_FOR_STAFF;
  if (!isUuid(String(mediaId))) return { error: "Not found." };
  const [removed] = await db
    .delete(productMedia)
    .where(eq(productMedia.id, mediaId))
    .returning({
      url: productMedia.url,
      thumbUrl: productMedia.thumbUrl,
      productId: productMedia.productId,
      kind: productMedia.kind,
    });
  if (removed) {
    await removeFile(removed.url);
    if (removed.thumbUrl) await removeFile(removed.thumbUrl);
    await audit(user, {
      area: "products",
      action: "product.media_deleted",
      subject: await productSubject(removed.productId),
      summary: `Deleted a ${removed.kind === "video" ? "video" : "photo"}`,
      productId: removed.productId,
    });
  }
  pagesChanged();
  return { ok: "Deleted." };
}
