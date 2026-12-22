import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, prints, productMedia, products, settings, shopifyState, shopifyVariantLinks, variants } from "@/db/schema";
import { formatMoney, sortSizes } from "@/lib/format";
import { getPrefs } from "@/lib/settings";
import { shopifyConfig } from "./config";
import { ShopifyError, shopifyGraphql } from "./client";
import { inTheStore } from "./mapping";

// ERP → Shopify, a new product: one product with all of its sizes and
// colors, their SKUs and prices as they are in the ERP, a photo for each
// color, and the pieces on the shelf.
//
// Safe by construction:
// - Only an Owner presses the button, after seeing exactly what is made. If
//   the product was changed since it was shown, nothing is sent.
// - It is made as a draft: no customer sees it before the Owner puts it on
//   sale in Shopify.
// - Never twice: one press at a time, and before anything is made the store
//   is searched for these SKUs and for the ERP's own mark. A product that is
//   there with the mark on it (the answer to an earlier try was lost) is
//   linked, not made again; one without that mark is left alone and named.
// - Its sizes and colors are linked at once to the ones they were made from,
//   so nothing is matched by guessing. The links of other products, and what
//   an Owner approved about them, are not touched.

// Shopify takes these picture types (AVIF is not one of them).
const PICTURE = /\.(jpe?g|png|webp|gif)(\?|$)/i;
const MOST_PHOTOS = 50;
// (Sizes and colors are read back 250 at a time: enough for any product here.)
const MOST_VARIANTS = 250;

const markOf = (productId: string) => `erp-product-${productId}`;
const skuKey = (sku: string | null | undefined) => (sku ?? "").trim().toLowerCase();
const same = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

