// Puts products that were prepared together with their photos into the
// system, once each. It runs with every update, after the tables
// (package.json, "vercel-build"), and has nothing to do most of the time.
//
// - Only in a system that is in use: a new, empty one gets nothing.
// - Once: a product keeps the id it is given here, so one that was renamed or
//   archived since is not made again. One with the same name that somebody
//   added by hand is left as it is, and nothing is added beside it.
// - No stock and no cost: those are typed in by an Owner. Nothing is sent to
//   the online store either; that is the button "Create in Shopify".
// - It never stops an update. What went wrong is on the Problems tab, and the
//   next update tries again.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { del, put } from "@vercel/blob";
import postgres from "postgres";
import { databaseSsl, databaseUrl } from "../src/db/url";
import { productCode, skuFor } from "../src/lib/sku";

type Prepared = {
  id: string;
  // The folder in scripts/prepared: a photo for each color, black.jpg and
  // black-small.jpg for "Black". The first color has the main photo.
  folder: string;
  name: string;
  category: string;
  description: string;
  price: string;
  colors: string[];
  sizes: string[];
  // Customers choose a print.
  printed: boolean;
};

const PREPARED: Prepared[] = [
  {
    id: "6b0f3a52-7c1e-4d0b-9a44-2f5f0c8e1d10",
    folder: "graphic-hoodie",
    name: "Graphic Hoodie",
    category: "Hoodies",
    description: "Choose your print, your color and your size. The print goes on the front of the hoodie.",
    price: "110.00",
    colors: ["Black", "Gray", "Navy", "Blue", "Green", "Maroon"],
    sizes: ["S", "M", "L", "XL", "XXL"],
    printed: true,
  },
];

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "prepared");
const LOCAL = "/api/media/local/";

// The same two places as src/lib/media.ts: the live site's file store, or a
// folder on this computer (development and tests).
async function store(folder: string, file: string) {
  const bytes = await readFile(path.join(HERE, folder, file));
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) {
    // (Not AbortSignal.timeout: the file store's own code takes that for a
    // fault on the way, and tries again.)
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort(), 30_000);
    try {
      const { url } = await put(`products/${folder}-${file}`, bytes, {
        access: "public",
        addRandomSuffix: true,
        contentType: "image/jpeg",
        token,
        abortSignal: stop.signal,
      });
      return url;
    } finally {
      clearTimeout(late);
    }
  }
  if (!process.env.MEDIA_LOCAL_DIR) throw new Error("File storage is not connected.");
  const name = `${randomUUID()}.jpg`;
  await mkdir(process.env.MEDIA_LOCAL_DIR, { recursive: true });
  await writeFile(path.join(process.env.MEDIA_LOCAL_DIR, name), bytes);
  return LOCAL + name;
}

async function forget(url: string) {
  if (url.startsWith(LOCAL)) await unlink(path.join(process.env.MEDIA_LOCAL_DIR!, url.slice(LOCAL.length)));
  else await del(url, { token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: AbortSignal.timeout(5_000) });
}

async function main() {
  const ssl = databaseSsl();
  const client = postgres(databaseUrl(), {
    ...(ssl && { ssl }),
    max: 1,
    prepare: false,
    // One query at a time: Supabase's pooler stops answering otherwise.
    max_pipeline: 1,
    connect_timeout: 30,
    onnotice: () => {},
  });
  const there = (one: Prepared, sql: postgres.Sql | postgres.TransactionSql) =>
    sql`select 1 from products where id = ${one.id} or lower(trim(name)) = lower(${one.name}) limit 1`;
  try {
    const [used] = await client`select 1 from users where role in ('admin', 'owner') and active limit 1`;
    if (!used) return;
    for (const one of PREPARED) {
      if ((await there(one, client)).length > 0) continue;
      const kept: string[] = [];
      try {
        const photos: { color: string; url: string; small: string }[] = [];
        for (const color of one.colors) {
          const file = color.toLowerCase().replace(/ /g, "-");
          const url = await store(one.folder, `${file}.jpg`);
          kept.push(url);
          const small = await store(one.folder, `${file}-small.jpg`);
          kept.push(small);
          photos.push({ color, url, small });
        }
        const made = await client.begin(async (tx) => {
          // (Two updates at the same moment: the second one waits here, then
          // finds the product.)
          await tx`select pg_advisory_xact_lock(hashtext('add-prepared'))`;
          if ((await there(one, tx)).length > 0) return false;
          const base = productCode(one.name);
          const taken = new Set((await tx`select sku from variants where sku like ${base + "%"}`).map((row) => row.sku as string));
          // Filed as the products of its kind already are ("Hoodie", "Hoodies").
          const kind = one.category.toLowerCase().replace(/s$/, "");
          const [like] = await tx`
            select category from products where lower(trim(category)) in (${kind}, ${kind + "s"})
            group by category order by count(*) desc, category limit 1`;
          await tx`insert into products ${tx({
            id: one.id,
            name: one.name,
            sku: base,
            category: (like?.category as string | undefined) ?? one.category,
            description: one.description,
            printed: one.printed,
          })}`;
          // Each a moment later than the one before: they are listed in the
          // order they are written here.
          const now = Date.now();
          const at = (n: number) => new Date(now + n);
          const pieces = one.colors.flatMap((color) => one.sizes.map((size) => ({ color, size })));
          await tx`insert into variants ${tx(
            pieces.map(({ color, size }, n) => {
              const wanted = skuFor(base, size, color);
              let sku = wanted;
              for (let again = 2; taken.has(sku); again++) sku = `${wanted}-${again}`;
              taken.add(sku);
              return { product_id: one.id, sku, size, color, price: one.price, created_at: at(n) };
            }),
          )}`;
          await tx`insert into product_media ${tx(
            photos.map((photo, n) => ({
              product_id: one.id,
              kind: "image",
              url: photo.url,
              thumb_url: photo.small,
              tag: n === 0 ? "Main photo" : "Gallery",
              color: photo.color,
              file_name: `${one.name}, ${photo.color}.jpg`,
              created_at: at(n),
            })),
          )}`;
          await tx`insert into audit_log ${tx({
            user_name: "System",
            area: "products",
            action: "product.created",
            subject: one.name,
            summary: `Added the product with ${pieces.length} sizes and colors and ${photos.length} photos. Its pieces and its cost are still to be typed in.`,
            product_id: one.id,
          })}`;
          return true;
        });
        if (made) {
          kept.length = 0;
          console.log(`Added ${one.name}.`);
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        console.error(`Could not add ${one.name}:`, err);
        // (The connection can be lost after it was saved and before the
        // answer came. Its photos stay then, and also when nobody can say.)
        const saved = await client`select 1 from products where id = ${one.id}`.catch(() => null);
        if (!saved || saved.length > 0) kept.length = 0;
        if (saved && saved.length > 0) continue;
        await client`insert into error_log ${client({
          path: "update",
          message: `${one.name} could not be added with its photos: ${why}`.slice(0, 500),
        })}`.catch(() => {});
      }
      // (Photos of a product that was not made after all.)
      await Promise.all(kept.map((url) => forget(url).catch(() => {})));
    }
  } finally {
    await client.end({ timeout: 5 });
  }
}

// (An update never waits longer than this for it.)
const guard = setTimeout(() => {
  console.error("Adding the prepared products took too long; the next update tries again.");
  process.exit(0);
}, 120_000);
main()
  .catch((err) => console.error("The prepared products could not be added:", err))
  .finally(() => clearTimeout(guard));
