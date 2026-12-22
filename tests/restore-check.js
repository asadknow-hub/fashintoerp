// The way back from a safety copy (scripts/restore.ts): run last, on the
// data the other suites leave behind (server on port 3000).
//
// It takes a real copy through the Download backup button's own address,
// locks it the way the automatic copies are locked, loads it into a second,
// empty database, and sets every row of every table against the first one.
// Then it starts the system on that second database and signs in.
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const postgres = require("postgres").default;

const BASE = process.env.BASE ?? "http://localhost:3000";
const SECOND = "http://localhost:3009";
const HERE = "postgres://erp:erp@127.0.0.1:5432/fashinto";
const THERE = "postgres://erp:erp@127.0.0.1:5432/fashinto_restore";
const ROOT = path.join(__dirname, "..");
const OUT = path.join(__dirname, "shots");
// What a copy leaves out on purpose: who is signed in, wrong tries,
// the error list, where riders are right now, numbers held for a moment.
const NOT_COPIED = ["sessions", "login_attempts", "error_log", "rider_places", "shipper_ref_claims", "shopify_events", "shopify_jobs"];

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
const run = (args, env) =>
  spawnSync("npx", ["tsx", ...args], { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 240_000 });

// A copy is text, where a moment keeps three digits after the second; the
// database keeps six. Two moments are the same when they agree that far.
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:\d{2})?|Z)?$/;
const plain = (value) => {
  if (typeof value === "string" && MOMENT.test(value)) {
    return value.replace(/(\.\d+)?([+-]\d{2}(:\d{2})?|Z)?$/, (_, part = "", zone = "") => `.${(part.slice(1) + "000").slice(0, 3)}${zone}`);
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, plain(value[key])]));
  }
  return value;
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const here = postgres(HERE, { max: 1, onnotice: () => {} });
  let there = null;
  let second = null;
  let browser = null;
  const token = `restore-${crypto.randomBytes(24).toString("hex")}`;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  try {
    // 1. A real copy, as the button gives it.
    await here`insert into sessions (token_hash, user_id, expires_at)
      select ${hash}, id, now() + interval '1 day' from users where role = 'admin' and active order by created_at limit 1`;
    const answer = await fetch(BASE + "/api/backup", { method: "POST", headers: { cookie: `session=${token}` } });
    const text = await answer.text();
    const file = path.join(OUT, "restore-copy.json");
    fs.writeFileSync(file, text);
    const copy = JSON.parse(text);
    const tables = Object.keys(copy.tables);
    check("restore: the button gives a copy with tables in it", answer.status === 200 && tables.length > 30 && copy.tables.orders.length > 0, `${answer.status}, ${tables.length} tables`);

    // No table is forgotten: each is in the copy, or left out on purpose.
    const all = (await here`select tablename from pg_tables where schemaname = 'public'`).map((row) => row.tablename);
    const forgotten = all.filter((table) => !tables.includes(table) && !NOT_COPIED.includes(table));
    check("restore: every table is in the copy, or left out on purpose", forgotten.length === 0, forgotten.join(", "));
    check("restore: no password is in the copy", !/"passwordHash"|"recoveryHash"|scrypt\$/.test(text));

    // The same copy as the nightly ones are kept: packed small, then locked.
    const secret = "made-up-token-for-this-test";
    const lock = (key) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", crypto.createHash("sha256").update("erp safety copy v1:" + key).digest(), iv);
      const locked = Buffer.concat([cipher.update(zlib.gzipSync(Buffer.from(text))), cipher.final()]);
      return Buffer.concat([Buffer.from("ERPC1"), iv, cipher.getAuthTag(), locked]);
    };
    const lockedFile = path.join(OUT, "restore-copy.json.gz.enc");
    fs.writeFileSync(lockedFile, lock(secret));

    // 2. A second database, with this version's tables and nothing in them.
    await here.unsafe("drop database if exists fashinto_restore");
    await here.unsafe("create database fashinto_restore");
    const migrated = run(["scripts/migrate.ts"], { DATABASE_URL: THERE });
    there = postgres(THERE, { max: 1, onnotice: () => {} });
    const [{ n: made }] = await there`select count(*)::int as n from pg_tables where schemaname = 'public'`;
    check("restore: a new database gets its tables", migrated.status === 0 && made === all.length, (migrated.stderr || "").slice(-300));

    // 3. What it refuses.
    const noKey = run(["scripts/restore.ts", lockedFile], { DATABASE_URL: THERE, BLOB_READ_WRITE_TOKEN: "" });
    check("restore: a locked copy without its key is refused", noKey.status !== 0 && /locked/.test(noKey.stderr), noKey.stderr.slice(-300));
    const wrongKey = run(["scripts/restore.ts", lockedFile], { DATABASE_URL: THERE, BLOB_READ_WRITE_TOKEN: "another-token" });
    check("restore: a locked copy with the wrong key is refused", wrongKey.status !== 0 && /another one/.test(wrongKey.stderr), wrongKey.stderr.slice(-300));
    const notOne = path.join(OUT, "restore-not-a-copy.json");
    fs.writeFileSync(notOne, JSON.stringify({ hello: "there" }));
    const junk = run(["scripts/restore.ts", notOne], { DATABASE_URL: THERE });
    check("restore: a file that is no copy is refused", junk.status !== 0 && /not a safety copy/.test(junk.stderr), junk.stderr.slice(-300));
    const before = await here`select (select count(*)::int from orders) as orders, (select count(*)::int from audit_log) as audit`;
    const overLive = run(["scripts/restore.ts", file], { DATABASE_URL: HERE });
    const after = await here`select (select count(*)::int from orders) as orders, (select count(*)::int from audit_log) as audit`;
    check(
      "restore: a database with data in it is refused, and left as it was",
      overLive.status !== 0 && /already holds data/.test(overLive.stderr) && JSON.stringify(before) === JSON.stringify(after),
      overLive.stderr.slice(-300),
    );
    const [{ n: still }] = await there`select count(*)::int as n from users`;
    check("restore: nothing was loaded by any of those", still === 0, String(still));

    // 4. The copy goes in.
    const loaded = run(["scripts/restore.ts", lockedFile], { DATABASE_URL: THERE, BLOB_READ_WRITE_TOKEN: secret });
    check("restore: the locked copy loads", loaded.status === 0 && /^Done\./m.test(loaded.stdout), (loaded.stderr || loaded.stdout).slice(-600));
    const password = (/Temporary password: (\S+)/.exec(loaded.stdout) ?? [])[1] ?? "";

    // 5. Every row of every table, against the database it came from.
    const keyOf = new Map(
      (
        await here`select t.relname as "table",
          array(select a.attname::text from pg_attribute a where a.attrelid = i.indrelid and a.attnum = any(i.indkey)) as columns
          from pg_index i join pg_class t on t.oid = i.indrelid
          where i.indisprimary and t.relnamespace = 'public'::regnamespace`
      ).map((row) => [row.table, row.columns]),
    );
    let rows = 0;
    const wrong = [];
    for (const table of tables) {
      const read = async (db) => {
        const found = new Map();
        for (const { row } of await db.unsafe(`select to_jsonb(t) as row from "${table}" t`)) {
          if (table === "users") {
            // Passwords are never in a copy; when someone was last seen
            // matters for an hour. Anything else about a person has to be.
            delete row.password_hash;
            delete row.recovery_hash;
            delete row.last_seen_at;
          }
          // (Noted on the first database only after the copy was read.)
          if (table === "settings") delete row.last_backup_at;
          const key = (keyOf.get(table) ?? []).map((column) => row[column]).join("|") || JSON.stringify(plain(row));
          found.set(key, JSON.stringify(plain(row)));
        }
        return found;
      };
      const first = await read(here);
      const then = await read(there);
      if (table === "audit_log") {
        // (So was the line that says this very copy was downloaded.)
        const [{ id }] = await here`select id from audit_log where action = 'settings.backup' order by at desc limit 1`;
        if (!then.has(id)) first.delete(id);
      }
      rows += then.size;
      const differs = [...first.keys()].filter((key) => first.get(key) !== then.get(key));
      if (first.size !== then.size || differs.length > 0) {
        const one = differs[0];
        wrong.push(`${table}: ${first.size} rows before, ${then.size} after` + (one ? `; first difference ${first.get(one)} / ${then.get(one)}`.slice(0, 700) : ""));
      }
    }
    check(`restore: every row of every table is back as it was (${tables.length} tables, ${rows} rows)`, wrong.length === 0 && rows > 500, wrong.join(" ## "));
    for (const table of ["orders", "order_items", "customers", "variants", "stock_movements", "audit_log", "rider_runs", "rider_handovers", "users", "prints"]) {
      const [{ n }] = await there.unsafe(`select count(*)::int as n from "${table}"`);
      check(`restore: ${table} came back with rows in it`, n > 0 && n === copy.tables[table].length, `${n} / ${copy.tables[table].length}`);
    }
    const leftOut = [];
    for (const table of NOT_COPIED) {
      const [{ n }] = await there.unsafe(`select count(*)::int as n from "${table}"`);
      if (n !== 0) leftOut.push(table);
    }
    check("restore: what a copy leaves out starts empty", leftOut.length === 0, leftOut.join(", "));

    // 6. The database is whole again, not only full.
    const [{ n: off }] = await there`select count(*)::int as n from pg_trigger where not tgisinternal and tgenabled <> 'O'`;
    const [{ n: on }] = await there`select count(*)::int as n from pg_trigger where not tgisinternal`;
    check("restore: what the database does by itself is switched on again", off === 0 && on > 0, `${off} off of ${on}`);
    const behind = [];
    const counted = await there`select table_name as "table", column_name as "column" from information_schema.columns
      where table_schema = 'public' and (is_identity = 'YES' or column_default like 'nextval(%')`;
    for (const { table, column } of counted) {
      const [{ top }] = await there.unsafe(`select coalesce(max("${column}"), 0)::bigint as top from "${table}"`);
      const [{ next }] = await there.unsafe(`select nextval(pg_get_serial_sequence('public."${table}"', '${column}'))::bigint as next`);
      // (A table with nothing in it starts where a new database starts.)
      if (BigInt(top) > BigInt(0) ? BigInt(next) !== BigInt(top) + BigInt(1) : BigInt(next) < BigInt(1)) behind.push(`${table}.${column}: ${top} then ${next}`);
    }
    check("restore: order numbers and the like count on from the highest", counted.length >= 3 && behind.length === 0, behind.join(", "));

    // 7. Who can sign in.
    const people = await there`select email, role, active, password_hash as hash, recovery_hash as recovery from users`;
    const fits = (hashed) => {
      const [, salt, key] = hashed.split("$");
      return crypto.scryptSync(password, Buffer.from(salt, "hex"), 64).toString("hex") === key;
    };
    const runners = people.filter((one) => (one.role === "admin" || one.role === "owner") && one.active);
    const others = people.filter((one) => !runners.includes(one));
    check(
      "restore: the temporary password opens the System Admin's and the Owners' accounts only",
      password.length >= 12 && runners.length > 0 && others.length > 0 && runners.every((one) => fits(one.hash)) && others.every((one) => one.hash.startsWith("scrypt$") && !fits(one.hash)),
      `${runners.length} / ${others.length}`,
    );
    check("restore: every one of them is named with the password", runners.every((one) => loaded.stdout.includes(one.email)));
    check("restore: no recovery code comes back", people.every((one) => one.recovery === null));

    // 8. The system itself, on the second database.
    second = spawn("npx", ["next", "start", "-p", "3009"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: THERE }, stdio: "ignore", detached: true });
    for (let tries = 0; tries < 40; tries++) {
      const up = await fetch(SECOND + "/login").then((r) => r.ok, () => false);
      if (up) break;
      await new Promise((done) => setTimeout(done, 500));
    }
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const boss = runners.find((one) => one.role === "admin") ?? runners[0];
    await page.goto(SECOND + "/login");
    await page.fill("[name=email]", boss.email);
    await page.fill("[name=password]", password);
    await page.click('button:has-text("Sign in")');
    await page.waitForURL(SECOND + "/", { timeout: 20_000 }).catch(() => {});
    check("restore: the temporary password signs in on the loaded database", page.url() === SECOND + "/", page.url());
    const [newest] = await there`select id, tracking_number as code from orders order by created_at desc limit 1`;
    await page.goto(SECOND + "/orders/" + newest.id);
    const seen = await page.locator(`main:visible >> text=${newest.code}`).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    check("restore: the orders are there to see", seen, newest.code);
    await page.goto(SECOND + "/inventory");
    const [item] = await there`select name from products order by created_at limit 1`;
    const stocked = await page.locator(`main:visible >> text=${item.name}`).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    check("restore: so is the stock", stocked, item.name);
    check("restore: no page of it broke", errors.length === 0, errors.join(" | ").slice(0, 400));

    // 9. A second time over the same database is refused.
    const peopleBefore = await there`select count(*)::int as n from users`;
    const twice = run(["scripts/restore.ts", file], { DATABASE_URL: THERE });
    const peopleAfter = await there`select count(*)::int as n from users`;
    check("restore: loading a second time is refused", twice.status !== 0 && /already holds data/.test(twice.stderr) && peopleBefore[0].n === peopleAfter[0].n, twice.stderr.slice(-300));
  } catch (err) {
    console.log("CRASH " + (err && err.stack ? err.stack : err));
    results.push({ name: "crash", ok: false });
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (second) {
      try {
        process.kill(-second.pid);
      } catch {}
    }
    await here`delete from sessions where token_hash = ${hash}`.catch(() => {});
    if (there) await there.end().catch(() => {});
    // The second database and the copies go: a copy holds every name and number.
    await new Promise((done) => setTimeout(done, 1500));
    await here.unsafe("drop database if exists fashinto_restore with (force)").catch((err) => console.log("FAIL restore: tidy up — " + err.message));
    await here.end().catch(() => {});
    for (const name of ["restore-copy.json", "restore-copy.json.gz.enc", "restore-not-a-copy.json"]) fs.rmSync(path.join(OUT, name), { force: true });
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
