// Money counted once: one total for ads, payouts matched to the bills and
// salaries they paid, salaries by month, the owners' own money, and cash a
// rider did not collect. Run after the other suites, on the data they leave
// behind (server on port 3000); it brings its own made-up data, takes it out
// again, and measures from whatever is there already.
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
  const watch = (page) => {
    page.setDefaultTimeout(20000);
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return page;
  };
  const signedIn = async (where, size = { width: 1280, height: 900 }) => {
    const token = `money-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where ${where} and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: size });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };

  /* ---------- Made-up data ---------- */
  const wipe = `
    delete from salary_payments where staff_name like 'Montest%';
    delete from payout_draws where note like 'MONTEST%';
    delete from transactions where purpose like 'MONTEST%';
    delete from delivery_receipts where invoice_no like 'MONTEST%';
    delete from rider_handovers where rider_name = 'Montest Rider';
    delete from orders where tracking_number like 'FOMON%';
    delete from customers where name = 'Money Tester';
    delete from stock_purchases where note like 'MONTEST%';
    delete from marketing_spend where product_id in (select id from products where name = 'Montest Shirt');
    delete from products where name = 'Montest Shirt';
    delete from users where email like 'montest.%@example.com';
    delete from delivery_companies where name = 'Montest Express';
  `;
  // (A run that stopped half way left them behind: what it kept is put back first.)
  if (sql("select to_regclass('keep_spend') is not null") === "t") {
    sql("delete from marketing_spend; insert into marketing_spend select * from keep_spend; insert into marketing_spend_log select * from keep_spend_log; drop table keep_spend, keep_spend_log");
  }
  sql(`
    ${wipe}
    create table keep_spend as select * from marketing_spend;
    create table keep_spend_log as select * from marketing_spend_log;
    delete from marketing_spend;
    insert into customers (name, phone) values ('Money Tester', '0500000088');
    insert into delivery_companies (name, rate) values ('Montest Express', 20);
    insert into users (name, email, password_hash, role, rider_fee) values ('Montest Rider', 'montest.rider@example.com', 'x', 'rider', 10);
    insert into users (name, email, password_hash, role, salary, pay_day, start_date) values
      ('Montest One', 'montest.one@example.com', 'x', 'staff', 3000, 31, date_trunc('month', now())::date),
      ('Montest Two', 'montest.two@example.com', 'x', 'staff', 2000, 31, date_trunc('month', now())::date);
    insert into products (name) values ('Montest Shirt');
    insert into variants (product_id, sku, price) select id, 'MONTEST-1', 100 from products where name = 'Montest Shirt';
    insert into stock_purchases (product_id, units, total_cost, note) select id, 10, 1000, 'MONTEST bill A' from products where name = 'Montest Shirt';
    insert into stock_purchases (product_id, units, total_cost, note) select id, 5, 500, 'MONTEST bill B' from products where name = 'Montest Shirt';
    insert into delivery_receipts (company_id, invoice_no, stated_total, uploaded_by_name, accepted_at, accepted_by_name, received_at, received_on, payment_method, received_amount)
      select id, 'MONTEST1', 50000, 'Test', now(), 'Test', now(), current_date, 'bank', 50000 from delivery_companies where name = 'Montest Express';
  `);
  const rider = sql("select id from users where email = 'montest.rider@example.com'");
  const one = sql("select id from users where email = 'montest.one@example.com'");
  const zone = sql("select timezone from settings limit 1");
  const month = sql(`select to_char(now() at time zone '${zone}', 'YYYY-MM')`);
  const monthText = new Date(month + "-01T00:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
  const order = (ref, cod, status = "shipped") =>
    sql(`
      with o as (
        insert into orders (customer_id, status, payment, cod_amount, total, tracking_number, rider_id, rider_name, portal_at, dispatched_at)
        select id, '${status}', 'cod', ${cod}, ${cod}, '${ref}', '${rider}', 'Montest Rider', now() - interval '2 days', now() - interval '1 day' from customers where name = 'Money Tester'
        returning id
      )
      insert into order_items (order_id, variant_id, quantity, unit_price, unit_cost)
      select o.id, (select id from variants where sku = 'MONTEST-1'), 1, ${cod}, 40 from o;
    `);
  const of = (ref, what) => sql(`select ${what} from orders where tracking_number = '${ref}'`);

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
    for (const name of ["sales", "short", "income", "goods", "gross", "lost", "marketing", "salaries", "expenses", "other-in", "net", "owners-out", "owners-in", "kept"]) got[name] = await line(name);
    return got;
  };
  const steps = (was, now) => Object.fromEntries(Object.keys(now).map((key) => [key, cents(now[key] - was[key])]).filter(([, value]) => Math.abs(value) > 0.004));
  const same = (found, want) => JSON.stringify(Object.entries(found).sort()) === JSON.stringify(Object.entries(want).sort());
  const bank = main.locator("[data-bank]");
  const payouts = async () => {
    await boss.goto(BASE + "/accounts/payouts");
    await bank.waitFor();
  };
  const form = boss.locator("[data-payout-form]");
  const past = main.locator("[data-payouts-past]");
  const rowOf = (note) => past.locator("[data-payout-row]").filter({ hasText: note });
  const start = await report();

  /* ---------- Ads: one total, on Payouts and on Marketing Spend ---------- */
  const spend = main.locator("[data-marketing]");
  const spendBox = boss.locator("[data-spend-form]");
  const lines = () => sql("select coalesce(string_agg(coalesce((select name from products p where p.id = m.product_id), 'general') || '=' || m.amount, ' ' order by m.product_id nulls first), 'none') from marketing_spend m");
  {
    await payouts();
    await bank.locator("[data-marketing-total]").fill("1000");
    await bank.locator("[data-marketing-save]").click();
    await bank.locator('[data-marketing-save]:has-text("Saved")').waitFor();
    const typed = lines();
    await boss.goto(BASE + "/accounts/marketing");
    const general = spend.locator('tr[data-spend="General ads"]');
    await general.waitFor();
    check("ads: the total typed on Payouts stands on Marketing Spend as general ads", typed === "general=1000.00" && (await flat(general)).includes("AED 1,000.00"), typed + " " + (await flat(general)));

    // A product's ads: new money, or a part of the general ads.
    const add = async (amount, from) => {
      await main.locator("[data-new-spend]").click();
      await spendBox.waitFor();
      await spendBox.locator("[name=productId]").selectOption({ label: "Montest Shirt" });
      await spendBox.locator("[name=amount]").fill(String(amount));
      const asked = await spendBox.locator("[data-new-or-general]").count();
      if (from) await spendBox.locator(`[name=from][value=${from}]`).check();
      await spendBox.locator("button[type=submit]").click();
      return asked;
    };
    const askedFirst = await add(300, "general");
    await spendBox.waitFor({ state: "detached" });
    const moved = lines();
    const shirt = spend.locator('tr[data-spend="Montest Shirt"]');
    await shirt.locator('button:has-text("Update")').click();
    await spendBox.waitFor();
    await spendBox.locator("[name=amount]").fill("400");
    await spendBox.locator("[name=from][value=new]").check();
    await spendBox.locator("button[type=submit]").click();
    await spendBox.waitFor({ state: "detached" });
    const raised = lines();
    check("ads: a product's ads are asked about: a part of the general ads keeps the total, new money raises it", askedFirst === 1 && moved === "general=700.00 Montest Shirt=300.00" && raised === "general=700.00 Montest Shirt=400.00", [askedFirst, moved, raised].join(" | "));
    await payouts();
    const shown = await bank.locator("[data-marketing-total]").inputValue();
    const parts = await flat(bank.locator("[data-marketing-parts]"));
    await bank.locator("[data-marketing-total]").fill("200");
    await bank.locator("[data-marketing-save]").click();
    const refused = await flat(bank.locator("[data-marketing-error]"));
    check("ads: Payouts shows the same total and its parts, and is not set under what the products cost", num(shown) === 1100 && parts.includes("AED 400.00 on 1 product") && parts.includes("AED 700.00 general ads") && refused.includes("already add up to AED 400.00"), [shown, parts, refused].join(" | "));
  }
  {
    // Deleted, though it was spent: it goes back to the general ads.
    await boss.goto(BASE + "/accounts/marketing");
    const shirt = spend.locator('tr[data-spend="Montest Shirt"]');
    await shirt.locator('button:has-text("Update")').click();
    await spendBox.waitFor();
    await boss.locator('button:has-text("Delete")').click();
    await boss.locator('[data-ask-text]:has-text("off the marketing spend list")').waitFor();
    await boss.locator("[data-ask-yes]").click();
    await boss.locator('[data-ask-text]:has-text("really spent on ads")').waitFor();
    await boss.locator("[data-ask-yes]").click();
    await spendBox.waitFor({ state: "detached" });
    check("ads: a product's line that is deleted can go back to the general ads: the total stays", lines() === "general=1100.00", lines());
  }
  const afterAds = await report();
  check("ads: Reports takes the one total off once", same(steps(start, afterAds), { marketing: -1100, net: -1100, ...(near(start["owners-out"] + start["owners-in"], 0) ? {} : { kept: -1100 }) }), JSON.stringify(steps(start, afterAds)));

  /* ---------- Payouts: what they pay ---------- */
  const make = async (purpose, amount, note, tick) => {
    await bank.locator('[data-create-payout="company"]').click();
    await form.waitFor();
    await form.locator("[data-payout-what]").selectOption(purpose);
    if (tick) await tick();
    if (amount !== null) await form.locator("[data-payout-amount]").fill(String(amount));
    await form.locator("[data-payout-note]").fill(note);
    await form.locator("[data-payout-save]").click();
  };
  const match = boss.locator("[data-match-form]");
  const staffPay = boss.locator("[data-pay-form]:visible");
  const dueText = async (name) => {
    await boss.goto(BASE + "/accounts/transactions?p=all");
    await main.locator("[data-salaries-due]").waitFor();
    return flat(main.locator(`[data-salary-due="${name}"]`));
  };
  const before = await report();
  await payouts();
  await make("salaries", 600, "MONTEST salary");
  await rowOf("MONTEST salary").waitFor();
  {
    const loose = await flat(rowOf("MONTEST salary").locator("[data-payout-unmatched]"));
    const now = await report();
    const need = await flat(main.locator('[data-need="salary-payouts"]'));
    check("salaries: a payout For Salaries comes off the net profit at once, and nobody's name on it is said", steps(before, now).salaries === -600 && steps(before, now).net === -600 && loose.startsWith("AED 600.00 has no name on it.") && need.includes("AED 600.00 taken for salaries"), JSON.stringify(steps(before, now)) + loose + need);
    const due = await dueText("Montest One");
    const note = await flat(main.locator('[data-loose-payouts="salaries"]'));
    check("salaries: Transactions says money was already taken for salaries while the salary still shows as due", due.includes("AED 3,000.00") && note.includes("AED 600.00 was already taken for salaries"), due + " | " + note);
    await boss.goto(BASE + "/staff/" + one);
    await main.locator('button:has-text("Pay Salary")').click();
    await staffPay.waitFor();
    const warned = await flat(staffPay.locator("[data-pay-loose]"));
    check("salaries: Pay Salary warns of a payout with no name on it", warned.includes("AED 600 For Salaries with no name on it") && warned.includes("don't record it here"), warned);
    await boss.keyboard.press("Escape");
  }
  {
    // Whose salary it was, said afterwards.
    await payouts();
    await rowOf("MONTEST salary").locator("[data-payout-match]").click();
    await match.waitFor();
    await match.locator('[data-payout-person="Montest One"] input').check();
    const filled = await match.locator("[data-pays-amount]").inputValue();
    const monthShown = await match.locator('[data-pays-month="Montest One"]').inputValue();
    const left = await flat(match.locator("[data-match-left]"));
    await match.locator("[data-match-save]").click();
    await match.waitFor({ state: "detached" });
    const paid = await flat(rowOf("MONTEST salary").locator("[data-payout-paid]"));
    const now = await report();
    check("salaries: choosing whose salary it was fills in what fits, and writes that person's part payment", filled === "600.00" && monthShown === month && left === "AED 0.00" && paid.includes(`Montest One, ${monthText}`) && sql(`select amount || '|' || month || '|' || payout_made from salary_payments where user_id = '${one}'`) === `600.00|${month}|true`, [filled, monthShown, left, paid].join(" | "));
    check("salaries: matched, the money still counts once", steps(before, now).salaries === -600 && steps(before, now).net === -600, JSON.stringify(steps(before, now)));
    const due = await dueText("Montest One");
    check("salaries: only the rest of the salary is due", due.includes("AED 2,400.00") && due.includes("AED 600.00 paid") && (await main.locator('[data-loose-payouts="salaries"]').count()) === 0, due);
    // It is not in anyone's hand a second time.
    check("salaries: a payout matched to a salary keeps what it is for", await (async () => {
      await payouts();
      return (await rowOf("MONTEST salary").locator("select[data-payout-purpose]").count()) === 0;
    })());
  }
  {
    // The rest on the Staff page; more than the rest needs a tick.
    await boss.goto(BASE + "/staff/" + one);
    await main.locator('button:has-text("Pay Salary")').click();
    await staffPay.waitFor();
    const offered = `${await staffPay.locator("[name=amount]").inputValue()}|${await staffPay.locator("[name=month]").inputValue()}`;
    await staffPay.locator("[name=amount]").fill("3000");
    const over = await flat(staffPay.locator("[data-pay-over]"));
    await staffPay.locator('button:has-text("Record salary payment")').click();
    await boss.waitForTimeout(400);
    const stopped = sql(`select count(*) from salary_payments where user_id = '${one}'`);
    // (The server says so too, not only the box.)
    await staffPay.locator("[data-pay-over] input").evaluate((box) => box.removeAttribute("required"));
    await staffPay.locator('button:has-text("Record salary payment")').click();
    await staffPay.locator('[role=alert]:has-text("Only AED 2,400.00 is left")').waitFor();
    await staffPay.locator("[name=amount]").fill("2400");
    await staffPay.locator('button:has-text("Record salary payment")').click();
    await staffPay.waitFor({ state: "detached" });
    const next = await flat(main.locator("[data-next-for]"));
    const list = await flat(main.locator("[data-pay-list]"));
    check("salaries: the Staff page offers only what is left of the month", offered === `2400|${month}` && over.includes("Only AED 2,400 is left") && stopped === "1", [offered, over, stopped].join(" | "));
    check("salaries: paid in full, the next salary is the next month's; the list says what a payout paid", !next.includes(monthText) && list.includes("Paid by Payout") && (await dueText("Montest One")).includes("Paid"), next);
    // One a payout wrote is not taken out on the Staff page.
    await boss.goto(BASE + "/staff/" + one);
    const number = sql(`select 'PAY-' || (1000 + number) from salary_payments where user_id = '${one}' and payout_made`);
    await main.locator(`[data-pay-row] button[aria-label^="Delete"]`).last().click({ force: true });
    await boss.locator("[data-ask-yes]").click();
    await boss.locator('[data-staff-said]:visible:has-text("This was paid by Payout")').waitFor();
    check("salaries: a payment made by a payout is undone on the payout", sql(`select count(*) from salary_payments where user_id = '${one}'`) === "2", number);
    sql(`delete from salary_payments where user_id = '${one}' and not payout_made`);
  }
  {
    // Matched to the wrong person: taken off again. Then the same money that
    // someone typed on the Staff page already.
    await payouts();
    await rowOf("MONTEST salary").locator("[data-payout-match-open]").click();
    await match.waitFor();
    await match.locator("[data-match-off]").click();
    await boss.locator("[data-ask-yes]").click();
    await match.waitFor({ state: "detached" });
    await rowOf("MONTEST salary").locator("[data-payout-unmatched]").waitFor();
    const gone = sql(`select count(*) from salary_payments where user_id = '${one}'`);
    sql(`insert into salary_payments (user_id, staff_name, kind, amount, method, day, created_by_name) select id, name, 'advance', 600, 'cash', current_date, 'Test' from users where email = 'montest.two@example.com'`);
    const twice = steps(before, await report()).salaries;
    await payouts();
    await rowOf("MONTEST salary").locator("[data-payout-match]").click();
    await match.waitFor();
    await match.locator("[data-typed-salary]").filter({ hasText: "Montest Two" }).locator("input").check();
    await match.locator("[data-match-save]").click();
    await match.waitFor({ state: "detached" });
    const once = steps(before, await report()).salaries;
    const linked = sql("select (payout_id is not null) || '|' || payout_made from salary_payments where staff_name = 'Montest Two'");
    check("salaries: a salary typed on the Staff page as well counts twice until it is ticked on the payout, then once", gone === "0" && twice === -1200 && once === -600 && linked === "true|false", [gone, twice, once, linked].join(" | "));
    const due = await dueText("Montest Two");
    check("salaries: an advance comes off what is due", due.includes("AED 1,400.00") && due.includes("AED 600.00 advance taken off"), due);
    await payouts();
    await rowOf("MONTEST salary").locator("[data-payout-remove]").click();
    await boss.locator("[data-ask-yes]").click();
    await rowOf("MONTEST salary").waitFor({ state: "detached" });
    check("salaries: removing the payout leaves what was typed on the Staff page", sql("select payout_id is null from salary_payments where staff_name = 'Montest Two'") === "t");
    sql("delete from salary_payments where staff_name = 'Montest Two'");
  }
  {
    // Both people at once, when the payout is made: the amount follows.
    await payouts();
    await make("salaries", null, "MONTEST two salaries", async () => {
      await form.locator('[data-payout-person="Montest One"] input').check();
      await form.locator('[data-payout-person="Montest Two"] input').check();
    });
    await rowOf("MONTEST two salaries").waitFor();
    const amount = sql("select amount from payout_draws where note = 'MONTEST two salaries'");
    const made = sql("select string_agg(staff_name || '=' || amount, ' ' order by staff_name) from salary_payments where payout_made");
    check("salaries: people ticked on a new payout fill in its amount and are paid with it", amount === "5000.00" && made === "Montest One=3000.00 Montest Two=2000.00", amount + " " + made);
    await rowOf("MONTEST two salaries").locator("[data-payout-remove]").click();
    const asked = await flat(boss.locator("[data-ask-text]"));
    await boss.locator("[data-ask-yes]").click();
    await rowOf("MONTEST two salaries").waitFor({ state: "detached" });
    check("salaries: removing that payout takes the payments it made with it", asked.includes("to pay again") && sql("select count(*) from salary_payments where staff_name like 'Montest%'") === "0", asked);
  }

  {
    // The month of a salary: what finishes it, and what does not open it again.
    const months = (by) => sql(`select to_char((now() at time zone '${zone}')::date + interval '${by} month', 'YYYY-MM')`);
    const next = months(1);
    const rows = (who) => sql(`select coalesce(string_agg(month || '=' || amount || '-' || deducted || case when month_done then ' done' else '' end, ' ' order by month, amount), 'none') from salary_payments where staff_name = '${who}' and kind = 'salary'`);
    const clear = () => sql("delete from salary_payments where staff_name like 'Montest%'");
    const openForm = async () => {
      await payouts();
      await bank.locator('[data-create-payout="company"]').click();
      await form.waitFor();
      await form.locator("[data-payout-what]").selectOption("salaries");
    };
    const savePayout = async (note) => {
      await form.locator("[data-payout-note]").fill(note);
      await form.locator("[data-payout-save]").click();
    };
    const removePay = async (note) => {
      await payouts();
      await rowOf(note).locator("[data-payout-remove]").click();
      await boss.locator("[data-ask-yes]").click();
      await rowOf(note).waitFor({ state: "detached" });
    };
    const person = (name) => form.locator(`[data-payout-person="${name}"]`);

    // Paid by someone else while the form was open: refused, not paid twice.
    await openForm();
    await person("Montest One").locator("input").check();
    sql(`insert into salary_payments (user_id, staff_name, kind, amount, method, day, month, month_done, created_by_name) select id, name, 'salary', 3000, 'bank', current_date, '${month}', true, 'Test' from users where id = '${one}'`);
    await savePayout("MONTEST late form");
    const refused = await flat(form.locator("[data-payout-error]"));
    check("salaries: paid by someone else while the payout was being typed: refused, not paid a second time", refused.includes("has changed since it was opened") && rows("Montest One") === `${month}=3000.00-0.00 done` && sql("select count(*) from payout_draws where note = 'MONTEST late form'") === "0", refused + rows("Montest One"));

    // A raise does not open a month that was paid in full.
    sql(`update users set salary = 3500 where id = '${one}'`);
    await boss.goto(BASE + "/staff/" + one);
    const afterRaise = await flat(main.locator("[data-next-for]"));
    check("salaries: a raise does not open a month that was paid", !afterRaise.includes(monthText) && /Paid AED 3,000\.00$/.test(await dueText("Montest One")), afterRaise + (await dueText("Montest One")));
    sql(`update users set salary = 3000 where id = '${one}'`);
    clear();

    // A month that was not worked in full: "that is all".
    await boss.goto(BASE + "/staff/" + one);
    await main.locator('button:has-text("Pay Salary")').click();
    await staffPay.waitFor();
    const plain = await staffPay.locator("[data-pay-all]").count();
    await staffPay.locator("[name=amount]").fill("1200");
    const all = await flat(staffPay.locator("[data-pay-all]"));
    await staffPay.locator("[data-pay-all] input").check();
    await staffPay.locator('button:has-text("Record salary payment")').click();
    await staffPay.waitFor({ state: "detached" });
    const afterAll = await flat(main.locator("[data-next-for]"));
    check("salaries: less than the salary can be all for the month: nothing of it stays to pay", plain === 0 && all.includes("AED 1,800 of it stays to pay") && rows("Montest One") === `${month}=1200.00-0.00 done` && !afterAll.includes(monthText) && /Paid AED 1,200\.00$/.test(await dueText("Montest One")), [plain, all, rows("Montest One"), afterAll, await dueText("Montest One")].join(" | "));
    clear();

    // An advance of a whole salary: this month is covered, the next is paid.
    sql(`insert into salary_payments (user_id, staff_name, kind, amount, method, day, created_by_name) select id, name, 'advance', 3000, 'cash', current_date, 'Test' from users where id = '${one}'`);
    await openForm();
    const offered = await flat(person("Montest One"));
    await person("Montest One").locator("input").check();
    const filled = await form.locator("[data-pays-amount]").inputValue();
    await savePayout("MONTEST after advance");
    await form.waitFor({ state: "detached" });
    check("salaries: an advance that covers a whole month closes it, and the next one is paid in full", offered.includes("AED 3,000.00") && !offered.includes(monthText) && filled === "3000.00" && rows("Montest One") === `${month}=3000.00-3000.00 done ${next}=3000.00-0.00 done` && sql("select settled_by_id is not null from salary_payments where staff_name = 'Montest One' and kind = 'advance'") === "t", [offered, filled, rows("Montest One")].join(" | "));
    await removePay("MONTEST after advance");
    check("salaries: taking that payout out again leaves the advance open", rows("Montest One") === "none" && sql("select settled_by_id is null from salary_payments where staff_name = 'Montest One'") === "t");
    clear();

    // Someone who left still gets a last salary, a part of one.
    sql(`update users set employment = 'left' where id = '${one}'`);
    await openForm();
    const gone = await flat(person("Montest One"));
    await person("Montest One").locator("input").check();
    const empty = await form.locator("[data-pays-amount]").inputValue();
    await form.locator("[data-pays-amount]").fill("900");
    await form.locator('[data-pays-done="Montest One"] input').check();
    await savePayout("MONTEST last salary");
    await form.waitFor({ state: "detached" });
    check("salaries: someone who left can be paid from a payout, and is not late for the next one", gone.includes("Montest One · left") && empty === "" && rows("Montest One") === `${month}=900.00-0.00 done`, [gone, empty, rows("Montest One")].join(" | "));
    await boss.goto(BASE + "/staff/" + one);
    check("salaries: the page of someone who left names no next pay day", (await flat(main.locator("[data-staff-details]"))).includes("Next Pay Date —"));
    await removePay("MONTEST last salary");
    sql(`update users set employment = 'active' where id = '${one}'`);

    // A salary typed on the Staff page that two payouts paid.
    sql(`insert into salary_payments (user_id, staff_name, kind, amount, method, day, month, month_done, created_by_name) select id, name, 'salary', 2000, 'bank', current_date, '${month}', true, 'Test' from users where email = 'montest.two@example.com'`);
    const typedOnly = await report();
    await payouts();
    await make("salaries", 800, "MONTEST half");
    await rowOf("MONTEST half").locator("[data-payout-match]").click();
    await match.waitFor();
    const typedRow = match.locator("[data-typed-salary]").filter({ hasText: "Montest Two" });
    await typedRow.locator("input").check();
    const part = await flat(typedRow.locator("[data-typed-amount]"));
    await match.locator("[data-match-save]").click();
    await match.waitFor({ state: "detached" });
    const once = await report();
    check("salaries: a payout that paid a part of a salary typed on the Staff page counts once", part === "AED 800.00 of AED 2,000.00" && rows("Montest Two") === `${month}=800.00-0.00 done ${month}=1200.00-0.00 done` && same(steps(typedOnly, once), {}) && sql("select string_agg(amount || '|' || (payout_id is not null) || '|' || payout_made, ' ' order by amount) from salary_payments where staff_name = 'Montest Two'") === "800.00|true|false 1200.00|false|false", [part, rows("Montest Two"), JSON.stringify(steps(typedOnly, once))].join(" | "));
    await removePay("MONTEST half");
    clear();
  }

  /* ---------- Stock bills ---------- */
  {
    const was = await report();
    await payouts();
    await make("stock", 1200, "MONTEST stock");
    await rowOf("MONTEST stock").waitFor();
    const loose = await flat(rowOf("MONTEST stock").locator("[data-payout-unmatched]"));
    await rowOf("MONTEST stock").locator("[data-payout-match]").click();
    await match.waitFor();
    await match.locator("[data-payout-bill]").filter({ hasText: "MONTEST bill A" }).locator("input").check();
    await match.locator("[data-payout-bill]").filter({ hasText: "MONTEST bill B" }).locator("input").check();
    const amounts = await match.locator("[data-pays-amount]").evaluateAll((all) => all.map((box) => box.value).join("|"));
    const rest = await flat(match.locator("[data-pays-rest]"));
    // More than the payout holds is refused.
    await match.locator("[data-pays-amount]").nth(1).fill("300");
    await match.locator("[data-match-save]").click();
    const tooMuch = await flat(match.locator("[data-match-error]"));
    await match.locator("[data-pays-amount]").nth(1).fill("200");
    await match.locator("[data-match-save]").click();
    await match.waitFor({ state: "detached" });
    const paid = await flat(rowOf("MONTEST stock").locator("[data-payout-paid]"));
    const lines = sql("select string_agg(p.note || '=' || t.amount, ' ' order by p.note) from transactions t join stock_purchases p on p.id = t.stock_purchase_id join payout_draws d on d.id = t.payout_id where d.note = 'MONTEST stock'");
    check("stock: a payout made without saying what it paid is matched to its bills afterwards, a part of the last one", loose.startsWith("AED 1,200.00 is not matched to a stock bill.") && [...amounts.split("|")].sort().join("|") === "1000.00|200.00" && rest === "AED 300.00 stays open" && tooMuch.includes("AED 100.00 more than is left") && lines === "MONTEST bill A=1000.00 MONTEST bill B=200.00" && paid.includes("AED 200.00 of AED 500.00"), [loose, amounts, rest, tooMuch, lines, paid].join(" | "));
    check("stock: buying stock is no cost in Reports (it counts piece by piece as it is sold)", same(steps(was, await report()), {}), JSON.stringify(steps(was, await report())));
    await boss.goto(BASE + "/accounts/transactions?p=all");
    await main.locator("[data-spend-frame]").waitFor();
    const bills = await main.locator('[data-bill*="MONTEST bill"]').evaluateAll((all) => all.map((one) => `${one.getAttribute("data-bill")} ${one.querySelector("[data-bill-left]")?.textContent}`).join(" | "));
    check("stock: only the rest of the bill is still to pay", !bills.includes("MONTEST bill A") && /MONTEST bill B.* AED 300\.00/.test(bills) && (await main.locator('[data-loose-payouts="stock"]').count()) === Number(sql("select count(*) > 0 from payout_draws d where d.purpose = 'stock' and d.amount - coalesce((select sum(amount) from transactions x where x.payout_id = d.id), 0) >= 0.01") === "t"), bills);
  }

  {
    // A batch that was typed wrong: deleted, its payout can pay the new one.
    const was = await report();
    sql("insert into stock_purchases (product_id, units, total_cost, note) select id, 7, 700, 'MONTEST bill C' from products where name = 'Montest Shirt'");
    await payouts();
    await make("stock", null, "MONTEST wrong batch", () => form.locator("[data-payout-bill]").filter({ hasText: "MONTEST bill C" }).locator("input").check());
    await rowOf("MONTEST wrong batch").waitFor();
    await boss.goto(BASE + "/inventory/" + sql("select id from products where name = 'Montest Shirt'"));
    const batch = main.locator("tr, li, div").filter({ hasText: "MONTEST bill C" }).filter({ has: boss.locator('button[aria-label="Delete batch"]') }).last();
    await batch.locator('button[aria-label="Delete batch"]').click();
    await boss.locator("[data-ask-yes]").click();
    for (let i = 0; i < 40 && sql("select count(*) from stock_purchases where note = 'MONTEST bill C'") !== "0"; i++) await boss.waitForTimeout(100);
    await payouts();
    const open = await flat(rowOf("MONTEST wrong batch").locator("[data-payout-unmatched]"));
    check("stock: a batch that a payout paid is deleted: the money is to match again, and is no expense", open.startsWith("AED 700.00 is not matched to a stock bill.") && same(steps(was, await report()), {}), open + JSON.stringify(steps(was, await report())));
    await payouts();
    await rowOf("MONTEST wrong batch").locator("[data-payout-remove]").click();
    await boss.locator("[data-ask-yes]").click();
    await rowOf("MONTEST wrong batch").waitFor({ state: "detached" });
  }

  /* ---------- The owners' own money ---------- */
  {
    const was = await report();
    await boss.goto(BASE + "/accounts/transactions?p=all");
    await main.locator("[data-pay]").first().click();
    const pay = boss.locator("[data-transaction-form]");
    await pay.locator("[data-pay-what]").selectOption("owner");
    const hint = await flat(pay.locator("[data-pay-owner-hint]"));
    await pay.locator("[name=purpose]").fill("MONTEST for stock");
    await pay.locator("[name=amount]").fill("250");
    await pay.locator("[data-pay-save]").click();
    await pay.waitFor({ state: "detached" });
    await payouts();
    await make("personal", 100, "MONTEST personal");
    await rowOf("MONTEST personal").waitFor();
    await make("misc", 40, "MONTEST misc");
    await rowOf("MONTEST misc").waitFor();
    const now = await report();
    const found = steps(was, now);
    check("owners: what an owner puts in or takes is no income and no cost: it stands under the net profit", hint.includes("not profit") && found["owners-in"] === 250 && found["owners-out"] === -100 && near(now.kept, now.net + now["owners-in"] + now["owners-out"]), JSON.stringify(found) + hint);
    check("expenses: a payout For Miscellaneous is an expense", found.expenses === -40 && found.net === -40, JSON.stringify(found));
  }

  /* ---------- Cash a rider did not collect ---------- */
  {
    for (const [ref, cod] of [["FOMON1", 200], ["FOMON2", 130], ["FOMON3", 80], ["FOMON4", 90]]) order(ref, cod);
    const was = await report();
    const phone = await signedIn("email = 'montest.rider@example.com'", { width: 390, height: 844 });
    await phone.goto(BASE + "/rider");
    const deliver = async (ref, cash, reason, note) => {
      const card = phone.locator(`[data-rider-order="${ref}"]`);
      await card.locator("[data-rider-deliver]").click();
      await card.locator('input[aria-label="Cash you collected"]').fill(String(cash));
      if (reason) await card.locator(`[data-rider-short] input[value="${reason}"]`).check();
      if (note) await card.locator("[data-rider-short-note]").fill(note);
      await card.locator("[data-rider-delivered-form] button[type=submit]").click();
      await phone.locator(`[data-rider-order="${ref}"][data-state="delivered"]:not([data-saving])`).waitFor();
      return flat(card);
    };
    const said = await deliver("FOMON1", 150, "less", "will pay tomorrow");
    await deliver("FOMON2", 100, "agreed");
    await deliver("FOMON3", 0, "paid");
    await deliver("FOMON4", 90);
    check("rider: why less was taken is kept, and the card says the office looks at it", said.includes("AED 50.00 less than the COD: the office looks at it") && of("FOMON1", "rider_cash || '|' || rider_short_reason || '|' || rider_short_note") === "150.00|less|will pay tomorrow" && of("FOMON4", "rider_short_reason is null") === "t", said);
    const now = await report();
    const found = steps(was, now);
    const need = await flat(main.locator('[data-need="short"]'));
    check("reports: what riders did not collect is taken off, and waits for a decision", found.sales === 500 && found.short === -160 && need.includes("riders did not collect"), JSON.stringify(found) + need);
    await boss.locator("[data-my-actions-button]").click();
    check("my actions: an Owner is told about it", (await boss.locator('[data-my-action="short"]').count()) === 1);
    await boss.keyboard.press("Escape");

    // Receive cash says so as well; and settles the trip.
    await boss.goto(BASE + "/riders");
    const line = (ref) => main.locator(`[data-missing="${ref}"]`);
    await line("FOMON1").waitFor();
    const words = await flat(line("FOMON1"));
    const staff = await signedIn("role = 'staff' and email not like 'montest%'");
    await staff.goto(BASE + "/riders");
    await staff.locator('main:visible [data-missing="FOMON1"]').waitFor();
    check("riders: the list says who took how much and why; only an Owner decides", words.includes("Montest Rider took AED 150.00 of AED 200.00") && words.includes("The customer did not have it all: will pay tomorrow") && (await line("FOMON1").locator("[data-missing-answer]").count()) === 3 && (await staff.locator("main:visible [data-missing-answer]").count()) === 0, words);
    await staff.context().close();
    const box = boss.locator("[data-receive-form]");
    await main.locator('[data-rider-card="Montest Rider"] [data-receive-cash]').click();
    await box.waitFor();
    const short = `${await flat(box.locator("[data-settle-short]"))} ${await flat(box.locator('[data-settle-order="FOMON1"] [data-settle-short-of]'))}`;
    await box.locator("button[type=submit]").click();
    await box.waitFor({ state: "detached" });
    await boss.keyboard.press("Escape");
    check("riders: Receive cash shows how much less than the COD it is", short.includes("AED 160.00 less than the COD of these orders") && short.includes("AED 50.00 less than the COD: The customer did not have it all"), short);
    check("riders: receiving the cash does not decide it", of("FOMON1", "rider_cash || '|' || (rider_short_decision is null) || '|' || (rider_handover_id is not null)") === "150.00|true|true");

    // Payouts has the money of that trip; deciding must not move it.
    const riders = async () => {
      await payouts();
      return `${await flat(bank.locator('[data-line="riders"] dd'))}|${await flat(bank.locator('[data-line="riders-stock"] dd'))}`;
    };
    const cashIn = await riders();
    const decide = async (ref, answer) => {
      await boss.goto(BASE + "/riders");
      await line(ref).locator(`[data-missing-answer="${answer}"]`).click();
      const asked = await flat(boss.locator("[data-ask-text]"));
      await boss.locator("[data-ask-yes]").click();
      await line(ref).waitFor({ state: "detached" });
      return asked;
    };
    const asked = await decide("FOMON1", "owes");
    const holds = async () => num(await flat(main.locator('[data-rider-card="Montest Rider"] [data-rider-holds]')));
    const owes = await holds();
    await phone.goto(BASE + "/rider");
    const told = await flat(phone.locator("[data-rider-added]"));
    check("owes: the missing cash is on the rider, who is told which order it is of", asked.includes("counts as cash with Montest Rider") && of("FOMON1", "rider_cash || '|' || cod_amount || '|' || rider_short_decision || '|' || rider_short_amount") === "200.00|200.00|owes|50.00" && owes === 50 && told.includes("FOMON1: AED 50.00"), [asked, owes, told].join(" | "));
    check("owes: what Payouts had received stays as it was", (await riders()) === cashIn, cashIn + " / " + (await riders()));
    await decide("FOMON2", "discount");
    await decide("FOMON3", "paid");
    const after = steps(was, await report());
    check("discount: the COD becomes what was collected; paid another way: the sale counts in full; nothing is missing any more", of("FOMON2", "cod_amount || '|' || rider_cash") === "100.00|100.00" && of("FOMON3", "cod_amount || '|' || rider_cash || '|' || rider_short_decision") === "80.00|0.00|paid" && after.sales === 470 && after.short === undefined, JSON.stringify(after));
    await boss.goto(BASE + "/orders/" + of("FOMON3", "id"));
    check("the order's page says what became of it", (await flat(main.locator("[data-order-short]"))) === "AED 80.00 of it was paid to the office another way");
    // The rider gives the 50: it comes in on Payouts.
    await boss.goto(BASE + "/riders");
    await main.locator('[data-rider-card="Montest Rider"] [data-receive-cash]').click();
    await box.waitFor();
    await box.locator("button[type=submit]").click();
    await box.waitFor({ state: "detached" });
    await boss.keyboard.press("Escape");
    const [came] = (await riders()).split("|");
    check("owes: once the rider gives it, it is money received", near(num(came), num(cashIn.split("|")[0]) + 50) && sql(`select sum(amount + commission) from rider_handovers where rider_id = '${rider}'`) === "390.00", came + " / " + cashIn);
    check("the activity log says who decided what", sql("select string_agg(summary, ' / ' order by at) from audit_log where action = 'rider.short_decided'").includes("AED 50.00 that the rider Montest Rider did not collect: Montest Rider owes it"));
    await phone.context().close();
  }

  /* ---------- Goods that were lost ---------- */
  {
    const tile = async (tab, name, period = "all") => {
      await boss.goto(BASE + `/reports?tab=${tab}&period=${period}`);
      return num(await main.locator(`[data-tile="${name}"] span`).nth(1).innerText());
    };
    const sum = async (name) => ((await main.locator(`[data-sum="${name}"] dd`).count()) ? num(await main.locator(`[data-sum="${name}"] dd`).innerText()) : 0);
    const was = await report();
    const refusedWas = [await tile("delivery", "refused"), await tile("returns", "refused")];
    const goneWas = [await sum("lost"), await tile("stock", "units"), await sum("gone")];
    // Two parcels refused at the door: one piece was never seen again, one
    // came back spoiled. A third never left, says the ERP, but the company's
    // file has it as opened and sent back, ten days ago.
    for (const [ref, state] of [["FOMON11", "none"], ["FOMON12", "discarded"]]) {
      order(ref, 100, "cancelled");
      sql(`update orders set cancelled_at = now() where tracking_number = '${ref}'`);
      sql(`update order_items set back_state = '${state}', back_at = now() where order_id = '${of(ref, "id")}'`);
    }
    order("FOMON13", 100, "cancelled");
    sql(`update orders set dispatched_at = null, cancelled_at = now(), courier_kind = 'opened', courier_day = (now() - interval '10 days')::date where tracking_number = 'FOMON13'`);
    // One that was delivered, came back and was thrown away: the cost of its
    // goods is counted there already.
    order("FOMON14", 100, "returned");
    sql(`update orders set delivered_at = now(), returned_at = now() where tracking_number = 'FOMON14'`);
    sql(`update order_items set back_state = 'discarded', back_at = now() where order_id = '${of("FOMON14", "id")}'`);
    // Two pieces damaged on the shelf.
    sql("update variants set cost = 25 where sku = 'MONTEST-1'");
    sql("insert into stock_movements (variant_id, change, reason, unit_cost) select id, -2, 'damage', 25 from variants where sku = 'MONTEST-1'");
    const now = steps(was, await report());
    check("lost goods: what was refused and never came back or was thrown away, and what was damaged, is taken off the net profit, once",
      now.lost === -130 && now.goods === -40 && now.gross === -40 && now.net === -170, JSON.stringify(now));
    const refusedNow = [await tile("delivery", "refused"), await tile("returns", "refused")];
    const lostSum = await sum("lost");
    check("refused at the door: the same number on Delivery and on Returns, with the one only the company's file knows of", refusedNow[0] === refusedWas[0] + 3 && refusedNow[1] === refusedWas[1] + 3 && refusedNow[0] === refusedNow[1], [refusedWas, refusedNow].join(" / "));
    const week = [await tile("returns", "refused", 7), await tile("delivery", "refused", 7)];
    sql("update orders set courier_day = now()::date where tracking_number = 'FOMON13'");
    week.push(await tile("returns", "refused", 7), await tile("delivery", "refused", 7));
    check("refused at the door: on both by the day the company gives", week[0] === week[1] && week[2] === week[0] + 1 && week[3] === week[2], week.join(" / "));
    await tile("stock", "units");
    const gone = await sum("gone");
    check("lost goods: what never came back is on Returns and on Stock", lostSum >= 40 && gone === lostSum, [goneWas, lostSum, gone].join(" / "));

    // Products: the parcel only the company's file knows of is a refused one there too.
    const cell = async (tab, table, column) => {
      await boss.goto(BASE + `/reports?tab=${tab}&period=all`);
      return flat(main.locator(`[data-report-table="${table}"] [data-row^="Montest Shirt"] [data-label="${column}"]`));
    };
    const withIt = [await cell("returns", "back-products", "Sent"), await cell("returns", "back-products", "Refused"), await cell("products", "products", "Sent")].map(Number);
    sql("update orders set courier_kind = null where tracking_number = 'FOMON13'");
    const without = [await cell("returns", "back-products", "Sent"), await cell("returns", "back-products", "Refused"), await cell("products", "products", "Sent")].map(Number);
    check("refused at the door: the products of that parcel are counted as sent and refused too", withIt.every((n, at) => n === without[at] + 1), withIt.join() + " / " + without.join());
    // An archived product is listed for what it sold; its stock is no stock on sale.
    sql("update variants set stock = 20 where sku = 'MONTEST-1'; update products set archived = true where name = 'Montest Shirt'");
    const archivedStock = await cell("products", "products", "In stock now");
    const shown = (await main.locator('[data-report-table="products"] tbody [data-label="In stock now"]').allInnerTexts()).reduce((all, text) => all + (Number(text) || 0), 0);
    const foot = Number(await flat(main.locator('[data-report-table="products"] tfoot [data-label="In stock now"]')));
    check("products: an archived one shows no stock, and the column adds up to its total", archivedStock === "—" && shown === foot, [archivedStock, shown, foot].join(" / "));
    sql("update products set archived = false where name = 'Montest Shirt'");

    // Taken off as damaged by mistake: put back, nothing of the loss is left.
    const shirt = sql("select id from products where name = 'Montest Shirt'");
    const lossNow = async () => (await report()).lost;
    const lossWas = await lossNow();
    const typeIn = async (n, back) => {
      await boss.goto(BASE + "/inventory/" + shirt);
      await main.locator('button:has-text("Damaged / lost")').click();
      if (back) await main.locator('[data-put-back="true"]').click();
      await main.locator('input[aria-label="Quantity"]').fill(String(n));
      await main.locator('button:has-text("Save stock")').click();
      const left = main.locator('input[aria-label="Quantity"]'), no = main.locator("#variants [role=alert]");
      await left.waitFor({ state: "detached" }).catch(() => {});
      return (await no.count()) ? flat(no) : `stock ${sql("select stock from variants where sku = 'MONTEST-1'")}`;
    };
    const took = await typeIn(10);
    const lossMore = await lossNow();
    check("damaged: ten pieces taken off are a loss at what they cost", took === "stock 10" && near(lossMore, lossWas - 250), [took, lossWas, lossMore].join(" / "));
    // Stock bought later changes what a piece costs, not what was lost.
    await boss.goto(BASE + "/inventory/" + shirt);
    await main.locator('button:has-text("Add batch")').click();
    const dialog = boss.locator("[role=dialog]:visible");
    await dialog.locator('input[aria-label="Quantity"]').fill("5");
    await dialog.locator('input[aria-label="Total cost"]').fill("1000");
    await dialog.locator('button:has-text("Save batch")').click();
    await dialog.waitFor({ state: "detached" });
    const costNow = sql("select cost from variants where sku = 'MONTEST-1'");
    check("damaged: stock bought later at another price does not change what was lost", costNow !== "25.00" && near(await lossNow(), lossMore), [costNow, await lossNow()].join(" / "));
    const back = await typeIn(9, true);
    const lossBack = await lossNow();
    check("damaged: nine typed by mistake are put back, and no loss of them is left", back === "stock 24" && near(lossBack, lossWas - 25), [back, lossBack].join(" / "));
    const tooMany = await typeIn(4, true);
    check("damaged: no more can be put back than was taken off", tooMany.includes("Only 3 of") && sql("select stock from variants where sku = 'MONTEST-1'") === "24", tooMany);
    // That batch was typed twice: a count finds nothing of it, and it is deleted.
    // The damaged ones came with other stock, which stays on record: still a loss.
    sql(`with v as (update variants set stock = 0 where sku = 'MONTEST-1' returning id)
      insert into stock_movements (variant_id, change, reason, note, created_at)
      select id, 50, 'opening'::stock_reason, null, now() - interval '30 days' from v union all select id, -24, 'adjustment', 'Fresh count: 0 on the shelf', now() from v`);
    await boss.goto(BASE + "/inventory/" + shirt);
    const twice = main.locator("[data-purchase]").filter({ hasText: "Stock received" });
    await twice.locator("[data-delete-batch]").click();
    await boss.locator("[role=alertdialog] [data-ask-yes]").click();
    await twice.waitFor({ state: "detached" });
    const after = sql("select v.stock || ' ' || -sum(m.change) from variants v join stock_movements m on m.variant_id = v.id where v.sku = 'MONTEST-1' and m.reason = 'damage' group by v.stock");
    check("damaged: a batch typed twice, counted off and deleted, takes no real loss with it", after === "0 3" && near(await lossNow(), lossBack), after);
    await tile("stock", "units");
    const stockSays = await flat(main.locator('[data-sum="damage"]'));
    await report();
    check("damaged: the Stock tab has them at the same amount", stockSays.includes("piece"), stockSays);
    // One with no cost recorded is said, not passed over.
    sql("insert into variants (product_id, sku, size, price, stock) select id, 'MONTEST-2', 'XS', 100, 5 from products where name = 'Montest Shirt'");
    sql("insert into stock_movements (variant_id, change, reason) select id, -3, 'damage' from variants where sku = 'MONTEST-2'");
    await report();
    const words = await flat(main.locator('[data-sum="lost"]'));
    check("damaged: pieces with no cost recorded are said beside the amount", /\d+ with no cost recorded/.test(words), words);
  }

  // On a phone nothing runs off the side.
  {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await phone.addCookies(await boss.context().cookies());
    const small = watch(await phone.newPage());
    const wide = [];
    for (const path of ["/accounts/payouts", "/accounts/marketing", "/reports?period=all", "/riders", "/staff/" + one, "/accounts/transactions?p=all"]) {
      await small.goto(BASE + path);
      await small.locator("main:visible h1, main:visible h2").first().waitFor();
      await small.waitForTimeout(300);
      if (!(await small.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))) wide.push(path);
    }
    check("phone: the pages fit the screen", wide.length === 0, wide.join(" "));
    await phone.close();
  }

  // Left as found.
  sql(`
    ${wipe}
    delete from marketing_spend;
    insert into marketing_spend select * from keep_spend;
    insert into marketing_spend_log select * from keep_spend_log;
    drop table keep_spend, keep_spend_log;
  `);
  const end = await report();
  check("everything taken out again: Reports is back to where it was", same(steps(start, end), {}), JSON.stringify(steps(start, end)));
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
