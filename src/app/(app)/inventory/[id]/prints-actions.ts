"use server";

import { and, asc, count, eq, isNull, ne, notInArray, sql } from "drizzle-orm";
import { after } from "next/server";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { orderItems, orders, prints, productMedia, products } from "@/db/schema";
import { audit, productSubject } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid } from "@/lib/format";
import { inFolder, isOurUrl, removeFile, sameStore } from "@/lib/media";
import { ownAddress } from "@/lib/own-address";
import { NO_PRINT } from "@/lib/prints-look";
import { manages } from "@/lib/roles";
import { sendPrints, sendPrintsEverywhere } from "@/lib/shopify/prints";

// "Prints" on a product's page: whether its customers choose one, and the
// list of prints itself (one list, the same for every such product). Nothing
// here tells the online store by itself: "Send to the shop" does.
const NOT_FOR_STAFF = { error: "Only an Owner or the System Admin can do this." };
const LONGEST = 30;

// "Customers choose a print": yes or no.
export async function setPrinted(productId: string, on: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(productId)) || typeof on !== "boolean") return { error: "Product not found." };
  const [changed] = await db
    .update(products)
    .set({ printed: on, shopifyPrintsNote: null })
    .where(and(eq(products.id, productId), ne(products.printed, on)))
    .returning({ id: products.id });
  if (changed) {
    await audit(user, {
      area: "products",
      action: on ? "product.prints_on" : "product.prints_off",
      subject: await productSubject(productId),
      summary: on ? "Customers choose a print for it from now on" : "Customers no longer choose a print for it",
      productId,
    });
  }
  // The orders still here that would have to say their print from now on.
  const [open] = on
    ? await db
        .select({ n: sql<number>`count(distinct ${orders.id})::int` })
        .from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .where(
          and(
            sql`${orderItems.variantId} in (select v.id from variants v where v.product_id = ${productId})`,
            isNull(orderItems.print),
            isNull(orderItems.backFor),
            notInArray(orders.status, ["shipped", "delivered", "returned", "cancelled"]),
          ),
        )
    : [{ n: 0 }];
  pagesChanged();
  return {
    ok: !on
      ? "Off: it is sold as it is."
      : open.n > 0
        ? `On. ${open.n === 1 ? "One order that has not left yet has" : `${open.n} orders that have not left yet have`} no print: choose it there with Edit items (or "No print" for a piece that was sold plain).`
        : "On: every order of it says its print.",
  };
}

// Gives the online store the prints as they are now: this product first,
// the others whose prints were sent before after it, in the background.
export async function sendPrintsToShop(productId: string): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(productId))) return { error: "Product not found." };
  const site = await ownAddress();
  if (!site) return { error: "Open the system at its https address to do this." };
  const sent = await sendPrints(productId, site);
  const said = "ok" in sent ? sent.ok : "error" in sent ? sent.replaced : undefined;
  if (said) {
    await audit(user, {
      area: "products",
      action: "product.prints_sent",
      subject: await productSubject(productId),
      summary: said,
      productId,
    });
  }
  if ("ok" in sent) {
    after(async () => {
      for (const other of await sendPrintsEverywhere(site, productId).catch(() => [])) {
        await audit(user, {
          area: "products",
          action: "product.prints_sent",
          subject: await productSubject(other.id),
          summary: `${other.said} (Sent along with another product's: the list is the same.)`,
          productId: other.id,
        });
      }
    });
  }
  pagesChanged();
  if ("skipped" in sent) return { error: "It is not in Shopify yet: create it there first." };
  return sent;
}

