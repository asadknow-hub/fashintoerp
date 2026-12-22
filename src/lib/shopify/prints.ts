import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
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
// should know now: the prints in their order, each with its picture, and the
// colors.
export const printsFor = (printed: boolean, list: { name: string; url: string }[], colors: string[]) =>
  JSON.stringify(printed ? [list.map((print) => [print.name, print.url]), [...colors].sort()] : []);

// The colors a product comes in.
const colorsOf = async (productId: string) =>
  (await db.selectDistinct({ color: variants.color }).from(variants).where(eq(variants.productId, productId))).flatMap((row) =>
    row.color ? [row.color] : [],
  );

// The pictures the store does not have yet. `site` is this system's own
// address: Shopify fetches a picture from there.
async function sendPictures(list: (typeof prints.$inferSelect)[], site: string) {
  const fresh = list.filter((print) => !print.shopifyUrl && !print.shopifyFileId);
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
    for (const [index, print] of fresh.entries()) {
      print.shopifyFileId = made[index].id;
      await db.update(prints).set({ shopifyFileId: print.shopifyFileId }).where(eq(prints.id, print.id));
    }
  }
  // Shopify works on a picture for a moment before it has an address.
  for (let round = 0; round < 15; round++) {
    const open = list.filter((print) => !print.shopifyUrl);
    if (open.length === 0) return;
    if (round > 0) await sleep(round === 1 ? 1000 : 2500);
    const { data } = await shopifyGraphql<{
      nodes: ({ id: string; fileStatus: string; image: { url: string } | null } | null)[];
    }>(
      `query ErpPrintPictures($ids: [ID!]!) {
        nodes(ids: $ids) { ... on MediaImage { id fileStatus image { url } } }
      }`,
      { ids: open.map((print) => print.shopifyFileId) },
    );
    for (const [index, print] of open.entries()) {
      const file = data.nodes[index];
      if (file?.fileStatus === "READY" && file.image) {
        print.shopifyUrl = file.image.url;
        await db.update(prints).set({ shopifyUrl: print.shopifyUrl }).where(eq(prints.id, print.id));
      } else if (!file?.id || file.fileStatus === "FAILED") {
        // Gone from the store's files, or not taken: made again next time.
        await db.update(prints).set({ shopifyFileId: null }).where(and(eq(prints.id, print.id), isNull(prints.shopifyUrl)));
        throw new ShopifyError(`Shopify could not use the picture of the ${print.name} print. Press "Send to the shop" to try again.`, false);
      }
    }
  }
  throw new ShopifyError('Shopify is still working on the pictures of the prints. Press "Send to the shop" again in a minute.', true);
}

export type PrintsSent = { ok: string } | { error: string } | { skipped: true };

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
  try {
    const list = product.printed ? await offered() : [];
    const colors = await colorsOf(productId);
    await sendPictures(list, site);
    const { data } = await shopifyGraphql<{ metafieldsSet: Said }>(
      `mutation ErpPrints($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      {
        metafields: theirs.map(({ gid }) => ({
          ownerId: gid,
          ...FIELD,
          type: "json",
          value: JSON.stringify({
            prints: list.map((print) => ({ name: print.name, image: print.shopifyUrl })),
            // Each color as [the cloth, the ink of the print on it].
            colors: Object.fromEntries(colors.map((color) => [color, [clothOf(color), inkOn(clothOf(color))]])),
          }),
        })),
      },
      { write: "products", safeToRepeat: true },
    );
    refused(data.metafieldsSet);
    for (const { gid } of theirs) {
      const { data: now } = await shopifyGraphql<{ product: { templateSuffix: string | null } | null }>(
        `query ErpTemplate($id: ID!) { product(id: $id) { templateSuffix } }`,
        { id: gid },
      );
      if (!now.product) continue;
      const has = now.product.templateSuffix ?? "";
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
    }
    await db
      .update(products)
      .set({ shopifyPrints: printsFor(product.printed, list, colors), shopifyPrintsNote: null })
      .where(eq(products.id, productId));
    return { ok: product.printed ? "The shop has the prints." : "The shop no longer offers prints on it." };
  } catch (err) {
    const error = err instanceof ShopifyError ? err.message : "Something went wrong while sending the prints. Try again in a few minutes.";
    if (!(err instanceof ShopifyError)) console.error("Sending prints failed", err);
    await say(error);
    return { error };
  }
}

// The same for every (other) product that is printed to order: after the list
// of prints was changed.
export async function sendPrintsEverywhere(site: string, but?: string) {
  const list = await db.select({ id: products.id }).from(products).where(and(eq(products.printed, true), eq(products.archived, false)));
  for (const one of list) if (one.id !== but) await sendPrints(one.id, site);
}
