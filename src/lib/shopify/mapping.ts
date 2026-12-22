import "server-only";
import { and, eq, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { products, shopifyState, shopifyVariantLinks, variants } from "@/db/schema";
import { shopifyGraphql } from "./client";

// Products and variants: each store variant is matched to an ERP size and
// color by its SKU, as a suggestion only. A SKU that two variants share (on
// either side), a variant with no SKU, or one whose ERP match is already
// taken, is flagged, never guessed. Nothing is used until an Owner approves
// it; an approved or ignored mapping is kept when the list is loaded again.

type ShopifyVariant = {
  id: string;
  sku: string | null;
  displayName: string;
  product: { id: string };
  inventoryItem: { id: string };
};

// What a store variant that is no longer there says.
export const GONE_NOTE = "No longer in the store.";
export const inTheStore = sql`${shopifyVariantLinks.note} is distinct from ${GONE_NOTE}`;

const skuKey = (sku: string | null | undefined) => (sku ?? "").trim().toLowerCase();

async function allStoreVariants() {
  const all: ShopifyVariant[] = [];
  let after: string | null = null;
  // (A store of up to 20,000 variants; pages of 200 stay well under
  // Shopify's cost limit for one question.)
  for (let page = 0; page < 100; page++) {
    const { data }: { data: { productVariants: { nodes: ShopifyVariant[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } } =
      await shopifyGraphql(
        `query ErpVariants($after: String) {
          productVariants(first: 200, after: $after) {
            nodes { id sku displayName product { id } inventoryItem { id } }
            pageInfo { hasNextPage endCursor }
          }
        }`,
        { after },
      );
    all.push(...data.productVariants.nodes);
    if (!data.productVariants.pageInfo.hasNextPage) break;
    after = data.productVariants.pageInfo.endCursor;
  }
  return all;
}

// Reads every variant of the store and suggests its ERP match. Returns how
// many there are in each state.
export async function loadStoreVariants() {
  const startedAt = new Date(Date.now() - 1000);
  const store = await allStoreVariants();
  const erp = await db
    .select({ id: variants.id, sku: variants.sku, archived: products.archived })
    .from(variants)
    .innerJoin(products, eq(products.id, variants.productId));
  const erpBySku = new Map<string, string[]>();
  for (const one of erp) {
    if (one.archived) continue;
    const list = erpBySku.get(skuKey(one.sku)) ?? [];
    list.push(one.id);
    erpBySku.set(skuKey(one.sku), list);
  }
  const storeCount = new Map<string, number>();
  for (const one of store) storeCount.set(skuKey(one.sku), (storeCount.get(skuKey(one.sku)) ?? 0) + 1);
  const kept = await db
    .select({ shopifyVariantId: shopifyVariantLinks.shopifyVariantId, state: shopifyVariantLinks.state, variantId: shopifyVariantLinks.variantId })
    .from(shopifyVariantLinks);
  const keptBy = new Map(kept.map((one) => [one.shopifyVariantId, one]));
  // ERP sizes and colors already approved for some store variant (that is
  // still there).
  const there = new Set(store.map((one) => one.id));
  const taken = new Set(kept.filter((one) => one.state === "approved" && one.variantId && there.has(one.shopifyVariantId)).map((one) => one.variantId!));

  for (const one of store) {
    const before = keptBy.get(one.id);
    const base = {
      shopifyProductId: one.product.id,
      inventoryItemId: one.inventoryItem.id,
      title: one.displayName.slice(0, 300),
      sku: one.sku?.trim() || null,
      seenAt: new Date(),
    };
    if (before && (before.state === "approved" || before.state === "ignored")) {
      await db.update(shopifyVariantLinks).set(base).where(eq(shopifyVariantLinks.shopifyVariantId, one.id));
      continue;
    }
    const sku = skuKey(one.sku);
    const matches = sku ? (erpBySku.get(sku) ?? []) : [];
    let state: "suggested" | "ambiguous" | "unmatched";
    let note: string | null = null;
    let variantId: string | null = null;
    if (!sku) {
      state = "unmatched";
      note = "It has no SKU in Shopify.";
    } else if ((storeCount.get(sku) ?? 0) > 1) {
      state = "ambiguous";
      note = `${storeCount.get(sku)} store variants share this SKU.`;
    } else if (matches.length === 0) {
      state = "unmatched";
      note = "No ERP size and color has this SKU.";
    } else if (matches.length > 1) {
      state = "ambiguous";
      note = `${matches.length} ERP sizes and colors have this SKU (in different letter case).`;
    } else if (taken.has(matches[0])) {
      state = "ambiguous";
      note = "Its ERP match is already mapped to another store variant.";
    } else {
      state = "suggested";
      variantId = matches[0];
    }
    await db
      .insert(shopifyVariantLinks)
      .values({ shopifyVariantId: one.id, ...base, state, note, variantId })
      .onConflictDoUpdate({ target: shopifyVariantLinks.shopifyVariantId, set: { ...base, state, note, variantId } });
  }
  // Variants gone from the store: no longer used (an approved one is taken
  // back; the others stay as they were approved, so sending goes on).
  const gone = await db
    .update(shopifyVariantLinks)
    .set({ state: "unmatched", variantId: null, note: GONE_NOTE, approvedAt: null, approvedByName: null })
    .where(and(lt(shopifyVariantLinks.seenAt, startedAt), ne(shopifyVariantLinks.state, "unmatched")))
    .returning({ state: shopifyVariantLinks.state });
  await db
    .update(shopifyVariantLinks)
    .set({ note: GONE_NOTE })
    .where(and(lt(shopifyVariantLinks.seenAt, startedAt), eq(shopifyVariantLinks.state, "unmatched")));
  const counts = await db
    .select({ state: shopifyVariantLinks.state, count: sql<number>`count(*)::int` })
    .from(shopifyVariantLinks)
    .where(inTheStore)
    .groupBy(shopifyVariantLinks.state);
  await db.update(shopifyState).set({ variantsLoadedAt: new Date() }).where(eq(shopifyState.id, 1));
  return { store: store.length, gone: gone.length, counts: Object.fromEntries(counts.map((one) => [one.state, one.count])) };
}

export type StoreLocation = { id: string; name: string; isActive: boolean; fulfillsOnlineOrders: boolean };

export async function storeLocations() {
  const { data } = await shopifyGraphql<{ locations: { nodes: StoreLocation[] } }>(
    `query ErpLocations { locations(first: 50) { nodes { id name isActive fulfillsOnlineOrders } } }`,
  );
  return data.locations.nodes;
}