// "Line one\nLine two" as the simple HTML Shopify wants.
const asHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${part.replace(/\n/g, "<br>")}</p>`)
    .join("");

export type ProductPlan = {
  name: string;
  // What customers will read there, and how it is filed.
  description: string;
  category: string;
  brand: string;
  colors: { name: string; photo: string | null; pieces: number }[];
  sizes: string[];
  variants: { id: string; sku: string; title: string; price: string; pieces: number }[];
  price: string;
  pieces: number;
  photos: number;
  // Why it can't be made (nothing is sent then), and what to know first.
  blocks: string[];
  notes: string[];
  // Stands for all of the above but the pieces: sent back with the press, so
  // nothing is made that was not shown.
  shown: string;
};
type Full = ProductPlan & {
  input: Record<string, unknown>;
  // The photo of each color: the words it is found by afterwards.
  photoOf: Record<string, string>;
};

// May products be made in the store now? (Otherwise: why not.)
export async function mayCreateProducts(): Promise<string | null> {
  const config = shopifyConfig();
  if (!config.ready) return "The Shopify connection is not set up yet (Settings, Shopify).";
  if (!config.writesOn) return "Changing the store is switched off on the server (SHOPIFY_STORE_WRITES).";
  const [row] = await db.select({ check: shopifyState.check }).from(shopifyState).where(eq(shopifyState.id, 1));
  const check = row?.check as { ok?: boolean; granted?: string[] } | null;
  if (!check?.ok) return "Test the connection first (Settings, Shopify): it has to pass.";
  const missing = ["write_products", "write_files"].filter((scope) => !check.granted?.includes(scope));
  if (missing.length) {
    return `The app may not create products yet. Give it the permission ${missing.join(" and ")} in Shopify, then press "Test the connection" on Settings, Shopify.`;
  }
  return null;
}

// What would be made. Reads only: nothing is saved or sent.
export async function planProduct(productId: string): Promise<Full | null> {
  const [[product], rows, media, [state], { currency }, [business]] = await Promise.all([
    db.select().from(products).where(eq(products.id, productId)),
    db.select().from(variants).where(eq(variants.productId, productId)).orderBy(asc(variants.createdAt), asc(variants.sku)),
    db.select().from(productMedia).where(eq(productMedia.productId, productId)).orderBy(asc(productMedia.createdAt)),
    db.select().from(shopifyState).where(eq(shopifyState.id, 1)),
    getPrefs(),
    db.select({ name: settings.businessName }).from(settings).limit(1),
  ]);
  if (!product) return null;
  const links = rows.length
    ? await db
        .select({ title: shopifyVariantLinks.title })
        .from(shopifyVariantLinks)
        .where(and(eq(shopifyVariantLinks.state, "approved"), inArray(shopifyVariantLinks.variantId, rows.map((row) => row.id))))
    : [];

  const blocks: string[] = [];
  const notes: string[] = [];
  if (product.archived) blocks.push("It is archived. Restore it first.");
  if (links.length) {
    blocks.push(
      `It is linked to Shopify already (${links[0].title}). If it was deleted there, press "Load from Shopify" on Settings, Shopify first.`,
    );
  }
  if (rows.length === 0) blocks.push("It has no sizes or colors.");
  if (rows.length > MOST_VARIANTS) blocks.push(`It has more than ${MOST_VARIANTS} sizes and colors: make it in Shopify by hand.`);
  if (rows.some((row) => Number(row.price) <= 0)) blocks.push("Type its selling price first, and save.");
  if (rows.some((row) => !row.sku.trim())) blocks.push("One of its sizes and colors has no SKU.");
  const shop = (state?.check as { shop?: { currency?: string } } | null)?.shop;
  if (shop?.currency && shop.currency !== currency) blocks.push(`The store's prices are in ${shop.currency}, the ERP's in ${currency}.`);
  if (!state?.locationId) blocks.push("Choose the Shopify location that is your stock first (Settings, Shopify).");

  // Its colors in the order they were added, its sizes S to XXL. A product
  // where only some pieces have a size (or a color) gives the others a name
  // too: in the store every piece needs both.
  const named = (list: (string | null)[]) => list.some((one) => (one ?? "").trim() !== "");
  const hasColor = named(rows.map((row) => row.color));
  const hasSize = named(rows.map((row) => row.size));
  const colorOf = (row: { color: string | null }) => (row.color ?? "").trim() || "Standard";
  const sizeOf = (row: { size: string | null }) => (row.size ?? "").trim() || "One size";
  const unique = (list: string[]) => list.filter((one, at) => list.findIndex((other) => same(one, other)) === at);
  const colors = hasColor ? unique(rows.map(colorOf)) : [];
  const sizes = hasSize ? (sortSizes(unique(rows.map(sizeOf))) as string[]) : [];
  // (Two that differ in capitals only are one color to the store.)
  const spelled = (list: string[], value: string) => list.find((one) => same(one, value)) ?? value;
  const pairs = rows.map((row) => `${hasColor ? spelled(colors, colorOf(row)) : ""}|${hasSize ? spelled(sizes, sizeOf(row)) : ""}`);
  if (new Set(pairs).size !== pairs.length) blocks.push("Two of its rows have the same size and color. Give each its own first.");

  // A product of the store with this name (as last loaded) may be this one,
  // only under other SKUs or none.
  const [namesake] = await db
    .select({ title: shopifyVariantLinks.title })
    .from(shopifyVariantLinks)
    .where(
      and(
        sql`(lower(${shopifyVariantLinks.title}) = lower(${product.name.trim()}) or starts_with(lower(${shopifyVariantLinks.title}), lower(${product.name.trim()}) || ' - '))`,
        inTheStore,
      ),
    )
    .limit(1);
  if (namesake && !links.length) {
    notes.push(
      `The store already has a product called "${product.name.trim()}". If it is this one, do not create it again: link its sizes and colors on Settings, Shopify.`,
    );
  }

  /* Photos: the main one first, then one of each color, then the rest. (A
     color the product no longer has is no color of a photo.) */
  const pictures = media
    .filter((one) => one.kind === "image" && /^https:\/\//.test(one.url))
    .map((one) => ({ ...one, color: colors.find((color) => same(color, one.color)) ?? null }));
  const usable = pictures.filter((one) => PICTURE.test(one.url));
  const main = usable.filter((one) => one.tag === "Main photo");
  const firstOf = (color: string) =>
    main.find((one) => same(one.color, color)) ?? usable.find((one) => same(one.color, color)) ?? null;
  const perColor = colors.map((color) => firstOf(color));
  const inOrder = [...new Set([...main, ...perColor.flatMap((one) => (one ? [one] : [])), ...usable])].slice(0, MOST_PHOTOS);
  const count = new Map<string, number>();
  const files = inOrder.map((one) => {
    const about = one.color ? `${product.name}, ${one.color}` : product.name;
    const nth = (count.get(about) ?? 0) + 1;
    count.set(about, nth);
    return {
      id: one.id,
      input: { originalSource: one.url, alt: (nth === 1 ? about : `${about} (${nth})`).slice(0, 500), contentType: "IMAGE" },
    };
  });
  const fileOf = (color: string) => files.find((file) => file.id === firstOf(color)?.id)?.input ?? null;
  // (No photo can be marked with the name given to pieces without a color.)
  const noPhoto = colors.filter((color) => rows.some((row) => same(row.color, color)) && !pictures.some((one) => one.color === color));
  if (pictures.length === 0) notes.push("It has no photos in the ERP: add them first, or put them on in Shopify afterwards.");
  else if (noPhoto.length) {
    notes.push(
      `No photo is marked as ${noPhoto.join(", ")}: choose the color on its photo here first, or that color shows the main photo in the store.`,
    );
  }
  if (hasColor && rows.some((row) => !(row.color ?? "").trim())) {
    notes.push(
      'Some of its pieces have no color: the store calls them "Standard" and shows the main photo. To change that, type their color under "Prices, SKUs and low-stock alerts" on this page first.',
    );
  }
  if (media.some((one) => one.kind === "video")) notes.push("Videos are not sent: put them on in Shopify.");
  const leftOut = pictures.filter((one) => !PICTURE.test(one.url));
  if (leftOut.length) {
    const theirs = colors.filter((color) => !fileOf(color) && leftOut.some((one) => one.color === color));
    const which = leftOut.slice(0, 5).map((one) => one.fileName ?? one.url.split("/").pop());
    notes.push(
      `${leftOut.length === 1 ? "One photo is" : `${leftOut.length} photos are`} not sent, because Shopify takes JPG, PNG, WebP and GIF files only: ${which.join(", ")}${leftOut.length > 5 ? "…" : ""}. Save ${leftOut.length === 1 ? "it" : "them"} as JPG and add ${leftOut.length === 1 ? "it" : "them"} again.` +
        (theirs.length ? ` Until then ${theirs.join(", ")} ${theirs.length === 1 ? "has" : "have"} no photo there.` : ""),
    );
  }
  if (usable.length > MOST_PHOTOS) notes.push(`Only the first ${MOST_PHOTOS} photos are sent.`);
  if (product.price2 !== null || product.price3 !== null || product.price4 !== null) {
    notes.push("The prices for 2, 3 or 4 pieces are not sent: the store gets the price of one piece.");
  }
  if (product.printed) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(prints).where(eq(prints.active, true));
    notes.push(
      n > 0
        ? `Customers choose one of ${n} ${n === 1 ? "print" : "prints"}: the prints are sent too, and the product uses the store's page called "print".`
        : "Customers should choose a print, but none is offered: add one under Prints on this page.",
    );
  }
  if (state?.locationId && state.inventoryMode !== "live") {
    notes.push("Sending stock to Shopify is not switched on: the pieces are right when it is made, and do not follow the ERP after that.");
  }

  const plan = rows.map((row) => {
    const color = hasColor ? spelled(colors, colorOf(row)) : null;
    const size = hasSize ? spelled(sizes, sizeOf(row)) : null;
    return {
      id: row.id,
      sku: row.sku,
      title: [color, size].filter(Boolean).join(" / ") || product.name,
      price: Number(row.price).toFixed(2),
      pieces: Math.max(0, row.stock),
      color,
      size,
    };
  });
  const low = Math.min(...plan.map((one) => Number(one.price)));
  const high = Math.max(...plan.map((one) => Number(one.price)));
  const options = [
    ...(hasColor ? [{ name: "Color", position: 1, values: colors.map((name) => ({ name })) }] : []),
    ...(hasSize ? [{ name: "Size", position: hasColor ? 2 : 1, values: sizes.map((name) => ({ name })) }] : []),
  ];
  // (A product with no sizes and no colors has the one plain option every
  // such product has in Shopify.)
  const plain = options.length === 0;
  const description = (product.description ?? "").trim();
  const category = product.category?.trim() ?? "";
  const brand = business?.name?.trim() ?? "";
  const input = {
    title: product.name,
    descriptionHtml: asHtml(description),
    vendor: brand || undefined,
    productType: category || undefined,
    status: "DRAFT",
    tags: [markOf(product.id)],
    productOptions: plain ? [{ name: "Title", position: 1, values: [{ name: "Default Title" }] }] : options,
    files: files.map((file) => file.input),
    variants: plan.map((one) => ({
      optionValues: plain
        ? [{ optionName: "Title", name: "Default Title" }]
        : [
            ...(one.color ? [{ optionName: "Color", name: one.color }] : []),
            ...(one.size ? [{ optionName: "Size", name: one.size }] : []),
          ],
      sku: one.sku,
      price: one.price,
      // Nothing is sold in the store that is not on the shelf.
      inventoryPolicy: "DENY",
      inventoryItem: { tracked: true },
      inventoryQuantities: [{ locationId: state?.locationId, name: "available", quantity: one.pieces }],
      ...(one.color && fileOf(one.color) ? { file: fileOf(one.color) } : {}),
    })),
  };
  const thumb = (color: string) => {
    const photo = firstOf(color);
    return photo ? (photo.thumbUrl ?? photo.url) : null;
  };
  const photoOf = Object.fromEntries(colors.flatMap((color) => (fileOf(color) ? [[color, fileOf(color)!.alt]] : [])));
  const shown = createHash("sha256")
    .update(
      JSON.stringify([
        product.name,
        description,
        category,
        brand,
        options,
        plan.map((one) => [one.id, one.sku, one.title, one.price]),
        files.map((file) => file.input),
        photoOf,
      ]),
    )
    .digest("hex");
  return {
    name: product.name,
    description,
    category,
    brand,
    colors: colors.map((name) => ({
      name,
      photo: thumb(name),
      pieces: plan.filter((one) => one.color === name).reduce((sum, one) => sum + one.pieces, 0),
    })),
    sizes,
    variants: plan.map(({ id, sku, title, price, pieces }) => ({ id, sku, title, price, pieces })),
    price: rows.length === 0 ? "" : low === high ? formatMoney(low, currency) : `${formatMoney(low, currency)} to ${formatMoney(high, currency)}`,
    pieces: plan.reduce((sum, one) => sum + one.pieces, 0),
    photos: files.length,
    blocks,
    notes,
    shown,
    input,
    photoOf,
  };
}