// One more print: its name, and its picture (just uploaded).
export async function addPrint(nameTyped: string, url: string): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  const name = String(nameTyped ?? "").replace(/\s+/g, " ").trim();
  if (!name) return { error: "Give the print a name." };
  if (name.length > LONGEST) return { error: `A name has at most ${LONGEST} letters.` };
  // (These would be read as something else on a label or in a list.)
  if (/[,()[\]<>"·|]/.test(name)) return { error: "A name can't have commas, brackets or quotes." };
  if (name.toLowerCase() === NO_PRINT.toLowerCase()) return { error: `"${NO_PRINT}" is what a piece without a print is called. Choose another name.` };
  if (typeof url !== "string" || !isOurUrl(url) || !inFolder(url, "products") || !/\.(png|webp)$/i.test(url.split("?")[0])) {
    return { error: "Choose its picture first." };
  }
  const [known] = await db
    .select({ url: productMedia.url })
    .from(productMedia)
    .where(sql`${productMedia.url} like 'https://%'`)
    .limit(1);
  if (!sameStore([url], known?.url)) return { error: "That file did not come from our storage." };
  const all = await db.select({ name: prints.name, position: prints.position, url: prints.url }).from(prints);
  const twin = all.find((one) => one.name.toLowerCase() === name.toLowerCase());
  if (twin) return { error: `There is a print called ${twin.name} already.` };
  if (all.some((one) => one.url === url)) return { error: "That picture is a print already." };
  const [made] = await db
    .insert(prints)
    .values({ name, url, position: Math.max(0, ...all.map((one) => one.position)) + 1 })
    .onConflictDoNothing()
    .returning({ id: prints.id });
  if (!made) return { error: `There is a print called ${name} already.` };
  await audit(user, { area: "products", action: "print.added", subject: `Print ${name}`, summary: `Added the print ${name}` });
  pagesChanged();
  return { ok: `${name} is added.` };
}

// Whether a print is offered. (One that is not stays on the orders that have it.)
export async function setPrintOffered(id: string, on: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(id)) || typeof on !== "boolean") return { error: "Print not found." };
  const [row] = await db.update(prints).set({ active: on }).where(eq(prints.id, id)).returning({ name: prints.name });
  if (!row) return { error: "Print not found." };
  await audit(user, {
    area: "products",
    action: on ? "print.on" : "print.off",
    subject: `Print ${row.name}`,
    summary: on ? `The print ${row.name} is offered again` : `The print ${row.name} is no longer offered`,
  });
  pagesChanged();
  return { ok: on ? `${row.name} is offered.` : `${row.name} is no longer offered.` };
}

// One place earlier in the list. (The first one is the one the shop's page
// opens with.)
export async function movePrintUp(id: string): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(id))) return { error: "Print not found." };
  await db.transaction(async (tx) => {
    const list = await tx.select({ id: prints.id }).from(prints).orderBy(asc(prints.position), asc(prints.createdAt)).for("update");
    const at = list.findIndex((one) => one.id === id);
    if (at < 1) return;
    [list[at - 1], list[at]] = [list[at], list[at - 1]];
    for (const [position, one] of list.entries()) await tx.update(prints).set({ position: position + 1 }).where(eq(prints.id, one.id));
  });
  pagesChanged();
  return null;
}

// Takes a print off the list for good: only one that no order ever had.
export async function removePrint(id: string): Promise<ActionState> {
  const user = await requireUser();
  if (!manages(user.role)) return NOT_FOR_STAFF;
  if (!isUuid(String(id))) return { error: "Print not found." };
  const [row] = await db.select().from(prints).where(eq(prints.id, id));
  if (!row) return { error: "Print not found." };
  const [{ n }] = await db.select({ n: count() }).from(orderItems).where(eq(orderItems.print, row.name));
  if (n > 0) return { error: `Orders have the print ${row.name}: switch it off instead.` };
  await db.delete(prints).where(eq(prints.id, id));
  if (isOurUrl(row.url)) {
    const [used] = await db.select({ id: productMedia.id }).from(productMedia).where(eq(productMedia.url, row.url)).limit(1);
    if (!used) await removeFile(row.url);
  }
  await audit(user, { area: "products", action: "print.removed", subject: `Print ${row.name}`, summary: `Removed the print ${row.name}` });
  pagesChanged();
  return { ok: `${row.name} is removed.` };
}
