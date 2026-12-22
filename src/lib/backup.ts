import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { del, list, put } from "@vercel/blob";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditLog,
  bills,
  recurringCosts,
  autoReplies,
  shopifyExports,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  conversations,
  customers,
  messages,
  deliveryCompanies,
  deliveryReceiptLines,
  deliveryReceipts,
  deliveryStatusIgnored,
  deliveryStatusUploads,
  orderItems,
  orderNotes,
  ticketNotes,
  ticketPhotos,
  tickets,
  orders,
  ownAwbPrints,
  payoutDraws,
  payoutLines,
  payouts,
  prints,
  productMedia,
  products,
  quickReplies,
  settings,
  stockCountLines,
  stockCounts,
  stockMovements,
  stockPurchaseLines,
  stockPurchases,
  marketingSpend,
  marketingSpendLog,
  riderHandovers,
  riderRuns,
  salaryPayments,
  transactions,
  supportShiftDays,
  supportShifts,
  supportTimeOff,
  users,
  variants,
} from "@/db/schema";
import { logError } from "@/lib/error-log";
import { localPath, mediaMode } from "@/lib/media";

// Safety copies of everything in the database.
//
// An Owner can download one by hand (Settings). The system also saves one
// by itself once a day, in the file storage, and keeps the last 30 days of
// them: if the database is ever lost or spoiled, yesterday's data is not.
//
// The automatic copies hold customers' names and numbers, and the file
// storage hands a file to anyone who has its address. So each copy is
// locked (AES-256-GCM) with a key made from the storage's own secret token,
// and its address carries a long random part. Only this system, or someone
// who holds that token, can open one: `scripts/open-safety-copy.ts` does it
// by hand if the system itself cannot be used.

// Reads every table. Passwords and sign-in sessions are left out on purpose.
export function readEverything() {
  // Everything is read inside one read-only snapshot, so the copy is of one
  // single moment: an order saved while it runs is either all in or all out.
  return db.transaction(
    async (tx) => ({
      settings: await tx.select().from(settings),
      users: await tx
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          support: users.support,
          active: users.active,
          salary: users.salary,
          startDate: users.startDate,
          payDay: users.payDay,
          employment: users.employment,
          riderFee: users.riderFee,
          duties: users.duties,
          createdAt: users.createdAt,
        })
        .from(users),
      products: await tx.select().from(products),
      variants: await tx.select().from(variants),
      product_media: await tx.select().from(productMedia),
      prints: await tx.select().from(prints),
      stock_movements: await tx.select().from(stockMovements),
      stock_purchases: await tx.select().from(stockPurchases),
      stock_purchase_lines: await tx.select().from(stockPurchaseLines),
      delivery_companies: await tx.select().from(deliveryCompanies),
      recurring_costs: await tx.select().from(recurringCosts),
      bills: await tx.select().from(bills),
      transactions: await tx.select().from(transactions),
      salary_payments: await tx.select().from(salaryPayments),
      rider_handovers: await tx.select().from(riderHandovers),
      // (Which rider had which order when: written as it happens, so it
      // can't be worked out again from the orders.)
      rider_runs: await tx.select().from(riderRuns),
      support_shifts: await tx.select().from(supportShifts),
      support_shift_days: await tx.select().from(supportShiftDays),
      support_time_off: await tx.select().from(supportTimeOff),
      marketing_spend: await tx.select().from(marketingSpend),
      marketing_spend_log: await tx.select().from(marketingSpendLog),
      delivery_receipts: await tx.select().from(deliveryReceipts),
      delivery_receipt_lines: await tx.select().from(deliveryReceiptLines),
      delivery_status_uploads: await tx.select().from(deliveryStatusUploads),
      delivery_status_ignored: await tx.select().from(deliveryStatusIgnored),
      audit_log: await tx.select().from(auditLog),
      stock_counts: await tx.select().from(stockCounts),
      stock_count_lines: await tx.select().from(stockCountLines),
      customers: await tx.select().from(customers),
      orders: await tx.select().from(orders),
      order_items: await tx.select().from(orderItems),
      order_notes: await tx.select().from(orderNotes),
      tickets: await tx.select().from(tickets),
      ticket_notes: await tx.select().from(ticketNotes),
      ticket_photos: await tx.select().from(ticketPhotos),
      payouts: await tx.select().from(payouts),
      payout_lines: await tx.select().from(payoutLines),
      payout_draws: await tx.select().from(payoutDraws),
      own_awb_prints: await tx.select().from(ownAwbPrints),
      conversations: await tx.select().from(conversations),
      messages: await tx.select().from(messages),
      quick_replies: await tx.select().from(quickReplies),
      auto_replies: await tx.select().from(autoReplies),
      // The online store: its settings and what is linked to what. (Its
      // inbox of webhooks and its queue of updates are short-lived: left out.)
      shopify_state: await tx.select().from(shopifyState),
      shopify_variant_links: await tx.select().from(shopifyVariantLinks),
      shopify_exports: await tx.select().from(shopifyExports),
      shopify_order_links: await tx.select().from(shopifyOrderLinks),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// The first lines of a copy: what it is and when it was taken.
export function copyHead(takenAt: Date, takenBy: string) {
  return JSON.stringify({
    about: "Safety copy of the ERP data. Photos and videos are not inside; their addresses are.",
    takenAt: takenAt.toISOString(),
    takenBy,
    formatVersion: 1,
  });
}

/* ---------- The copy the system saves by itself ---------- */

const FOLDER = "backups/";
const KEEP_DAYS = 30;
const MARK = Buffer.from("ERPC1");

function key() {
  const secret = process.env.BLOB_READ_WRITE_TOKEN ?? "kept on this computer";
  return createHash("sha256").update("erp safety copy v1:" + secret).digest();
}

function lock(plain: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const locked = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MARK, iv, cipher.getAuthTag(), locked]);
}

