// Payouts (Accounts): run after the other suites, on the data they leave
// behind (server on port 3000). The suite brings its own orders, statements
// and rider cash, all made up, and measures from whatever is there already.
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const BASE = "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
// One or more statements, given on standard input so nothing needs escaping.
const sql = (query) =>
  execSync("PGPASSWORD=erp psql -h localhost -U erp fashinto -At -v ON_ERROR_STOP=1 -f -", { input: query })
    .toString()
    .trim();
const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
// "− AED 1,250.50" as -1250.5
const num = (text) => (/[−-]\s*AED/.test(text) ? -1 : 1) * Number(text.replace(/[^0-9.]/g, ""));
const near = (a, b) => Math.abs(a - b) < 0.005;

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return page;
  };
  const signedIn = async (role) => {
    const token = `pay-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = '${role}' and not support and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };

  /* ---------- Made-up data ---------- */
  const wipe = `
    delete from payout_draws;
    delete from delivery_receipts where invoice_no like 'PAYTEST%';
    delete from rider_handovers where rider_name in ('Paytest Rider', 'Paytest Second');
    delete from orders where tracking_number like 'FOPAY%';
    delete from customers where name = 'Payout Tester';
    delete from users where email in ('paytest.rider@example.com', 'paytest.second@example.com', 'paytest.partner@example.com');
    delete from delivery_companies where name = 'Paytest Express';
    delete from stock_purchases where note = 'PAYTEST stock';
  `;
  // (What Marketing Spend holds is kept aside, and put back at the end.)
  sql(`
    drop table if exists keep_spend, keep_spend_log;
    create table keep_spend as select * from marketing_spend;
    create table keep_spend_log as select * from marketing_spend_log;
    delete from marketing_spend;
  `);
  sql(`
    ${wipe}
    insert into customers (name, phone) values ('Payout Tester', '0500000077');
    insert into delivery_companies (name, rate) values ('Paytest Express', 20);
    insert into users (name, email, password_hash, role, rider_fee) values ('Paytest Rider', 'paytest.rider@example.com', 'x', 'rider', 20);
    insert into users (name, email, password_hash, role) values ('Paytest Partner', 'paytest.partner@example.com', 'x', 'owner');
  `);
  const variant = sql("select id from variants order by created_at limit 1");
  const customer = sql("select id from customers where name = 'Payout Tester'");
  const company = sql("select id from delivery_companies where name = 'Paytest Express'");
  const rider = sql("select id from users where email = 'paytest.rider@example.com'");
  // An order that was delivered `ago` minutes ago: by the company, or by the rider.
  const order = (ref, { cod, pieces, cost, by, ago, status = "delivered" }) =>
    sql(`
      with o as (
        insert into orders (customer_id, status, payment, cod_amount, total, tracking_number,
          delivery_company_id, rider_id, rider_name, rider_cash, delivery_charge, portal_at, dispatched_at, delivered_at, cancelled_at)
        values ('${customer}', '${status}', 'cod', ${cod}, ${cod}, '${ref}',
          ${by === "company" ? `'${company}'` : "null"}, ${by === "rider" ? `'${rider}'` : "null"},
          ${by === "rider" ? "'Paytest Rider'" : "null"}, ${by === "rider" ? cod : "null"}, 20,
          now() - interval '2 days', now() - interval '1 day',
          ${status === "cancelled" ? "null" : `now() - interval '${ago} minutes'`},
          ${status === "cancelled" ? "now()" : "null"})
        returning id
      )
      insert into order_items (order_id, variant_id, quantity, unit_price, unit_cost)
      select o.id, '${variant}', ${pieces}, ${cod / pieces}, ${cost === null ? "null" : cost} from o;
    `);
  // A statement that was accepted and whose money came in, with its lines.
  const statement = (invoiceNo, got, lines) =>
    sql(`
      with r as (
        insert into delivery_receipts (company_id, invoice_no, stated_total, uploaded_by_name,
          accepted_at, accepted_by_name, received_at, received_on, payment_method, received_amount)
        values ('${company}', '${invoiceNo}', ${got}, 'Test', now(), 'Test', now(), current_date, 'bank', ${got})
        returning id
      )
      insert into delivery_receipt_lines (receipt_id, sr, ref, status, cod, charges, to_settle, order_id, outcome)
      select r.id, v.sr, v.ref, v.status, v.cod, 20, v.cod - 20, (select id from orders where tracking_number = v.ref), 'match'
      from r, (values ${lines.map(([ref, status, cod], at) => `(${at + 1}, '${ref}', '${status}', ${cod})`).join(", ")}) as v(sr, ref, status, cod);
    `);
  const handover = (amount) =>
    sql(`insert into rider_handovers (rider_id, rider_name, amount, to_name, day, created_by_name, confirmed_at, confirmed_by_name)
      values ('${rider}', 'Paytest Rider', ${amount}, 'Test Owner', current_date, 'Test Owner', now(), 'Test Owner')`);

  const boss = await signedIn("admin");
  const staff = await signedIn("staff");
  const bank = boss.locator("main:visible [data-bank]");
  const past = boss.locator("main:visible [data-payouts-past]");
  const amountOf = async (key) => num(await flat(bank.locator(`[data-line="${key}"] dd`)));
  const labelOf = async (key) => flat(bank.locator(`[data-line="${key}"] dt`));
  const look = async () => {
    await boss.goto(BASE + "/accounts/payouts");
    await bank.waitFor();
  };
  // Every figure of one side, as the page shows it.
  const sideNow = async (key) => ({
    received: await amountOf(key),
    stock: await amountOf(key + "-stock"),
    refunds: (await bank.locator(`[data-line="${key}-refunds"]`).count()) ? await amountOf(key + "-refunds") : 0,
    marketing: await amountOf(key + "-marketing"),
    profit: await amountOf(key + "-profit"),
    balance: await amountOf(key + "-balance"),
  });
  const both = async () => ({ company: await sideNow("company"), riders: await sideNow("riders") });
  const cents = (value) => Math.round(value * 100) / 100;

  /* ---------- The page, and who may see it ---------- */
  await look();
  const menu = (await boss.locator("[data-sidebar] nav a").allInnerTexts()).map((x) => x.trim());
  const base = await both();
  const sideTitles = (await bank.locator("[data-side] h3").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join("|");
  const tiles = async (key) => (await bank.locator(`[data-side="${key}"] [data-line]`).evaluateAll((els) => els.map((el) => el.getAttribute("data-line")))).filter((name) => !name.endsWith("-refunds")).join(",");
  check("payouts: the bank is laid out as delivery companies beside private riders, each with its own money, stock, marketing, profit and balance",
    sideTitles === "Delivery Companies Breakdown|Private Riders Breakdown" && (await tiles("company")) === "company,company-stock,company-marketing,company-profit,company-balance" && (await tiles("riders")) === "riders,riders-stock,riders-marketing,riders-profit,riders-balance" && (await bank.locator("[data-marketing] [data-marketing-total]").count()) === 1,
    sideTitles + " " + (await tiles("company")));
  check("payouts: each side has its own 'Create a Payout' button and its breakdown button, and nothing is 'closed' any more", (await flat(bank.locator('[data-create-payout="company"]'))) === "Create a Payout" && (await flat(bank.locator('[data-create-payout="riders"]'))) === "Create a Payout" && (await bank.locator("[data-side-breakdown]").count()) === 2 && !/Close Payout|Open Payout|Closed Payouts/.test(await flat(boss.locator("main:visible"))));
  check("payouts: it is in the menu under Accounts in place of P&L, and is marked there", menu.includes("Payouts") && !menu.includes("P&L") && (await boss.locator('[data-sidebar] nav a[aria-current="page"]').innerText()).trim() === "Payouts" && (await flat(boss.locator("main:visible h1"))) === "Payouts", menu.join("|"));
  check("payouts: before any payout is made the list is empty, and a side's balance is its money received less its refunds", (await past.locator("[data-payouts-none]").count()) === 1 && near(base.company.balance, base.company.received + base.company.refunds) && near(base.riders.balance, base.riders.received + base.riders.refunds) && (await flat(bank.locator('[data-side="company"] [data-side-drawn]'))).includes("nothing paid out yet"), JSON.stringify(base));
  await boss.goto(BASE + "/accounts/pnl?period=all");
  await boss.waitForURL(BASE + "/accounts/payouts");
  await staff.goto(BASE + "/accounts/payouts");
  await staff.waitForURL((url) => url.pathname === "/").catch(() => {});
  check("payouts: the old P&L address lands on Payouts, and Staff can't open it", new URL(staff.url()).pathname === "/" && (await staff.locator("[data-bank]").count()) === 0);

  /* ---------- Money comes in ---------- */
  // Two orders the company delivered and paid for, one it cancelled, and two
  // the rider delivered, of which the cash handed over covers the first.
  order("FOPAY1", { cod: 300, pieces: 2, cost: 30, by: "company", ago: 50 });
  order("FOPAY2", { cod: 120, pieces: 1, cost: 40, by: "company", ago: 49 });
  order("FOPAY3", { cod: 150, pieces: 1, cost: 45, by: "company", ago: 0, status: "cancelled" });
  order("FOPAY4", { cod: 200, pieces: 1, cost: 50, by: "rider", ago: 48 });
  order("FOPAY5", { cod: 150, pieces: 1, cost: 25, by: "rider", ago: 47 });
  order("FOPAY9", { cod: 90, pieces: 3, cost: null, by: "company", ago: 46 });
  statement("PAYTEST1", 500, [["FOPAY1", "Delivered", 300], ["FOPAY2", "Exchange & Delivered", 120], ["FOPAY3", "Open and Cancel", 0], ["FOPAY9", "Delivered", 90], ["FOPAY-NOPE", "Delivered", 60]]);
  handover(180);
  await look();
  const one = await both();
  const paySaid = await flat(bank.locator('[data-side="riders"] [data-side-payments]'));
  check("money in: each side has its own money received: the statement's money that arrived, and the rider's confirmed cash less his pay for the delivery it covers (180 − 20)", near(one.company.received - base.company.received, 500) && near(one.riders.received - base.riders.received, 160) && /after AED [\d,.]+ riders' pay \(cash AED [\d,.]+\)/.test(paySaid) && !(await flat(bank.locator('[data-side="company"] [data-side-payments]'))).includes("pay"), JSON.stringify(one) + " " + paySaid);
  check("money in: each side says the stock its own orders used: not the cancelled order, and the rider's orders only as far as his cash covers them", near(one.company.stock - base.company.stock, -(60 + 40)) && near(one.riders.stock - base.riders.stock, -50), `${one.company.stock} from ${base.company.stock}, ${one.riders.stock} from ${base.riders.stock}`);
  check("money in: pieces without a cost price are said", /\d+ pieces? ha(s|ve) no cost price, so the real stock used is higher/.test(await flat(bank.locator("[data-stock-unknown]"))));
  check("money in: with no marketing typed, a side's profit is its money less its refunds and its stock", near(one.company.marketing, 0) && near(one.riders.marketing, 0) && near(one.company.profit, one.company.received + one.company.refunds + one.company.stock) && near(one.riders.profit, one.riders.received + one.riders.refunds + one.riders.stock), JSON.stringify(one));

  /* ---------- Recent money in, and who has it ---------- */
  {
    const inBox = (side) => bank.locator(`[data-ins="${side}"]`);
    const receipt = sql("select id from delivery_receipts where invoice_no = 'PAYTEST1'");
    const cash = sql("select id from rider_handovers where rider_name = 'Paytest Rider' order by created_at desc limit 1");
    const paidIn = inBox("company").locator(`[data-in="${receipt}"]`);
    const cashIn = inBox("riders").locator(`[data-in="${cash}"]`);
    const said = `${await flat(paidIn.locator("[data-in-amount]"))}|${await paidIn.locator("select").getAttribute("data-in-holder")}|${await flat(paidIn.locator("option:checked"))}|${await flat(cashIn.locator("[data-in-amount]"))}|${await cashIn.locator("select").getAttribute("data-in-holder")}`;
    const short = (await inBox("company").locator("[data-in]").count()) <= 4 && (await flat(paidIn)).startsWith("Paytest Express") && (await flat(cashIn)).startsWith("Paytest Rider");
    check("recent money in: each side lists its latest amounts: from whom, how much came to the company, and who has it (or that nobody has said)", said === "AED 500.00||Who has it?|AED 160.00|Test Owner" && short, said);
    // Choosing a name saves it, and moves no money.
    const holderOf = () => sql(`select coalesce((select held_by_name from delivery_receipts where id = '${receipt}'), '-') || '|' || coalesce((select held_by_name from rider_handovers where id = '${cash}'), '-')`);
    const other = sql("select id || '~' || name from users where active and role = 'staff' and not support order by created_at limit 1").split("~");
    await paidIn.locator("select").selectOption({ label: "Test Owner" });
    const asked = await flat(boss.locator("[data-ask-text]"));
    await boss.locator("[data-ask-yes]").click();
    await paidIn.locator('select[data-in-holder="Test Owner"]').waitFor();
    await cashIn.locator("select").selectOption(other[0]);
    await boss.locator("[data-ask-yes]").click();
    await cashIn.locator(`select[data-in-holder="${other[1]}"]`).waitFor();
    const noted = sql("select string_agg(summary, ' / ' order by at) from audit_log where action = 'money.holder'");
    const riderNames = await paidIn.locator("option", { hasText: "Paytest Rider" }).count();
    check("recent money in: who has an amount can be changed; it is in the Activity Log, the riders are not offered, the handover itself and the sums stay as they were",
      holderOf() === `Test Owner|${other[1]}` && noted === `The AED 500.00 is with Test Owner / The AED 160.00 is with ${other[1]}` && asked.includes("Test Owner has the AED 500.00 from Paytest Express") && riderNames === 0 && sql(`select to_name from rider_handovers where id = '${cash}'`) === "Test Owner" && JSON.stringify(await both()) === JSON.stringify(one),
      holderOf() + " | " + noted + " | " + riderNames + " | " + asked);
    // The money's own pop-up on Delivery Receipts says the same, and leaves it when something else is changed.
    await boss.goto(BASE + `/accounts/receipts/${receipt}`);
    await boss.locator("main:visible [data-money-button]").click();
    const money = boss.locator("[data-money-received]:visible");
    await money.waitFor();
    const there = await flat(money.locator('select[name="holder"] option:checked'));
    await money.locator('button[type="submit"]').click();
    await money.waitFor({ state: "detached" });
    const kept = holderOf();
    await boss.locator("main:visible [data-money-button]").click();
    await money.waitFor();
    await money.locator('select[name="holder"]').selectOption("");
    await money.locator('button[type="submit"]').click();
    await money.waitFor({ state: "detached" });
    check("recent money in: 'Money received' on the statement says who has it too, keeps it, and can clear it", there === "Test Owner" && kept === `Test Owner|${other[1]}` && holderOf() === `-|${other[1]}` && sql("select summary from audit_log where action = 'money.receipt_paid' order by at desc limit 1").includes("who has it was cleared"), `${there} | ${kept} | ${holderOf()}`);
    // Someone who has left is still named there, and stays when nothing is chosen.
    sql(`update delivery_receipts set held_by_name = 'Gone Person' where id = '${receipt}'`);
    await boss.goto(BASE + `/accounts/receipts/${receipt}`);
    await boss.locator("main:visible [data-money-button]").click();
    await money.waitFor();
    const gone = await flat(money.locator('select[name="holder"] option:checked'));
    await money.locator('button[type="submit"]').click();
    await money.waitFor({ state: "detached" });
    const goneKept = holderOf();
    await boss.locator("main:visible [data-money-button]").click();
    await money.waitFor();
    await money.locator('select[name="holder"]').selectOption("");
    await money.locator('button[type="submit"]').click();
    await money.waitFor({ state: "detached" });
    check("recent money in: someone who has left is still named as having it, and can be cleared", gone === "Gone Person" && goneKept.startsWith("Gone Person|") && holderOf().startsWith("-|"), `${gone} | ${goneKept} | ${holderOf()}`);
    // A trip a payout has drawn says so, and can't be moved any more.
    await look();
    sql(`insert into payout_draws (number, side, amount, note, by_name, taken_by_name) values (900, 'riders', 160, 'PAYTEST in', 'Test Owner', 'Someone Else');
      update rider_handovers set draw_id = (select id from payout_draws where number = 900) where id = '${cash}';`);
    await cashIn.locator("select").selectOption({ label: "Test Owner" });
    await boss.locator("[data-ask-yes]").click();
    await cashIn.locator("[data-in-error]").waitFor();
    const refused = await flat(cashIn.locator("[data-in-error]"));
    await look();
    const drawn = await flat(cashIn.locator("[data-in-payout]"));
    await inBox("riders").locator("[data-ins-all]").click();
    const all = boss.locator('[data-ins-box="riders"]:visible');
    await all.waitFor();
    const inAll = await flat(all.locator(`[data-in="${cash}"]`));
    await boss.keyboard.press("Escape");
    await all.waitFor({ state: "detached" });
    check("recent money in: cash a payout has drawn is with whoever took it, and can't be moved; 'See all' lists it with its orders and day",
      refused.startsWith("This cash is in a payout already") && drawn === "Someone Else · Payout 900" && /^Paytest Rider 1 order \d+ \w{3} \d{4} AED 160\.00 Someone Else · Payout 900$/.test(inAll) && (await cashIn.locator("select").count()) === 0, [refused, drawn, inAll].join(" | "));
    sql(`delete from payout_draws where number = 900; update rider_handovers set held_by_id = null, held_by_name = null where id = '${cash}';`);
    await look();
  }

  /* ---------- Marketing: one total, shared ---------- */
  const box = bank.locator("[data-marketing-total]");
  const saveBox = bank.locator("[data-marketing-save]");
  const savedAtFirst = await saveBox.isDisabled();
  await box.fill("abc");
  await saveBox.click();
  const notANumber = await flat(bank.locator("[data-marketing-error]"));
  await box.fill("1,000");
  await saveBox.click();
  await bank.locator('[data-marketing-save]:has-text("Saved")').waitFor();
  const two = await both();
  const share = cents((1000 * two.company.received) / (two.company.received + two.riders.received));
  check("marketing: one total is typed and saved; something that is not a number is refused", savedAtFirst && notANumber.includes("Enter the total spent on marketing until now") && sql("select string_agg((product_id is null) || ':' || amount, ',') from marketing_spend") === "true:1000.00" && sql("select summary from audit_log where action = 'payout.marketing' order by at desc limit 1") === "Marketing spent until now: AED 0.00 → AED 1,000.00", notANumber);
  check("marketing: it is shared between the two sides by the money each one received, and the shares add up to the total", near(two.company.marketing, -share) && near(two.riders.marketing, -(1000 - share)) && near(two.company.marketing + two.riders.marketing, -1000) && (await labelOf("company-marketing")).includes("of AED 1,000.00, by money received"), JSON.stringify(two) + " share " + share);
  check("marketing: each side's profit is its own: money received, less refunds, stock and its share of marketing", near(two.company.profit, two.company.received + two.company.refunds + two.company.stock + two.company.marketing) && near(two.riders.profit, two.riders.received + two.riders.refunds + two.riders.stock + two.riders.marketing) && (await labelOf("company-profit")).startsWith((two.company.profit < 0 ? "Loss" : "Profit") + " Before salaries, monthly costs and other expenses.") && (await labelOf("riders-profit")).startsWith((two.riders.profit < 0 ? "Loss" : "Profit") + " Before salaries, monthly costs and other expenses."), JSON.stringify(two));
  check("marketing: it does not touch the balance, which is the money that came in", near(two.company.balance, one.company.balance) && near(two.riders.balance, one.riders.balance));

  /* ---------- The breakdown of a side ---------- */
  const report = boss.locator("[data-payout-report]");
  await bank.locator('[data-side-breakdown="company"]').click();
  await report.locator('[data-report-section="orders"]').waitFor();
  const companyMoney = await flat(report.locator('[data-report-section="money"]'));
  const companyOrders = await flat(report.locator('[data-report-section="orders"]'));
  const companyFigures = await flat(report.locator("[data-report-figures]"));
  const mine = await report.locator('[data-report-line="order"]:has-text("FOPAY")').count();
  check("breakdown: a side's button opens what came in on that side, and only that", (await boss.locator('[role=dialog]:visible').getAttribute("aria-label")) === "Delivery Companies: breakdown" && companyMoney.includes("Statement PAYTEST1 Paytest Express") && companyMoney.includes("AED 500.00") && !companyMoney.includes("Cash from") && near(num(await flat(report.locator('[data-report-total="money"]'))), two.company.received), companyMoney.slice(0, 300));
  check("breakdown: it lists the orders that money was for, each with what was collected, the delivery charge on it and its stock cost", mine === 3 && companyOrders.includes("FOPAY1 Payout Tester Statement PAYTEST1 AED 300.00 − AED 20.00 AED 60.00 2 pieces") && companyOrders.includes("FOPAY2 Payout Tester Statement PAYTEST1 AED 120.00 − AED 20.00 AED 40.00 1 piece") && companyOrders.includes("FOPAY9 Payout Tester Statement PAYTEST1 AED 90.00 − AED 20.00 AED 0.00 3 pieces · 3 with no cost price") && !companyOrders.includes("FOPAY3") && !companyOrders.includes("FOPAY4"), companyOrders.slice(0, 600));
  check("breakdown: the stock costs add up to the side's stock used, and its figures are on top", near(num(await flat(report.locator('[data-report-total="stock"]'))), -two.company.stock) && companyFigures.includes("Money received") && companyFigures.includes("Marketing share") && companyFigures.includes("Balance"), companyFigures);
  await boss.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });
  await bank.locator('[data-side-breakdown="riders"]').click();
  await report.locator('[data-report-section="orders"]').waitFor();
  const riderMoney = await flat(report.locator('[data-report-section="money"]'));
  const riderOrders = await flat(report.locator('[data-report-section="orders"]'));
  const riderTrip = await flat(report.locator('[data-report-line="trip"]:has-text("Paytest Rider")'));
  check("breakdown: the riders' side lists each trip (the cash before the rider's pay, his pay, what came to the company) and the orders it covers",
    /^Paytest Rider \d+ \w+ \d{4} · given to Test Owner 1 AED 180\.00 − AED 20\.00 AED 160\.00$/.test(riderTrip) && !riderMoney.includes("Riders' pay paid out of the cash") && near(num(await flat(report.locator('[data-report-total="money"]'))), two.riders.received) && !riderMoney.includes("Statement PAYTEST1") && /FOPAY4 Payout Tester Paytest Rider · trip of \d+ \w+ \d{4} AED 200\.00 − AED 20\.00 AED 50\.00 1 piece/.test(riderOrders) && !riderOrders.includes("FOPAY5") && !riderOrders.includes("FOPAY1 "),
    riderTrip + " | " + riderOrders.slice(0, 400));
  await boss.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });

  /* ---------- Create a Payout ---------- */
  const form = boss.locator("[data-payout-form]");
  const formError = form.locator("[data-payout-error]");
  await bank.locator('[data-create-payout="company"]').click();
  await form.waitFor();
  const shows = `${await form.getAttribute("data-payout-form")}|${num(await flat(form.locator("[data-payout-balance]")))}`;
  await form.locator("[data-payout-save]").click();
  const noAmount = await flat(formError);
  await form.locator("[data-payout-amount]").fill(String(two.company.balance + 1));
  await form.locator("[data-payout-note]").fill("Too much");
  await form.locator("[data-payout-save]").click();
  const tooMuch = await flat(formError);
  await form.locator("[data-payout-amount]").fill("200");
  await form.locator("[data-payout-note]").fill("");
  const leftSaid = num(await flat(form.locator("[data-payout-left]")));
  await form.locator("[data-payout-save]").click();
  const noPurpose = await flat(formError);
  await form.locator("[data-payout-what]").selectOption("hold");
  await form.locator("[data-payout-save]").click();
  const noReason = await flat(formError);
  check("create a payout: it opens for its own side with that side's balance, and asks for an amount and a reason", shows === `company|${two.company.balance}` && noAmount === "Enter the amount of the payout." && noPurpose === "Choose what the payout is for." && noReason === "Write the reason for this payout." && sql("select count(*) from payout_draws") === "0", `${shows} / ${noAmount} / ${noReason}`);
  check("create a payout: more than the side's balance is refused, and it says what will be left", tooMuch.includes("is left on Delivery Companies. Enter that or less.") && near(leftSaid, two.company.balance - 200), tooMuch + " " + leftSaid);
  await form.locator("[data-payout-note]").fill("Stock from the supplier");
  const takenPills = await form.locator("[data-taken-pill]").evaluateAll((all) => all.map((one) => one.getAttribute("data-taken-pill")).join(","));
  const takenFirst = await form.locator('[data-taken-pill="Test Owner"] input').isChecked();
  await form.locator('[data-taken-pill="Paytest Partner"]').click();
  await form.locator("[data-payout-save]").click();
  const row1 = past.locator('[data-payout-row="1"]');
  await row1.waitFor();
  check("create a payout: it asks which owner takes the money (the one making it, unless another is picked)", takenPills.split(",").includes("Paytest Partner") && takenPills.split(",").includes("Test Owner") && !takenPills.includes("Paytest Rider") && takenFirst && sql("select coalesce(taken_by_name, '') from payout_draws where number = 1") === "Paytest Partner" && (await flat(row1)).includes("by Test Owner · taken by Paytest Partner"), takenPills + " | " + (await flat(row1)));
  {
    const books = await boss.context().newPage();
    await books.goto(BASE + "/accounts/transactions?cat=in");
    const partner = books.locator('[data-in-hand]:visible [data-hand="Paytest Partner"] [data-held]');
    await partner.waitFor();
    check("create a payout: on Accounts the money is in the hand of the owner who took it", (await flat(partner)) === "AED 200.00" && (await flat(books.locator('[data-transactions]:visible tr:has-text("Payout 1: Stock from the supplier")'))).includes("+ AED 200.00 Payout 1: Stock from the supplier Paytest Partner"), await flat(books.locator("[data-in-hand]:visible")));
    await books.close();
  }
  const three = await both();
  const draw1 = sql("select number || '|' || side || '|' || amount || '|' || note || '|' || by_name from payout_draws");
  check("create a payout: it is kept in the list with its side, its reason, its amount and who made it", draw1 === "1|company|200.00|Stock from the supplier|Test Owner" && (await flat(row1.locator('[data-cell="side"]'))) === "Delivery Companies" && (await flat(row1.locator('[data-cell="note"]'))) === "Stock from the supplier" && (await flat(row1.locator('[data-cell="amount"]'))) === "AED 200.00" && (await flat(row1)).includes("by Test Owner") && (await form.count()) === 0, draw1 + " | " + (await flat(row1)));
  check("create a payout: that side's balance goes down by the amount; its profit, and the other side, stay as they were", near(three.company.balance, two.company.balance - 200) && near(three.company.profit, two.company.profit) && near(three.company.received, two.company.received) && near(three.riders.balance, two.riders.balance) && (await flat(bank.locator('[data-side="company"] [data-side-drawn]'))).includes("AED 200.00 paid out"), JSON.stringify(three));
  check("create a payout: the record says so", sql("select summary from audit_log where action = 'payout.created' order by at desc limit 1").startsWith("Created payout 1: AED 200.00 drawn from Delivery Companies (") && sql("select summary from audit_log where action = 'payout.created' order by at desc limit 1").endsWith("Reason: Stock from the supplier"), sql("select summary from audit_log where action = 'payout.created' order by at desc limit 1"));

  // The balance moved since the box was opened: not more than is there.
  await bank.locator('[data-create-payout="company"]').click();
  await form.waitFor();
  await form.locator("[data-payout-amount]").fill(String(three.company.balance));
  await form.locator("[data-payout-what]").selectOption("hold");
  await form.locator("[data-payout-note]").fill("All that is left");
  sql(`insert into payout_draws (number, side, amount, note, by_name) values (90, 'company', ${three.company.balance - 5}, 'Meanwhile', 'Someone else')`);
  await form.locator("[data-payout-save]").click();
  await formError.waitFor();
  const moved = await flat(formError);
  check("create a payout: one made meanwhile is counted: a payout is never more than what is left", moved === "Only AED 5.00 is left on Delivery Companies. Enter that or less." && sql("select count(*) from payout_draws") === "2", moved);
  sql("delete from payout_draws where number = 90");
  await boss.keyboard.press("Escape");

  // From the other side, all of it.
  await look();
  await bank.locator('[data-create-payout="riders"]').click();
  await form.waitFor();
  await form.locator("[data-payout-all]").click();
  await form.locator("[data-payout-what]").selectOption("hold");
  const allOfIt = num(await form.locator("[data-payout-amount]").inputValue());
  await form.locator("[data-payout-note]").fill("Owner's profit");
  await form.locator("[data-payout-save]").click();
  const row2 = past.locator('[data-payout-row="2"]');
  await row2.waitFor();
  const four = await both();
  const totalRow = await flat(past.locator("[data-payouts-total]"));
  check("create a payout: 'All of it' draws the whole balance of that side only, and the list adds the payouts up", near(allOfIt, three.riders.balance) && near(four.riders.balance, 0) && near(four.company.balance, three.company.balance) && (await flat(row2.locator('[data-cell="side"]'))) === "Private Riders" && totalRow.startsWith("All 2 payouts") && near(num(totalRow.replace("All 2 payouts", "")), 200 + three.riders.balance), totalRow + " " + JSON.stringify(four));

  /* ---------- Remove ---------- */
  await row2.locator("[data-payout-remove]").click();
  const removeAsk = await flat(boss.locator("[data-ask-text]"));
  await boss.locator("[data-ask-yes]").click();
  await row2.waitFor({ state: "detached" });
  const five = await both();
  check("remove: a payout made by mistake is taken out, and its amount is back on its side", removeAsk.includes("Remove Payout 2?") && removeAsk.includes("Owner's profit") && near(five.riders.balance, three.riders.balance) && near(five.company.balance, three.company.balance) && sql("select count(*) from payout_draws") === "1" && sql("select summary from audit_log where action = 'payout.removed' order by at desc limit 1").startsWith("Removed payout 2 ("), removeAsk);

  /* ---------- More comes in; some goes back ---------- */
  // One more statement and more cash from the rider (which now covers his
  // second order). Meanwhile FOPAY1's pieces came back into stock (an
  // exchange), and FOPAY2 was returned and its money sent back.
  order("FOPAY6", { cod: 320, pieces: 2, cost: 35, by: "company", ago: 5 });
  statement("PAYTEST2", 300, [["FOPAY6", "Delivered", 320], ["FOPAY1", "Delivered", 0]]);
  handover(130);
  sql(`
    update order_items set back_state = 'stock', back_at = now() where order_id in (select id from orders where tracking_number in ('FOPAY1', 'FOPAY2'));
    update orders set status = 'returned', returned_at = now(), refund_sent_at = now(), return_fee = 0 where tracking_number = 'FOPAY2';
  `);
  await look();
  const six = await both();
  check("later: the money keeps adding up on its side, and nothing starts again from zero", near(six.company.received - base.company.received, 800) && near(six.riders.received - base.riders.received, 310 - 40), JSON.stringify(six));
  check("later: pieces that came back into stock no longer count as stock used, the rider's second order now does, and an order on two statements counts once", near(six.company.stock - base.company.stock, -70) && near(six.riders.stock - base.riders.stock, -75) && (await labelOf("company-stock")).includes("delivered order"), `${six.company.stock} from ${base.company.stock}, ${six.riders.stock} from ${base.riders.stock}`);
  check("later: a refund sent to a customer comes off its own side: off the profit and off the balance", near(six.company.refunds - base.company.refunds, -120) && near(six.riders.refunds, base.riders.refunds) && near(six.company.balance, six.company.received + six.company.refunds - 200) && near(six.company.profit, six.company.received + six.company.refunds + six.company.stock + six.company.marketing), JSON.stringify(six));
  await bank.locator('[data-side-breakdown="company"]').click();
  await report.locator('[data-report-section="orders"]').waitFor();
  const refundList = await flat(report.locator('[data-report-section="refunds"]'));
  const laterOrders = await flat(report.locator('[data-report-section="orders"]'));
  await boss.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });
  check("later: the breakdown lists the refund, and the order whose pieces came back with no stock cost", refundList.includes("FOPAY2 Payout Tester AED 120.00") && laterOrders.includes("FOPAY1 Payout Tester Statement PAYTEST1 AED 300.00 − AED 40.00 AED 0.00 0 pieces") && laterOrders.includes("FOPAY6 Payout Tester Statement PAYTEST2 AED 320.00 − AED 20.00 AED 70.00 2 pieces") && (await report.count()) === 0, refundList + " | " + laterOrders.slice(0, 500));

  // A second rider, whose trip was settled on the Riders page: he kept his pay (2 × 15) out of the
  // 250 he collected, and 220 came. The breakdown says so trip by trip, and narrows to a rider and a trip.
  {
    const payOf = async () => num(/after (AED [\d,.]+) riders' pay/.exec(await flat(bank.locator('[data-side="riders"] [data-side-payments]')))?.[1] ?? "0");
    const payWas = await payOf();
    sql(`
      insert into users (name, email, password_hash, role, rider_fee) values ('Paytest Second', 'paytest.second@example.com', 'x', 'rider', 15);
      with h as (
        insert into rider_handovers (rider_id, rider_name, amount, commission, to_name, day, created_by_name, confirmed_at, confirmed_by_name)
        select id, 'Paytest Second', 220, 30, 'Test Owner', current_date, 'Test Owner', now(), 'Test Owner' from users where email = 'paytest.second@example.com'
        returning id, rider_id
      ), o as (
        insert into orders (customer_id, status, payment, cod_amount, total, tracking_number, rider_id, rider_name, rider_cash, delivery_charge, portal_at, dispatched_at, delivered_at, rider_handover_id)
        select '${customer}', 'delivered', 'cod', v.cod, v.cod, v.ref, h.rider_id, 'Paytest Second', v.cod, 15, now() - interval '2 days', now() - interval '1 day', now() - interval '30 minutes', h.id
        from h, (values ('FOPAY7', 100), ('FOPAY8', 150)) as v(ref, cod)
        returning id
      )
      insert into order_items (order_id, variant_id, quantity, unit_price, unit_cost) select o.id, '${variant}', 1, 100, 10 from o;
    `);
    await look();
    const eight = await both();
    const payNow = await payOf();
    check("trips: a trip settled with the rider adds what came after his pay, and the tile counts all of the riders' pay, whichever way it was taken",
      near(eight.riders.received - six.riders.received, 220) && near(payNow - payWas, 30) && near(eight.riders.stock - six.riders.stock, -20), `${eight.riders.received} from ${six.riders.received}, pay ${payNow} from ${payWas}`);
    await bank.locator('[data-side-breakdown="riders"]').click();
    await report.locator('[data-report-section="orders"]').waitFor();
    const trips = report.locator('[data-report-line="trip"]');
    const ordersShown = async () => (await report.locator('[data-report-line="order"]').evaluateAll((rows) => rows.map((row) => row.querySelector("a").textContent.trim()).filter((ref) => ref.startsWith("FOPAY")))).sort().join(",");
    const totals = async () => `${await flat(report.locator('[data-report-total="cash"]'))}|${await flat(report.locator('[data-report-total="pay"]'))}|${await flat(report.locator('[data-report-total="money"]'))}`;
    const allTotal = num(await flat(report.locator('[data-report-total="money"]')));
    const allOrders = await ordersShown();
    await report.locator('[data-report-rider="Paytest Second"]').click();
    const hisTrips = `${await trips.count()}|${await flat(trips.first())}|${await totals()}|${await ordersShown()}|${await flat(report.locator("[data-report-orders-of]"))}`;
    check("trips: picking a rider shows only his trips and his orders; a settled trip says the cash before his pay, his pay and what came",
      near(allTotal, eight.riders.received) && allOrders === "FOPAY4,FOPAY5,FOPAY7,FOPAY8" && /^1\|Paytest Second \d+ \w+ \d{4} · given to Test Owner 2 AED 250\.00 − AED 30\.00 AED 220\.00\|AED 250\.00\|− AED 30\.00\|AED 220\.00\|FOPAY7,FOPAY8\|Orders of Paytest Second, all trips$/.test(hisTrips),
      allTotal + " | " + allOrders + " | " + hisTrips);
    await report.locator('[data-report-rider="Paytest Rider"]').click();
    const firstTrips = `${await trips.count()}|${await totals()}`;
    await trips.filter({ hasText: "AED 180.00" }).click();
    const oneTrip = `${await trips.filter({ hasText: "AED 180.00" }).getAttribute("data-trip-picked")}|${await ordersShown()}|${await flat(report.locator("[data-report-orders-of]"))}`;
    await trips.filter({ hasText: "AED 130.00" }).click();
    const emptyTrip = `${await ordersShown()}|${await flat(report.locator('[data-report-section="orders"]'))}`;
    await report.locator("[data-report-clear]").click();
    const cleared = `${await report.locator('[data-report-rider="all"]').getAttribute("aria-pressed")}|${await ordersShown()}`;
    check("trips: picking a trip shows the orders of that trip alone; 'Show all' brings everything back",
      firstTrips === "2|AED 310.00|− AED 40.00|AED 270.00" && /^true\|FOPAY4,FOPAY5\|Orders of Paytest Rider's trip of \d+ \w+ \d{4}$/.test(oneTrip) && emptyTrip.startsWith("|") && emptyTrip.includes("No delivered orders on this trip.") && cleared === "true|FOPAY4,FOPAY5,FOPAY7,FOPAY8",
      firstTrips + " | " + oneTrip + " | " + emptyTrip.slice(0, 120) + " | " + cleared);
    await boss.keyboard.press("Escape");
    await report.waitFor({ state: "detached" });

    // "Create a Payout" from the riders: the trips can be picked, so nobody has to remember an amount.
    const tripRows = form.locator("[data-payout-trip]");
    const tripsListed = async () => (await tripRows.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-payout-trip")).filter((name) => name.startsWith("Paytest")))).sort().join(",");
    await bank.locator('[data-create-payout="riders"]').click();
    await form.waitFor();
    const offered = `${await tripsListed()}|${await form.locator("[data-payout-all]").count()}|${await form.locator("[data-payout-amount]").inputValue()}`;
    await form.locator('[data-payout-rider="Paytest Second"]').click();
    const hisOnly = `${await tripRows.count()}|${await flat(tripRows.first())}`;
    await tripRows.first().locator("input").check();
    const filled = `${await form.locator("[data-payout-amount]").inputValue()}|${await form.locator("[data-payout-amount]").getAttribute("readonly") !== null}|${await form.locator("[data-payout-all]").count()}|${num(await flat(form.locator("[data-payout-left]")))}`;
    await tripRows.first().locator("input").uncheck();
    const unticked = `${await form.locator("[data-payout-amount]").inputValue()}|${await form.locator("[data-payout-amount]").getAttribute("readonly") !== null}`;
    await tripRows.first().locator("input").check();
    check("pick trips: the riders' form lists the trips no payout has drawn, by rider; ticking one fills in its amount, and unticking gives the box back",
      offered === "Paytest Rider,Paytest Rider,Paytest Second|1|" && /^1\|Paytest Second · \d+ \w+ \d{4} 2 orders · given to Test Owner AED 220\.00$/.test(hisOnly) && filled === `220.00|true|0|${cents(eight.riders.balance - 220)}` && unticked === "|false",
      offered + " | " + hisOnly + " | " + filled + " | " + unticked);
    await form.locator("[data-payout-what]").selectOption("hold");
    await form.locator("[data-payout-note]").fill("Second's cash to the bank");
    await form.locator("[data-payout-save]").click();
    const tripRow = past.locator('[data-payout-row]').filter({ hasText: "Second's cash to the bank" });
    await tripRow.waitFor();
    const nine = await both();
    const drawNo = sql("select max(number) from payout_draws");
    const kept = sql("select p.side || '|' || p.amount || '|' || (select string_agg(h.rider_name, ',') from rider_handovers h where h.draw_id = p.id) from payout_draws p order by p.number desc limit 1");
    const saidFor = await flat(tripRow.locator("[data-payout-for]"));
    const logged = sql("select summary from audit_log where action = 'payout.created' order by at desc limit 1");
    check("pick trips: the payout is the amount of the trip, the trip remembers its payout, and the list and the record say whose trip it was",
      kept === "riders|220.00|Paytest Second" && near(nine.riders.balance, eight.riders.balance - 220) && /^For the trip of Paytest Second · \d+ \w+ \d{4}$/.test(saidFor) && /for the trip of Paytest Second \(\d+ \w+ \d{4}, AED 220\.00\)\. Reason: Second's cash to the bank$/.test(logged),
      kept + " | " + saidFor + " | " + logged);
    await bank.locator('[data-side-breakdown="riders"]').click();
    await report.locator('[data-report-section="orders"]').waitFor();
    const tagged = `${await report.locator("[data-trip-payout]").count()}|${await flat(report.locator('[data-report-line="trip"]').filter({ hasText: "Paytest Second" }).locator("[data-trip-payout]"))}`;
    await boss.keyboard.press("Escape");
    await report.waitFor({ state: "detached" });
    // A trip is drawn once: it is no longer offered. Two can be ticked together; one that went into a payout meanwhile is refused.
    await bank.locator('[data-create-payout="riders"]').click();
    await form.waitFor();
    const offeredNow = await tripsListed();
    const his = tripRows.filter({ hasText: "Paytest Rider" });
    await his.nth(0).locator("input").check();
    await his.nth(1).locator("input").check();
    const ticked = `${await form.locator("[data-payout-amount]").inputValue()}|${await flat(form.locator("label:has([data-payout-amount]) .label"))}`;
    sql(`update rider_handovers set draw_id = (select id from payout_draws order by number desc limit 1) where id = (select id from rider_handovers where rider_name = 'Paytest Rider' order by amount desc limit 1)`);
    await form.locator("[data-payout-what]").selectOption("hold");
    await form.locator("[data-payout-note]").fill("Both trips");
    await form.locator("[data-payout-save]").click();
    await formError.waitFor();
    const stale = `${await flat(formError)}|${sql("select max(number) from payout_draws")}`;
    sql("update rider_handovers set draw_id = null where rider_name = 'Paytest Rider'");
    await boss.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    check("pick trips: a trip in a payout is marked in the breakdown and is not offered again; several can be ticked, and one drawn meanwhile is refused",
      tagged === `1|Payout ${drawNo}` && offeredNow === "Paytest Rider,Paytest Rider" && ticked === "270.00|Amount to draw: the 2 trips ticked" && stale === `These trips have changed since the list was opened. Close this and open it again.|${drawNo}`,
      tagged + " | " + offeredNow + " | " + ticked + " | " + stale);
    // Removing the payout frees its trip.
    await look();
    await tripRow.locator("[data-payout-remove]").click();
    await boss.locator("[data-ask-yes]").click();
    await tripRow.waitFor({ state: "detached" });
    const ten = await both();
    await bank.locator('[data-create-payout="riders"]').click();
    await form.waitFor();
    const again = await tripsListed();
    await boss.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    check("pick trips: removing the payout puts the amount back and frees its trip to be picked again",
      near(ten.riders.balance, eight.riders.balance) && sql("select count(*) from rider_handovers where draw_id is not null") === "0" && again === "Paytest Rider,Paytest Rider,Paytest Second",
      ten.riders.balance + " | " + again);
  }

  /* ---------- What a payout is for ---------- */
  // "To hold" goes into the hand of who takes it (above). Any other is
  // counted at once as spent on that kind, on Accounts; For Stock can pay
  // the stock bills ticked.
  {
    const product = sql("select id from products order by created_at limit 1");
    sql(`insert into stock_purchases (product_id, units, total_cost, note) values ('${product}', 3, 30, 'PAYTEST stock')`);
    await look();
    const books = await boss.context().newPage();
    const kindTotal = async (kind) => Math.abs(num(await flat(books.locator(`[data-spend-frame]:visible [data-kind="${kind}"] [data-kind-total]`))));
    const handOf = () => flat(books.locator('[data-in-hand]:visible [data-hand="Test Owner"] [data-held]'));
    const billOnAccounts = () => books.locator('[data-bills]:visible [data-bill*="PAYTEST stock"]').count();
    const openBooks = async () => {
      await books.goto(BASE + "/accounts/transactions");
      await books.locator("[data-spend-frame]:visible").waitFor();
    };
    await openBooks();
    const adsWas = await kindTotal("marketing");
    const stockWas = await kindTotal("stock");
    const handWas = await handOf();
    const billWas = await billOnAccounts();
    // For Marketing
    await bank.locator('[data-create-payout="company"]').click();
    await form.waitFor();
    await form.locator("[data-payout-amount]").fill("10");
    await form.locator("[data-payout-note]").fill("Ads for the sale");
    await form.locator("[data-payout-save]").click();
    const noFor = await flat(formError);
    await form.locator("[data-payout-what]").selectOption("marketing");
    const hint = await flat(form.locator("[data-payout-what-hint]"));
    const spentBy = await flat(form.locator("fieldset:has([data-payout-taken]) legend"));
    await form.locator("[data-payout-save]").click();
    const adsRow = past.locator("[data-payout-row]").filter({ hasText: "Ads for the sale" });
    await adsRow.waitFor();
    const adsTag = await flat(adsRow.locator("[data-payout-purpose] option:checked"));
    await openBooks();
    const adsNow = await kindTotal("marketing");
    check("for: a payout says what it is for; For Marketing counts at once as Marketing spent on Accounts, and goes into no one's hand",
      noFor === "Choose what the payout is for." && hint === "This pays for ads. What the ads cost is typed on Marketing Spend: the payout is not counted on top of it." && spentBy === "Spent by" && adsTag === "For Marketing" && sql("select purpose from payout_draws where note = 'Ads for the sale'") === "marketing" && near(adsNow, adsWas + 10) && (await handOf()) === handWas,
      [noFor, hint, spentBy, adsTag, adsWas, adsNow, handWas, await handOf()].join(" | "));
    const adsLine = books.locator('[data-spend-frame]:visible [data-kind="marketing"] [data-kind-line*="Ads for the sale"]');
    check("for: the payout is a line in the Marketing column", (await adsLine.count()) === 1 && (await flat(adsLine)).includes("AED 10.00"), await flat(books.locator('[data-kind="marketing"]:visible')));
    // What a payout is For can be changed afterwards (old payouts are all "To hold").
    const changeFor = async (next) => {
      await adsRow.locator("select[data-payout-purpose]").selectOption(next);
      await boss.locator("[data-ask-yes]").click();
      await adsRow.locator(`select[data-payout-purpose="${next}"]`).waitFor();
    };
    await changeFor("hold");
    await openBooks();
    const heldNow = await handOf();
    const adsHeld = await kindTotal("marketing");
    await changeFor("salaries");
    await openBooks();
    const salaryLine = await books.locator('[data-spend-frame]:visible [data-kind="salaries"] [data-kind-line*="Ads for the sale"]').count();
    await changeFor("marketing");
    await openBooks();
    check("for: what a payout is For can be changed: To hold puts it in the hand, For Salaries counts it there, and back",
      near(adsHeld, adsWas) && num(heldNow) > num(handWas) + 9.99 && near(num(heldNow), num(handWas) + 10) && salaryLine === 1 && near(await kindTotal("marketing"), adsWas + 10) && (await handOf()) === handWas && sql("select count(*) from audit_log where action = 'payout.purpose'") === "3" && sql("select summary from audit_log where action = 'payout.purpose' order by at desc limit 1").endsWith("For Salaries → For Marketing"),
      [adsHeld, adsWas, heldNow, handWas, salaryLine, await kindTotal("marketing"), sql("select string_agg(summary, ' | ') from audit_log where action = 'payout.purpose'")].join(" | "));
    // For Stock, paying a stock bill
    await bank.locator('[data-create-payout="company"]').click();
    await form.waitFor();
    await form.locator("[data-payout-what]").selectOption("stock");
    await form.locator("[data-payout-bill]").filter({ hasText: "PAYTEST stock" }).locator("input").check();
    const filled = `${await form.locator("[data-payout-amount]").inputValue()}|${(await form.locator("[data-payout-amount]").getAttribute("readonly")) !== null}`;
    await form.locator("[data-payout-note]").fill("Supplier paid");
    await form.locator("[data-payout-save]").click();
    const stockRow = past.locator("[data-payout-row]").filter({ hasText: "Supplier paid" });
    await stockRow.waitFor();
    const paidTag = await flat(stockRow.locator("[data-payout-paid]"));
    const paidLines = sql("select count(*) || '|' || sum(t.amount) || '|' || min(t.category) from transactions t join payout_draws d on d.id = t.payout_id where d.note = 'Supplier paid'");
    await openBooks();
    const stockNow = await kindTotal("stock");
    const billAfter = await billOnAccounts();
    check("for: For Stock pays the stock bills ticked: the amount is what is left on them, the bill is paid, and it counts as Stock spent, in no one's hand",
      billWas === 1 && filled === "30.00|true" && paidTag.includes("PAYTEST stock") && paidLines === "1|30.00|stock" && billAfter === 0 && near(stockNow, stockWas + 30) && (await handOf()) === handWas,
      [billWas, filled, paidTag, paidLines, billAfter, stockWas, stockNow].join(" | "));
    check("for: a payout that paid stock bills can't be changed to something else", (await stockRow.locator("select[data-payout-purpose]").count()) === 0 && (await flat(stockRow.locator("[data-payout-purpose]"))) === "For Stock");
    // Removing it puts the bill back to pay.
    await stockRow.locator("[data-payout-remove]").click();
    await boss.locator("[data-ask-yes]").click();
    await stockRow.waitFor({ state: "detached" });
    await openBooks();
    check("for: removing that payout puts the stock bill back to pay, and it is no longer spent",
      (await billOnAccounts()) === 1 && near(await kindTotal("stock"), stockWas) && sql("select count(*) from transactions where stock_purchase_id = (select id from stock_purchases where note = 'PAYTEST stock')") === "0");
    await books.close();
    sql("delete from payout_draws where note = 'Ads for the sale'; delete from stock_purchases where note = 'PAYTEST stock';");
    await look();
  }

  // Nothing is locked: money that turns out not to have arrived is taken
  // back, and the side's balance follows (below zero if more was drawn).
  await boss.goto(BASE + "/accounts/receipts");
  await boss.locator('main:visible button[aria-label="Actions for statement PAYTEST1"]').click();
  await boss.locator('[data-statement-menu] button:has-text("Money not received after all")').click();
  await boss.locator("[data-ask-yes]").click();
  for (let i = 0; i < 40 && sql("select count(*) from delivery_receipts where invoice_no = 'PAYTEST1' and received_at is null") !== "1"; i++) await boss.waitForTimeout(250);
  sql("update delivery_receipts set received_at = null, received_amount = null where invoice_no = 'PAYTEST2'");
  await look();
  const seven = await both();
  check("no locks: money marked as not received after all leaves its side, even after a payout was drawn; the balance then shows below zero", sql("select count(*) from delivery_receipts where invoice_no = 'PAYTEST1' and received_at is null") === "1" && near(seven.company.received, base.company.received) && near(seven.company.balance, base.company.balance - 120 - 200) && (seven.company.balance >= 0 || (await bank.locator('[data-line="company-balance"] dd').getAttribute("class")).includes("text-rose-700")), JSON.stringify(seven.company));

  // On a phone nothing runs off the side.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await phone.addCookies(await boss.context().cookies());
  const small = watch(await phone.newPage());
  await small.goto(BASE + "/accounts/payouts");
  await small.locator("main:visible [data-bank]").waitFor();
  check("phone: the page fits the screen", await small.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // Left as found.
  sql(`
    ${wipe}
    delete from marketing_spend;
    insert into marketing_spend select * from keep_spend;
    insert into marketing_spend_log select * from keep_spend_log;
    drop table keep_spend, keep_spend_log;
  `);

  check("no problems recorded on the server", sql("select count(*) from error_log where at > now() - interval '2 minutes'") === "0", sql("select message from error_log order by at desc limit 1"));
  check("no browser errors", errors.length === 0, errors.slice(0, 4).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("CRASH", e);
  process.exit(2);
});
