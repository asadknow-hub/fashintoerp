// Loads a safety copy back into an EMPTY database: the way back if the
// database is ever lost or spoiled. See docs/restore.md for the whole walk.
//
//   DATABASE_URL=<the new, empty database> npx tsx scripts/restore.ts <copy>
//
// <copy> is the file from Settings → Download backup (erp-backup-….json), or
// an automatic copy from the file storage (….json.gz.enc; that one also
// needs BLOB_READ_WRITE_TOKEN, the key it is locked with).
//
// What it does, all of it or nothing (one transaction):
//   - refuses a database that already holds data, so it can never be run
//     over the live one by mistake;
//   - puts every table of the copy back, each row with its own id, number
//     and dates;
//   - lets the order numbers and the like count on from where they were;
//   - gives the System Admin and the Owners one temporary password, shown
//     at the end (passwords are not in a copy, on purpose). Everyone else
//     gets a new password from an Owner on the Staff page;
//   - counts every table against the copy before it says "done".
import { createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { databaseSsl, databaseUrl } from "../src/db/url";

type Row = Record<string, unknown>;

// Tables that are not empty in a new database: `npm run db:migrate` fills them.
const MADE_BY_UPDATE = ["prints"];
type Copy = { takenAt?: string; takenBy?: string; formatVersion?: number; tables: Record<string, Row[]> };

class Stop extends Error {}

// What drizzle/0082_damage_cost.sql did to the stock there was: damaged and
// lost pieces keep what they had cost, and the ones that no longer counted
// are put back as such. (Read from there, so that the two are the same.)
const damageKept = () =>
  readFileSync(new URL("../drizzle/0082_damage_cost.sql", import.meta.url), "utf8")
    .split("--> statement-breakpoint")
    .slice(1);

// The copy as text, whichever of the three shapes the file has.
function open(path: string): Copy {
  let file = readFileSync(path);
  if (file.subarray(0, 5).toString() === "ERPC1") {
    const secret = process.env.BLOB_READ_WRITE_TOKEN;
    if (!secret) {
      throw new Stop("This is an automatic copy: it is locked. Give the file storage's token as BLOB_READ_WRITE_TOKEN.");
    }
    const key = createHash("sha256").update("erp safety copy v1:" + secret).digest();
    const opener = createDecipheriv("aes-256-gcm", key, file.subarray(5, 17));
    opener.setAuthTag(file.subarray(17, 33));
    try {
      file = Buffer.concat([opener.update(file.subarray(33)), opener.final()]);
    } catch {
      throw new Stop("This copy can't be opened with that token: it was locked with another one.");
    }
  }
  if (file[0] === 0x1f && file[1] === 0x8b) file = gunzipSync(file);
  let copy: Copy;
  try {
    copy = JSON.parse(file.toString("utf8"));
  } catch {
    throw new Stop("This file is not a safety copy (it can't be read).");
  }
  if (!copy || typeof copy !== "object" || !copy.tables || typeof copy.tables !== "object") {
    throw new Stop("This file is not a safety copy (it holds no tables).");
  }
  if (copy.formatVersion !== undefined && copy.formatVersion !== 1) {
    throw new Stop(`This copy is of a newer kind (${copy.formatVersion}) than this tool knows.`);
  }
  return copy;
}

// A copy names its fields as the app does ("trackingNumber"); the database
// has its own names for them ("tracking_number").
function columnNames() {
  const names = new Map<string, Map<string, string>>();
  for (const one of Object.values(schema)) {
    if (!is(one, PgTable)) continue;
    names.set(
      getTableName(one),
      new Map(Object.entries(getTableColumns(one)).map(([field, column]) => [field, column.name])),
    );
  }
  return names;
}

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
// (The same as the app's own: src/lib/auth.ts.)
async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return ["scrypt", salt.toString("hex"), hash.toString("hex")].join("$");
}
// Letters and digits that are hard to mix up when written down.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const temporaryPassword = () =>
  [...randomBytes(12)]
    .map((byte) => ALPHABET[byte % ALPHABET.length])
    .join("")
    .replace(/(.{4})(?=.)/g, "$1-");

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

// Rows by the piece, so no single question to the database is too big.
function* pieces(rows: Row[]) {
  let piece: Row[] = [];
  let size = 0;
  for (const row of rows) {
    const length = JSON.stringify(row).length;
    if (piece.length > 0 && (piece.length >= 2000 || size + length > 4_000_000)) {
      yield piece;
      piece = [];
      size = 0;
    }
    piece.push(row);
    size += length;
  }
  if (piece.length > 0) yield piece;
}