function unlock(file: Buffer) {
  if (!file.subarray(0, MARK.length).equals(MARK)) throw new Error("This is not a safety copy.");
  const iv = file.subarray(MARK.length, MARK.length + 12);
  const tag = file.subarray(MARK.length + 12, MARK.length + 28);
  const opener = createDecipheriv("aes-256-gcm", key(), iv);
  opener.setAuthTag(tag);
  return Buffer.concat([opener.update(file.subarray(MARK.length + 28)), opener.final()]);
}

// "backups/erp-backup-2026-11-30T22-00-05Z-<random>.json.gz.enc": the time
// is in the name, so the names sort by age.
const nameAt = (takenAt: Date) =>
  `erp-backup-${takenAt.toISOString().slice(0, 19).replace(/:/g, "-")}Z-${randomBytes(16).toString("hex")}.json.gz.enc`;
const timeIn = (name: string) => {
  const match = /erp-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z-/.exec(name);
  return match ? new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`) : null;
};

type Kept = { name: string; at: Date; url: string | null };

// The copies kept so far, newest first.
async function kept(): Promise<Kept[]> {
  const found: Kept[] = [];
  if (mediaMode() === "blob") {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: FOLDER, cursor });
      for (const blob of page.blobs) {
        const at = timeIn(blob.pathname);
        if (at) found.push({ name: blob.pathname, at, url: blob.url });
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  } else if (mediaMode() === "local") {
    const names = await readdir(localPath(FOLDER)).catch(() => [] as string[]);
    for (const name of names) {
      const at = timeIn(name);
      if (at) found.push({ name, at, url: null });
    }
  }
  return found.sort((a, b) => b.at.getTime() - a.at.getTime());
}

async function saveCopy() {
  const takenAt = new Date();
  const tables = await readEverything();
  const text = copyHead(takenAt, "The system, by itself").slice(0, -1) + ',"tables":' + JSON.stringify(tables) + "}";
  const file = lock(gzipSync(Buffer.from(text, "utf8")));
  if (mediaMode() === "blob") {
    await put(FOLDER + nameAt(takenAt), file, {
      access: "public",
      addRandomSuffix: false,
      contentType: "application/octet-stream",
    });
  } else {
    await mkdir(localPath(FOLDER), { recursive: true });
    await writeFile(localPath(FOLDER + nameAt(takenAt)), file);
  }
  await db.update(settings).set({ lastAutoBackupAt: takenAt }).where(eq(settings.id, 1));

  // Copies older than a month go. Best effort: a failure only leaves an
  // old file behind.
  try {
    const old = (await kept()).filter((copy) => takenAt.getTime() - copy.at.getTime() > KEEP_DAYS * 86_400_000);
    for (const copy of old) {
      if (copy.url) await del(copy.url);
      else await unlink(localPath(FOLDER + copy.name));
    }
  } catch (err) {
    console.error("Could not remove old safety copies", err);
  }
}

// Looked at again only now and then, however many screens are open.
const looks = globalThis as unknown as { backupLookAfter?: number };

// Saves today's copy if none was saved in the last day. Called in the
// background while people use the system; safe to call as often as wanted,
// and from several places at once (only one of them gets to do it).
export async function copyIfDue() {
  if (mediaMode() === "off") return;
  if (performance.now() < (looks.backupLookAfter ?? 0)) return;
  looks.backupLookAfter = performance.now() + 5 * 60_000;
  try {
    const mine = await db
      .update(settings)
      .set({ autoBackupTriedAt: sql`now()` })
      .where(
        sql`${settings.id} = 1
          and (${settings.lastAutoBackupAt} is null or ${settings.lastAutoBackupAt} < now() - interval '20 hours')
          and (${settings.autoBackupTriedAt} is null or ${settings.autoBackupTriedAt} < now() - interval '1 hour')`,
      )
      .returning({ id: settings.id });
    if (mine.length === 0) return;
    await saveCopy();
  } catch (err) {
    console.error("The automatic safety copy failed", err);
    const message = "The automatic safety copy could not be saved: " + (err instanceof Error ? err.message : String(err));
    await logError({ path: "Automatic safety copy", message: message.replace(/\nparams:[\s\S]*/, ""), digest: null }).catch(() => {});
  }
}

// The newest automatic copy, opened: the same text a download by hand gives.
export async function latestCopy() {
  const [newest] = await kept();
  if (!newest) return null;
  let file: Buffer;
  if (newest.url) {
    const response = await fetch(newest.url, { cache: "no-store" });
    if (!response.ok) throw new Error(`The file storage answered ${response.status}.`);
    file = Buffer.from(await response.arrayBuffer());
  } else {
    file = await readFile(localPath(FOLDER + newest.name));
  }
  return { takenAt: newest.at, text: gunzipSync(unlock(file)) };
}
