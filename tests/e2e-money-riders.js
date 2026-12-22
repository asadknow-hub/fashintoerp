// Cash a rider did not collect, all the way: the refund of a returned order,
// a wrong answer taken back, an order that comes to nothing, what the rider
// typed when the connection fails, and what counts as money received. Run
// after tests/e2e-money.js, on the data the other suites leave behind (server
// on port 3000); it brings its own made-up data, takes it out again, and
// measures from whatever is there already.
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const BASE = "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
const sql = (query) =>
  execSync("PGPASSWORD=erp psql -h localhost -U erp fashinto -At -v ON_ERROR_STOP=1 -f -", { input: query })
    .toString()
    .trim();
const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const num = (text) => (/[−-]\s*AED/.test(text) ? -1 : 1) * Number(text.replace(/[^0-9.]/g, ""));
const near = (a, b) => Math.abs(a - b) < 0.005;
const cents = (value) => Math.round(value * 100) / 100;

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  // While the connection is cut on purpose, what the browser says about it is
  // no error.
  let cut = false;
  const watch = (page) => {
    page.setDefaultTimeout(20000);
    page.on("pageerror", (e) => !cut && errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && !cut && errors.push(m.text()));
    return page;
  };
  const signedIn = async (where, size = { width: 1280, height: 900 }) => {
    const token = `ridtest-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where ${where} and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: size });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };

  /* ---------- Made-up data ---------- */
  const wipe = `
    delete from rider_handovers where rider_name like 'Ridtest%';
    delete from orders where tracking_number like 'FO99310%';
    delete from customers where name = 'Rider Money Tester';
    delete from products where name = 'Ridtest Shirt';
    delete from users where email like 'ridtest.%@example.com';
  `;
  sql(`
    ${wipe}
    insert into customers (name, phone, city, area) values ('Rider Money Tester', '0500000089', 'Dubai', 'Deira');
    insert into users (name, email, password_hash, role, rider_fee) values
      ('Ridtest One', 'ridtest.one@example.com', 'x', 'rider', 10),
      ('Ridtest Two', 'ridtest.two@example.com', 'x', 'rider', 10);
    insert into products (name) values ('Ridtest Shirt');
    insert into variants (product_id, sku, price, stock) select id, 'RIDTEST-1', 100, 50 from products where name = 'Ridtest Shirt';
  `);
  // An order with a rider: on its way, or delivered (and returned, its piece
  // back in stock) with the cash that was taken.
  const order = (ref, who, cod, status = "shipped", cash = null) => {
    const done = status !== "shipped";
    const returned = status === "returned";
    sql(`
      with o as (
        insert into orders (customer_id, status, payment, cod_amount, total, tracking_number, rider_id, rider_name,
          country, city, area, street, portal_at, dispatched_at, delivered_at, returned_at, delivery_charge, return_charge, rider_cash, rider_short_reason)
        select c.id, '${status}', 'cod', ${cod}, ${cod}, '${ref}', u.id, u.name,
          'United Arab Emirates', 'Dubai', 'Deira', 'Street 1', now() - interval '2 days', now() - interval '1 day', ${done ? "now() - interval '1 hour'" : "null"},
          ${returned ? "now()" : "null"}, ${done ? 10 : "null"}, ${returned ? 5 : "null"}, ${cash ?? "null"}, ${cash !== null && cash < cod ? "'less'" : "null"}
        from customers c, users u where c.name = 'Rider Money Tester' and u.name = '${who}'
        returning id
      )
      insert into order_items (order_id, variant_id, quantity, unit_price, unit_cost, back_state, back_at)
      select o.id, (select id from variants where sku = 'RIDTEST-1'), 1, ${cod}, 40, ${returned ? "'stock', now()" : "null, null"} from o;
    `);
  };
  const of = (ref, what) => sql(`select ${what} from orders where tracking_number = '${ref}'`);
  const said = (ref) => of(ref, "cod_amount || '|' || rider_cash || '|' || coalesce(rider_short_decision, 'none') || '|' || coalesce(rider_short_amount, 0)");

  const boss = await signedIn("role = 'admin'");
  const main = boss.locator("main:visible");
  // The money of Reports, over all time.
  const report = async () => {
    await boss.goto(BASE + "/reports?period=all");
    await main.locator("[data-bridge]").waitFor();
    const line = async (name) => {
      const found = main.locator(`[data-sum="${name}"] dd`);
      return (await found.count()) ? num(await found.innerText()) : 0;
    };
    const got = {};
    for (const name of ["sales", "short", "net"]) got[name] = await line(name);
    // "Of the … delivered orders brought in, … is from orders already paid to you".
    const words = main.locator("[data-money-paid]");
    const paid = (await words.count()) ? /AED ([\d,.]+) is from orders already/.exec(await flat(words)) : null;
    got.paid = paid ? num(paid[1]) : 0;
    return got;
  };
  const steps = (was, now) => Object.fromEntries(Object.keys(now).map((key) => [key, cents(now[key] - was[key])]).filter(([, value]) => Math.abs(value) > 0.004));
  const line = (ref) => main.locator(`[data-missing="${ref}"]`);
  const decide = async (ref, answer) => {
    await boss.goto(BASE + "/riders");
    await line(ref).locator(`[data-missing-answer="${answer}"]`).click();
    const asked = await flat(boss.locator("[data-ask-text]"));
    await boss.locator("[data-ask-yes]").click();
    await line(ref).waitFor({ state: "detached" });
    return asked;
  };
  const open = async (ref) => {
    await boss.goto(BASE + "/orders/" + of(ref, "id"));
    await main.locator("[data-order-page]").waitFor();
  };
  const note = main.locator("[data-order-short]");
  const again = main.locator("[data-short-again]");
  const start = await report();

  /* ---------- A returned order the rider took too little for ---------- */
  {
    const ref = "FO9931001";
    order(ref, "Ridtest One", 200, "returned", 150);
    const now = await report();
    await open(ref);
    const settlement = main.locator("[data-order-return]");
    const result = async () => {
      const text = await flat(main.locator("[data-order-result]"));
      return (text.startsWith("Loss") ? -1 : 1) * num(text.replace(/^[^A]*/, ""));
    };
    const worked = await result();
    check("the order's result takes off the cash that is missing, the same as Reports", worked === -65 && steps(start, now).net === -65 && (await flat(main.locator("[data-result-missing]"))).includes("AED 50.00"), worked + " " + JSON.stringify(steps(start, now)));
    const before = await flat(settlement.locator("[data-refund-short]"));
    await settlement.locator('button:has-text("Mark as sent")').click();
    await boss.locator("[data-ask-yes]").click();
    const refused = settlement.locator('[role="alert"]');
    await refused.waitFor();
    check("refund: not sent while nobody said what the missing cash is", before.includes("The rider took AED 150.00 of AED 200.00") && (await flat(refused)).includes("The rider collected AED 150.00 of AED 200.00") && of(ref, "refund_sent_at is null") === "t", before + " | " + (await flat(refused)));

    await decide(ref, "owes");
    await open(ref);
    const after = await flat(settlement.locator("[data-refund-short]"));
    await settlement.locator('button:has-text("Mark as sent")').click();
    await boss.locator("[data-ask-yes]").click();
    await settlement.locator('button:has-text("Undo")').waitFor();
    check("refund: once it is decided it can be sent, and the page says to look at what was really paid", after.includes("the rider owes it to the office") && after.includes("Check what the customer really paid") && of(ref, "refund_sent_at is not null") === "t", after);

    // The answer was wrong: an Owner takes it back, on the returned order too.
    const staff = await signedIn("role = 'staff' and email not like 'ridtest%'");
    await staff.goto(BASE + "/orders/" + of(ref, "id"));
    const theirs = staff.locator("main:visible");
    await theirs.locator("[data-order-short]").waitFor();
    check("ask again: only for an Owner", (await again.count()) === 1 && (await theirs.locator("[data-short-again]").count()) === 0);
    await staff.context().close();
    const owed = said(ref);
    await again.click();
    const asked = await flat(boss.locator("[data-ask-text]"));
    await boss.locator("[data-ask-yes]").click();
    await again.waitFor({ state: "detached" });
    check("ask again: the rider owes it no more, and it is asked again", owed === "200.00|200.00|owes|50.00" && said(ref) === "200.00|150.00|none|0" && asked.includes("Ridtest One no longer owes the AED 50.00") && (await flat(note)).includes("AED 50.00 less than the COD"), [owed, said(ref), asked].join(" / "));
    check("ask again: it is in the activity log", sql(`select count(*) from audit_log where action = 'rider.short_reopened' and order_id = '${of(ref, "id")}' and summary like '%AED 50.00%Ridtest One owes it%'`) === "1");

    // A discount after the refund was sent: what was sent stays.
    await decide(ref, "discount");
    await open(ref);
    const sent = await flat(settlement);
    const end = await report();
    check("discount after the refund was sent: the refund stays what was sent, the loss stays the same", said(ref) === "150.00|150.00|discount|50.00" && of(ref, "refund_base") === "200.00" && sent.includes("Refund by bank transfer AED 200.00") && steps(start, end).net === -65, [said(ref), sent, JSON.stringify(steps(start, end))].join(" / "));
  }

  /* ---------- "Paid to us": kept when the cash changes, and taken back ---------- */
  {
    const ref = "FO9931002";
    order(ref, "Ridtest One", 200, "delivered", 150);
    const asked = await decide(ref, "paid");
    check("paid to us: the question says not to type it on Transactions as well", asked.includes("in the profit already") && asked.includes("Transactions"), asked);
    const stepsForm = boss.locator("[data-order-steps]:visible");
    const cash = stepsForm.locator('input[aria-label="Cash the rider collected"]');
    const edit = async () => {
      await open(ref);
      await main.locator('button:has-text("Change the steps or the delivery charge")').click();
      await cash.waitFor();
    };
    const save = async () => {
      await stepsForm.locator("button[type=submit]").click();
      await stepsForm.waitFor({ state: "detached" });
    };
    await edit();
    const quiet = await stepsForm.locator("[data-cash-short]").count();
    await cash.fill("140");
    const warns = await stepsForm.locator("[data-cash-short]").count();
    await save();
    check("actions: cash that is decided already is not said to go on the list; less cash is", quiet === 0 && warns === 1, quiet + " " + warns);
    await boss.goto(BASE + "/riders");
    const rest = await flat(line(ref));
    check("paid to us: with AED 10.00 less cash it stays, and only the AED 10.00 is asked about", said(ref) === "200.00|140.00|paid|50.00" && rest.includes("AED 10.00"), said(ref) + " / " + rest);
    await decide(ref, "discount");
    check("paid to us: it stays written down when the rest was a discount", said(ref) === "190.00|140.00|paid|50.00", said(ref));
    await open(ref);
    const words = await flat(note);
    await again.click();
    await boss.locator("[data-ask-yes]").click();
    await again.waitFor({ state: "detached" });
    check("ask again: a wrong \"Paid to us\" is taken back as well", words === "AED 50.00 of it was paid to the office another way" && said(ref) === "190.00|140.00|none|0" && (await flat(note)).includes("AED 50.00 less than the COD"), words + " / " + said(ref));
    await decide(ref, "paid");
  }

  /* ---------- The whole COD given as a discount, then the order is edited ---------- */
  {
    const ref = "FO9931003";
    order(ref, "Ridtest One", 120, "delivered", 0);
    await decide(ref, "discount");
    const was = await report();
    await open(ref);
    await main.locator('button[aria-label="Edit this order"]').click();
    const form = boss.locator("[data-edit-order]:visible");
    await form.waitFor();
    await form.locator("[name=instruction]").fill("Leave at the door");
    await form.locator('button:has-text("Save")').click();
    await form.waitFor({ state: "detached" });
    const edited = of(ref, "payment || '|' || cod_amount || '|' || instruction");
    await main.locator('[data-order-items] button:has-text("Edit items")').click();
    const box = boss.locator("[data-items-editor]:visible");
    await box.waitFor();
    await box.locator('button:has-text("Save items")').click();
    await box.waitFor({ state: "detached" });
    const items = of(ref, "payment || '|' || cod_amount");
    const now = await report();
    check("an order that came to nothing stays cash on delivery when it is edited, and brings in nothing", edited === "cod|0.00|Leave at the door" && items === "cod|0.00" && Object.keys(steps(was, now)).length === 0, [edited, items, JSON.stringify(steps(was, now))].join(" / "));
  }

  /* ---------- The rider's phone: what was typed stays when the saving fails ---------- */
  {
    const ref = "FO9931004";
    order(ref, "Ridtest One", 130);
    const phone = await signedIn("email = 'ridtest.one@example.com'", { width: 390, height: 844 });
    await phone.goto(BASE + "/rider");
    const card = phone.locator(`[data-rider-order="${ref}"]`);
    const money = card.locator('input[aria-label="Cash you collected"]');
    const typedNote = card.locator("[data-rider-short-note]");
    const send = card.locator("[data-rider-delivered-form] button[type=submit]");
    await card.locator("[data-rider-deliver]").click();
    await money.fill("100");
    await card.locator('[data-rider-short] input[value="less"]').check();
    await typedNote.fill("brings the rest on Sunday");
    const saving = (url) => url.pathname === "/rider";
    const block = (route) => (route.request().method() === "POST" ? route.abort() : route.continue());
    cut = true;
    await phone.route(saving, block);
    await send.click();
    await card.locator('text=Not saved. Check the connection and try again.').waitFor();
    const kept = [
      await money.inputValue(),
      await card.locator('[data-rider-short] input[value="less"]').isChecked(),
      await typedNote.inputValue(),
      of(ref, "status"),
    ].join("|");
    await phone.unroute(saving, block);
    cut = false;
    check("rider: when it could not be saved, the cash, the reason and the note are still there", kept === "100|true|brings the rest on Sunday|shipped", kept);
    await send.click();
    await phone.locator(`[data-rider-order="${ref}"][data-state="delivered"]:not([data-saving])`).waitFor();
    check("rider: and it is saved with the next tap", of(ref, "status || '|' || rider_cash || '|' || rider_short_reason || '|' || rider_short_note") === "delivered|100.00|less|brings the rest on Sunday", of(ref, "status || '|' || rider_cash"));
    await phone.context().close();
    await decide(ref, "discount");
  }

  /* ---------- Cash that is owed: Receive cash, Payouts, Reports, the rider's note ---------- */
  {
    const [first, second] = ["FO9931005", "FO9931006"];
    order(first, "Ridtest Two", 200, "delivered", 150);
    const was = await report();
    await decide(first, "owes");
    const box = boss.locator("[data-receive-form]");
    const holds = async () => num(await flat(main.locator('[data-rider-card="Ridtest Two"] [data-rider-holds]')));
    // (`less`: how much less than all of it the rider gives.)
    const receive = async (less) => {
      await boss.goto(BASE + "/riders");
      await main.locator('[data-rider-card="Ridtest Two"] [data-receive-cash]').click();
      await box.waitFor();
      const owed = box.locator(`[data-settle-order="${first}"] [data-settle-owes]`);
      const words = (await owed.count()) ? await flat(owed) : "";
      const amount = box.locator("[name=amount]");
      const all = Number(await amount.inputValue());
      await amount.fill((all - less).toFixed(2));
      await box.locator("button[type=submit]").click();
      await box.waitFor({ state: "detached" });
      await boss.keyboard.press("Escape");
      return { words, all };
    };
    const got = await receive(50);
    await boss.goto(BASE + "/riders");
    const left = await holds();
    check("receive cash: says that a part of it was not collected and is owed", got.all === 190 && got.words.includes("AED 50.00 of it was not collected") && got.words.includes("Leave the AED 200.00") && left === 50, JSON.stringify(got) + " " + left);
    const some = steps(was, await report());
    check("reports: what the rider still owes is not \"already paid to you\"", some.paid === 150, JSON.stringify(some));

    const phone = await signedIn("email = 'ridtest.two@example.com'", { width: 390, height: 844 });
    const told = async () => {
      await phone.goto(BASE + "/rider");
      await phone.locator("[data-rider-holds]").waitFor();
      const words = phone.locator("[data-rider-added]");
      return (await words.count()) ? await flat(words) : "";
    };
    const note1 = await told();
    check("rider: the note about the order stays while the money is still with them", note1.includes(`${first}: AED 50.00`), note1);

    // Payouts: a new delivery whose cash is still with the rider changes nothing there.
    const bank = main.locator("[data-bank]");
    const riders = async () => {
      await boss.goto(BASE + "/accounts/payouts");
      await bank.waitFor();
      return `${await flat(bank.locator('[data-line="riders"] dd'))}|${await flat(bank.locator('[data-line="riders-stock"] dd'))}`;
    };
    const before = await riders();
    order(second, "Ridtest Two", 60, "delivered", 60);
    const after = await riders();
    const more = steps(was, await report());
    check("payouts: a delivery whose cash is still with the rider is not taken as paid with the owed money", before === after && more.sales === 60 && more.paid === 150, [before, after, JSON.stringify(more)].join(" / "));
    const note2 = await told();
    check("rider: a new delivery does not change the note", note2 === note1, note2);

    // All of it is given.
    const rest = await receive(0);
    const none = await told();
    const all = steps(was, await report());
    check("once all is given: it is money received, and the note is gone", rest.all === 100 && none === "" && all.paid === 260 && near(num((await riders()).split("|")[0]), num(before.split("|")[0]) + 100), [rest.all, none, JSON.stringify(all), before].join(" / "));
    await phone.context().close();
  }

  // Left as found.
  sql(wipe);
  const end = await report();
  check("everything taken out again: Reports is back to where it was", Object.keys(steps(start, end)).length === 0, JSON.stringify(steps(start, end)));
  check("no problems recorded on the server", sql("select count(*) from error_log where at > now() - interval '3 minutes'") === "0", sql("select message from error_log order by at desc limit 1"));
  check("no browser errors", errors.length === 0, errors.slice(0, 4).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("CRASH", e);
  process.exit(2);
});