async function main() {
  const [path] = process.argv.slice(2);
  if (!path) {
    throw new Stop("Usage: DATABASE_URL=<the new, empty database> npx tsx scripts/restore.ts <copy file>");
  }
  const copy = open(path);
  const names = columnNames();

  const ssl = databaseSsl();
  const client = postgres(databaseUrl(), {
    ...(ssl && { ssl }),
    max: 1,
    prepare: false,
    max_pipeline: 1,
    connect_timeout: 30,
    onnotice: () => {},
  });

  try {
    // The tables have to be there already, as this version of the system
    // makes them.
    const journal = JSON.parse(readFileSync("./drizzle/meta/_journal.json", "utf8")) as { entries: unknown[] };
    const applied = await client
      .unsafe("select count(*)::int as n from drizzle.__drizzle_migrations")
      .catch(() => null);
    if (!applied || applied[0].n < journal.entries.length) {
      throw new Stop("This database has no tables yet (or old ones). Run `npm run db:migrate` on it first, then this again.");
    }

    const columns = await client<
      { table: string; column: string; nullable: boolean; identity: boolean; made: boolean; counted: boolean }[]
    >`
      select table_name as "table", column_name as "column", is_nullable = 'YES' as nullable,
        is_identity = 'YES' as identity, is_generated = 'ALWAYS' as made,
        (is_identity = 'YES' or coalesce(column_default, '') like 'nextval(%') as counted
      from information_schema.columns where table_schema = 'public'`;
    const inDatabase = new Map<string, (typeof columns)[number][]>();
    for (const one of columns) inDatabase.set(one.table, [...(inDatabase.get(one.table) ?? []), one]);

    const links = await client<{ table: string; to: string; columns: string[] }[]>`
      select t.relname as "table", r.relname as "to",
        array(select a.attname::text from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey)) as columns
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_class r on r.oid = c.confrelid
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
    const keys = await client<{ table: string; columns: string[] }[]>`
      select t.relname as "table",
        array(select a.attname::text from pg_attribute a where a.attrelid = i.indrelid and a.attnum = any(i.indkey)) as columns
      from pg_index i join pg_class t on t.oid = i.indrelid
      where i.indisprimary and t.relnamespace = 'public'::regnamespace`;
    const keyOf = new Map(keys.map((one) => [one.table, one.columns]));

    const inCopy = Object.keys(copy.tables);
    const unknown = inCopy.filter((table) => !inDatabase.has(table));
    const tables = inCopy.filter((table) => inDatabase.has(table));
    for (const table of tables) {
      if (!Array.isArray(copy.tables[table])) throw new Stop(`This file is not a safety copy ("${table}" is no list).`);
    }

    // Never over data that is already there. (The first prints are put in
    // by the update itself: those are no data of anybody, and make room for
    // the ones of the copy below.)
    const full: string[] = [];
    for (const table of tables) {
      if (MADE_BY_UPDATE.includes(table)) continue;
      const [{ some }] = await client.unsafe(`select exists (select 1 from ${quoted(table)}) as some`);
      if (some) full.push(table);
    }
    if (full.length > 0) {
      throw new Stop(
        `This database already holds data (${full.slice(0, 6).join(", ")}${full.length > 6 ? ", …" : ""}). ` +
          "A copy is only loaded into an empty database: make a new one, run `npm run db:migrate` on it, and point DATABASE_URL at that. Nothing was changed.",
      );
    }

    // The rows, with the database's own names for their fields.
    const rowsOf = new Map<string, Row[]>();
    const filled = new Map<string, string[]>();
    for (const table of tables) {
      const fields = names.get(table) ?? new Map<string, string>();
      const real = new Map((inDatabase.get(table) ?? []).map((one) => [one.column, one]));
      const used = new Set<string>();
      const rows = copy.tables[table].map((row) => {
        const out: Row = {};
        for (const [field, value] of Object.entries(row)) {
          const column = fields.get(field) ?? field;
          const known = real.get(column);
          // (A field this version no longer has, or works out by itself.)
          if (!known || known.made) continue;
          out[column] = value;
          used.add(column);
        }
        return out;
      });
      rowsOf.set(table, rows);
      filled.set(table, [...used]);
    }

    // Passwords are not in a copy. The people who run the system get one
    // temporary password; nobody else can sign in until an Owner gives
    // them a new one.
    const password = temporaryPassword();
    const firstIn: string[] = [];
    if (rowsOf.has("users")) {
      const forRunners = await hashPassword(password);
      for (const user of rowsOf.get("users")!) {
        const runs = (user.role === "admin" || user.role === "owner") && user.active !== false;
        user.password_hash = runs ? forRunners : await hashPassword(randomBytes(32).toString("hex"));
        if (runs) firstIn.push(String(user.email));
      }
      if (!filled.get("users")!.includes("password_hash")) filled.get("users")!.push("password_hash");
    }

    // The order to fill the tables in: one that points at another comes
    // after it. Where two point at each other (or one at itself), the
    // pointer that may be empty is left empty at first and filled in at the
    // end, when both are there.
    const mustBeSet = new Set(columns.filter((one) => !one.nullable).map((one) => `${one.table}.${one.column}`));
    const waiting = new Set(tables);
    const order: { table: string; later: string[] }[] = [];
    while (waiting.size > 0) {
      let best: { table: string; later: string[] } | null = null;
      for (const table of waiting) {
        const open = links.filter((link) => link.table === table && waiting.has(link.to));
        if (open.some((link) => link.to !== table && link.columns.some((column) => mustBeSet.has(`${table}.${column}`)))) {
          continue;
        }
        const later = [...new Set(open.flatMap((link) => link.columns))].filter((column) =>
          filled.get(table)!.includes(column),
        );
        if (later.some((column) => mustBeSet.has(`${table}.${column}`))) continue;
        if (!best || later.length < best.later.length) best = { table, later };
      }
      if (!best) throw new Stop(`The tables point at each other in a way this tool can't untie: ${[...waiting].join(", ")}.`);
      order.push(best);
      waiting.delete(best.table);
    }

    const counts: string[] = [];
    await client.begin(async (tx) => {
      // What the database does by itself when a row changes (writing a
      // rider's history as orders move, say) is switched off meanwhile:
      // that history is in the copy too, and would be written twice.
      for (const table of tables) await tx.unsafe(`alter table ${quoted(table)} disable trigger user`);

      for (const table of tables) {
        if (MADE_BY_UPDATE.includes(table)) await tx.unsafe(`delete from ${quoted(table)}`);
      }

      for (const { table, later } of order) {
        const rows = rowsOf.get(table)!;
        const list = filled.get(table)!;
        if (rows.length === 0 || list.length === 0) continue;
        const own = (inDatabase.get(table) ?? []).some((one) => one.identity && list.includes(one.column));
        const cols = list.map(quoted).join(", ");
        for (const piece of pieces(rows)) {
          const now = later.length === 0 ? piece : piece.map((row) => ({ ...row, ...Object.fromEntries(later.map((column) => [column, null])) }));
          await tx.unsafe(
            `insert into ${quoted(table)} (${cols})${own ? " overriding system value" : ""}
             select ${cols} from jsonb_populate_recordset(null::${quoted(table)}, $1::text::jsonb)`,
            [JSON.stringify(now)],
          );
        }
      }

      // The pointers that were left empty.
      for (const { table, later } of order) {
        if (later.length === 0) continue;
        const key = keyOf.get(table);
        if (!key || key.length === 0) throw new Stop(`"${table}" has nothing to tell its rows apart by.`);
        const rows = rowsOf
          .get(table)!
          .filter((row) => later.some((column) => row[column] !== null && row[column] !== undefined))
          .map((row) => Object.fromEntries([...key, ...later].map((column) => [column, row[column] ?? null])));
        for (const piece of pieces(rows)) {
          await tx.unsafe(
            `update ${quoted(table)} t set ${later.map((column) => `${quoted(column)} = r.${quoted(column)}`).join(", ")}
             from jsonb_populate_recordset(null::${quoted(table)}, $1::text::jsonb) r
             where ${key.map((column) => `t.${quoted(column)} = r.${quoted(column)}`).join(" and ")}`,
            [JSON.stringify(piece)],
          );
        }
      }

      // Numbers the database gives out itself (order numbers, payment
      // numbers) count on from the highest one there is.
      for (const one of columns) {
        if (!one.counted || !tables.includes(one.table)) continue;
        // (A table with nothing in it keeps its own first number.)
        await tx.unsafe(
          `select setval(pg_get_serial_sequence($1, $2), max(${quoted(one.column)}))
           from ${quoted(one.table)} having max(${quoted(one.column)}) is not null`,
          [`public.${quoted(one.table)}`, one.column],
        );
      }

      for (const table of tables) await tx.unsafe(`alter table ${quoted(table)} enable trigger user`);

      // Every table against the copy, before anything is kept.
      for (const table of tables) {
        const [{ n }] = await tx.unsafe(`select count(*)::int as n from ${quoted(table)}`);
        const meant = copy.tables[table].length;
        if (n !== meant) throw new Stop(`"${table}" holds ${n} rows where the copy has ${meant}. Nothing was kept.`);
        if (meant > 0) counts.push(`${table} ${meant}`);
      }

      // A copy from before Marketing Spend held the whole marketing total
      // still has the one that was typed on Payouts: what it has beyond the
      // products goes to the line of general ads, as it did when the system
      // itself moved to that (drizzle/0079_money_once.sql).
      if (tables.includes("settings") && tables.includes("marketing_spend")) {
        await tx.unsafe(`
          with was as (
            select s.marketing_total - coalesce((select sum(m.amount) from marketing_spend m), 0) as rest,
              coalesce(
                (select (max(a.at) at time zone s.timezone)::date from audit_log a where a.action = 'payout.marketing'),
                (now() at time zone s.timezone)::date
              ) as day
            from settings s where s.marketing_total > 0 limit 1
          ), made as (
            insert into marketing_spend (product_id, amount, updated_by_name)
            select null, rest, 'Typed on Payouts' from was where rest >= 0.01
            on conflict do nothing
            returning id, amount
          )
          insert into marketing_spend_log (spend_id, day, before, after, user_name)
          select made.id, was.day, 0, made.amount, 'Typed on Payouts' from made, was`);
        await tx.unsafe("update settings set marketing_total = 0 where marketing_total <> 0");
      }
      // …and one from before a salary was for a month gets the months the
      // same way.
      if (tables.includes("salary_payments") && tables.includes("users")) {
        await tx.unsafe(`
          update salary_payments s set month = one.month,
            month_done = one.month < one.now or coalesce(s.amount >= one.salary, true)
          from (
            select x.id, u.salary, to_char(
              case when extract(day from x.day) <= 10 and (u.pay_day >= 20 or u.pay_day <= 10)
                and (u.start_date is null or u.start_date < date_trunc('month', x.day))
              then x.day - interval '1 month' else x.day end, 'YYYY-MM') as month,
              to_char(now() at time zone coalesce((select t.timezone from settings t limit 1), 'UTC'), 'YYYY-MM') as now
            from salary_payments x left join users u on u.id = x.user_id
          ) one
          where one.id = s.id and s.kind = 'salary' and s.month is null`);
      }
      // …and one from before a damaged piece kept its cost, the same as the
      // update of the database did (drizzle/0082).
      if (tables.includes("stock_movements") && !copy.tables.stock_movements.some((row) => "unitCost" in row)) {
        for (const step of damageKept()) await tx.unsafe(step);
      }
    });

    const rows = tables.reduce((sum, table) => sum + copy.tables[table].length, 0);
    console.log(`Done. ${rows} rows in ${counts.length} tables are back` + (copy.takenAt ? `, as they were on ${copy.takenAt}.` : "."));
    console.log(counts.join(", "));
    const empty = [...inDatabase.keys()].filter((table) => !inCopy.includes(table)).sort();
    if (empty.length > 0) console.log(`Not in a copy, so empty now (sign-ins and the like): ${empty.join(", ")}.`);
    if (unknown.length > 0) console.log(`In the copy, but this version has no such table (left out): ${unknown.join(", ")}.`);
    if (firstIn.length > 0) {
      console.log("");
      console.log(`Temporary password: ${password}`);
      console.log(`It lets these people in: ${firstIn.join(", ")}.`);
      console.log("Change it at once in Settings. Everyone else gets a new password from an Owner on the Staff page.");
    } else {
      console.log("No System Admin or Owner is in this copy: nobody can sign in.");
    }
    console.log("Photos and videos are not in a copy: they stay in the file storage, where their addresses still point.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  if (err instanceof Stop) console.error(err.message);
  else console.error("The copy could not be loaded. Nothing was changed.\n", err);
  process.exit(1);
});
