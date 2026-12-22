import "server-only";
import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { prints, products, shopifyVariantLinks, variants } from "@/db/schema";
import { clothOf, inkOn } from "@/lib/prints-look";
import { ShopifyError, shopifyGraphql } from "./client";
import { mayCreateProducts } from "./products";

// The prints a customer can choose from, given to the online store. A print
// is no size or color there: the store keeps one stock number for each size
// and color, as the ERP does, and the print travels with the item of the
// cart as its "Print" (see printPicked in orders.ts). What the product page
// of the store offers comes from here:
//   - each print's picture, once, into the store's files;
//   - the list (names and pictures) and how each color looks, on the product
//     itself, in the field fashinto.prints;
//   - the product uses the page made for it: the template "print", which
//     holds the block of public/shop/print-page.liquid.
// Nothing of this can sell anything or change a price or a stock number.

export const PRINT_TEMPLATE = "print";
const FIELD = { namespace: "fashinto", key: "prints" };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Said = { userErrors: { message: string }[] };
const refused = (answer: Said) => {
  if (answer.userErrors.length) throw new ShopifyError(`Shopify said: ${answer.userErrors.map((one) => one.message).join(" · ").slice(0, 400)}`, false);
};

// The prints offered now, in their order.
const offered = () =>
  db.select().from(prints).where(eq(prints.active, true)).orderBy(asc(prints.position), asc(prints.createdAt));

// What the store was told about a product, as one text to compare with what it
// should know now: the prints in their order, each with its picture, the
// colors, and which product of the store it was told of (`gids`).
const NOTHING = JSON.stringify([]);
export const printsFor = (printed: boolean, list: { name: string; url: string }[], colors: string[], gids: string[]) =>
  printed ? JSON.stringify([list.map((print) => [print.name, print.url]), [...colors].sort(), [...gids].sort()]) : NOTHING;

// The colors a product comes in.
const colorsOf = async (productId: string) =>
  (await db.selectDistinct({ color: variants.color }).from(variants).where(eq(variants.productId, productId))).flatMap((row) =>
    row.color ? [row.color] : [],
  );

type Print = typeof prints.$inferSelect;

// How the store's own files of these prints are doing.
async function pictures(list: Print[]) {
  const { data } = await shopifyGraphql<{
    nodes: ({ id: string; fileStatus: string; image: { url: string } | null } | null)[];
  }>(
    `query ErpPrintPictures($ids: [ID!]!) {
      nodes(ids: $ids) { ... on MediaImage { id fileStatus image { url } } }
    }`,
    { ids: list.map((print) => print.shopifyFileId) },
  );
  return list.map((print, index) => {
    const file = data.nodes[index];
    return { print, url: file?.fileStatus === "READY" ? (file.image?.url ?? null) : null, gone: !file?.id || file.fileStatus === "FAILED" };
  });
}
async function keep(print: Print, values: { shopifyFileId?: string | null; shopifyUrl?: string | null }) {
  Object.assign(print, values);
  await db.update(prints).set(values).where(eq(prints.id, print.id));
}

