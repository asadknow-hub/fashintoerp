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
  sql(`
    delete from payouts;
    delete from delivery_receipts where invoice_no like 'PAYTEST%';
    delete from rider_handovers where rider_name = 'Paytest Rider';
    delete from orders where tracking_number like 'FOPAY%';
    delete from customers where name = 'Payout Tester';
    delete from users where email = 'paytest.rider@example.com';
    delete from delivery_companies where name = 'Paytest Express';
    insert into customers (name, phone) values ('Payout Tester', '0500000077');
    insert into delivery_companies (name, rate) values ('Paytest Express', 20);
    insert into users (name, email, password_hash, role, rider_fee) values ('Paytest Rider', 'paytest.rider@example.com', 'x', 'rider', 20);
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
  const open = boss.locator("main:visible [data-payout-open]");
  const amountOf = async (key) => num(await flat(open.locator(`[data-line="${key}"] dd`)));
  const labelOf = async (key) => flat(open.locator(`[data-line="${key}"] dt`));
  const look = async () => {
    await boss.goto(BASE + "/accounts/payouts");
    await open.waitFor();
  };

  /* ---------- The page, and who may see it ---------- */
  await look();
  const menu = (await boss.locator("[data-sidebar] nav a").allInnerTexts()).map((x) => x.trim());
  const sidesNow = async () => ({ companyStock: await amountOf("company-stock"), ridersStock: await amountOf("riders-stock"), companyPayout: await amountOf("company-payout"), ridersPayout: await amountOf("riders-payout") });
  const base = { received: await amountOf("received"), stock: await amountOf("stock"), riders: await amountOf("riders"), company: await amountOf("company"), ...(await sidesNow()) };
  const sideTitles = (await open.locator("[data-side] h3").allInnerTexts()).map((x) => x.trim()).join("|");
  check("payouts: the open payout is laid out as delivery companies beside private riders, with marketing under both, and no notes beside it",
    sideTitles === "Delivery Companies|Private Riders" && (await open.locator("[data-side] [data-line]").count()) === 6 && (await open.locator("[data-marketing] [data-marketing-total]").count()) === 1 && (await boss.locator("main:visible [data-payout-notes]").count()) === 0 && !(await flat(boss.locator("main:visible"))).includes("How a payout is worked out"),
    sideTitles);
  check("payouts: it is in the menu under Accounts in place of P&L, and is marked there", menu.includes("Payouts") && !menu.includes("P&L") && (await boss.locator('[data-sidebar] nav a[aria-current="page"]').innerText()).trim() === "Payouts" && (await flat(boss.locator("main:visible h1"))) === "Payouts", menu.join("|"));
  check("payouts: before any is closed, the open one is Payout 1 of everything received so far, and the list is empty", (await flat(open.locator("h2"))).startsWith("Open Payout 1") && (await flat(open)).includes("Everything received so far") && (await boss.locator("main:visible [data-payouts-none]").count()) === 1 && near(base.received, base.riders + base.company));
  await boss.goto(BASE + "/accounts/pnl?period=all");
  await boss.waitForURL(BASE + "/accounts/payouts");
  await staff.goto(BASE + "/accounts/payouts");
  await staff.waitForURL((url) => url.pathname === "/").catch(() => {});
  check("payouts: the old P&L address lands on Payouts, and Staff can't open it", new URL(staff.url()).pathname === "/" && (await staff.locator("[data-payout-open]").count()) === 0);

  /* ---------- Payout 1 ---------- */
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
  const one = { received: await amountOf("received"), company: await amountOf("company"), riders: await amountOf("riders"), stock: await amountOf("stock") };
  const oneSides = await sidesNow();
  check("payout 1: each side says the stock its own orders used, and its payout: the money received less that stock",
    near(oneSides.companyStock - base.companyStock, 60 + 40) && near(oneSides.ridersStock - base.ridersStock, 50) && near(oneSides.companyPayout, one.company - oneSides.companyStock) && near(oneSides.ridersPayout, one.riders - oneSides.ridersStock) && near(oneSides.companyPayout + oneSides.ridersPayout, one.received + one.stock),
    JSON.stringify(oneSides));
  check("payout 1: money received is the statement's money that arrived plus the rider's confirmed cash", near(one.company - base.company, 500) && near(one.riders - base.riders, 180) && near(one.received - base.received, 680), JSON.stringify(one));
  check("payout 1: stock used is the cost of the delivered orders that money was for: not the cancelled one, and the rider's orders only as far as his cash covers them", near(one.stock - base.stock, -(60 + 40 + 50)), `${one.stock} from ${base.stock}`);
  check("payout 1: pieces without a cost price are said", /\d+ pieces? ha(s|ve) no cost price, so the real figure is higher/.test(await flat(open.locator("[data-stock-unknown]"))));
  check("payout 1: without the marketing total the profit is said to be before marketing", (await labelOf("profit")).includes("before marketing") && (await flat(open.locator('[data-line="marketing"] dd'))) === "type the total above" && near(await amountOf("profit"), one.received + one.stock), await labelOf("profit"));

  // The lists behind the figures.
  await open.locator('[data-line-open="received"]').click();
  const report = boss.locator("[data-payout-report]");
  await report.waitFor();
  const moneyList = await flat(report.locator('[data-report-section="money"]'));
  check("payout 1: 'Money received' opens the payments behind it, and only those", moneyList.includes("Statement PAYTEST1 Paytest Express") && moneyList.includes("Cash from Paytest Rider given to Test Owner") && moneyList.includes("AED 500.00") && moneyList.includes("AED 180.00") && near(num(await flat(report.locator('[data-report-total="money"]'))), one.received) && (await report.locator('[data-report-section="used"]').count()) === 0, moneyList.slice(-300));
  await boss.keyboard.press("Escape");
  await open.locator('[data-line-open="stock"]').click();
  await report.waitFor();
  const usedList = await flat(report.locator('[data-report-section="used"]'));
  const mine = await report.locator('[data-report-line="used"]:has-text("FOPAY")').allInnerTexts();
  check("payout 1: 'Stock used' opens the orders with what their pieces cost, and where the money came through", mine.length === 4 && usedList.includes("FOPAY1 Payout Tester Statement PAYTEST1 2 AED 60.00") && usedList.includes("FOPAY2 Payout Tester Statement PAYTEST1 1 AED 40.00") && usedList.includes("FOPAY4 Payout Tester Rider Paytest Rider 1 AED 50.00") && usedList.includes("FOPAY9 Payout Tester Statement PAYTEST1 3 3 with no cost price AED 0.00") && !usedList.includes("FOPAY3") && !usedList.includes("FOPAY5"), mine.join(" / "));
  check("payout 1: the list adds up to the figure", near(num(await flat(report.locator('[data-report-total="used"]'))), -one.stock));
  await boss.keyboard.press("Escape");

  // Marketing: the total until now.
  const box = open.locator("[data-marketing-total]");
  await open.locator("[data-close-payout]").click();
  const noTotal = await flat(open.locator("[data-payout-error]"));
  await box.fill("4,000");
  const first = { marketing: await amountOf("marketing"), profit: await amountOf("profit"), label: await labelOf("profit") };
  check("payout 1: closing asks for the marketing total first; typed, all of it counts (it is the first payout)", noTotal.includes("Enter the total marketing spent until now") && near(first.marketing, -4000) && near(first.profit, one.received + one.stock - 4000) && (await flat(open.locator("[data-marketing-before]"))).includes("first payout"), JSON.stringify(first));
  check("payout 1: what is left is called profit or loss", first.label === (first.profit < 0 ? "Loss" : "Profit"), first.label);

  // The figures moved since the page was opened: nothing is closed.
  handover(1);
  await open.locator("[data-close-payout]").click();
  const question = await flat(boss.locator("[data-ask-text]"));
  await boss.locator("[data-ask-yes]").click();
  await open.locator("[data-payout-error]").waitFor();
  const moved = await flat(open.locator("[data-payout-error]"));
  check("payout 1: the question says the sum, and a payout is not closed on figures that changed meanwhile", question.includes("Close Payout 1?") && question.includes("Marketing since the last payout: − AED 4,000.00") && moved.includes("The figures changed since this page was opened") && sql("select count(*) from payouts") === "0", question + " | " + moved);
  sql("delete from rider_handovers where rider_name = 'Paytest Rider' and amount = 1");

  await look();
  await box.fill("4000");
  await open.locator("[data-close-payout]").click();
  await boss.locator("[data-ask-yes]").click();
  const row1 = boss.locator('main:visible [data-payout-row="1"]');
  await row1.waitFor();
  const closed1 = sql("select number || '|' || company_money || '|' || rider_money || '|' || marketing_total || '|' || marketing_before || '|' || profit || '|' || closed_by_name from payouts");
  const kept = { received: num(await flat(row1.locator('[data-cell="received"]'))), profit: num(await flat(row1.locator('[data-cell="profit"]'))), marketing: await flat(row1.locator('[data-cell="marketing"]')) };
  check("payout 1: closed, it is kept in the list with its figures and who closed it", near(kept.received, one.received) && near(kept.profit, first.profit) && kept.marketing === "− AED 4,000.00 total AED 4,000.00" && closed1.startsWith("1|") && closed1.endsWith("|4000.00|0.00|" + first.profit.toFixed(2) + "|Test Owner") && (await flat(row1)).includes("by Test Owner"), closed1 + " | " + JSON.stringify(kept));
  check("payout 1: the record says so", sql("select summary from audit_log where action = 'payout.closed' order by at desc limit 1").startsWith("Closed payout 1: AED " ), sql("select summary from audit_log where action = 'payout.closed' order by at desc limit 1"));
  const after = { title: await flat(open.locator("h2")), nothing: await open.locator("[data-payout-nothing]").count(), received: await amountOf("received"), stock: await amountOf("stock"), off: await open.locator("[data-close-payout]").isDisabled() };
  check("payout 1: the next one starts empty, and can't be closed while no money has come in", after.title.startsWith("Open Payout 2") && after.nothing === 1 && after.received === 0 && after.stock === 0 && after.off, JSON.stringify(after));
  check("payout 1: what it counted points at it", sql("select count(*) from delivery_receipts where invoice_no = 'PAYTEST1' and payout_id is not null") === "1" && sql("select count(*) from rider_handovers where rider_name = 'Paytest Rider' and payout_id is not null") === "1" && sql("select count(*) from payout_lines l join orders o on o.id = l.order_id where l.kind = 'used' and o.tracking_number in ('FOPAY1', 'FOPAY2', 'FOPAY4', 'FOPAY9')") === "4");

  // A closed payout opens its own lists.
  await row1.locator("[data-payout-view]").click();
  await report.waitFor();
  await report.locator('[data-report-section="used"]').waitFor();
  const closedLists = await flat(report);
  check("payout 1: clicking a closed payout shows its money and its orders", closedLists.includes("Statement PAYTEST1") && closedLists.includes("Cash from Paytest Rider") && closedLists.includes("FOPAY1 Payout Tester Statement PAYTEST1 2 AED 60.00") && closedLists.includes("FOPAY4 Payout Tester Rider Paytest Rider 1 AED 50.00") && !closedLists.includes("FOPAY5"), closedLists.slice(0, 500));
  await boss.keyboard.press("Escape");

  // Money a closed payout counted can't be changed behind its back.
  await boss.goto(BASE + "/accounts/receipts");
  await boss.locator('main:visible button[aria-label="Actions for statement PAYTEST1"]').click();
  await boss.locator('[data-statement-menu] button:has-text("Money not received after all")').click();
  await boss.locator("[data-ask-yes]").click();
  await boss.locator('main:visible [role=alert]:has-text("Payout 1")').waitFor();
  const lockedMoney = await flat(boss.locator('main:visible [role=alert]:has-text("Payout 1")').first());
  await boss.locator('main:visible button[aria-label="Actions for statement PAYTEST1"]').click();
  await boss.locator('[data-statement-menu] button:has-text("Delete")').click();
  await boss.locator("[data-ask-yes]").click();
  await boss.waitForTimeout(600);
  await boss.goto(BASE + "/riders");
  const cashRow = boss.locator('main:visible [data-handover="Paytest Rider"]').first();
  await cashRow.locator("[data-handover-reject]").click();
  await boss.locator("[data-ask-yes]").click();
  await cashRow.locator("[role=alert]").waitFor();
  const lockedCash = await flat(cashRow.locator("[role=alert]"));
  check("locks: a statement's money and a rider's cash that a closed payout counted can't be taken back or deleted", lockedMoney.includes("This statement's money is counted in Payout 1, which is closed") && lockedCash.includes("This cash is counted in Payout 1, which is closed") && sql("select count(*) from delivery_receipts where invoice_no = 'PAYTEST1' and received_at is not null and payout_id is not null") === "1" && sql("select count(*) from rider_handovers where rider_name = 'Paytest Rider'") === "1", lockedMoney + " | " + lockedCash);

  /* ---------- Payout 2 ---------- */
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
  const two = { received: await amountOf("received"), company: await amountOf("company"), riders: await amountOf("riders"), refunds: await amountOf("refunds"), stock: await amountOf("stock"), back: await flat(open.locator('[data-line="back"] dd')), stockLabel: await labelOf("stock") };
  check("payout 2: only what came in since payout 1 counts", near(two.company, 300) && near(two.riders, 130) && near(two.received, 430), JSON.stringify(two));
  check("payout 2: an order is counted once: the new delivered order and the rider's second one, not the order of payout 1 that is on a statement again", two.stockLabel.includes("2 delivered orders, 3 pieces"), two.stockLabel);
  check("payout 2: pieces of payout 1 that came back into stock come off the stock used, and a refund sent to a customer comes off the money", two.back === "+ AED 100.00" && near(two.stock, -(70 + 25 - 100)) && near(two.refunds, -120), JSON.stringify(two));
  await box.fill("3000");
  const low = await flat(open.locator("[data-marketing-low]"));
  await open.locator("[data-close-payout]").click();
  const lowError = await flat(open.locator("[data-payout-error]"));
  await box.fill("6000");
  const second = { marketing: await amountOf("marketing"), profit: await amountOf("profit"), label: await labelOf("profit"), before: await flat(open.locator("[data-marketing-before]")) };
  check("payout 2: a marketing total below the last one is refused", low.includes("less than last time (AED 4,000.00)") && lowError.includes("can't be less than at the last payout (AED 4,000.00)") && sql("select count(*) from payouts") === "1", low + " | " + lowError);
  check("payout 2: of the new total only the rise since payout 1 counts (6,000 − 4,000 = 2,000)", near(second.marketing, -2000) && second.before.includes("At Payout 1 it was AED 4,000.00") && near(second.profit, 430 - 120 - 2000 - (95 - 100)) && second.label === "Loss", JSON.stringify(second));
  await open.locator('[data-line-open="refunds"]').click();
  await report.waitFor();
  const refundList = await flat(report);
  await boss.keyboard.press("Escape");
  await open.locator('[data-line-open="stock"]').click();
  await report.waitFor();
  const backList = await flat(report.locator('[data-report-section="back"]'));
  await boss.keyboard.press("Escape");
  check("payout 2: the refund and the pieces that came back open their orders", refundList.includes("FOPAY2 Payout Tester AED 120.00") && backList.includes("FOPAY1 Payout Tester Statement PAYTEST1 AED 60.00") && backList.includes("FOPAY2 Payout Tester Statement PAYTEST1 AED 40.00"), refundList + " | " + backList);
  await open.locator("[data-close-payout]").click();
  await boss.locator("[data-ask-yes]").click();
  const row2 = boss.locator('main:visible [data-payout-row="2"]');
  await row2.waitFor();
  const closed2 = sql("select company_money || '|' || rider_money || '|' || refunds || '|' || marketing_total || '|' || marketing_before || '|' || stock_used || '|' || stock_back || '|' || profit || '|' || orders || '|' || pieces from payouts where number = 2");
  const totalRow = await flat(boss.locator("main:visible [data-payouts-total]"));
  check("payout 2: closed with its own figures; payout 1 stays as it was, and the list adds both up", closed2 === "300.00|130.00|120.00|6000.00|4000.00|95.00|100.00|-1685.00|2|3" && near(num(await flat(row1.locator('[data-cell="profit"]'))), first.profit) && totalRow.startsWith("All 2 payouts") && totalRow.includes("− AED 6,000.00") && (await flat(row2.locator('[data-cell="profit"]'))) === "− AED 1,685.00", closed2 + " | " + totalRow);
  check("payout 2: only the newest payout can be undone", (await row2.locator("[data-payout-undo]").count()) === 1 && (await row1.locator("[data-payout-undo]").count()) === 0);

  /* ---------- Undo ---------- */
  await row2.locator("[data-payout-undo]").click();
  const undoAsk = await flat(boss.locator("[data-ask-text]"));
  await boss.locator("[data-ask-yes]").click();
  await row2.waitFor({ state: "detached" });
  await open.locator('[data-line="refunds"]').waitFor();
  const again = { title: await flat(open.locator("h2")), received: await amountOf("received"), stock: await amountOf("stock"), refunds: await amountOf("refunds") };
  check("undo: the newest payout is taken out and what it counted is open again, exactly as before", undoAsk.includes("Undo Payout 2?") && again.title.startsWith("Open Payout 2") && near(again.received, 430) && near(again.stock, 5) && near(again.refunds, -120) && sql("select count(*) from payouts") === "1" && sql("select count(*) from delivery_receipts where invoice_no = 'PAYTEST2' and payout_id is null") === "1" && sql("select count(*) from payout_lines l join payouts p on p.id = l.payout_id where p.number = 2") === "0" && sql("select summary from audit_log where action = 'payout.undone' order by at desc limit 1").startsWith("Undid payout 2"), JSON.stringify(again));
  check("undo: payout 1 is now the newest, and can be undone in turn", (await row1.locator("[data-payout-undo]").count()) === 1);

  // On a phone nothing runs off the side.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await phone.addCookies(await boss.context().cookies());
  const small = watch(await phone.newPage());
  await small.goto(BASE + "/accounts/payouts");
  await small.locator("main:visible [data-payout-open]").waitFor();
  check("phone: the page fits the screen", await small.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // Left as found: the other suites' data is not in any payout.
  sql(`
    delete from payouts;
    delete from delivery_receipts where invoice_no like 'PAYTEST%';
    delete from rider_handovers where rider_name = 'Paytest Rider';
    delete from orders where tracking_number like 'FOPAY%';
    delete from customers where name = 'Payout Tester';
    delete from users where email = 'paytest.rider@example.com';
    delete from delivery_companies where name = 'Paytest Express';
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