/* ---------- Making it ---------- */

type StoreProduct = {
  id: string;
  title: string;
  status: string;
  tags: string[];
  variants: { nodes: { id: string; sku: string | null; displayName: string; inventoryItem: { id: string } }[] };
};
const FIELDS = `id title status tags variants(first: ${MOST_VARIANTS}) { nodes { id sku displayName inventoryItem { id } } }`;

const STATUS: Record<string, string> = {
  DRAFT: "as a draft: no customer sees it yet",
  ACTIVE: "and Active there, so customers may see it",
  ARCHIVED: "but archived there",
  UNLISTED: "but unlisted there",
};

// The product of the store that has the ERP's mark for this one, or one of
// its SKUs, if any (the one with the mark first: its SKUs may have been
// changed in the ERP since; `known` is how many of them it has). The whole
// list is read: a search in Shopify can be some seconds behind. Without one,
// `newcomer` is a product of the same name the ERP has not heard of yet.
async function alreadyThere(
  name: string,
  skus: string[],
  mark: string,
): Promise<{ there: { product: StoreProduct; ours: boolean } | null; newcomer: string | null }> {
  const wanted = new Set(skus.map(skuKey));
  const found = new Set<string>();
  const namesakes = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < 100; page++) {
    const { data }: { data: { productVariants: { nodes: { sku: string | null; product: { id: string; title: string; tags: string[] } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } } =
      await shopifyGraphql(
        `query ErpSkus($after: String) {
          productVariants(first: 200, after: $after) {
            nodes { sku product { id title tags } }
            pageInfo { hasNextPage endCursor }
          }
        }`,
        { after },
      );
    for (const one of data.productVariants.nodes) {
      if (one.product.tags.includes(mark) || (one.sku && wanted.has(skuKey(one.sku)))) found.add(one.product.id);
      else if (same(one.product.title, name)) namesakes.add(one.product.id);
    }
    if (!data.productVariants.pageInfo.hasNextPage) break;
    after = data.productVariants.pageInfo.endCursor;
  }
  let best: { product: StoreProduct; ours: boolean; known: number } | null = null;
  for (const id of found) {
    const { data } = await shopifyGraphql<{ product: StoreProduct | null }>(
      `query ErpProduct($id: ID!) { product(id: $id) { ${FIELDS} } }`,
      { id },
    );
    if (!data.product) continue;
    const one = {
      product: data.product,
      ours: data.product.tags.includes(mark),
      known: data.product.variants.nodes.filter((piece) => wanted.has(skuKey(piece.sku))).length,
    };
    if (!best || (one.ours && !best.ours) || (one.ours === best.ours && one.known > best.known)) best = one;
  }
  if (best) return { there: best, newcomer: null };
  if (namesakes.size === 0) return { there: null, newcomer: null };
  const known = await db
    .select({ id: shopifyVariantLinks.shopifyProductId })
    .from(shopifyVariantLinks)
    .where(inArray(shopifyVariantLinks.shopifyProductId, [...namesakes]));
  return { there: null, newcomer: [...namesakes].some((id) => !known.some((one) => one.id === id)) ? name : null };
}

type Made = {
  productSet: { product: StoreProduct | null; userErrors: { code: string | null; field: string[] | null; message: string }[] };
};
const make = (input: Record<string, unknown>) =>
  shopifyGraphql<Made>(
    `mutation ErpCreateProduct($input: ProductSetInput!) {
      productSet(input: $input, synchronous: true) {
        product { ${FIELDS} }
        userErrors { code field message }
      }
    }`,
    { input },
    // Not repeated by itself: a lost answer is looked for in the store.
    { write: "products", seconds: 60 },
  );

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export type CreateResult = { error: string } | { ok: string; productGid: string; photoOf: Record<string, string>; photos: number };

// Makes the ERP product in the store (or takes the one an earlier try left
// there) and links every size and color to it.
export async function createInStore(productId: string, shown: string, user: { id: string; name: string }): Promise<CreateResult> {
  const why = await mayCreateProducts();
  if (why) return { error: why };
  const plan = await planProduct(productId);
  if (!plan) return { error: "Product not found." };
  if (plan.blocks.length) return { error: plan.blocks.join(" ") };
  if (plan.shown !== shown) {
    return { error: "The product was changed meanwhile, so nothing was sent. Close this and open it again to see what will be sent." };
  }
  // One at a time. (Let go by itself after three minutes, when a try was cut
  // off half way.)
  const [claimed] = await db
    .update(products)
    .set({ shopifySendingAt: sql`now()`, shopifyNote: null })
    .where(
      and(
        eq(products.id, productId),
        sql`(${products.shopifySendingAt} is null or ${products.shopifySendingAt} < now() - interval '3 minutes')`,
      ),
    )
    .returning({ id: products.id });
  if (!claimed) return { error: "It is being made in Shopify right now. Look again in a few minutes." };
  let letGo = true;
  try {
    const mark = markOf(productId);
    const skus = plan.variants.map((one) => one.sku);
    const { there, newcomer } = await alreadyThere(plan.name, skus, mark);
    if (newcomer) {
      return {
        error: `A product called "${newcomer}" was added in Shopify since its list was last loaded, so nothing was made. Press "Load from Shopify" on Settings, Shopify, then open this again.`,
      };
    }
    if (there && !there.ours) {
      return {
        error: `The store already has a product with these SKUs: "${there.product.title}". Nothing was made. If it is the same product, link it on Settings, Shopify. If not, change the SKUs of one of the two.`,
      };
    }
    let made = there?.product ?? null;
    // (What Shopify had to say about a product it made all the same.)
    let remark: string | null = null;
    if (!made) {
      try {
        let { data } = await make(plan.input);
        // A photo on a size and color that the store does not take must not
        // stop the product: it is made without, and they are put on after.
        const about = data.productSet.userErrors.map((one) => `${(one.field ?? []).join(".")} ${one.message}`).join(" ");
        if (!data.productSet.product && /\bfiles?\b|\bmedia\b/i.test(about)) {
          const bare = (plan.input.variants as Record<string, unknown>[]).map((one) => ({ ...one, file: undefined }));
          ({ data } = await make({ ...plan.input, variants: bare }));
        }
        const said = data.productSet.userErrors.map((one) => one.message).join(" · ");
        if (!data.productSet.product) return { error: `Shopify refused the product: ${said || "no reason given"}. Nothing was made.` };
        if (said) remark = `Shopify made the product, but said: ${said.slice(0, 400)} Look at it there.`;
        made = data.productSet.product;
      } catch (err) {
        if (!(err instanceof ShopifyError) || !err.retryable) throw err;
        // No answer: it may have been made all the same. Looked for, for a
        // moment, before anybody presses the button again.
        for (let round = 0; round < 3 && !made; round++) {
          await sleep(3000);
          const late = await alreadyThere(plan.name, skus, mark).catch(() => null);
          if (late?.there?.ours) made = late.there.product;
        }
        if (!made) {
          letGo = false;
          return {
            error: "Shopify did not answer in time. Wait three minutes and press the button again: it is never made twice.",
          };
        }
      }
    }

    // Each size and color is linked to the one that was made from it.
    const bySku = new Map(made!.variants.nodes.map((one) => [skuKey(one.sku), one]));
    const pieces = plan.variants.flatMap((one) => {
      const theirs = bySku.get(skuKey(one.sku));
      return theirs ? [{ mine: one, theirs }] : [];
    });
    if (pieces.length === 0) {
      return {
        error: there
          ? `"${made!.title}" in Shopify has this product's mark (the tag ${mark}), but other SKUs than the ERP has now. If it is the draft of an earlier try, delete it there. If it is another product, for example a copy, only remove that tag from it there. Then press the button again.`
          : "Shopify made the product without its sizes and colors. Look at it there.",
      };
    }
    // Never away from another product of the ERP.
    const [others] = await db
      .select({ product: products.name })
      .from(shopifyVariantLinks)
      .innerJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(
        and(
          eq(shopifyVariantLinks.state, "approved"),
          inArray(shopifyVariantLinks.shopifyVariantId, pieces.map((one) => one.theirs.id)),
          notInArray(shopifyVariantLinks.variantId, plan.variants.map((one) => one.id)),
        ),
      )
      .limit(1);
    if (others) {
      return {
        error: `"${made!.title}" in Shopify is linked to another ERP product ("${others.product}"). Nothing was changed: look at its links on Settings, Shopify.`,
      };
    }
    await db.transaction(async (tx) => {
      for (const { mine, theirs } of pieces) {
        const link = {
          shopifyProductId: made!.id,
          inventoryItemId: theirs.inventoryItem.id,
          title: theirs.displayName.slice(0, 300),
          sku: theirs.sku,
          variantId: mine.id,
          state: "approved",
          note: null,
          approvedAt: new Date(),
          approvedByName: user.name,
          lastQty: there || remark ? null : mine.pieces,
          lastQtyAt: there || remark ? null : new Date(),
          seenAt: new Date(),
        };
        await tx
          .insert(shopifyVariantLinks)
          .values({ shopifyVariantId: theirs.id, ...link })
          .onConflictDoUpdate({ target: shopifyVariantLinks.shopifyVariantId, set: link });
      }
      await tx.update(products).set({ onShopify: true, shopifyNote: remark }).where(eq(products.id, productId));
      // Whatever changed on the shelf meanwhile: each piece is put in line,
      // so the store ends with the ERP's number (when sending is switched on).
      await tx.execute(sql`
        insert into shopify_jobs (kind, subject_id)
        select 'inventory', l.variant_id from shopify_variant_links l
        where l.state = 'approved' and l.variant_id in (${sql.join(pieces.map((one) => sql`${one.mine.id}::uuid`), sql`, `)})
          and exists (select 1 from shopify_state s where s.id = 1 and s.inventory_mode <> 'off')
        on conflict (kind, subject_id) where status in ('waiting', 'failed')
        do update set status = 'waiting', next_at = now(), attempts = 0`);
      await tx.insert(auditLog).values({
        userId: user.id,
        userName: user.name,
        area: "products",
        action: there ? "product.shopify_linked" : "product.shopify_created",
        subject: plan.name,
        summary: there
          ? `Linked the product to the one an earlier try made in Shopify (${pieces.length} sizes and colors); nothing new was sent`
          : `Created the product in Shopify as a draft (${pieces.length} sizes and colors, ${plan.pieces} pieces, ${plan.photos} photos) and linked it`,
        productId,
      });
    });
    const missed = plan.variants.length - pieces.length;
    return {
      ok: [
        there
          ? `It was in Shopify already from an earlier try, ${STATUS[made!.status] ?? "there"}. It is linked now. What was changed in the ERP since that try was not sent: check its name, price and photos there.`
          : "It is in Shopify as a draft: no customer sees it yet.",
        missed ? `${missed} of its sizes and colors ${missed === 1 ? "is" : "are"} missing there: look at it in Shopify.` : "",
        remark ?? "",
        there
          ? 'Press "Open in Shopify" on this page to look at it.'
          : 'Press "Open in Shopify" on this page and look it over. To sell it, set it to Active there and tick Online Store under Publishing.',
      ]
        .filter(Boolean)
        .join(" "),
      productGid: made!.id,
      photoOf: plan.photoOf,
      photos: plan.photos,
    };
  } finally {
    if (letGo) await db.update(products).set({ shopifySendingAt: null }).where(eq(products.id, productId));
  }
}

/* ---------- Its photos ---------- */

type StoreMedia = {
  product: {
    media: { nodes: { id: string; alt: string | null; status: "FAILED" | "PROCESSING" | "READY" | "UPLOADED" }[] };
    variants: { nodes: { id: string; selectedOptions: { name: string; value: string }[]; media: { nodes: { id: string }[] } }[] };
  } | null;
};

// Shopify fetches the photos after the product is made. Once it has them,
// every color is looked at: one that has no photo of its own yet is given
// it, and what could not be done is written on the product's page (after
// what is there already).
export async function finishPhotos(
  productId: string,
  { productGid, photoOf, photos }: { productGid: string; photoOf: Record<string, string>; photos: number },
) {
  if (photos === 0) return;
  const says: string[] = [];
  try {
    let seen: StoreMedia["product"] = null;
    const settled = () => seen!.media.nodes.length > 0 && seen!.media.nodes.every((one) => one.status === "READY" || one.status === "FAILED");
    for (let round = 0; round < 20; round++) {
      await sleep(round === 0 ? 1500 : 3000);
      const { data } = await shopifyGraphql<StoreMedia>(
        `query ErpPhotos($id: ID!) {
          product(id: $id) {
            media(first: 100) { nodes { id alt status } }
            variants(first: ${MOST_VARIANTS}) { nodes { id selectedOptions { name value } media(first: 1) { nodes { id } } } }
          }
        }`,
        { id: productGid },
      );
      seen = data.product;
      if (!seen) return;
      if (settled()) break;
    }
    const all = seen!.media.nodes;
    const failed = all.filter((one) => one.status === "FAILED");
    const ready = new Map(all.filter((one) => one.status === "READY").map((one) => [one.alt ?? "", one.id]));
    const bare = seen!.variants.nodes.flatMap((one) => {
      const color = one.selectedOptions.find((option) => option.name === "Color")?.value;
      const mediaId = color && photoOf[color] ? ready.get(photoOf[color]) : undefined;
      return one.media.nodes.length === 0 && mediaId ? [{ id: one.id, mediaId }] : [];
    });
    if (bare.length) {
      const { data } = await shopifyGraphql<{ productVariantsBulkUpdate: { userErrors: { message: string }[] } }>(
        `mutation ErpColorPhotos($product: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $product, variants: $variants) { userErrors { message } }
        }`,
        { product: productGid, variants: bare },
        { write: "products", safeToRepeat: true },
      );
      if (data.productVariantsBulkUpdate.userErrors.length) {
        says.push("The photos are in Shopify, but not on each color: choose the photo of each color there.");
      }
    }
    if (failed.length) {
      const which = failed.map((one) => one.alt || "a photo").join(", ");
      says.push(`Shopify could not use ${failed.length === 1 ? "one photo" : `${failed.length} photos`} (${which}): add ${failed.length === 1 ? "it" : "them"} there by hand.`);
    }
    if (!settled()) {
      says.push("Shopify was still working on the photos: check there that they are all in, and that each color shows its own.");
    } else if (all.length < photos) {
      says.push(`Only ${all.length} of the ${photos} photos are in Shopify: add the others there by hand.`);
    }
  } catch (err) {
    says.push(`The photos could not be checked in Shopify (${err instanceof Error ? err.message : "no answer"}). Look at them there.`);
  }
  if (says.length === 0) return;
  await db
    .update(products)
    .set({ shopifyNote: sql`concat_ws(' ', ${products.shopifyNote}, ${says.join(" ")}::text)` })
    .where(eq(products.id, productId));
}

// Where a product is in the Shopify admin.
export function adminLink(productGid: string | null) {
  const { domain, domainOk } = shopifyConfig();
  const id = /\/Product\/(\d+)$/.exec(productGid ?? "")?.[1];
  return domainOk && id ? `https://admin.shopify.com/store/${domain.replace(/\.myshopify\.com$/, "")}/products/${id}` : null;
}