// The pictures the store does not have yet. `site` is this system's own
// address: Shopify fetches a picture from there.
async function sendPictures(list: Print[], site: string) {
  // The ones it was given before: a picture that was deleted there, or that
  // it could not use, is given again.
  const given = list.filter((print) => print.shopifyFileId);
  if (given.length) {
    for (const { print, url, gone } of await pictures(given)) {
      if (gone) await keep(print, { shopifyFileId: null, shopifyUrl: null });
      else if (url && url !== print.shopifyUrl) await keep(print, { shopifyUrl: url });
    }
  }
  const fresh = list.filter((print) => !print.shopifyFileId);
  if (fresh.length) {
    const { data } = await shopifyGraphql<{ fileCreate: Said & { files: { id: string }[] | null } }>(
      `mutation ErpPrintFiles($files: [FileCreateInput!]!) {
        fileCreate(files: $files) { files { id } userErrors { field message } }
      }`,
      {
        files: fresh.map((print) => ({
          originalSource: new URL(print.url, site).href,
          contentType: "IMAGE",
          alt: `Print ${print.name}`,
        })),
      },
      // Not repeated by itself: it would make the pictures twice.
      { write: "products", seconds: 60 },
    );
    refused(data.fileCreate);
    const made = data.fileCreate.files ?? [];
    if (made.length !== fresh.length) throw new ShopifyError("Shopify did not take all the pictures of the prints.", true);
    // (They come back in the order they were given.)
    for (const [index, print] of fresh.entries()) await keep(print, { shopifyFileId: made[index].id, shopifyUrl: null });
  }
  // Shopify works on a picture for a moment before it has an address.
  for (let round = 0; round < 15; round++) {
    const open = list.filter((print) => !print.shopifyUrl);
    if (open.length === 0) return;
    if (round > 0) await sleep(round === 1 ? 1000 : 2500);
    const failed: string[] = [];
    for (const { print, url, gone } of await pictures(open)) {
      if (url) await keep(print, { shopifyUrl: url });
      else if (gone) {
        // Not taken: made again next time.
        await keep(print, { shopifyFileId: null });
        failed.push(print.name);
      }
    }
    if (failed.length) {
      throw new ShopifyError(
        `Shopify could not use the ${failed.length === 1 ? "picture of the print" : "pictures of the prints"} ${failed.join(", ")}. Press "Send to the shop" to try again.`,
        false,
      );
    }
  }
  throw new ShopifyError('Shopify is still working on the pictures of the prints. Press "Send to the shop" again in a minute.', true);
}

// What is read of a product of the store before it is given the prints: the
// page it uses, and what the store itself calls each of its colors. Those are
// linked to the ERP's by their SKU, so the names can differ ("Gray", "Grey").
async function storeProduct(gid: string) {
  const { data } = await shopifyGraphql<{
    product: { templateSuffix: string | null; variants: { nodes: { id: string; selectedOptions: { name: string; value: string }[] }[] } } | null;
  }>(
    `query ErpTemplate($id: ID!) {
      product(id: $id) { templateSuffix variants(first: 250) { nodes { id selectedOptions { name value } } } }
    }`,
    { id: gid },
  );
  if (!data.product) return null;
  const nodes = data.product.variants.nodes;
  const ours = nodes.length
    ? await db
        .select({ gid: shopifyVariantLinks.shopifyVariantId, color: variants.color })
        .from(shopifyVariantLinks)
        .innerJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
        .where(and(eq(shopifyVariantLinks.state, "approved"), inArray(shopifyVariantLinks.shopifyVariantId, nodes.map((one) => one.id))))
    : [];
  // Its name of each color → what the ERP calls it (nothing: not linked).
  const colors = new Map<string, string>();
  // The color of each of its sizes and colors, by their number: the same
  // when the shop is read in another language, where the names are not.
  const variantColors: Record<string, string> = {};
  for (const one of nodes) {
    const name = one.selectedOptions.find((option) => /colou?r|لون/i.test(option.name))?.value;
    if (name) variantColors[one.id.split("/").pop()!] = name;
    const ownName = ours.find((link) => link.gid === one.id)?.color;
    if (name && !colors.get(name)) colors.set(name, ownName ?? "");
  }
  return { template: data.product.templateSuffix ?? "", colors, variantColors };
}

// `replaced`: something was changed there though it did not end well.
export type PrintsSent = { ok: string } | { error: string; replaced?: string } | { skipped: true };

// Gives the store the prints of one product (or, when it is no longer
// printed to order, takes them away). Skipped for a product that is not in
// the store. Can be done again at any time: it only ever sets the same.
export async function sendPrints(productId: string, site: string): Promise<PrintsSent> {
  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (!product) return { skipped: true };
  const theirs = await db
    .selectDistinct({ gid: shopifyVariantLinks.shopifyProductId })
    .from(shopifyVariantLinks)
    .innerJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
    .where(and(eq(shopifyVariantLinks.state, "approved"), eq(variants.productId, productId)));
  // (Never printed to order, or not in the store: nothing to tell it.)
  if (theirs.length === 0 || (!product.printed && product.shopifyPrints === null)) return { skipped: true };
  const why = await mayCreateProducts();
  const say = (note: string | null) => db.update(products).set({ shopifyPrintsNote: note }).where(eq(products.id, productId));
  if (why) {
    await say(why);
    return { error: why };
  }
  // The pages it used in the shop until now. Not given back by itself when
  // the prints are taken off: said, so that they can be chosen again there.
  const pages: string[] = [];
  const before = () => (pages.length ? ` (Its page in the shop was "${pages.join('", "')}" before.)` : "");
  try {
    const list = product.printed ? await offered() : [];
    const colors = await colorsOf(productId);
    await sendPictures(list, site);
    // (One that is no longer in the store has nothing to be told.)
    const there: ({ gid: string } & NonNullable<Awaited<ReturnType<typeof storeProduct>>>)[] = [];
    for (const { gid } of theirs) {
      const found = gid ? await storeProduct(gid) : null;
      if (gid && found) there.push({ gid, ...found });
    }
    if (there.length === 0) throw new ShopifyError("Shopify no longer has this product. Load the products again on Settings, Shopify.", false);
    const { data } = await shopifyGraphql<{ metafieldsSet: Said }>(
      `mutation ErpPrints($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      {
        metafields: there.map((one) => ({
          ownerId: one.gid,
          ...FIELD,
          type: "json",
          value: JSON.stringify({
            prints: list.map((print) => ({ name: print.name, image: print.shopifyUrl })),
            // Each color, by the name the store has for it, as [the cloth,
            // the ink of the print on it].
            colors: Object.fromEntries(
              [...colors.map((color) => [color, ""] as const), ...one.colors].map(([name, ownName]) => {
                const cloth = clothOf(name, ownName);
                return [name, [cloth, inkOn(cloth)]];
              }),
            ),
            variants: one.variantColors,
          }),
        })),
      },
      { write: "products", safeToRepeat: true },
    );
    refused(data.metafieldsSet);
    for (const { gid, template: has } of there) {
      const wants = product.printed ? PRINT_TEMPLATE : has === PRINT_TEMPLATE ? "" : has;
      if (has === wants) continue;
      const { data: done } = await shopifyGraphql<{ productUpdate: Said }>(
        `mutation ErpProductTemplate($product: ProductUpdateInput!) {
          productUpdate(product: $product) { userErrors { field message } }
        }`,
        { product: { id: gid, templateSuffix: wants } },
        { write: "products", safeToRepeat: true },
      );
      refused(done.productUpdate);
      if (product.printed && has) pages.push(has);
    }
    await db
      .update(products)
      .set({ shopifyPrints: printsFor(product.printed, list, colors, theirs.flatMap(({ gid }) => gid ?? [])), shopifyPrintsNote: null })
      .where(eq(products.id, productId));
    return { ok: product.printed ? `The shop has the prints.${before()}` : "The shop no longer offers prints on it." };
  } catch (err) {
    const error = err instanceof ShopifyError ? err.message : "Something went wrong while sending the prints. Try again in a few minutes.";
    if (!(err instanceof ShopifyError)) console.error("Sending prints failed", err);
    await say(error + before());
    return { error: error + before(), ...(pages.length && { replaced: before().trim() }) };
  }
}

// The same for the other products whose prints were sent before, after the
// list of prints was changed. (Never one that was not: its first time is
// for the Owner to press.) Says which ones were brought up to date, and how.
export async function sendPrintsEverywhere(site: string, but: string) {
  const list = await db
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        eq(products.printed, true),
        eq(products.archived, false),
        ne(products.id, but),
        isNotNull(products.shopifyPrints),
        ne(products.shopifyPrints, NOTHING),
      ),
    );
  const done: { id: string; said: string }[] = [];
  for (const one of list) {
    const sent = await sendPrints(one.id, site);
    const said = "ok" in sent ? sent.ok : "error" in sent ? sent.replaced : undefined;
    if (said) done.push({ id: one.id, said });
  }
  return done;
}
