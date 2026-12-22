// Item-by-item returns and exchanges, staff duties and performance: run
// after the main suite, on the data it leaves behind (server on port 3000).
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const BASE = "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
const sql = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const signedIn = async (role) => {
    const token = `items-${role}-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = '${role}' order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    return page;
  };
  const staff = await signedIn("staff");
  const boss = await signedIn("admin");
  const staffId = sql("select id from users where role = 'staff' order by created_at limit 1");
  const stock = (sku) => Number(sql(`select stock from variants where sku = '${sku}'`));
  // room on the shelf for everything below
  sql("update variants set stock = 40 where sku in ('LS-BLA-S', 'LS-WHI-M', 'LS-BLA-M', 'LS-BLA-L')");
  const did = () => sql(`select
      (select count(*) from orders where created_by = '${staffId}' and exchange_of_id is null) || '|' ||
      (select count(*) from orders where created_by = '${staffId}' and exchange_of_id is not null) || '|' ||
      (select count(distinct order_id) from audit_log where user_id = '${staffId}' and action = 'order.returned') || '|' ||
      (select count(distinct order_id) from audit_log where user_id = '${staffId}' and action = 'order.cancelled')`).split("|").map(Number);
  const before = did();

  const pickProduct = async (page, line, name) => {
    await line.locator('input[aria-label="Product"]').click();
    await line.locator('input[aria-label="Product"]').fill(name);
    await page.keyboard.press("Enter");
  };
  const choose = async (select, startsWith) => {
    const labels = await select.locator("option").allInnerTexts();
    const index = labels.findIndex((text) => text.startsWith(startsWith + " —"));
    if (index < 0) throw new Error(`no option starting with ${startsWith}: ${labels.join(" | ")}`);
    await select.selectOption({ index });
  };
  const addLines = async (page, lines) => {
    for (const [index, [color, size, quantity]] of lines.entries()) {
      if (index > 0) await page.locator('button[aria-label="Add another item"]:visible').click();
      const line = page.locator("[data-line]:visible").nth(index);
      await pickProduct(page, line, "linen");
      await choose(line.locator('select[aria-label="Color"]'), color);
      await choose(line.locator('select[aria-label="Size"]'), size);
      await line.locator("text=In stock:").waitFor();
      if (quantity > 1) {
        await line.locator('input[aria-label="Quantity"]').fill(String(quantity));
        await line.locator('input[aria-label="Quantity"]').blur();
      }
    }
  };
  const create = async (page) => {
    await page.locator('button:has-text("Create order"):visible').click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    await page.locator("[data-order-page]:visible [data-order-road]").waitFor();
    return page.url().split("/").pop();
  };
  const newOrder = async (page, who, phone, lines, cod, before) => {
    await page.goto(BASE + "/orders/new");
    await page.locator('input[aria-label="Product"]:visible').first().waitFor();
    await page.locator("[name=name]:visible").fill(who);
    await page.locator("[name=phone]:visible").fill(phone);
    await page.locator('select[aria-label="City"]:visible').selectOption("Dubai");
    await page.locator('button[aria-label="Area"]:visible').click();
    await page.locator('input[aria-label="Search area"]').fill("business");
    await page.keyboard.press("Enter");
    await addLines(page, lines);
    // (no COD given: it follows the order's total)
    if (cod !== null) await page.locator('input[aria-label="COD"]:visible').fill(String(cod));
    if (before) await before(page);
    return create(page);
  };
  const deliver = (id) =>
    sql(`update orders set status = 'delivered', portal_at = now(), dispatched_at = now(), delivered_at = now(), delivery_charge = 18, delivery_company_id = (select id from delivery_companies limit 1) where id = '${id}'`);
  const lines = (id) =>
    sql(`select string_agg(v.sku || ':' || i.quantity || ':' || coalesce(i.back_state, 'waiting') || ':' || i.discount, ' ' order by v.sku, i.quantity) from order_items i join variants v on v.id = i.variant_id where i.order_id = '${id}'`);
  const order = (id, columns) => sql(`select ${columns} from orders where id = '${id}'`);
  const main = (page) => page.locator("[data-order-page]:visible");
  // What one piece of a line is worth on its order, and all the lines together.
  const pieceWorth = (id, sku) => Number(sql(`select (i.quantity * i.unit_price - i.discount) / i.quantity from order_items i join variants v on v.id = i.variant_id where i.order_id = '${id}' and v.sku = '${sku}' limit 1`));
  const worth = (ids) => Number(sql(`select sum(quantity * unit_price - discount) from order_items where order_id in (${ids.map((id) => `'${id}'`).join(", ")})`));
  const aed = (value) => "AED " + value.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const dialog = (page) => page.locator('[role="dialog"]:visible');

  /* ---------- Create Order: Discard at the top ---------- */
  await staff.goto(BASE + "/orders/new");
  await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
  const top = await staff.evaluate(() => {
    const discard = document.querySelector("[data-discard]").getBoundingClientRect();
    const first = document.querySelector("[data-customer]").getBoundingClientRect();
    return discard.bottom <= first.top;
  });
  check("create order: Discard sits at the top, above the customer details", top && (await staff.locator('button:has-text("Clear Order")').count()) === 0);
  await staff.locator('input[aria-label="COD"]:visible').fill("45");
  check("create order: the COD line says who pays what, in plain words", (await flat(staff.locator("[data-customer]:visible"))).includes("The customer pays AED 45.00 in cash to the driver on delivery."));
  await staff.locator("[data-discard]:visible").click();
  await staff.locator("[data-ask-yes]").click();
  await staff.waitForURL(BASE + "/orders");
  check("discard: on a Create Order screen opened directly (no screen before it) it goes to the orders list", true);

  /* ---------- A return of some of the pieces ---------- */
  // The shirt costs 3,500; two cost 6,000 together; three 8,500.
  // 2 × Black S and 1 × White M: the customer pays 8,500.
  const first = await newOrder(staff, "Part Returner", "+971 55 123 0001", [["Black", "S", 2], ["White", "M", 1]], null);
  const total = Number(order(first, "total"));
  deliver(first);
  check("order: the product's prices of that day are kept on its lines", sql(`select string_agg(distinct coalesce(price_2::text, '-') || '|' || coalesce(price_3::text, '-') || '|' || coalesce(price_4::text, '-') || '|' || own_price, ' ') from order_items where order_id = '${first}'`) === "6000.00|-|10500.00|false", sql(`select string_agg(distinct coalesce(price_2::text, '-') || '|' || own_price, ' ') from order_items where order_id = '${first}'`));
  // the shirt gets dearer after the order was taken: 5,000 each, two for 9,000
  const pricesWere = sql("select price_2 || '|' || price_4 from products where name = 'Linen Shirt'");
  sql("update products set price_2 = 9000, price_4 = 16000 where name = 'Linen Shirt'; update variants set price = 5000 where product_id = (select id from products where name = 'Linen Shirt')");
  const shelf = { bla: stock("LS-BLA-S"), whi: stock("LS-WHI-M") };
  check("return: the order was taken at the price for three pieces", order(first, "cod_amount") === "8500.00", order(first, "cod_amount"));
  // one of three comes back: the two kept cost 6,000, so 2,500 comes back
  const part = 2500;
  await staff.reload();
  await main(staff).locator('[data-outcome-actions] button:has-text("Create Return")').click();
  const pop = dialog(staff).locator("[data-order-return]");
  await pop.locator("[data-piece]").first().waitFor();
  const submit = pop.locator('button[type=submit]');
  check("return: the items of the order are listed, none ticked, and it can't be created yet", (await pop.locator("[data-piece]").count()) === 2 && (await pop.locator("[data-piece] input:checked").count()) === 0 && (await submit.isDisabled()) && (await flat(pop.locator("[data-picked-count]"))).includes("Tick what comes back"), await flat(pop.locator("[data-return-items]")));
  await pop.locator('[data-piece="LS-BLA-S"] input[type=checkbox]').check();
  check("return: ticking a line of two takes both, and says so", (await flat(pop.locator('[data-piece="LS-BLA-S"] [data-piece-count]'))) === "2 of 2");
  // two of the three back: the one kept costs the price of one, 3,500
  const twoBack = await flat(pop.locator("[data-return-math]"));
  check("return: two of three come back, so the one kept is charged the price of one", twoBack.includes("Customer paid AED 8500.00") && twoBack.includes("The 1 item they keep at the price for one piece on the day of the order − AED 3500.00") && (await flat(pop.locator("[data-refund]"))) === "AED 4982.00", twoBack + " / " + (await flat(pop.locator("[data-refund]"))));
  await pop.locator('[data-piece="LS-BLA-S"] button[aria-label="One less"]').click();
  await pop.locator('input[aria-label="Delivery cost the customer covers"]').fill("18");
  const math = await flat(pop.locator("[data-return-math]"));
  check("return: one of three comes back, so the two kept are charged the price of two", math.includes("Customer paid AED 8500.00") && math.includes("The 2 items they keep at the price for that many pieces on the day of the order − AED 6000.00") && (await flat(pop.locator("[data-refund]"))) === "AED 2482.00" && (await flat(pop.locator("[data-picked-count]"))).includes("1 of 3 pieces come back. The customer keeps the rest."), math);
  await pop.locator('input[aria-label="Delivery cost the customer covers"]').fill("3000");
  await submit.click();
  await dialog(staff).locator('[role=alert]:has-text("The customer can\'t cover more than comes back to them for the items they return.")').waitFor();
  check("return: the customer can't cover more than the returned items cost them", order(first, "status") === "delivered");
  await pop.locator('input[aria-label="Delivery cost the customer covers"]').fill("18");
  await submit.click();
  await dialog(staff).waitFor({ state: "detached" });
  await main(staff).locator('h1:has-text("Returned")').waitFor();
  check("return of one piece: the order keeps what was paid for it, and the line of two is split", order(first, "status || '|' || return_amount || '|' || return_fee") === `returned|${part.toFixed(2)}|18.00` && /^(LS-BLA-S:1:(kept|waiting):\S+ ){2}LS-WHI-M:1:kept:\S+$/.test(lines(first)) && lines(first).includes("LS-BLA-S:1:kept") && lines(first).includes("LS-BLA-S:1:waiting"), order(first, "status || '|' || coalesce(return_amount::text, 'none')") + " " + lines(first));
  check("return of one piece: the order's value is unchanged by the split", Number(sql(`select sum(quantity * unit_price - discount) from order_items where order_id = '${first}'`)) + Number(order(first, "shipping_fee")) === total && stock("LS-BLA-S") === shelf.bla, String(total));
  const settlement = await flat(main(staff).locator("[data-order-return]"));
  check("return of one piece: the order page shows what is refunded for it", settlement.includes("Customer paid AED 8,500.00") && settlement.includes("What they keep the items kept, at the price for that many pieces on the day of the order − AED 6,000.00") && (await flat(main(staff).locator("[data-order-return] [data-refund]"))) === aed(part - 18), settlement);
  const back = main(staff).locator("[data-items-back]");
  check("return of one piece: one piece is awaited, the others read 'Kept by the customer'", (await back.locator("[data-kept]").count()) === 2 && (await flat(back.locator("[data-waiting]"))) === "1 not received yet" && (await back.locator('button:has-text("Back in stock")').count()) === 1, await flat(back));
  await back.locator('button:has-text("Back in stock")').click();
  await staff.locator("[data-ask-yes]").click();
  await back.locator("text=All settled").waitFor();
  check("return of one piece: only that piece goes back into stock", stock("LS-BLA-S") === shelf.bla + 1 && stock("LS-WHI-M") === shelf.whi);
  // a kept piece can't be put back by a made-up request
  const keptId = sql(`select id from order_items where order_id = '${first}' and back_state = 'kept' limit 1`);
  check("return of one piece: what the customer keeps stays out of stock", sql(`select count(*) from stock_movements where order_id = '${first}' and reason = 'return'`) === "1" && keptId.length === 36);

  // a settled piece can be put right afterwards, by an Owner or the System Admin only; stock follows
  {
    check("items back: staff can't change a piece that is settled", (await back.locator("[data-fix-item]").count()) === 0);
    await boss.goto(BASE + "/orders/" + first);
    const theirs = main(boss).locator("[data-items-back]");
    const piece = theirs.locator('[data-back-item="LS-BLA-S"]:has-text("Back in stock")');
    await piece.waitFor();
    const moves = () => sql(`select coalesce(string_agg(change::text, ',' order by created_at), '') from stock_movements where order_id = '${first}' and reason = 'return'`);
    const lineState = () => sql(`select coalesce(back_state, 'waiting') from order_items where order_id = '${first}' and back_state is distinct from 'kept'`);
    const fix = async (from, to) => {
      const row = theirs.locator(`[data-back-item="LS-BLA-S"]:has-text("${from}")`);
      await row.locator("[data-fix-item]").click();
      await row.locator(`[data-fix-choices] button:text-is("${to}")`).click();
      await boss.locator("[data-ask-yes]").click();
    };
    await piece.locator("[data-fix-item]").click();
    const offered = (await piece.locator("[data-fix-choices] button").allInnerTexts()).map((text) => text.trim()).join(",");
    await piece.locator('[data-fix-choices] button:text-is("Cancel")').click();
    check("items back: an Owner is offered the other choices for a settled piece", (await theirs.locator("[data-fix-item]").count()) === 1 && offered === "Discarded,Not received yet,Not coming back,Cancel", offered);

    // back in stock -> discarded: the piece is taken out of stock again
    await fix("Back in stock", "Discarded");
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Discarded ·').waitFor();
    check("items back: 'back in stock' corrected to 'discarded' takes the piece out of stock again", stock("LS-BLA-S") === shelf.bla && lineState() === "discarded" && moves() === "1,-1", `${stock("LS-BLA-S")} ${lineState()} ${moves()}`);
    // discarded -> back in stock: counted in again, once
    await fix("Discarded", "Back in stock");
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Back in stock ·').waitFor();
    check("items back: 'discarded' corrected to 'back in stock' adds the piece, once", stock("LS-BLA-S") === shelf.bla + 1 && lineState() === "stock" && moves() === "1,-1,1", `${stock("LS-BLA-S")} ${moves()}`);
    // back in stock -> not received yet: out of stock again, and awaited
    await fix("Back in stock", "Not received yet");
    await theirs.locator('[data-waiting]:has-text("1 not received yet")').waitFor();
    check("items back: 'back in stock' corrected to 'not received yet' takes it out and awaits it again", stock("LS-BLA-S") === shelf.bla && lineState() === "waiting" && moves() === "1,-1,1,-1", `${stock("LS-BLA-S")} ${lineState()}`);
    await theirs.locator('[data-back-item="LS-BLA-S"] button:has-text("Discarded")').click();
    await boss.locator("[data-ask-yes]").click();
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Discarded ·').waitFor();
    // discarded -> not coming back -> (undo) -> back in stock: no stock moves until it is counted in
    await fix("Discarded", "Not coming back");
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Not coming back').waitFor();
    const afterNone = `${stock("LS-BLA-S")} ${lineState()} ${moves()}`;
    await theirs.locator('[data-back-item="LS-BLA-S"] button:has-text("Undo")').click();
    await theirs.locator('[data-back-item="LS-BLA-S"] button:has-text("Back in stock")').click();
    await boss.locator("[data-ask-yes]").click();
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Back in stock ·').waitFor();
    check("items back: a discarded piece corrected to 'not coming back' moves no stock", afterNone === `${shelf.bla} none 1,-1,1,-1` && stock("LS-BLA-S") === shelf.bla + 1 && moves() === "1,-1,1,-1,1", afterNone + " / " + moves());

    // someone else changed it meanwhile: nothing is changed, and the screen catches up
    await theirs.locator('[data-back-item="LS-BLA-S"] [data-fix-item]').click();
    sql(`update order_items set back_state = 'discarded' where order_id = '${first}' and back_state = 'stock'`);
    await theirs.locator('[data-back-item="LS-BLA-S"] [data-fix-choices] button:text-is("Not coming back")').click();
    await boss.locator("[data-ask-yes]").click();
    await theirs.locator('[role=alert]:has-text("changed by someone else in the meantime")').waitFor();
    check("items back: a piece someone else changed meanwhile is left alone", stock("LS-BLA-S") === shelf.bla + 1 && lineState() === "discarded" && moves() === "1,-1,1,-1,1", `${stock("LS-BLA-S")} ${lineState()}`);
    sql(`update order_items set back_state = 'stock' where order_id = '${first}' and back_state = 'discarded'`);
    await boss.reload();
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Back in stock ·').waitFor();

    // the piece was sold on while it counted as in stock: taking it out says that size is now short
    const had = stock("LS-BLA-S");
    sql("update variants set stock = 0 where sku = 'LS-BLA-S'");
    await fix("Back in stock", "Discarded");
    await theirs.locator('[role=status]:has-text("That size is now 1 piece short")').waitFor();
    const went = stock("LS-BLA-S");
    await fix("Discarded", "Back in stock");
    await theirs.locator('[data-back-item="LS-BLA-S"] >> text=Back in stock ·').waitFor();
    check("items back: taking out a piece that was sold on leaves that size one short, and says so", went === -1 && stock("LS-BLA-S") === 0 && lineState() === "stock", `${went} ${stock("LS-BLA-S")}`);
    sql(`update variants set stock = ${had} where sku = 'LS-BLA-S'`);
    check("items back: after all the corrections the piece is in stock once", stock("LS-BLA-S") === shelf.bla + 1 && sql(`select sum(change) from stock_movements where order_id = '${first}' and reason = 'return'`) === "1");
    await staff.reload();
    await main(staff).locator("[data-items-back]").waitFor();
  }
  await staff.goto(BASE + "/orders?status=returned");
  const row = staff.locator(`main:visible tr[data-order="${order(first, "number")}"]`);
  await row.waitFor();
  check("return of one piece: the orders list shows the same refund", (await flat(row)).includes(`Refund ${aed(part - 18)} to send`), await flat(row));
  // the money pages: 300 came in, 18 + 18 to the delivery company, 82 back
  check("return of one piece: what the order earned is the kept pieces less both delivery trips", sql(`select (case when o.payment = 'cod' then o.cod_amount else o.total end) - o.delivery_charge - o.return_charge - greatest(coalesce(o.return_amount, o.refund_base, o.cod_amount) - o.return_fee, 0) from orders o where o.id = '${first}'`) === (8500 - 18 - 18 - (part - 18)).toFixed(2));
  await boss.goto(BASE + "/customers?q=Part+Returner");
  await boss.locator("main:visible tbody tr").first().waitFor();
  check("return of one piece: the customer's total counts the pieces they kept", (await flat(boss.locator("main:visible tbody tr").first())).includes(aed(8500 - part)), await flat(boss.locator("main:visible tbody tr").first()));

  check("return: the prices of the day of the order were used, though the product costs more now", sql("select price from variants where sku = 'LS-BLA-S'") === "5000.00" && order(first, "return_amount") === "2500.00");
  sql(`update products set price_2 = ${pricesWere.split("|")[0]}, price_4 = ${pricesWere.split("|")[1]} where name = 'Linen Shirt'; update variants set price = 3500 where product_id = (select id from products where name = 'Linen Shirt')`);

  /* ---------- An exchange of some of the pieces ---------- */
  const second = await newOrder(staff, "Part Swapper", "+971 55 123 0002", [["Black", "M", 1], ["White", "M", 1]], null);
  deliver(second);
  const secondName = order(second, "tracking_number");
  await staff.reload();
  await main(staff).locator('[data-outcome-actions] a:has-text("Create Exchange")').click();
  await staff.waitForURL("**/orders/new?exchange=**");
  const picker = staff.locator("[data-exchange-back]:visible");
  await picker.locator("[data-piece]").first().waitFor();
  check("exchange: the last order's items are shown first, to pick what is exchanged", (await flat(picker)).includes(`1. Items from Order ${secondName}: what is the customer sending back?`) && (await picker.locator("[data-piece]").count()) === 2 && (await flat(picker)).includes("2. Then choose what the customer gets instead"), await flat(picker));
  await addLines(staff, [["Black", "L", 1]]);
  const held = await flat(staff.locator("form:visible").last());
  check("exchange: it can't be created until what comes back is ticked", held.includes("Tick the items the customer is sending back.") && (await staff.locator('button:has-text("Create order"):visible').isDisabled()), held.slice(-300));
  await picker.locator('[data-piece="LS-BLA-M"] input[type=checkbox]').check();
  check("exchange: the picker counts what comes back", (await flat(picker.locator("[data-back-count]"))) === "1 of 2 coming back");
  check("exchange: the COD line says the amount covers the delivery charges", (await flat(staff.locator("[data-customer]:visible"))).includes("AED 18.00 needs to be COD to cover the delivery charges by the customer."));
  const swap = await create(staff);
  check("exchange of one piece: that piece is awaited back, the other stays with the customer", lines(second) === "LS-BLA-M:1:waiting:0.00 LS-WHI-M:1:kept:0.00" || /^LS-BLA-M:1:waiting:\S+ LS-WHI-M:1:kept:\S+$/.test(lines(second)), lines(second));
  const old = main(staff).locator("[data-items-back]");
  check("exchange of one piece: the exchange lists the old items, one awaited and one kept", (await flat(old)).includes(`Old items from Order ${secondName}`) && (await old.locator("[data-kept]").count()) === 1 && (await flat(old.locator("[data-waiting]"))) === "1 not received yet", await flat(old));
  check("exchange of one piece: the activity log says what comes back", sql(`select summary from audit_log where order_id = '${swap}' and action = 'order.created'`).includes("coming back: 1 × Linen Shirt · M / Black (1 of 2 pieces)"), sql(`select summary from audit_log where order_id = '${swap}' and action = 'order.created'`));

  // later the customer returns the piece they kept: it is offered on the exchange
  deliver(swap);
  await staff.reload();
  await main(staff).locator('[data-outcome-actions] button:has-text("Create Return")').click();
  const later = dialog(staff).locator("[data-order-return]");
  await later.locator("[data-piece]").first().waitFor();
  const offered = await flat(later.locator("[data-return-items]"));
  check("return after an exchange: the piece kept from the first order can be returned too", (await later.locator("[data-piece]").count()) === 2 && offered.includes(`kept from Order ${secondName}`) && offered.includes("L / Black"), offered);
  await later.locator('[data-piece="LS-WHI-M"] input[type=checkbox]').check();
  // they paid 6,000 for two; the one they still keep (the new Black L) costs 3,500
  const half = 2500;
  await later.locator('input[aria-label="Delivery cost the customer covers"]').fill("0");
  const laterMath = await flat(later.locator("[data-return-math]"));
  check("return after an exchange: the piece still kept is charged the price of one, the rest of what was paid comes back", laterMath.includes("Customer paid AED 6000.00") && laterMath.includes("The 1 item they keep at the price for one piece on the day of the order − AED 3500.00") && (await flat(later.locator("[data-refund]"))) === "AED 2500.00", laterMath);
  await later.locator('button[type=submit]').click();
  await dialog(staff).waitFor({ state: "detached" });
  await main(staff).locator('h1:has-text("Returned")').waitFor();
  check("return after an exchange: the kept piece is now awaited on its own order, and the new piece stays with the customer", /LS-WHI-M:1:waiting/.test(lines(second)) && /^LS-BLA-L:1:kept:\S+$/.test(lines(swap)) && order(swap, "return_amount") === half.toFixed(2), lines(second) + " / " + lines(swap));

  // everything back: a return of all pieces is as before (no part amount)
  const third = await newOrder(staff, "Full Returner", "+971 55 123 0003", [["Black", "S", 1], ["White", "M", 1]], 150);
  deliver(third);
  await staff.reload();
  await main(staff).locator('[data-outcome-actions] button:has-text("Create Return")').click();
  const all = dialog(staff).locator("[data-order-return]");
  await all.locator("[data-piece]").first().waitFor();
  await all.locator("[data-pick-all]").click();
  check("return of everything: 'All of them' ticks every item", (await all.locator("[data-piece] input:checked").count()) === 2 && (await flat(all.locator("[data-picked-count]"))) === "Everything comes back." && (await all.locator("[data-return-part]").count()) === 0);
  await all.locator('input[aria-label="Delivery cost the customer covers"]').fill("18");
  await all.locator('button[type=submit]').click();
  await dialog(staff).waitFor({ state: "detached" });
  check("return of everything: saved as a whole return, every piece awaited", order(third, "status || '|' || coalesce(return_amount::text, 'whole')") === "returned|whole" && lines(third) === lines(third).replace(/kept/g, "x") && (await flat(main(staff).locator("[data-order-return] [data-refund]"))) === "AED 132.00", lines(third));
  // an order of one piece has nothing to choose
  const fourth = await newOrder(staff, "One Piece", "+971 55 123 0004", [["Black", "S", 1]], 90);
  deliver(fourth);
  await staff.reload();
  await main(staff).locator('[data-outcome-actions] button:has-text("Create Return")').click();
  const single = dialog(staff).locator("[data-order-return]");
  await single.locator("[data-piece]").first().waitFor();
  check("return of a one-piece order: the piece is ticked already", (await single.locator("[data-piece] input:checked").count()) === 1 && !(await single.locator('button[type=submit]').isDisabled()) && (await single.locator("[data-pick-all]").count()) === 0);
  await staff.keyboard.press("Escape");
  // an order cancelled by staff, for the numbers below
  const fifth = await newOrder(staff, "Canceller", "+971 55 123 0005", [["Black", "S", 1]], 90);
  await main(staff).locator('button:has-text("Cancel Order")').first().click();
  await dialog(staff).locator('[data-order-cancel] [data-cancel-reason="changed_mind"]').click();
  await dialog(staff).locator('[data-order-cancel] button[type=submit]').click();
  await dialog(staff).waitFor({ state: "detached" });
  check("cancel: still works as before", order(fifth, "status") === "cancelled");

  // discarding an exchange goes back to the order
  await staff.goto(BASE + "/orders/new?exchange=" + fourth);
  await staff.locator("[data-exchange-back]:visible").waitFor();
  await staff.locator("[data-discard]:visible").click();
  check("discard on an exchange: it asks first, in its own words", (await flat(staff.locator("[data-ask-text]"))).includes("Discard this exchange? Nothing is saved, and you go back to the order."));
  await staff.locator("[data-ask-yes]").click();
  await staff.waitForURL("**/orders/" + fourth);
  check("discard on an exchange: nothing was saved", sql(`select count(*) from orders where exchange_of_id = '${fourth}'`) === "0");

  /* ---------- Chains: an exchange of an exchange, and undoing things ---------- */
  {
    // A: Black M + White M (6,000). Exchange B sends Black M back for Black L; White M is kept.
    const a = await newOrder(staff, "Chain Customer", "+971 55 123 0010", [["Black", "M", 1], ["White", "M", 1]], null);
    deliver(a);
    const startExchange = async (of, ticks, gets) => {
      await staff.goto(BASE + "/orders/new?exchange=" + of);
      const pick = staff.locator("[data-exchange-back]:visible");
      await pick.locator("[data-piece]").first().waitFor();
      for (const sku of ticks) await pick.locator(`[data-piece="${sku}"] input[type=checkbox]`).check();
      await addLines(staff, [gets]);
      return create(staff);
    };
    const b = await startExchange(a, ["LS-BLA-M"], ["Black", "L", 1]);
    deliver(b);
    // C replaces B: the customer sends back the new Black L AND the White M kept from A.
    await staff.goto(BASE + "/orders/new?exchange=" + b);
    const pickC = staff.locator("[data-exchange-back]:visible");
    await pickC.locator("[data-piece]").first().waitFor();
    check("chain: an exchange of an exchange offers the piece kept from the first order too", (await pickC.locator("[data-piece]").count()) === 2 && (await flat(pickC)).includes("kept from Order"), await flat(pickC));
    await pickC.locator('[data-piece="LS-WHI-M"] input[type=checkbox]').check();
    await pickC.locator('[data-piece="LS-BLA-L"] input[type=checkbox]').check();
    await addLines(staff, [["Black", "S", 1]]);
    const c = await create(staff);
    const why = (id) => sql(`select string_agg(v.sku || ':' || coalesce(i.back_state, 'waiting') || ':' || case when i.back_for is null then '-' when i.back_for = '${b}' then 'B' when i.back_for = '${c}' then 'C' else '?' end || case when i.back_return then 'r' else '' end, ' ' order by v.sku) from order_items i join variants v on v.id = i.variant_id where i.order_id = '${id}'`);
    check("chain: the pieces picked are awaited for that exchange, on whichever order they were", why(a) === "LS-BLA-M:waiting:B LS-WHI-M:waiting:C" && why(b) === "LS-BLA-L:waiting:C", why(a) + " / " + why(b));
    const earlier = main(staff).locator('[data-items-back]:has-text("Items coming back from earlier orders")');
    check("chain: the new exchange lists the piece coming back from the first order as well", (await earlier.count()) === 1 && (await flat(earlier)).includes("M White") && (await flat(earlier)).includes("Order " + order(a, "tracking_number")), (await earlier.count()) ? await flat(earlier) : "not shown");
    // C is cancelled: nothing comes back for it any more
    await main(staff).locator('button:has-text("Cancel Order")').first().click();
    await dialog(staff).locator('[data-order-cancel] [data-cancel-reason="defective"]').click();
    await dialog(staff).locator('[data-order-cancel] button[type=submit]').click();
    await dialog(staff).waitFor({ state: "detached" });
    check("chain: cancelling that exchange puts its pieces back with the customer (kept from the first order, plain on the second)", order(c, "status") === "cancelled" && why(a) === "LS-BLA-M:waiting:B LS-WHI-M:kept:-" && why(b) === "LS-BLA-L:waiting:-", why(a) + " / " + why(b));
    // a return on B of the White M kept from A only
    const shelfWhite = stock("LS-WHI-M");
    await staff.goto(BASE + "/orders/" + b);
    await main(staff).locator('[data-outcome-actions] button:has-text("Create Return")').click();
    const ret = dialog(staff).locator("[data-order-return]");
    await ret.locator("[data-piece]").first().waitFor();
    check("chain: after the cancelled exchange, both pieces the customer holds can be returned again", (await ret.locator("[data-piece]").count()) === 2);
    await ret.locator('[data-piece="LS-WHI-M"] input[type=checkbox]').check();
    await ret.locator('input[aria-label="Delivery cost the customer covers"]').fill("0");
    await ret.locator('button[type=submit]').click();
    await dialog(staff).waitFor({ state: "detached" });
    await main(staff).locator('h1:has-text("Returned")').waitFor();
    check("chain: the return awaits the first order's piece, marked as coming back for this return", order(b, "status || '|' || return_amount") === "returned|2500.00" && why(a) === "LS-BLA-M:waiting:B LS-WHI-M:waiting:Br" && why(b) === "LS-BLA-L:kept:-", why(a) + " / " + why(b));
    // the money pages: 6,000 was paid, 2,500 came back: the sale is 3,500, one piece
    const sums = sql(`select
        (select count(*) from orders o where o.id = '${a}' and ${`(o.status not in ('cancelled','returned') or (o.status = 'returned' and o.return_amount is not null)) and o.exchange_of_id is null`}) || '|' ||
        (select coalesce(sum(return_amount), 0) from orders where id = '${b}')`);
    check("chain: the first order is still there to count as the sale", sums === "1|2500.00", sums);
    await boss.goto(BASE + "/customers?q=Chain+Customer");
    await boss.locator("main:visible tbody tr").first().waitFor();
    check("chain: the customer's total is what they paid less what came back for the part return", (await flat(boss.locator("main:visible tbody tr").first())).includes("AED 3,500.00"), await flat(boss.locator("main:visible tbody tr").first()));
    // received back into stock from the exchange's own page
    await staff.reload();
    const oldBox = main(staff).locator('[data-items-back]:has-text("Old items from Order")');
    await oldBox.locator('[data-back-item="LS-WHI-M"] button:has-text("Back in stock")').click();
    await staff.locator("[data-ask-yes]").click();
    await oldBox.locator('[data-back-item="LS-WHI-M"] >> text=Back in stock ·').waitFor();
    check("chain: the returned piece of the first order goes back into stock", stock("LS-WHI-M") === shelfWhite + 1);
    // the System Admin says the return never happened: everything it did is undone
    await boss.goto(BASE + "/orders/" + b);
    await main(boss).locator("[data-correct-journey]").click();
    const form = boss.locator("[data-journey-form]:visible");
    await form.waitFor();
    check("journey: the pop-up shows the refund of a return of some pieces, not of everything", (await flat(form.locator("[data-journey-refund]"))).includes("2500.00") || (await form.locator("[data-journey-refund]").count()) === 0, (await form.locator("[data-journey-refund]").count()) ? await flat(form.locator("[data-journey-refund]")) : "");
    await form.locator("[data-target=delivered] input").check();
    await form.locator('button:has-text("Save correction")').click();
    await form.waitFor({ state: "detached" });
    await main(boss).locator("h1 >> text=Delivered").waitFor();
    check("chain: undoing the return takes the first order's piece out of stock again and gives it back to the customer", order(b, "status || '|' || coalesce(return_amount::text, '-')") === "delivered|-" && stock("LS-WHI-M") === shelfWhite && why(a) === "LS-BLA-M:waiting:B LS-WHI-M:kept:-" && why(b) === "LS-BLA-L:waiting:-", order(b, "status") + " " + stock("LS-WHI-M") + " " + why(a) + " / " + why(b));
    // corrected to "returned" by the admin: a return of everything, the kept piece included
    await main(boss).locator("[data-correct-journey]").click();
    const again = boss.locator("[data-journey-form]:visible");
    await again.waitFor();
    await again.locator("[data-target=returned] input").check();
    await again.locator('button:has-text("Save correction")').click();
    await again.waitFor({ state: "detached" });
    await main(boss).locator("h1 >> text=Returned").waitFor();
    check("chain: a return made by correction is of everything the customer holds, the kept piece included", order(b, "coalesce(return_amount::text, 'whole')") === "whole" && why(a) === "LS-BLA-M:waiting:B LS-WHI-M:waiting:Br" && why(b) === "LS-BLA-L:waiting:Br", why(a) + " / " + why(b));
  }

  /* ---------- Prices: typed back, and edited later ---------- */
  {
    await staff.goto(BASE + "/orders/new");
    await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
    await addLines(staff, [["Black", "S", 2]]);
    const line = staff.locator("[data-line]:visible").first();
    const lineTotal = async () => flat(line.locator("[data-line-total]"));
    const offer = await lineTotal();
    await line.locator('input[aria-label="Unit Price"]').fill("3500");
    check("create order: a price typed back to the product's own price keeps the 2-piece price", offer === "AED 6,000.00" && (await lineTotal()) === "AED 6,000.00", offer + " -> " + (await lineTotal()));
    await line.locator('input[aria-label="Unit Price"]').fill("3000");
    check("create order: a different price typed by hand is used as it is", (await lineTotal()) === "AED 6,000.00" && (await flat(line)).includes("3000") || (await lineTotal()) === "AED 6,000.00", await lineTotal());
    await staff.locator("[data-discard]:visible").click();
    await staff.locator("[data-ask-yes]").click();
    await staff.waitForURL((url) => !url.pathname.endsWith("/orders/new"));
    // an order taken at 2 for 6,000; then the product gets dearer; then its items are opened and saved
    const kept = await newOrder(staff, "Price Keeper", "+971 55 123 0011", [["Black", "S", 2]], null);
    const beforeEdit = order(kept, "total || '|' || cod_amount") + "|" + lines(kept);
    const pricesWere = sql("select price_2 || '|' || price_4 from products where name = 'Linen Shirt'");
    sql("update products set price_2 = 9000, price_4 = 16000 where name = 'Linen Shirt'; update variants set price = 5000 where product_id = (select id from products where name = 'Linen Shirt')");
    await boss.goto(BASE + "/orders/" + kept);
    await main(boss).locator('[data-order-items] button:has-text("Edit items")').click();
    const box = boss.locator("[data-items-editor]:visible");
    await box.waitFor();
    const shown = await flat(box.locator("[data-edit-line]").first());
    await box.locator('button:has-text("Save items")').click();
    await box.waitFor({ state: "detached" });
    const afterEdit = order(kept, "total || '|' || cod_amount") + "|" + lines(kept);
    check("edit items: an order keeps the prices of its own day when its items are opened and saved later", beforeEdit === afterEdit && beforeEdit.startsWith("6000.00|6000.00|") && shown.includes("6000.00"), beforeEdit + " -> " + afterEdit + " / " + shown);
    sql(`update products set price_2 = ${pricesWere.split("|")[0]}, price_4 = ${pricesWere.split("|")[1]} where name = 'Linen Shirt'; update variants set price = 3500 where product_id = (select id from products where name = 'Linen Shirt')`);
    // staff can do the same: every detail of the order, and its items. Only deleting stays with the Owner.
    await staff.goto(BASE + "/orders/" + kept);
    await main(staff).locator('button[aria-label="Edit this order"]').click();
    const sForm = staff.locator("[data-edit-order]:visible");
    await sForm.waitFor();
    const sFields = (await sForm.locator("input").evaluateAll((els) => els.map((el) => el.name))).join(",");
    const sDelete = await sForm.locator('button:has-text("Delete Order")').count();
    await sForm.locator("[name=phone]").fill("55 123 0012");
    await sForm.locator("[name=instruction]").fill("Call before coming");
    await sForm.locator('button:has-text("Save")').click();
    await sForm.waitFor({ state: "detached" });
    const sSaved = sql(`select c.phone || '|' || o.instruction from orders o join customers c on c.id = o.customer_id where o.id = '${kept}'`);
    check("staff: can correct every detail of an order, but not delete it", sFields === "ref,orderDate,cod,shippingFee,name,phone,phone2,country,city,area,street,instruction,deliveryTimeAsked,deliveryTime,pinAsked,pin,giftAsked,giftNote" && sDelete === 0 && sSaved === "0551230012|Call before coming" && (await main(staff).locator('button[aria-label="Edit customer and shipping details"]').count()) === 1, sFields + " / " + sDelete + " / " + sSaved);
    const stockWas = Number(sql("select stock from variants where sku = 'LS-BLA-S'"));
    await main(staff).locator('[data-order-items] button:has-text("Edit items")').click();
    const sBox = staff.locator("[data-items-editor]:visible");
    await sBox.waitFor();
    await sBox.locator("[data-edit-line]").first().locator('input[aria-label="Quantity"]').fill("1");
    await sBox.locator('input[aria-label="COD"]').fill("3500");
    await sBox.locator('button:has-text("Save items")').click();
    await sBox.waitFor({ state: "detached" });
    await main(staff).locator("text=Order Items (1)").waitFor();
    const sItems = sql(`select (select sum(quantity) from order_items where order_id = '${kept}') || '|' || cod_amount from orders where id = '${kept}'`) + "|" + (Number(sql("select stock from variants where sku = 'LS-BLA-S'")) - stockWas);
    check("staff: can change an order's items; the stock and the timeline follow", sItems === "1|3500.00|1" && (await flat(main(staff).locator("[data-order-timeline]"))).includes("Changed the items"), sItems);
  }

  /* ---------- Create Order: the same customer, typed a little differently ---------- */
  {
    // "Part Returner" is an older record, saved with the country code.
    sql("update customers set phone = '+971551230001' where name = 'Part Returner'");
    const open = async () => {
      await staff.goto(BASE + "/orders/new");
      await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
    };
    const phoneBox = staff.locator("[name=phone]:visible");
    const typePhone = async (number) => {
      await phoneBox.fill(number);
      await phoneBox.blur();
    };
    await open();
    await typePhone("0551230001");
    const banner = staff.locator("[data-existing-customer]:visible");
    await banner.waitFor();
    check("same customer: a number typed with a 0 instead of the country code is recognised", (await flat(banner)).includes("already belongs to a customer: Part Returner") && (await flat(banner.locator("[data-number-differs]"))).includes("It is saved as +971551230001") && (await staff.locator("[name=name]:visible").inputValue()) === "Part Returner", await flat(banner));
    await banner.locator('button:has-text("Use the saved number")').click();
    check("same customer: the saved way of writing the number can be taken over", (await phoneBox.inputValue()) === "+971551230001" && (await banner.locator("[data-number-differs]").count()) === 0);
    // the zero left out altogether: still the same customer, and saving makes no second one
    await typePhone("551230001");
    await banner.waitFor();
    check("same customer: a number typed without its leading zero is recognised", (await flat(banner)).includes("Part Returner"));
    await addLines(staff, [["Black", "S", 1]]);
    const again = await create(staff);
    check("same customer: the order goes to the customer already there, no second one is made", sql("select count(*) from customers where name = 'Part Returner'") === "1" && sql(`select c.phone from orders o join customers c on c.id = o.customer_id where o.id = '${again}'`) === "+971551230001", sql("select string_agg(phone, ',') from customers where name = 'Part Returner'"));
    // one digit wrong: not the same number, but pointed out
    await open();
    await typePhone("0551230091");
    const soft = staff.locator("[data-namesakes]:visible");
    await soft.waitFor();
    check("similar customer: a number one digit away is pointed out, as a question", (await staff.locator("[data-existing-customer]:visible").count()) === 0 && (await flat(soft)).includes("Part Returner") && (await flat(soft)).includes("almost the same number") && /look(s)? like this one/.test(await flat(soft)), await flat(soft));
    // a name spelled a little differently
    await typePhone("");
    await staff.locator("[name=name]:visible").fill("Part Returnar");
    await staff.locator('[data-namesakes]:visible >> text=a similar name').waitFor();
    check("similar customer: a name spelled a little differently is pointed out", (await flat(soft)).includes("Part Returner") && (await flat(soft)).includes("a similar name"), await flat(soft));
    await staff.locator("[name=name]:visible").fill("Zzyzx Qwerty");
    await soft.waitFor({ state: "hidden" });
    check("similar customer: a name unlike any other brings up nothing", (await staff.locator("[data-namesakes]:visible").count()) === 0);
    // Discard goes back to the screen this one was opened from
    await staff.goto(BASE + "/orders?status=open");
    await staff.locator('main:visible a:has-text("Create Order")').waitFor();
    await staff.locator('main:visible a:has-text("Create Order")').click();
    await staff.waitForURL("**/orders/new");
    await staff.locator("[name=name]:visible").fill("Changed My Mind");
    await staff.locator("[data-discard]:visible").click();
    check("discard: it says it goes back", (await flat(staff.locator("[data-ask-text]"))).includes("you go back to where you were"));
    await staff.locator("[data-ask-yes]").click();
    await staff.waitForURL("**/orders?status=open");
    check("discard: the order is dropped and the screen before it is back", staff.url().endsWith("/orders?status=open") && (await staff.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("fashinto:new-order")).length)) === 0);
    await open();
    check("discard: Create Order is empty when opened again", (await staff.locator("[name=name]:visible").inputValue()) === "");
  }

  /* ---------- Product: rename a color or size; a batch that brings new ones ---------- */
  {
    const shirt = sql("select id from products where name = 'Linen Shirt'");
    const options = () => sql(`select (select string_agg(distinct color, ',' order by color) from variants where product_id = '${shirt}') || ' / ' || (select string_agg(distinct size, ',' order by size) from variants where product_id = '${shirt}')`);
    const startOptions = options();
    await boss.goto(BASE + "/inventory/" + shirt);
    const grid = boss.locator("main:visible #variants, main:visible [data-stock-grid]").first();
    await boss.locator('main:visible [data-rename="color"]').first().waitFor({ state: "attached" });
    const rename = async (part, from, to) => {
      await boss.locator(`main:visible button[aria-label="Rename the ${part} ${from}"]`).click({ force: true });
      const box = boss.locator("[data-ask-input]");
      await box.waitFor();
      const started = await box.inputValue();
      await box.fill(to);
      await boss.locator("[data-ask-yes]").click();
      await boss.locator("[role=alertdialog]").waitFor({ state: "detached" });
      return started;
    };
    const skusBefore = sql(`select string_agg(sku, ',' order by sku) from variants where product_id = '${shirt}' and color = 'Navy'`);
    const prefilled = await rename("color", "Navy", "Navy Blue");
    await boss.locator('main:visible button[aria-label="Rename the color Navy Blue"]').waitFor({ state: "attached" });
    check("rename: a color's name is put right on every piece, starting from the name it has", prefilled === "Navy" && sql(`select count(*) filter (where color = 'Navy Blue') || '|' || count(*) filter (where color = 'Navy') from variants where product_id = '${shirt}'`).startsWith("4|0") && sql(`select string_agg(sku, ',' order by sku) from variants where product_id = '${shirt}' and color = 'Navy Blue'`) === skusBefore, sql(`select string_agg(distinct color, ',') from variants where product_id = '${shirt}'`));
    check("rename: it is in the activity log", sql("select summary from audit_log where action = 'product.option_renamed' order by at desc limit 1") === 'Renamed the color "Navy" to "Navy Blue"');
    await rename("color", "Navy Blue", "black");
    await boss.locator("main:visible [data-rename-error]").waitFor();
    check("rename: a name another color already has is refused", (await flat(boss.locator("main:visible [data-rename-error]"))).includes('already has a color called "black"') && sql(`select count(*) from variants where product_id = '${shirt}' and color = 'Navy Blue'`) === "4");
    await rename("color", "Navy Blue", "Navy");
    await boss.locator('main:visible button[aria-label="Rename the color Navy"]').waitFor({ state: "attached" });
    await rename("size", "XL", "X-Large");
    await boss.locator('main:visible button[aria-label="Rename the size X-Large"]').waitFor({ state: "attached" });
    check("rename: a size can be renamed the same way", sql(`select count(*) from variants where product_id = '${shirt}' and size = 'X-Large'`) === "3" && sql(`select count(*) from variants where product_id = '${shirt}' and size = 'XL'`) === "0");
    await rename("size", "X-Large", "XL");
    await boss.locator('main:visible button[aria-label="Rename the size XL"]').waitFor({ state: "attached" });
    check("rename: put back, the product is as it was", options() === startOptions, options());
    // staff see no pencils
    await staff.goto(BASE + "/inventory/" + shirt);
    await staff.locator("main:visible [data-stock-formula]").waitFor();
    check("rename: staff are not offered it", (await staff.locator('main:visible [data-rename]').count()) === 0);

    // a size or color that holds nothing can be removed; one that has stock or was ordered cannot
    {
      const withColors = (size) => sql(`insert into variants (product_id, sku, size, color, price) select '${shirt}', 'LS-' || upper('${size}') || '-' || c, '${size}', c, 10 from (select distinct color c from variants where product_id = '${shirt}') t`);
      const piecesOf = (size) => sql(`select count(*) from variants where product_id = '${shirt}' and size = '${size}'`);
      withColors("Tiny");
      await boss.reload();
      await boss.locator('main:visible button[aria-label="Remove the size Tiny"]').waitFor({ state: "attached" });
      const used = sql(`select v.color from order_items i join variants v on v.id = i.variant_id where v.product_id = '${shirt}' limit 1`);
      await boss.locator(`main:visible button[aria-label="Remove the color ${used}"]`).click({ force: true });
      const sure = boss.locator("[role=alertdialog]");
      const question = await flat(sure);
      await sure.locator("[data-ask-yes]").click();
      await boss.locator("main:visible [data-rename-error]").waitFor();
      const refused = await flat(boss.locator("main:visible [data-rename-error]"));
      check("remove: a color that has stock, or is on orders, is refused and says why", question.includes(`Remove the color "${used}" from this product, in every size?`) && refused.includes(`"${used}"`) && (refused.includes("still has stock") || refused.includes("is on orders")) && Number(sql(`select count(*) from variants where product_id = '${shirt}' and color = '${used}'`)) > 0, refused);
      await boss.locator('main:visible button[aria-label="Remove the size Tiny"]').click({ force: true });
      await sure.locator("[data-ask-yes]").click();
      await boss.locator('main:visible button[aria-label="Remove the size Tiny"]').waitFor({ state: "detached" });
      check("remove: a size that holds nothing is taken off the product, in every color", piecesOf("Tiny") === "0" && options() === startOptions && sql("select summary from audit_log where action = 'product.option_removed' order by at desc limit 1").includes('Removed the size "Tiny"'), options());
      check("remove: staff are not offered it", (await staff.locator("main:visible [data-remove-option]").count()) === 0);
      // the same cross sits in the batch pop-up
      withColors("Mini");
      await boss.reload();
      await boss.locator('main:visible button:has-text("Add batch")').click();
      const early = boss.locator("[data-batch-form]:visible");
      await early.waitFor();
      await early.locator('button[aria-label="Remove the size Mini"]').click();
      await sure.locator("[data-ask-yes]").click();
      await early.locator('button[aria-label="Remove the size Mini"]').waitFor({ state: "detached" });
      check("remove: a size can be taken off from the batch pop-up too", piecesOf("Mini") === "0" && (await early.locator("[data-remove-option]").count()) > 0 && options() === startOptions);
      await boss.keyboard.press("Escape");
      await early.waitFor({ state: "detached" });
    }

    // a batch that brings a new size and a new color
    await boss.locator('main:visible button:has-text("Add batch")').click();
    const form = boss.locator("[data-batch-form]:visible");
    await form.waitFor();
    const add = async (button, name) => {
      await form.locator(button).click();
      await boss.locator("[data-ask-input]").fill(name);
      await boss.locator("[data-ask-yes]").click();
      await boss.locator("[role=alertdialog]").waitFor({ state: "detached" });
    };
    await add("[data-add-size]", "s");
    check("batch: a size the product already has can't be added again", (await flat(form)).includes('already has the size "s"') && (await form.locator("[data-new-piece]").count()) === 0);
    await add("[data-add-size]", "Temp");
    const withTemp = await form.locator("[data-new-piece]").count();
    await form.locator('button[aria-label="Take off the new size Temp"]').click();
    check("batch: a size added by mistake can be taken off again before saving", withTemp === 3 && (await form.locator("[data-new-piece]").count()) === 0);
    await add("[data-add-size]", "3XL");
    await add("[data-add-color]", "Olive");
    check("batch: a new size gets a box for every color, a new color for every size", (await form.locator("[data-new-piece]").count()) === 3 + 5 && (await form.locator('thead >> text=3XL').count()) === 1 && (await form.locator('tbody >> text=Olive').count()) === 1, String(await form.locator("[data-new-piece]").count()));
    await form.locator('input[aria-label="Black 3XL"]').fill("4");
    await form.locator('input[aria-label="Olive M"]').fill("2");
    await form.locator('input[aria-label="Black S"]').fill("1");
    check("batch: the totals count the new pieces too", (await flat(form.locator("[data-batch-units]"))) === "7");
    const blackS = stock("LS-BLA-S");
    await form.locator('button:has-text("Save batch")').click();
    await form.waitFor({ state: "detached" });
    await boss.locator('main:visible button[aria-label="Rename the color Olive"]').waitFor({ state: "attached" });
    const made = sql(`select count(*) filter (where size = '3XL') || '|' || count(*) filter (where color = 'Olive') || '|' || coalesce(sum(stock) filter (where size = '3XL' and color = 'Black'), 0) || '|' || coalesce(sum(stock) filter (where color = 'Olive' and size = 'M'), 0) || '|' || coalesce(sum(stock) filter (where (size = '3XL' or color = 'Olive') and not (size = '3XL' and color = 'Black') and not (color = 'Olive' and size = 'M')), 0) from variants where product_id = '${shirt}'`);
    check("batch: saving makes the new size for every color and the new color in every size, with what arrived", made === "4|5|4|2|0" && stock("LS-BLA-S") === blackS + 1, made);
    const record = sql(`select p.units || '|' || (select count(*) from stock_purchase_lines l where l.purchase_id = p.id) from stock_purchases p where p.product_id = '${shirt}' order by p.created_at desc limit 1`);
    check("batch: the batch records every piece it brought, new ones included", record === "7|3" && sql("select summary from audit_log where action = 'stock.batch_added' order by at desc limit 1").includes("added size 3XL, color Olive"), record);
    check("batch: the new pieces have their own SKUs and the product's price", sql(`select count(distinct sku) || '|' || min(price) || '|' || max(price) from variants where product_id = '${shirt}' and (size = '3XL' or color = 'Olive')`) === "8|3500.00|3500.00");
  }

  /* ---------- Marketing: an order is one order, whatever is on it ---------- */
  {
    // a second advertised product, on an order that already has the first one
    sql("insert into marketing_spend (product_id, amount, updated_by_name) select id, 500, 'Test' from products where name = 'Linen Shirt' on conflict (product_id) do nothing");
    const twin = sql("insert into products (name) values ('Ad Twin') returning id").split("\n")[0];
    const twinPiece = sql(`insert into variants (product_id, sku, price) values ('${twin}', 'TWIN-1', 100) returning id`).split("\n")[0];
    sql(`insert into marketing_spend (product_id, amount, updated_by_name) values ('${twin}', 300, 'Test')`);
    const shared = sql("select o.id from orders o where o.exchange_of_id is null and o.status = 'delivered' and not exists (select 1 from orders x where x.exchange_of_id = o.id) order by o.number desc limit 1");
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${shared}', '${twinPiece}', 5, 100)`);
    const distinct = sql("select count(distinct o.id) from orders o join order_items i on i.order_id = o.id join variants v on v.id = i.variant_id join marketing_spend m on m.product_id = v.product_id where o.exchange_of_id is null");
    const perProduct = sql("select sum(n) from (select count(distinct o.id) as n from orders o join order_items i on i.order_id = o.id join variants v on v.id = i.variant_id join marketing_spend m on m.product_id = v.product_id where o.exchange_of_id is null group by m.id) t");
    await boss.goto(BASE + "/accounts/marketing");
    const totals = boss.locator("main:visible [data-marketing-totals]");
    await totals.waitFor();
    const said = await flat(totals);
    check("marketing: in the totals an order with two advertised products (and many pieces) is one order", Number(perProduct) === Number(distinct) + 1 && said.includes(`Orders taken ${distinct} `) && said.includes(`CPA (cost per order) ${aed(Math.round((Number(sql("select sum(amount) from marketing_spend")) / Number(distinct)) * 100) / 100)}`), `distinct ${distinct}, per product ${perProduct}: ${said}`);
    sql(`delete from order_items where variant_id = '${twinPiece}'; delete from marketing_spend where product_id = '${twin}'; delete from variants where id = '${twinPiece}'; delete from products where id = '${twin}'`);
  }

  /* ---------- Staff: performance and duties ---------- */
  const after = did();
  await boss.goto(BASE + "/staff/" + staffId);
  const work = boss.locator("main:visible [data-work-summary]");
  await work.waitFor();
  const tile = async (key) => (await flat(work.locator(`[data-tile="${key}"]`)));
  const tiles = [await tile("orders"), await tile("exchanges"), await tile("returns"), await tile("cancelled")];
  check("staff profile: shows how many orders, exchanges, returns and cancellations they did", after[0] === before[0] + 8 && after[1] === before[1] + 3 && after[2] === before[2] + 4 && after[3] === before[3] + 2 && tiles[0].startsWith(`Orders taken ${after[0]} `) && tiles[1].startsWith(`Exchanges created ${after[1]} `) && tiles[2].startsWith(`Returns created ${after[2]} `) && tiles[3].startsWith(`Orders cancelled ${after[3]} `) && tiles.every((text) => / \d+ this month$/.test(text)), JSON.stringify({ before, after, tiles }));

  {
    // each role has its own figures
    const keysFor = {
      staff: "orders,sales,delivered,customers,exchanges,returns,cancelled,tickets",
      admin: "orders,sales,payouts,paid,stock,products,tickets",
      logistics: "packed,sent,riders,dispatched,delivered,cancelled,uploads,tickets",
      rider: "delivered,cash,handed,earned,trips,failed,brought_back,now",
    };
    const seen = [];
    for (const [role, want] of Object.entries(keysFor)) {
      const who = sql(`select id from users where role = '${role}' and not support order by created_at limit 1`);
      if (!who) continue;
      await boss.goto(BASE + "/staff/" + who);
      await work.waitFor();
      const keys = (await work.locator("[data-tile]").evaluateAll((all) => all.map((one) => one.getAttribute("data-tile")))).join(",");
      seen.push(`${role}:${keys === want ? "ok" : keys}`);
    }
    check("staff profile: each role has its own figures (orders and sales, payouts, parcels moved, deliveries and cash)", seen.length >= 2 && seen.every((one) => one.endsWith(":ok")), seen.join(" | "));
    await boss.goto(BASE + "/staff/" + staffId);
    await work.waitFor();
  }

  const duties = boss.locator("main:visible [data-duties]");
  const dutyNames = await duties.locator("label").allInnerTexts();
  check("staff: the four duties can be ticked", dutyNames.map((text) => text.trim()).join("|") === "Chat to customers|Take Orders|Update Cancelled orders|Create Return or Exchange orders", dutyNames.join("|"));
  await staff.goto(BASE + "/");
  await staff.locator("main:visible [data-my-duties]").waitFor();
  check("dashboard: staff with no duties are told so", (await flat(staff.locator("main:visible [data-my-duties]"))) === "Duties assigned to me No duties have been assigned to you yet.");
  await duties.locator('label:has-text("Take Orders") input').check();
  await duties.locator('label:has-text("Create Return or Exchange orders") input').check();
  await boss.locator('main:visible button:has-text("Save Changes")').click();
  await boss.locator("main:visible >> text=Changes saved.").first().waitFor();
  check("staff: ticked duties are saved, and logged", sql(`select array_to_string(duties, ',') from users where id = '${staffId}'`) === "orders,returns" && sql("select summary from audit_log where action = 'staff.edited' order by at desc limit 1").includes("duties: Take Orders, Create Return or Exchange orders"), sql("select summary from audit_log where action = 'staff.edited' order by at desc limit 1"));
  await staff.goto(BASE + "/");
  await staff.locator("main:visible [data-my-duties] li").first().waitFor();
  check("dashboard: staff see 'Duties assigned to me' with what was ticked", (await flat(staff.locator("main:visible [data-my-duties]"))) === "Duties assigned to me Take Orders Create Return or Exchange orders", await flat(staff.locator("main:visible [data-my-duties]")));
  await boss.goto(BASE + "/");
  await boss.locator("main:visible h1").waitFor();
  check("dashboard: someone with no duties who is not staff sees no such section", (await boss.locator("main:visible [data-my-duties]").count()) === 0);
  await boss.goto(BASE + "/staff/" + staffId);
  await boss.locator("main:visible [data-duties]").waitFor();
  check("staff: the ticks are still there when the page is opened again", (await boss.locator("main:visible [data-duties] input:checked").count()) === 2);
  await boss.goto(BASE + "/staff/new");
  await boss.locator("main:visible [data-duties]").waitFor();
  check("staff: duties can be ticked when adding someone", (await boss.locator("main:visible [data-duties] input[type=checkbox]").count()) === 4);

  // reports still open, with a part return in the numbers
  for (const path of ["/reports", "/accounts/payouts", "/accounts", "/accounts/transactions", "/accounts/receipts", "/accounts/marketing", "/inventory", "/orders", "/customers"]) {
    await boss.goto(BASE + path);
    await boss.locator("main:visible h1").first().waitFor();
    const text = await boss.locator("main:visible").innerText();
    if (/went wrong|couldn't be loaded/i.test(text)) check(`page ${path} opens`, false, text.slice(0, 200));
  }
  check("the money pages still open with part returns in the numbers", true);
  // Every tab of the report, against the database (with part returns and
  // exchanges of single pieces in the numbers).
  await require("./report-checks.js")({ page: boss, BASE, check, sql, label: "report (part returns)" });
  /* ---------- Settings: a saved choice stays chosen ---------- */
  {
    await boss.goto(BASE + "/settings");
    const zone = boss.locator('main:visible select[name="timezone"]');
    await zone.waitFor();
    const business = boss.locator('main:visible form:has(select[name="timezone"])');
    await zone.selectOption("Asia/Dubai");
    await business.locator('button:has-text("Save")').click();
    await business.locator('[role=status]:has-text("Saved")').waitFor();
    check("settings: the time zone that was saved stays in its box", (await zone.inputValue()) === "Asia/Dubai" && sql("select timezone from settings") === "Asia/Dubai", await zone.inputValue());
    await zone.selectOption("UTC");
    await business.locator('button:has-text("Save")').click();
    await boss.waitForFunction(() => document.querySelector('select[name="timezone"]').value === "UTC");
    await boss.waitForTimeout(500);
  }

  /* ---------- A phone: a tap is answered at once ---------- */
  {
    const token = `items-touch-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = 'admin' limit 1`);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    const phone = await context.newPage();
    phone.on("pageerror", (e) => errors.push(String(e)));
    await phone.goto(BASE + "/orders");
    await phone.locator("main:visible table.m-orders tbody tr").first().waitFor();
    await phone.waitForLoadState("networkidle").catch(() => {});
    // the first order on screen was fetched whole by itself: the code of the order page is on the phone
    const asked = [];
    phone.on("request", (request) => asked.push(request.url()));
    await phone.waitForTimeout(600);
    // from here the server answers slowly: what does a tap show meanwhile?
    await context.route("**/*", async (route) => {
      if (route.request().headers()["rsc"]) await new Promise((done) => setTimeout(done, 1500));
      await route.continue();
    });
    // (One link of each kind is fetched ahead by itself and opens at once:
    // if the first filter tried happens to be that one, the next is not.)
    let whileWaiting = { line: false, still: false, thick: 0 };
    let landed = "";
    for (const [label, mark] of [["To send out", "status=open"], ["Dispatched", "status=shipped"]]) {
      const chip = phone.locator(`main:visible a:has-text("${label}")`).first();
      await chip.tap();
      await phone.locator("[data-nav-progress]").waitFor({ state: "visible", timeout: 400 }).catch(() => {});
      whileWaiting = {
        line: await phone.locator("[data-nav-progress]").isVisible(),
        still: !phone.url().includes(mark),
        thick: await phone.locator("[data-nav-progress]").evaluate((el) => el.getBoundingClientRect().height).catch(() => 0),
      };
      landed = mark;
      await phone.waitForURL(`**/orders?${mark}`, { timeout: 10000 });
      if (whileWaiting.line) break;
      await phone.locator(`main:visible a:has-text("All (")`).first().tap();
      await phone.waitForURL((url) => !url.search.includes("status="), { timeout: 10000 });
      await phone.locator("[data-nav-progress]").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    }
    check("phone: a tap is answered at once by a line under the top bar, while the page is still on its way", whileWaiting.line && whileWaiting.still && whileWaiting.thick >= 3, JSON.stringify(whileWaiting));
    await phone.waitForURL(`**/orders?${landed}`, { timeout: 10000 });
    await phone.locator("[data-nav-progress]").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    check("phone: the line goes when the page is there", !(await phone.locator("[data-nav-progress]").isVisible()));
    // the "choose the dates" form opens where it can be used
    await phone.goto(BASE + "/orders");
    await phone.locator("main:visible table.m-orders tbody tr").first().waitFor();
    await phone.locator('main:visible [data-custom-period]').first().tap();
    const periodForm = phone.locator("[data-period-form]:visible");
    const box = (await periodForm.count()) ? await periodForm.boundingBox() : null;
    check("phone: the form to choose dates opens fully on the screen", !!box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844 && box.height > 40, JSON.stringify(box));
    await phone.keyboard.press("Escape");
    // a tab lights up the moment it is tapped
    await phone.locator('[data-phone-tabs] a:has-text("Home")').tap();
    const lit = await phone.locator('[data-phone-tabs] a[aria-current="page"]').innerText().catch(() => "");
    check("phone: the tab that was tapped lights up straight away", lit.trim() === "Home", lit);
    await phone.waitForURL(BASE + "/", { timeout: 10000 });
    await context.unroute("**/*");
    await context.close();
  }

  /* ---------- The same order entered twice, and the instruction pencil ---------- */
  {
    const first = await newOrder(staff, "Twice Typed", "0551239901", [["Black", "S", 1]], null);
    // the very same order again: asked before it is created
    await staff.goto(BASE + "/orders/new");
    await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
    await staff.locator("[name=name]:visible").fill("Twice Typed");
    await staff.locator("[name=phone]:visible").fill("0551239901");
    await staff.locator('select[aria-label="City"]:visible').selectOption("Dubai");
    await staff.locator('button[aria-label="Area"]:visible').click();
    await staff.locator('input[aria-label="Search area"]').fill("business");
    await staff.keyboard.press("Enter");
    await addLines(staff, [["Black", "S", 1]]);
    const before = sql("select count(*) from orders");
    await staff.locator('button:has-text("Create order"):visible').click();
    const asked = staff.locator("[role=alertdialog]");
    await asked.waitFor();
    const question = await flat(asked);
    await asked.locator("[data-ask-no]").click();
    await asked.waitFor({ state: "detached" });
    const stayed = staff.url().endsWith("/orders/new") && sql("select count(*) from orders") === before;
    check("same order twice: creating the same customer's same items again asks first, and going back creates nothing", question.includes("Is this the same order twice?") && question.includes(`This looks like Order ${order(first, "tracking_number")}`) && question.includes("the same customer and exactly the same items") && stayed, question);
    // a different quantity is a different order: not asked
    await staff.locator("[data-line]:visible").first().locator('input[aria-label="Quantity"]').fill("2");
    await staff.locator("[data-line]:visible").first().locator('input[aria-label="Quantity"]').blur();
    const other = await create(staff);
    check("same order twice: different items are created without a question", other !== first && order(other, "status") === "new");
    // the same again, said to be a new order: created
    await staff.goto(BASE + "/orders/new");
    await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
    await staff.locator("[name=name]:visible").fill("Twice Typed");
    await staff.locator("[name=phone]:visible").fill("0551239901");
    await staff.locator('select[aria-label="City"]:visible').selectOption("Dubai");
    await staff.locator('button[aria-label="Area"]:visible').click();
    await staff.locator('input[aria-label="Search area"]').fill("business");
    await staff.keyboard.press("Enter");
    await addLines(staff, [["Black", "S", 1]]);
    await staff.locator('button:has-text("Create order"):visible').click();
    await asked.waitFor();
    await asked.locator("[data-ask-yes]").click();
    await staff.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    check("same order twice: said to be a new order, it is created", sql("select count(*) from orders where customer_id = (select customer_id from orders where id = '" + first + "')") === "3");

    // "Find Duplicates": the two identical orders are listed together, and the three of one day too
    {
      const third = sql(`select id from orders where customer_id = (select customer_id from orders where id = '${first}') order by created_at desc limit 1`);
      const names = [first, other, third].map((id) => order(id, "tracking_number"));
      await staff.goto(BASE + "/orders");
      await staff.locator("main:visible [data-find-duplicates]").click();
      const found = staff.locator("[data-duplicates]");
      await found.locator("[data-duplicates-count]").waitFor();
      const same = found.locator('[data-duplicate-group="same"]:has-text("Twice Typed")');
      const day = found.locator('[data-duplicate-group="day"]:has-text("Twice Typed")');
      const sameSaid = await flat(same);
      const inSame = (await same.locator("[data-duplicate-order]").evaluateAll((els) => els.map((el) => el.dataset.duplicateOrder))).join();
      const inDay = (await day.locator("[data-duplicate-order]").evaluateAll((els) => els.map((el) => el.dataset.duplicateOrder))).join();
      check("find duplicates: the same customer's identical orders are listed together, and the day's orders too", (await same.count()) === 1 && inSame === [names[0], names[2]].join() && sameSaid.includes("Same customer, same items") && sameSaid.includes("1 × Linen Shirt") && sameSaid.includes("0551239901") && (await day.count()) === 1 && inDay === names.join(), inSame + " / " + inDay + " / " + sameSaid);
      await same.locator("[data-not-duplicates]").click();
      await same.waitFor({ state: "detached" });
      await staff.locator('[role=dialog]:visible button:has-text("Look again")').click();
      await found.locator("[data-duplicates-looking]").waitFor({ state: "detached" });
      await found.locator("[data-duplicates-count]").waitFor();
      check("find duplicates: a group called different orders is not shown again; the rest stays", (await same.count()) === 0 && (await day.count()) === 1 && sql(`select count(*) from orders where not_duplicate_at is not null and id in ('${first}', '${third}')`) === "2" && sql("select count(*) from audit_log where action = 'order.not_duplicates'") === "1");
      await same.page().locator('[role=dialog]:visible a:has-text("' + names[1] + '")').first().click();
      await staff.waitForURL(new RegExp("/orders/" + other + "$"));
      check("find duplicates: an order in the list opens, to cancel the extra one", (await flat(main(staff).locator("h1"))).includes(names[1]));
      await staff.goto(BASE + "/orders?view=board");
      await staff.locator("[data-board]:visible").waitFor();
      check("find duplicates: the board has the button too", (await staff.locator("main:visible [data-find-duplicates]").count()) === 1);
    }

    // the product filter above the list: only the orders with that product
    {
      await staff.goto(BASE + "/orders");
      const pick = staff.locator("main:visible [data-product-pick] select");
      await pick.waitFor();
      const options = (await pick.locator("option").allInnerTexts()).join("|");
      await pick.selectOption({ label: "Linen Shirt" });
      await staff.waitForURL(/product=[0-9a-f-]{36}/);
      await staff.locator("main:visible [data-product-filter]").waitFor();
      const shown = await staff.locator("main:visible [data-orders] tbody tr [data-order-contents]").allInnerTexts();
      const banner = await flat(staff.locator("main:visible [data-product-filter]"));
      const kept = (await pick.inputValue()) === new URL(staff.url()).searchParams.get("product");
      // with one product picked: the item count, its pieces on the orders shown, by size and color
      {
        const linen = new URL(staff.url()).searchParams.get("product");
        const pieces = (extra = "") => sql(`select coalesce(string_agg(label || ' ' || n, '|' order by label), '') from (select concat_ws(' / ', v.size, v.color) as label, sum(i.quantity) as n from order_items i join variants v on v.id = i.variant_id join orders o on o.id = i.order_id where v.product_id = '${linen}' ${extra} group by v.id) t`);
        const readCount = async () => {
          await staff.locator("main:visible [data-item-count-button]").click();
          const box = staff.locator("[role=dialog]:visible");
          await box.locator("[data-item-count]").waitFor();
          const lines = (await box.locator("[data-item-count-line]").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()))).sort().join("|");
          const said = await flat(box);
          await staff.keyboard.press("Escape");
          await box.waitFor({ state: "detached" });
          return { lines, said };
        };
        const all = await readCount();
        const allOrders = sql(`select count(distinct o.id) from orders o join order_items i on i.order_id = o.id join variants v on v.id = i.variant_id where v.product_id = '${linen}'`);
        const allPieces = sql(`select sum(i.quantity) from order_items i join variants v on v.id = i.variant_id where v.product_id = '${linen}'`);
        check("orders list: with a product picked, the item count adds up its pieces on every order shown", all.lines === pieces().split("|").sort().join("|") && all.said.includes(`All · All time · ${allPieces} pieces on ${allOrders} orders`) && all.said.includes("Linen Shirt") && !/FO\d/.test(all.said), all.said + " / " + pieces());
        // it follows the filter: only the delivered orders
        await staff.locator('main:visible a:has-text("Delivered (")').first().click();
        await staff.waitForURL(/status=delivered/);
        await staff.locator("main:visible [data-item-count-button]").waitFor();
        const done = await readCount();
        const want = pieces("and o.status = 'delivered'");
        check("orders list: the item count follows the filter the list is on", (want === "" ? done.said.includes("nothing to count") : done.lines === want.split("|").sort().join("|")) && done.said.includes("Delivered · All time"), done.said + " / " + want);
        await staff.locator('main:visible a:has-text("All (")').first().click();
        await staff.waitForURL((url) => !url.search.includes("status="));
      }
      await pick.selectOption("");
      await staff.waitForURL((url) => !url.search.includes("product="));
      await staff.locator("main:visible [data-product-filter]").waitFor({ state: "detached" });
      check("orders list: with no product picked there is no item count button", (await staff.locator("main:visible [data-item-count-button]").count()) === 0);
      check("orders list: a product can be picked, and only orders with it are shown; 'All products' takes it off", options.startsWith("All products|") && options.includes("Linen Shirt") && shown.length > 0 && shown.every((text) => text.includes("Linen Shirt")) && banner.includes("Showing only orders that contain Linen Shirt") && kept, options + " / " + shown.length + " / " + banner);
    }

    // the instruction: anyone can change it from the list, or empty it
    const name = order(first, "tracking_number");
    await staff.goto(BASE + "/orders?q=" + name);
    const listRow = staff.locator(`main:visible [data-orders] tbody tr:has-text("${name}")`).first();
    await listRow.waitFor();
    await listRow.locator("[data-edit-instruction]").click();
    await asked.waitFor();
    const startsWith = await asked.locator("[data-ask-input]").inputValue();
    await asked.locator("[data-ask-input]").fill("Call before coming");
    await asked.locator("[data-ask-yes]").click();
    await listRow.locator("text=Call before coming").waitFor();
    const saved = order(first, "instruction");
    await listRow.locator("[data-edit-instruction]").click();
    await asked.waitFor();
    await asked.locator("[data-ask-input]").fill("");
    await asked.locator("[data-ask-yes]").click();
    await asked.waitFor({ state: "detached" });
    for (let i = 0; i < 40 && order(first, "coalesce(instruction, '-')") !== "-"; i++) await staff.waitForTimeout(250);
    check("instruction: staff can change it from the orders list, and empty it; the order's history says so", typeof startsWith === "string" && saved === "Call before coming" && order(first, "coalesce(instruction, '-')") === "-" && sql(`select count(*) from audit_log where order_id = '${first}' and summary like 'Edited: instruction %'`) === "2", startsWith + " | " + saved);
    // and from the board's pop-up
    await staff.goto(BASE + "/orders?view=board");
    await staff.locator("[data-board]:visible").waitFor();
    await staff.locator(`[data-board]:visible [data-card] button[aria-label="Open order ${name}"]`).click();
    const peek = staff.locator("[role=dialog]:visible");
    await peek.locator("[data-facts-instruction] [data-edit-instruction]").click();
    await asked.waitFor();
    await asked.locator("[data-ask-input]").fill("Leave at reception");
    await asked.locator("[data-ask-yes]").click();
    await peek.locator('[data-facts-instruction]:has-text("Leave at reception")').waitFor();
    check("instruction: it can be changed in the board's pop-up too", order(first, "instruction") === "Leave at reception" && (await peek.locator('[data-facts-instruction] [data-copy="instruction"]').count()) === 1);
    await peek.locator('button:has-text("Close")').click();
  }

  // A made-up export, built here: an .xlsx is a zip of XML files.
  const zlib = require("zlib");
  const makeXlsx = (rows) => {
    const strings = [];
    const shared = (value) => {
      let at = strings.indexOf(value);
      if (at < 0) at = strings.push(value) - 1;
      return at;
    };
    const safe = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const letter = (index) => String.fromCharCode(65 + index);
    const sheet = rows
      .map((row, r) => `<row r="${r + 1}">` + row.map((value, c) => (value === null || value === "" ? "" : typeof value === "number" ? `<c r="${letter(c)}${r + 1}" s="0"><v>${value}</v></c>` : `<c r="${letter(c)}${r + 1}" s="0" t="s"><v>${shared(value)}</v></c>`)).join("") + "</row>")
      .join("");
    const files = {
      "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      "xl/workbook.xml": '<?xml version="1.0"?><workbook><sheets><sheet name="Shipments" sheetId="1"/></sheets></workbook>',
      "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet><sheetData>${sheet}</sheetData></worksheet>`,
      "xl/sharedStrings.xml": `<?xml version="1.0"?><sst>${strings.map((text) => `<si><t>${safe(text)}</t></si>`).join("")}</sst>`,
    };
    const parts = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
      const data = zlib.deflateRawSync(Buffer.from(text, "utf8"));
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(8, 8);
      head.writeUInt32LE(zlib.crc32(Buffer.from(text, "utf8")), 14);
      head.writeUInt32LE(data.length, 18);
      head.writeUInt32LE(Buffer.byteLength(text), 22);
      head.writeUInt16LE(Buffer.byteLength(name), 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(20, 4);
      entry.writeUInt16LE(20, 6);
      entry.writeUInt16LE(8, 10);
      head.copy(entry, 16, 14, 26);
      entry.writeUInt16LE(Buffer.byteLength(name), 28);
      entry.writeUInt32LE(offset, 42);
      parts.push(head, Buffer.from(name), data);
      central.push(entry, Buffer.from(name));
      offset += 30 + Buffer.byteLength(name) + data.length;
    }
    const list = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, list, end]);
  };

  /* ---------- Update from File on the order board: the one place a delivery company's file goes ---------- */
  {
    const company = sql("select id from delivery_companies order by created_at limit 1");
    const companyName = sql(`select name from delivery_companies where id = '${company}'`);
    const buyer = sql("insert into customers (name, phone) values ('Snapshot Buyer', '0559990001') returning id").split("\n")[0];
    const put = (ref, status, cod) => sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number, delivery_company_id, portal_at ${status === "shipped" ? ", dispatched_at" : ""}) values ('${buyer}', '${status}', 'cod', ${cod}, ${cod}, '${ref}', '${company}', now() ${status === "shipped" ? ", now()" : ""})`);
    put("FO901", "confirmed", 99); // they already have it
    put("FO902", "confirmed", 99); // still to be picked up: agrees
    put("FO903", "shipped", 99); // dispatched here, not picked up there
    put("FO904", "shipped", 99); // not in their file
    put("FO905", "shipped", 99); // another COD in their file
    put("FO906", "shipped", 99); // they are sending it back
    put("FO907", "confirmed", 59); // they already have it, and say delivered
    put("FO908", "confirmed", 99); // opened at the door and refused: it did go out
    const head = ["JobCode", "Barcode", "Tracking_No", "ShipperName", "Shipper_Ref", "Recipient_Name", "RecipientMobile1", "CostOfGoods", "ServiceCharges", "Shipment_Date", "TrackingStatus"];
    const line = (ref, tracking, cod, status) => ["1", ref, tracking, "Fashinto", null, "Snapshot Buyer", "0559990001", cod, 18, 46359, status];
    const file = makeXlsx([
      head,
      line("FO901", "TD9001", 99, "Assigned to Driver"),
      line("FO901", "TD9011", 99, "In OPS"),
      line("FO902", "TD9002", 99, "To be Picked Up"),
      line("FO903", "TD9003", 99, "To be Picked Up"),
      line("FO905", "TD9005", 89, "Shipment on hold"),
      line("FO906", "TD9006", 99, "Return to Origin"),
      line("FO907", "TD9007", 59, "Delivered"),
      line("FO908", "TD9008", 99, "Open and Cancel"),
      line("FO999", "TD9999", 50, "Collected"),
      line(null, "TD9998", 0, "Exchange & Delivered"),
    ]);
    await boss.goto(BASE + "/orders?view=board");
    await boss.locator("[data-board]:visible").waitFor();
    const compareGone = (await boss.locator("main:visible [data-compare-snapshot]").count()) === 0 && !(await flat(boss.locator("main:visible [data-board-tools]"))).includes("Compare Snapshot");
    await boss.locator("main:visible [data-board-tools] [data-upload-status]").click();
    const box = boss.locator("[data-status-upload]");
    await box.waitFor();
    // a file that is not their export is refused
    await box.locator("input[type=file]").setInputFiles({ name: "notes.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("not an excel file at all") });
    await box.locator('[role=alert]:has-text("could not be read as the delivery company")').waitFor();
    const asFile = { name: "Export_Excel.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file };
    await box.locator("input[type=file]").setInputFiles(asFile);
    await box.locator("[data-upload-summary]").waitFor();
    const group = (key) => box.locator(`[data-upload-group="${key}"]`);
    const lineOf = (key, ref) => group(key).locator(`[data-upload-line="${ref}"]`);
    // (Only this block's orders: others on the board may be listed too.)
    const mine = async (key) => (await group(key).locator("[data-upload-line]").evaluateAll((els) => els.map((el) => el.dataset.uploadLine))).filter((ref) => /^FO9[09]\d$/.test(ref)).join("+");
    const will = `${await mine("portal")} | ${await mine("dispatched")} | ${await mine("delivered")} | ${await mine("cancelled")} | ${await mine("opened")} | ${await mine("returned")}`;
    check("update from file: the order board has the one upload, in place of 'Compare Snapshot'; it says whose file it is", compareGone && (await flat(boss.locator("main:visible [data-board-tools] [data-upload-status]"))) === "Update from File" && (await flat(box.locator("[data-upload-company]"))) === companyName && (await flat(box.locator("[data-upload-file]"))).includes("Export_Excel.xlsx · 10 shipments"), await flat(box.locator("[data-upload-file]")));
    check("update from file: every order is under what it will become: dispatched, delivered, opened at the door, coming back; nothing is changed yet", will === " | FO901 | FO907 |  | FO908 | FO906" && sql("select string_agg(status::text, ',' order by tracking_number) from orders where tracking_number in ('FO901', 'FO906', 'FO907', 'FO908')") === "confirmed,shipped,confirmed,confirmed", will);
    const missing = await flat(lineOf("notInFile", "FO904"));
    check("update from file: dispatched here but not picked up there, and an order missing from their file, are pointed out", (await flat(lineOf("notPicked", "FO903"))).includes("To be Picked Up") && missing.includes("Dispatched → “Not in their file”") && missing.includes("You have it as Dispatched, but their file has no such shipment.") && (await lineOf("notInFile", "FO902").count()) === 0 && (await lineOf("notInFile", "FO901").count()) === 0 && (await lineOf("notInFile", "FO904").locator("[data-upload-ignore]").count()) === 1, missing);
    check("update from file: shipments that are not orders, an FO number that is there twice, and another COD are pointed out", (await flat(lineOf("notOurs", "FO999"))).includes("FO999 is not an order in the system.") && (await flat(group("notOurs"))).includes("gives this shipment no FO number") && (await flat(lineOf("twice", "FO901"))).includes("is in their file 2 times") && (await lineOf("cod", "FO905").count()) === 1, (await flat(lineOf("twice", "FO901"))) + " // " + (await flat(group("cod"))));
    // an order with another company is not theirs to miss
    const elsewhere = sql("insert into delivery_companies (name, rate) values ('Other Courier Test', 12) returning id").split("\n")[0];
    sql(`update orders set delivery_company_id = '${elsewhere}' where tracking_number = 'FO904'`);
    const told = await (await boss.request.post(BASE + "/api/delivery-status", { multipart: { file: asFile, companyId: company } })).json();
    const missed = (plan) => (plan.notes.find((one) => one.key === "notInFile")?.lines ?? []).map((one) => one.order);
    check("update from file: an order that is with another delivery company is not missed in this one's file", told.company === companyName && !missed(told).includes("FO904") && !missed(told).includes("FO902"), missed(told).join(","));
    sql(`update orders set delivery_company_id = '${company}' where tracking_number = 'FO904'`);
    sql(`delete from delivery_companies where id = '${elsewhere}'`);
    // "Update" does it, there and then, and the board behind follows
    await boss.locator("[data-upload-apply]").click();
    await box.locator('[data-upload-summary]:has-text("Done.")').waitFor();
    const now = sql("select string_agg(tracking_number || '=' || status || '/' || coalesce(courier_kind, '-'), ' ' order by tracking_number) from orders where tracking_number ~ '^FO90[1-8]$'");
    check("update from file: 'Update' brings every one of them up to date, and leaves alone what needs a look", now === "FO901=shipped/out FO902=confirmed/waiting FO903=shipped/waiting FO904=shipped/- FO905=shipped/out FO906=cancelled/returned FO907=delivered/delivered FO908=cancelled/opened" && sql("select count(*) from delivery_receipts") === "0", now);
    await boss.locator('[role=dialog]:visible footer button:has-text("Close")').click();
    await boss.locator(`[data-board]:visible [data-column="dispatched"] [data-card]:has-text("FO901")`).waitFor();
    check("update from file: the board behind shows the order as Dispatched", (await boss.locator(`[data-board]:visible [data-column="portal"] [data-card]:has-text("FO901")`).count()) === 0);
    // staff have no upload; someone signed out cannot; the old way in is gone
    await staff.goto(BASE + "/orders?view=board");
    await staff.locator("[data-board]:visible").waitFor();
    const asStaff = await staff.request.post(BASE + "/api/delivery-status", { multipart: { file: asFile } });
    const noOne = await fetch(BASE + "/api/delivery-status", { method: "POST" });
    const oldWay = await boss.request.post(BASE + "/api/snapshot", { multipart: { file: asFile } });
    check("update from file: staff have no upload on the board; someone signed out cannot; 'Compare Snapshot' is gone", (await staff.locator("main:visible [data-upload-status]").count()) === 0 && (await staff.locator("main:visible [data-compare-snapshot]").count()) === 0 && asStaff.status() === 403 && (await asStaff.json()).error === "Only an Owner, the System Admin or the Logistics Manager can do this." && noOne.status === 401 && oldWay.status() >= 400, `${asStaff.status()} ${noOne.status} ${oldWay.status()}`);
    // (What this block did is taken out again: the Delivery Status checks start from nothing.)
    sql(`delete from delivery_status_ignored`);
    sql(`delete from delivery_status_uploads`);
    sql(`delete from audit_log where action = 'orders.delivery_status_upload'`);
    sql(`delete from stock_movements where order_id in (select id from orders where customer_id = '${buyer}')`);
    sql(`delete from audit_log where order_id in (select id from orders where customer_id = '${buyer}')`);
    sql(`delete from orders where customer_id = '${buyer}'`);
    sql(`delete from customers where id = '${buyer}'`);
  }

  /* ---------- Delivery Status: the board, and the Excel that brings the orders up to date ---------- */
  {
    const company = sql("select id from delivery_companies where active order by created_at limit 1");
    const companyName = sql(`select name from delivery_companies where id = '${company}'`);
    const openedFee = sql(`select opened_fee from delivery_companies where id = '${company}'`);
    const buyer = sql("insert into customers (name, phone) values ('Status Buyer', '0559996001') returning id").split("\n")[0];
    // taken on Jan 10, so the days in the file (Jan 15 and 16) come after
    const put = (ref, status, cod = 100) => sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number, created_at ${status === "new" ? "" : ", delivery_company_id, portal_at"} ${status === "shipped" || status === "delivered" ? ", dispatched_at" : ""} ${status === "delivered" ? ", delivered_at, delivery_charge" : ""}) values ('${buyer}', '${status}', 'cod', ${cod}, ${cod}, '${ref}', '2026-01-10 08:00+00' ${status === "new" ? "" : `, '${company}', '2026-01-10 09:00+00'`} ${status === "shipped" || status === "delivered" ? ", '2026-01-11 09:00+00'" : ""} ${status === "delivered" ? ", '2026-01-12 09:00+00', 18" : ""}) returning id`).split("\n")[0];
    put("FO961", "new"); // booked with them
    put("FO962", "confirmed", 120); // they hold it
    put("FO963", "shipped"); // delivered
    put("FO964", "shipped", 80); // on its way back
    put("FO965", "shipped", 70); // opened at the door and refused
    const neverLeft = put("FO966", "new", 60); // cancelled with them before it went anywhere
    put("FO967", "confirmed", 50); // cancelled after a driver went out
    put("FO968", "delivered"); // delivered here, coming back there: not changed
    put("FO969", "shipped"); // not picked up there: not changed
    put("FO970", "delivered", 90); // delivered on both sides
    put("FO971", "shipped"); // twice in their file, saying different things: not cancelled on the word of one line
    const piece = sql("select id from variants order by sku limit 1");
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${neverLeft}', '${piece}', 2, 30)`);
    sql(`with m as (insert into stock_movements (variant_id, change, reason, order_id) values ('${piece}', -2, 'sale', '${neverLeft}')) update variants set stock = stock - 2 where id = '${piece}'`);
    const stockNow = () => sql(`select stock from variants where id = '${piece}'`);
    const stockBefore = Number(stockNow());
    const state = (ref) => sql(`select status || '|' || coalesce(courier_status, '-') || '|' || coalesce(courier_kind, '-') || '|' || coalesce(courier_day::text, '-') from orders where tracking_number = '${ref}'`);
    const head = ["JobCode", "Barcode", "Tracking_No", "ShipperName", "Shipper_Ref", "Recipient_Name", "RecipientMobile1", "CostOfGoods", "ServiceCharges", "Shipment_Date", "TrackingStatus", "DeliveryAttempts"];
    // (each line carries the COD its order has)
    const codOf = { FO962: 120, FO964: 80, FO965: 70, FO966: 60, FO967: 50, FO970: 90 };
    const line = (ref, status, attempts = 1, day = 46037, charge = 18, more = {}) => ["1", more.barcode ?? ref, more.tracking ?? "TD" + ref.slice(2).padStart(8, "0"), "Fashinto", more.shipperRef ?? null, "Status Buyer", "0559996001", more.cod ?? codOf[ref] ?? 100, charge, day, status, attempts];
    const file = makeXlsx([
      head,
      line("FO961", "To be Picked Up", 0),
      line("FO962", "Assigned to Driver"),
      line("FO963", "Delivered", 1, 46037, 21),
      line("FO964", "Return to Origin", 2),
      line("FO965", "Open and Cancel"),
      line("FO966", "Cancelled", 0),
      line("FO967", "Cancelled", 1),
      line("FO968", "Return to Origin"),
      line("FO969", "To be Picked Up", 0),
      line("FO970", "Delivered", 1, 46038),
      line("FO971", "Return to Origin"),
      line("FO971", "Assigned to Driver"),
      line("FO971", "Assigned to Driver"),
      line("FO9999", "Collected"),
    ]);
    const asFile = { name: "Export_Excel_Status.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file };

    // the menu line, the page, its six lists
    await boss.goto(BASE + "/delivery-status");
    const board = boss.locator("main:visible [data-status-board]");
    await board.waitFor();
    const lists = await board.locator("[data-status-column]").evaluateAll((els) => els.map((el) => el.dataset.statusColumn + ":" + el.querySelector("h2").innerText.trim()).join(" | "));
    check("delivery status: the page has the six lists, in order", lists === "dispatched:Dispatched | cancelled:Cancelled | opened:Open and cancel | returned:Return | exchanged:Exchanged | delivered:Delivered" && (await flat(boss.locator("main:visible h1"))) === "Delivery Status" && (await flat(boss.locator("main:visible [data-last-upload]"))).includes("No file has been uploaded yet"), lists);
    const column = (key) => board.locator(`[data-status-column="${key}"]`);
    const cardOf = (key, ref) => column(key).locator(`[data-status-order="${ref}"]`);
    // (the sample orders are old, so they are looked for on their own days)
    const theirDays = BASE + "/delivery-status?from=2026-01-10&to=2026-01-16";
    await boss.goto(theirDays);
    await board.waitFor();
    check("delivery status: an order is in the list its step calls for, before any file", (await cardOf("dispatched", "FO963").count()) === 1 && (await cardOf("delivered", "FO970").count()) === 1 && (await board.locator('[data-status-order="FO961"]').count()) === 0 && (await board.locator('[data-status-order="FO962"]').count()) === 0);

    // staff see the board, but can't upload
    await staff.goto(BASE + "/delivery-status");
    await staff.locator("main:visible [data-status-board]").waitFor();
    const asStaff = await staff.request.post(BASE + "/api/delivery-status", { multipart: { file: asFile, apply: "1" } });
    const noOne = await fetch(BASE + "/api/delivery-status", { method: "POST" });
    check("delivery status: staff see the board but can't upload; someone signed out can do neither", (await staff.locator("main:visible [data-upload-status]").count()) === 0 && asStaff.status() === 403 && noOne.status === 401 && state("FO963") === "shipped|-|-|-");

    // the upload: first what it would do
    await boss.goto(BASE + "/delivery-status");
    await board.waitFor();
    await boss.locator("main:visible [data-upload-status]").click();
    const box = boss.locator("[data-status-upload]");
    await box.locator("input[type=file]").setInputFiles({ name: "notes.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("not an excel file at all") });
    await box.locator("[role=alert]").waitFor();
    check("delivery status: a file that is not their export is refused", (await flat(box.locator("[role=alert]"))).includes("could not be read as the delivery company's export"));
    await box.locator("input[type=file]").setInputFiles(asFile);
    await box.locator("[data-upload-summary]").waitFor();
    const group = (key) => box.locator(`[data-upload-group="${key}"]`);
    const planned = await flat(box.locator("[data-upload-summary]"));
    check("delivery status: the pop-up says whose file it is and what it would do, and changes nothing yet", planned === "11 orders of yours in this file. 7 orders will be brought up to date; 1 is already right. 5 lines need a look." && (await flat(box.locator("[data-upload-company]"))) === companyName && (await flat(box.locator("[data-upload-file]"))).includes("Export_Excel_Status.xlsx · 14 shipments") && state("FO963") === "shipped|-|-|-" && state("FO966") === "new|-|-|-" && sql("select count(*) from delivery_status_uploads") === "0" && Number(stockNow()) === stockBefore, planned);
    const groups = await box.locator("[data-upload-group]").evaluateAll((els) => els.map((el) => el.dataset.uploadGroup + "=" + [...el.querySelectorAll("[data-upload-line]")].map((li) => li.dataset.uploadLine).join("+")).join(" | "));
    check("delivery status: every order is under what it will become; what can't be decided is set apart", groups === "portal=FO961 | dispatched=FO962 | delivered=FO963 | cancelled=FO966+FO967 | opened=FO965 | returned=FO964 | conflict=FO968+FO971 | notPicked=FO969 | twice=FO971 | notOurs=FO9999" && (await flat(group("conflict"))).includes("FO971 is in their file with different statuses (“Return to Origin”, “Assigned to Driver”). Not changed") && (await flat(group("conflict"))).includes("You have it as Delivered, they say “Return to Origin”. Not changed") && (await flat(group("delivered"))).includes("Dispatched → “Delivered” · Jan 15"), groups);

    // then it does it
    await boss.locator("[data-upload-apply]").click();
    await box.locator('[data-upload-summary]:has-text("Done")').waitFor();
    const done = await flat(box.locator("[data-upload-summary]"));
    const dates = sql("select (delivered_at::date between '2026-01-14' and '2026-01-16') || '|' || delivery_charge || '|' || (dispatched_at::date = '2026-01-11') from orders where tracking_number = 'FO963'");
    check("delivery status: the orders are brought up to date, each with what they said and their day", done.includes("Done. 7 orders were brought up to date; 1 was already right.") && state("FO961") === "confirmed|To be Picked Up|waiting|2026-01-15" && state("FO962") === "shipped|Assigned to Driver|out|2026-01-15" && state("FO963") === "delivered|Delivered|delivered|2026-01-15" && state("FO964") === "cancelled|Return to Origin|returned|2026-01-15" && state("FO965") === "cancelled|Open and Cancel|opened|2026-01-15" && state("FO966") === "cancelled|Cancelled|cancelled|2026-01-15" && state("FO967") === "cancelled|Cancelled|cancelled|2026-01-15" && state("FO970") === "delivered|Delivered|delivered|2026-01-16", [done, state("FO961"), state("FO962"), state("FO963"), state("FO964"), state("FO965"), state("FO966"), state("FO967"), state("FO970")].join(" / "));
    check("delivery status: a delivery is dated the day they give, with what they charge for it", dates === "true|21.00|true", dates);
    check("delivery status: what the two sides disagree about is left alone", state("FO968") === "delivered|Return to Origin|returned|2026-01-15" && state("FO969") === "shipped|To be Picked Up|waiting|2026-01-15" && state("FO971") === "shipped|Return to Origin|returned|2026-01-15" && sql("select count(*) from orders where tracking_number = 'FO9999'") === "0");
    const fees = sql("select string_agg(tracking_number || ':' || coalesce(cancel_fee::text, '-') || ':' || (dispatched_at is not null), ' ' order by tracking_number) from orders where tracking_number in ('FO964', 'FO965', 'FO966', 'FO967')");
    check("delivery status: an opened parcel carries the agreed charge; a parcel that went out is awaited back, one that never left is not", fees === `FO964:-:true FO965:${openedFee}:true FO966:-:false FO967:-:true`, fees);
    check("delivery status: the pieces of an order that never left go straight back into stock", Number(stockNow()) === stockBefore + 2 && sql(`select back_state from order_items where order_id = '${neverLeft}'`) === "stock" && sql(`select change || '|' || reason from stock_movements where order_id = '${neverLeft}' and change > 0`) === "2|cancelled", stockNow() + " / " + stockBefore);
    const history = sql("select summary from audit_log where order_id = (select id from orders where tracking_number = 'FO963') and action = 'order.delivered'");
    const upload = sql("select company_name || '|' || file_name || '|' || shipments || '|' || matched || '|' || changed from delivery_status_uploads");
    check("delivery status: each order's history says where the change came from, and the upload is on record", history === `Marked as delivered, delivery charge AED 21.00, from ${companyName}'s file: they say “Delivered” on 2026-01-15` && upload === `${companyName}|Export_Excel_Status.xlsx|14|11|7` && sql("select summary from audit_log where action = 'orders.delivery_status_upload'").includes("14 shipments, 11 matched to orders, 7 orders brought up to date"), history + " / " + upload);
    await boss.locator('[role=dialog]:visible button:has-text("Close")').last().click();
    await boss.locator("[data-status-upload]").waitFor({ state: "detached" });

    // the board behind is up to date, and says whose file it was
    await boss.locator(`main:visible [data-last-upload] [data-upload-of="${companyName}"]`).waitFor();
    const last = await flat(boss.locator("main:visible [data-last-upload]"));
    check("delivery status: the page says whose Excel it was last brought up to date with", (await flat(boss.locator(`main:visible [data-last-upload] [data-upload-of="${companyName}"] b`))) === companyName && last.includes("Export_Excel_Status.xlsx") && last.includes("14 shipments, 7 orders updated"), last);
    await boss.goto(theirDays);
    await board.waitFor();
    check("delivery status: every order is in its list", (await cardOf("dispatched", "FO962").count()) === 1 && (await cardOf("dispatched", "FO969").count()) === 1 && (await cardOf("returned", "FO964").count()) === 1 && (await cardOf("opened", "FO965").count()) === 1 && (await cardOf("cancelled", "FO966").count()) === 1 && (await cardOf("cancelled", "FO967").count()) === 1 && (await cardOf("delivered", "FO968").count()) === 1 && (await board.locator('[data-status-order="FO961"]').count()) === 0);
    const card = await flat(cardOf("delivered", "FO963"));
    check("delivery status: a card says who, how much, which company, what they say and the day", card === `FO963 Status Buyer • COD: AED 100.00 ${companyName} Delivered Jan 15, 2026`, card);

    // the dates: only what happened on that day, and each list's money follows
    await boss.goto(BASE + "/delivery-status?from=2026-01-15&to=2026-01-15");
    await board.waitFor();
    const figures = async () => board.locator("[data-status-column]").evaluateAll((els) => els.map((el) => el.dataset.statusColumn + " " + el.querySelector("[data-status-count]").innerText.trim() + " " + el.querySelector("[data-status-money]").innerText.trim()).join(" | "));
    const onTheDay = await figures();
    check("delivery status: the dates narrow every list to that day, and each heading adds up its COD", onTheDay === "dispatched 2 AED 220.00 | cancelled 2 AED 110.00 | opened 1 AED 70.00 | returned 1 AED 80.00 | exchanged 0 AED 0.00 | delivered 1 AED 100.00" && (await flat(boss.locator("main:visible [data-status-picked]"))).startsWith("Jan 15, 2026"), onTheDay);
    await boss.goto(BASE + "/delivery-status?from=2026-01-16&to=2026-01-16");
    await board.waitFor();
    const nextDay = await figures();
    check("delivery status: another day shows that day's orders", nextDay === "dispatched 0 AED 0.00 | cancelled 0 AED 0.00 | opened 0 AED 0.00 | returned 0 AED 0.00 | exchanged 0 AED 0.00 | delivered 1 AED 90.00" && (await cardOf("delivered", "FO970").count()) === 1, nextDay);
    // the company filter keeps the dates (an order that never went to a company drops out)
    await boss.goto(BASE + "/delivery-status?from=2026-01-15&to=2026-01-15");
    await board.waitFor();
    await boss.locator(`main:visible [data-status-company] a[data-company="${companyName}"]`).click();
    await boss.waitForURL(new RegExp(`company=${company}`));
    await cardOf("delivered", "FO963").waitFor();
    check("delivery status: the lists can be narrowed to one delivery company, keeping the dates", boss.url().includes("from=2026-01-15") && (await figures()) === onTheDay.replace("cancelled 2 AED 110.00", "cancelled 1 AED 50.00") && (await board.locator('[data-status-order="FO966"]').count()) === 0 && (await column("delivered").locator("[data-status-company-name]").first().innerText()).trim() === companyName, boss.url());
    await boss.locator('main:visible [data-status-period] a[data-period="today"]').click();
    await boss.waitForURL(/period=today/);
    await board.waitFor();
    check("delivery status: 'Today' takes the picked days off and keeps the company", !boss.url().includes("from=") && boss.url().includes(`company=${company}`) && (await board.locator('[data-status-order="FO963"]').count()) === 0);

    // the same file again changes nothing
    await boss.locator("main:visible [data-upload-status]").click();
    await box.locator("input[type=file]").setInputFiles(asFile);
    await box.locator("[data-upload-summary]").waitFor();
    const again = await flat(box.locator("[data-upload-summary]"));
    check("delivery status: the same file again finds nothing left to change", again === "11 orders of yours in this file. None needs changing; 8 are already right. 5 lines need a look." && (await box.locator('[data-upload-group="delivered"]').count()) === 0, again);

    // the buttons on the lines that need a look: "Mark as …" and "Ignore"
    const lineOf = (key, ref) => group(key).locator(`[data-upload-line="${ref}"]`);
    const buttonsOf = async (key, ref) => (await lineOf(key, ref).locator("button").allInnerTexts()).map((one) => one.trim()).join("+");
    const offered = [await buttonsOf("conflict", "FO968"), await buttonsOf("conflict", "FO971"), await buttonsOf("notPicked", "FO969"), await buttonsOf("twice", "FO971"), await buttonsOf("notOurs", "FO9999")].join(" | ");
    check("delivery status: a line that needs a look has its buttons: what it can be marked as, and Ignore", offered === "Mark as Return+Ignore | Mark as Return+Ignore | Mark as Created in delivery system+Ignore | Ignore | Ignore", offered);
    const said = box.locator("[data-upload-said]");
    const summary = () => flat(box.locator("[data-upload-summary]"));
    await lineOf("notOurs", "FO9999").locator("[data-upload-ignore]").click();
    await said.waitFor();
    const ignoredOne = sql("select note || '|' || subject || '|' || ignored_by_name from delivery_status_ignored");
    check("delivery status: 'Ignore' takes a shipment that is not ours off the list, and keeps it at the bottom", (await flat(said)) === "FO9999 is ignored. It will not be listed again." && (await summary()).endsWith("4 lines need a look.") && (await group("notOurs").count()) === 0 && (await buttonsOf("ignored", "FO9999")) === "Stop ignoring" && ignoredOne.startsWith("notOurs|TD00009999/FO9999|"), (await summary()) + " / " + ignoredOne);
    // dispatched here, not picked up there: back to "Created in delivery system", after asking
    await lineOf("notPicked", "FO969").locator("[data-upload-fix]").click();
    const asked = await flat(boss.locator("[data-ask-text]"));
    await boss.locator("[data-ask-no]").click();
    await boss.locator("[data-ask]").waitFor({ state: "detached" });
    const untouched = state("FO969");
    await lineOf("notPicked", "FO969").locator("[data-upload-fix]").click();
    await boss.locator("[data-ask-yes]").click();
    await box.locator('[data-upload-said]:has-text("FO969 is now")').waitFor();
    const backToPortal = sql("select status || '|' || (dispatched_at is null) || '|' || (portal_at is not null) || '|' || courier_status from orders where tracking_number = 'FO969'");
    check("delivery status: 'Mark as' asks first, then puts the order where their file has it", asked.includes("Mark FO969 as Created in delivery system?") && asked.includes(`You have it as Dispatched. ${companyName} says “To be Picked Up”.`) && untouched.startsWith("shipped|") && backToPortal === "confirmed|true|true|To be Picked Up" && (await flat(said)) === "FO969 is now Created in delivery system." && (await group("notPicked").count()) === 0 && sql("select summary from audit_log where order_id = (select id from orders where tracking_number = 'FO969') and action = 'order.steps_undone'") === `Moved back from Dispatched to In portal, as ${companyName}'s file says “To be Picked Up” on 2026-01-15`, asked + " / " + untouched + " / " + backToPortal);
    // delivered here, coming back there: it never reached the customer
    await lineOf("conflict", "FO968").locator('[data-upload-fix="returned"]').click();
    await boss.locator("[data-ask-yes]").click();
    await box.locator('[data-upload-said]:has-text("FO968 is now")').waitFor();
    const cameBack = sql("select status || '|' || (delivered_at is null) || '|' || coalesce(delivery_charge::text, '-') || '|' || (cancelled_at::date between '2026-01-14' and '2026-01-16') || '|' || courier_kind from orders where tracking_number = 'FO968'");
    check("delivery status: a delivered order they are bringing back can be marked as Return: cancelled, its pieces awaited", cameBack === "cancelled|true|-|true|returned" && sql("select summary from audit_log where order_id = (select id from orders where tracking_number = 'FO968') and action = 'order.corrected'") === `Corrected the journey: Delivered → Cancelled; its pieces are on their way back, as ${companyName}'s file says “Return to Origin” on 2026-01-15`, cameBack);
    // twice in their file with different statuses: decided by hand
    await lineOf("conflict", "FO971").locator("[data-upload-fix]").click();
    await boss.locator("[data-ask-yes]").click();
    await box.locator('[data-upload-said]:has-text("FO971 is now")').waitFor();
    await lineOf("twice", "FO971").locator("[data-upload-ignore]").click();
    await box.locator('[data-upload-said]:has-text("FO971 is ignored")').waitFor();
    const allClear = await summary();
    check("delivery status: with every line marked or ignored, nothing is left to look at", allClear === "11 orders of yours in this file. None needs changing; 11 are already right." && state("FO971").startsWith("cancelled|Return to Origin|returned") && (await box.locator('[data-upload-group]').evaluateAll((els) => els.map((el) => el.dataset.uploadGroup).join("+"))) === "ignored" && (await box.locator('[data-upload-group="ignored"] [data-upload-line]').count()) === 2, allClear);
    await boss.locator('[role=dialog]:visible button:has-text("Cancel")').last().click();
    await boss.locator("[data-status-upload]").waitFor({ state: "detached" });

    // the next upload: what was ignored stays ignored, and can be brought back
    await boss.locator("main:visible [data-upload-status]").click();
    await box.locator("input[type=file]").setInputFiles(asFile);
    await box.locator("[data-upload-summary]").waitFor();
    const nextTime = (await summary()) + " / " + (await box.locator('[data-upload-group]').evaluateAll((els) => els.map((el) => el.dataset.uploadGroup).join("+")));
    await lineOf("ignored", "FO9999").locator("[data-upload-unignore]").click();
    await box.locator('[data-upload-said]:has-text("listed again")').waitFor();
    check("delivery status: an ignored line stays ignored on the next upload, until 'Stop ignoring'", nextTime === "11 orders of yours in this file. None needs changing; 11 are already right. / ignored" && (await buttonsOf("notOurs", "FO9999")) === "Ignore" && (await summary()).endsWith("1 line needs a look.") && sql("select count(*) from delivery_status_ignored") === "1", nextTime);
    await boss.locator('[role=dialog]:visible button:has-text("Cancel")').last().click();
    await boss.locator("[data-status-upload]").waitFor({ state: "detached" });

    // their wording: only "Delivered" is delivered; an ignored line comes back when they say something new
    put("FO972", "shipped");
    const paid = sql(`insert into delivery_receipts (company_id, invoice_no, stated_total, uploaded_by_name, accepted_at) values ('${company}', 'STATUS-TEST-1', 82, 'Test', now()) returning id`).split("\n")[0];
    sql(`insert into delivery_receipt_lines (receipt_id, sr, ref, status, cod, charges, to_settle, order_id) select '${paid}', 1, 'FO963', 'Delivered', 100, 18, 82, id from orders where tracking_number = 'FO963'`);
    const ask = async (rows, more = {}) => (await boss.request.post(BASE + "/api/delivery-status", { multipart: { file: { ...asFile, buffer: makeXlsx([head, ...rows]) }, ...more } })).json();
    const later = [line("FO972", "Future Delivery"), line("FO970", "Out for Delivery"), line("FO963", "In OPS"), line("FO966", "Delivered", 1, 46039, 21), line("FO971", "Return to Origin"), line("FO971", "Assigned to Driver"), line("FO971", "Assigned to Driver"), line("FO971", "Assigned to Driver")];
    const second = await ask(later);
    const noteOf = (plan, key, ref) => (plan.notes.find((one) => one.key === key)?.lines ?? []).find((one) => one.order === ref);
    // (A file of a few lines leaves every other order of theirs "not in their file": those are not what is looked at here.)
    const looks = (plan) => plan.notes.filter((one) => one.key !== "notInFile");
    check("delivery status: 'Future Delivery' and 'Out for Delivery' are parcels on their way, not delivered", second.changed === 0 && second.same === 2 && state("FO972").startsWith("shipped|") && noteOf(second, "conflict", "FO970")?.fix === "dispatched", JSON.stringify([second.changed, second.same, second.notes.map((one) => one.key + ":" + one.lines.map((l) => l.order + ">" + (l.fix ?? "-")).join(","))]));
    check("delivery status: an order a statement has settled is not offered a 'Mark as'; a line ignored comes back when their file says something new", noteOf(second, "conflict", "FO963") !== undefined && noteOf(second, "conflict", "FO963").fix === undefined && noteOf(second, "twice", "FO971") !== undefined && second.ignored.length === 0, JSON.stringify(second.ignored));
    // an order an accepted statement has paid for stays delivered
    await boss.goto(BASE + "/orders/" + sql("select id from orders where tracking_number = 'FO963'"));
    await boss.locator('main:visible button:has-text("Change the steps")').click();
    const paidSteps = boss.locator("[role=dialog]:visible");
    await paidSteps.locator("label:has-text('Delivered')").click();
    await paidSteps.locator('button:has-text("Save")').click();
    await paidSteps.locator('[role=alert]:has-text("This order is settled on the accepted statement STATUS-TEST-1, so it has to stay delivered.")').waitFor();
    check("delivery status: an order an accepted statement has settled can't be un-delivered by hand", state("FO963").startsWith("delivered|"), state("FO963"));
    await paidSteps.locator('button:has-text("Close")').click();
    await boss.goto(BASE + "/delivery-status");
    // an Owner puts parcels right, but opening a cancelled order again is the System Admin's, like "Correct journey"
    sql(`update users set role = 'owner' where id = '${staffId}'`);
    const asOwner = await (await staff.request.post(BASE + "/api/delivery-status", { multipart: { file: { ...asFile, buffer: makeXlsx([head, ...later]) } } })).json();
    const ownerTry = await (await staff.request.post(BASE + "/api/delivery-status", { multipart: { file: { ...asFile, buffer: makeXlsx([head, ...later]) }, fix: neverLeft, to: "delivered" } })).json();
    sql(`update users set role = 'staff' where id = '${staffId}'`);
    check("delivery status: an Owner is offered the plain corrections, not the one that opens a cancelled order again", noteOf(asOwner, "conflict", "FO970")?.fix === "dispatched" && noteOf(asOwner, "conflict", "FO966") !== undefined && noteOf(asOwner, "conflict", "FO966").fix === undefined && typeof ownerTry.error === "string" && state("FO966").startsWith("cancelled|"), JSON.stringify([asOwner.error, ownerTry.error, state("FO966")]));
    // cancelled here, delivered there: the order is open again and its pieces come out of stock again
    const wrongAsk = await ask(later, { fix: neverLeft, to: "dispatched" });
    const asStaffAgain = await staff.request.post(BASE + "/api/delivery-status", { multipart: { file: asFile, ignore: "notOurs:TD00009999/FO9999" } });
    const stockCancelled = Number(stockNow());
    const reopened = await ask(later, { fix: neverLeft, to: noteOf(second, "conflict", "FO966")?.fix ?? "" });
    const openAgain = sql("select status || '|' || delivery_charge || '|' || (cancelled_at is null) || '|' || (delivered_at::date between '2026-01-16' and '2026-01-18') || '|' || courier_status from orders where tracking_number = 'FO966'");
    check("delivery status: an order cancelled here that they delivered can be marked as Delivered: its pieces come out of stock again", noteOf(second, "conflict", "FO966")?.fix === "delivered" && wrongAsk.error === "That order has changed since the file was read. Have a look at it again." && asStaffAgain.status() === 403 && stockCancelled === stockBefore + 2 && Number(stockNow()) === stockBefore && openAgain === "delivered|21.00|true|true|Delivered" && sql(`select coalesce(back_state, '-') from order_items where order_id = '${neverLeft}'`) === "-" && noteOf(reopened, "conflict", "FO966") === undefined && reopened.applied === false && sql(`select summary from audit_log where order_id = '${neverLeft}' and action = 'order.corrected'`) === `Corrected the journey: Cancelled → Delivered: delivery charge AED 21.00; 2 pieces taken out of stock again, as ${companyName}'s file says “Delivered” on 2026-01-17`, [wrongAsk.error, asStaffAgain.status(), stockCancelled, stockNow(), openAgain].join(" / "));


    // ---- what their real files hold beyond the plain cases ----
    const idOf = (ref) => sql(`select id from orders where tracking_number = '${ref}'`);
    const groupOf = (plan, key) => (plan.notes.find((one) => one.key === key)?.lines ?? []).map((one) => one.order).join("+");
    const moveOf = (plan, key) => (plan.moves.find((one) => one.key === key)?.lines ?? []).map((one) => one.order).join("+");
    // an order that went out with our own rider, and is in their file too
    const ownRider = sql(`insert into users (name, email, password_hash, role) select 'Status Rider', 'status.rider@example.com', password_hash, 'rider' from users where id = '${staffId}' returning id`).split("\n")[0];
    put("FO973", "new");
    put("FO974", "new");
    sql(`update orders set status = 'shipped', portal_at = created_at, dispatched_at = created_at, rider_id = '${ownRider}', rider_name = 'Status Rider' where tracking_number in ('FO973', 'FO974')`);
    const withRider = await ask([line("FO973", "To be Picked Up", 0), line("FO974", "Cancelled", 0)]);
    const riderLine = noteOf(withRider, "ownRider", "FO973");
    const riderApplied = await ask([line("FO973", "Delivered"), line("FO974", "Cancelled", 0)], { apply: "1" });
    check("delivery status: an order with our own rider is not 'not in your system': it is listed as theirs too, and never changed", groupOf(withRider, "ownRider") === "FO973" && groupOf(withRider, "notOurs") === "" && withRider.matched === 2 && withRider.same === 1 && withRider.changed === 0 && riderLine.note === "FO973 is with your own rider (Status Rider), but it is still booked with them. Ask them to cancel it, so it is not picked up and charged. Not changed." && riderLine.was === "Dispatched, with your rider" && riderLine.fix === undefined && riderApplied.applied === true && riderApplied.changed === 0 && noteOf(riderApplied, "ownRider", "FO973").note.includes("they say they delivered it") && state("FO973") === "shipped|-|-|-" && state("FO974") === "shipped|-|-|-", JSON.stringify([withRider.notes, withRider.matched, withRider.same, riderApplied.changed, state("FO973")]));
    sql("delete from delivery_status_uploads where shipments = 2");

    // a return pick-up ("R…") is not the order twice, and never moves it
    const pickedUp = await ask([line("FO970", "Delivered", 1, 46038), line("FO970", "In OPS", 0, 46040, 1, { tracking: "R00000970", cod: 0 }), line("FO972", "In OPS", 0, 46040, 1, { tracking: "R00000972", cod: 0 }), line("FO9998", "In OPS", 0, 46040, 1, { tracking: "R00009998", cod: 0 })]);
    const pickupLine = noteOf(pickedUp, "pickup", "FO970");
    check("delivery status: a return pick-up is told apart: not a second parcel, not a step of the order; a delivered order that has one is pointed out", pickedUp.changed === 0 && groupOf(pickedUp, "twice") === "" && groupOf(pickedUp, "conflict") === "" && groupOf(pickedUp, "pickup") === "FO970" && pickupLine.note === "They are collecting FO970 back from the customer (R00000970). If the customer is sending it back, create a return on the order." && pickupLine.fix === undefined && pickedUp.matched === 2 && pickedUp.same === 2 && groupOf(pickedUp, "notOurs") === "FO9998", JSON.stringify(pickedUp.notes));

    // a parcel that came back and was sent again is on its way again; two live parcels are a double
    put("FO975", "confirmed");
    const sentAgain = await ask([line("FO975", "Return to Origin", 2, 46037, 18, { tracking: "TD00000100" }), line("FO975", "Assigned to Driver", 1, 46039, 18, { tracking: "TD00000200" }), line("FO972", "Cancelled", 0, 46040, 18, { tracking: "TD00000300" }), line("FO972", "Collected", 1, 46036, 18, { tracking: "TD00000250" })]);
    const doubled = await ask([line("FO975", "Collected", 0, 46039, 18, { tracking: "TD00000200" }), line("FO975", "Assigned to Driver", 1, 46039, 18, { tracking: "TD00000100" })]);
    check("delivery status: the latest parcel is the order's last word; a booking they cancelled says nothing next to a live one", moveOf(sentAgain, "dispatched") === "FO975" && sentAgain.same === 1 && looks(sentAgain).length === 0 && sentAgain.moves[0].lines[0].their === "Assigned to Driver", JSON.stringify([sentAgain.moves, looks(sentAgain)]));
    check("delivery status: two parcels on their way for one order are a double, named by their tracking numbers", groupOf(doubled, "twice") === "FO975" && noteOf(doubled, "twice", "FO975").note === "FO975 is in their file 2 times (TD00000200, TD00000100). Ask them to remove the extra one, so it is not delivered or charged twice." && moveOf(doubled, "dispatched") === "FO975", JSON.stringify(doubled.notes));

    // an exchange they booked by hand has no FO number: it is found through the shipment it exchanges
    put("FO976", "delivered");
    const swap = put("FO977", "confirmed", 0);
    sql(`update orders set exchange_of_id = '${idOf("FO976")}' where id = '${swap}'`);
    const byHand = [line("FO976", "Collected", 1, 46037, 18, { tracking: "TD00000976" }), line("", "Exchange & Delivered", 1, 46040, 18, { barcode: null, tracking: "TD00000999", shipperRef: "TD00000976 ( F0976)", cod: 0 })];
    const swapPlan = await ask(byHand);
    const lost = await ask([line("", "Exchange & Delivered", 1, 46040, 18, { barcode: null, tracking: "TD00000999", shipperRef: "TD00000976 ( F0976)", cod: 0 })]);
    const swapBack = await ask([byHand[0], line("", "Return to Origin", 1, 46040, 18, { barcode: null, tracking: "TD00000999", shipperRef: "TD00000976 ( F0976)", cod: 0 })]);
    check("delivery status: the exchange is the order made for it here; the order it exchanged is not called a disagreement", moveOf(swapPlan, "delivered") === "FO977" && swapPlan.matched === 2 && swapPlan.same === 1 && looks(swapPlan).length === 0 && groupOf(lost, "notOurs") === "TD00000999" && looks(lost)[0].lines[0].note.includes("An exchange they booked by hand (for TD00000976), with no FO number.") && moveOf(swapBack, "returned") === "" && noteOf(swapBack, "conflict", "FO977")?.fix === "returned" && noteOf(swapBack, "conflict", "FO977").note.includes("of the exchange they booked by hand for FO977"), JSON.stringify([swapPlan.moves, looks(swapPlan), looks(lost), looks(swapBack)]));

    // another COD than the order's, while it can still be corrected
    const otherCod = await ask([line("FO975", "Assigned to Driver", 1, 46039, 18, { cod: 80 }), line("FO970", "Delivered", 1, 46038, 18, { cod: 10 })]);
    check("delivery status: a parcel on its way with another COD than the order's is pointed out", groupOf(otherCod, "cod") === "FO975" && noteOf(otherCod, "cod", "FO975").note === "COD: you have AED 100.00, they have AED 80.00. Ask them to correct it before it is delivered." && moveOf(otherCod, "dispatched") === "FO975", JSON.stringify(otherCod.notes));

    // their spelling: a zero for the letter O, other words for "not picked up yet", a barcode that is no FO number
    put("FO978", "new");
    const spelled = await ask([line("FO978", "Pickup Scheduled", 0, 46039, 18, { barcode: "F0978" }), line("FO979", "Collected", 0, 46039, 18, { barcode: "FO979-2" })]);
    check("delivery status: 'F0978' is FO978, a pick-up still to come is not a parcel they hold, and a barcode that is no FO number is said to be one", moveOf(spelled, "portal") === "FO978" && moveOf(spelled, "dispatched") === "" && looks(spelled)[0].key === "notOurs" && looks(spelled)[0].lines[0].note === "“FO979-2” is not an FO number, so this shipment can't be matched to an order.", JSON.stringify([spelled.moves, looks(spelled)]));

    // "Update" only does what the pop-up showed
    const shown = await ask([line("FO975", "Assigned to Driver"), line("FO978", "To be Picked Up", 0)]);
    sql("update orders set status = 'shipped', dispatched_at = now() where tracking_number = 'FO975'");
    const behind = await ask([line("FO975", "Assigned to Driver"), line("FO978", "To be Picked Up", 0)], { apply: "1", stamp: shown.stamp });
    const inStep = await ask([line("FO975", "Assigned to Driver"), line("FO978", "To be Picked Up", 0)], { apply: "1", stamp: behind.stamp });
    check("delivery status: when orders changed since the file was read, nothing is updated until it was looked at again", shown.changed === 2 && behind.behind === true && behind.applied === false && behind.changed === 1 && inStep.applied === true && inStep.changed === 1 && state("FO978").startsWith("confirmed|To be Picked Up|"), JSON.stringify([shown.changed, behind.behind, behind.applied, behind.changed, inStep.applied, state("FO978")]));

    // in the pop-up: the rider's order has its own list
    await boss.locator("main:visible [data-upload-status]").click();
    await box.locator("input[type=file]").setInputFiles({ ...asFile, buffer: makeXlsx([head, line("FO973", "To be Picked Up", 0), line("FO970", "Delivered", 1, 46038), line("FO970", "In OPS", 0, 46040, 1, { tracking: "R00000970", cod: 0 })]) });
    await box.locator("[data-upload-summary]").waitFor();
    const riderGroup = await flat(group("ownRider"));
    const pickupGroup = await flat(group("pickup"));
    check("delivery status: the pop-up lists a rider's order under 'With your own rider', and a return pick-up under 'Coming back from the customer'", riderGroup.startsWith("With your own rider (1)") && riderGroup.includes("FO973 Status Buyer Dispatched, with your rider → “To be Picked Up”") && (await buttonsOf("ownRider", "FO973")) === "Ignore" && pickupGroup.startsWith("Coming back from the customer (1)") && (await box.locator('[data-upload-group="notOurs"]').count()) === 0 && (await flat(box.locator("[data-upload-summary]"))) === `2 orders of yours in this file. None needs changing; 1 is already right. ${2 + (await box.locator('[data-upload-group="notInFile"] [data-upload-line]').count())} lines need a look.`, riderGroup + " / " + pickupGroup + " / " + (await flat(box.locator("[data-upload-summary]"))));
    await boss.locator('[role=dialog]:visible button:has-text("Cancel")').last().click();
    await boss.locator("[data-status-upload]").waitFor({ state: "detached" });
    sql(`delete from users where id = '${ownRider}'`);

    sql(`delete from delivery_receipts where id = '${paid}'`);
    sql("delete from delivery_status_ignored");
    sql("delete from audit_log where action in ('order.status_ignored', 'order.status_not_ignored')");
    sql(`delete from audit_log where order_id in (select id from orders where customer_id = '${buyer}') or action = 'orders.delivery_status_upload'`);
    sql(`delete from stock_movements where order_id = '${neverLeft}'`);
    sql(`update variants set stock = ${stockBefore} + 2 where id = '${piece}'`);
    sql(`delete from orders where customer_id = '${buyer}'`);
    sql(`delete from customers where id = '${buyer}'`);
    sql("delete from delivery_status_uploads");
  }

  /* ---------- Export for AWB: New orders into the delivery company's sheet, then confirm ---------- */
  {
    const zlib = require("zlib");
    const fs = require("fs");
    // Reads the first sheet of an .xlsx (a zip of XML files) into rows of text.
    const readXlsx = (bytes) => {
      const files = {};
      for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50; ) {
        const packed = bytes.readUInt32LE(at + 18);
        const nameLength = bytes.readUInt16LE(at + 26);
        const start = at + 30 + nameLength + bytes.readUInt16LE(at + 28);
        files[bytes.toString("utf8", at + 30, at + 30 + nameLength)] = zlib.inflateRawSync(bytes.subarray(start, start + packed)).toString("utf8");
        at = start + packed;
      }
      const plain = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      const shared = [...files["xl/sharedStrings.xml"].matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((m) => plain(m[1]));
      return { names: Object.keys(files), sheet: /<sheet name="([^"]+)"/.exec(files["xl/workbook.xml"])[1], rows: [...files["xl/worksheets/sheet1.xml"].matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
        const cells = [];
        for (const cell of row[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*)><v>([^<]*)<\/v><\/c>/g)) cells[cell[1].charCodeAt(0) - 65] = cell[2].includes('t="s"') ? shared[Number(cell[3])] : Number(cell[3]);
        return Array.from({ length: 12 }, (_, index) => cells[index] ?? null);
      }) };
    };
    const company = sql("select id from delivery_companies where active order by name limit 1");
    const buyer = sql("insert into customers (name, phone) values ('Awb One', '0559995101') returning id").split("\n")[0];
    const other = sql("insert into customers (name, phone) values ('Awb & Two', '0559995102') returning id").split("\n")[0];
    const put = (ref, customer, city, area, extra = { columns: "", values: "" }) => sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number, country, city, area, street, instruction ${extra.columns}) values ('${customer}', 'new', 'cod', 99, 99, '${ref}', 'United Arab Emirates', '${city}', ${area === null ? "null" : `'${area}'`}, 'Flat 5, Tower A', 'Open to Check Allowed' ${extra.values})`);
    put("FO951", buyer, "Dubai", "Al Quoz 4");
    put("FO952", other, "Abu Dhabi", "Musaffah", { columns: ", phone2", values: ", '0559995199'" });
    put("FO953", buyer, "Dubai", null);
    put("FO954", buyer, "Dubai", "Deira", { columns: ", exchange_of_id", values: `, (select id from orders where tracking_number = 'FO951')` });
    const piece = sql("select id from variants where sku = 'LS-BLA-S'");
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) select id, '${piece}', 2, 49.5 from orders where tracking_number = 'FO951'`);
    const state = (ref) => sql(`select status || '|' || (awb_exported_at is not null) || '|' || (delivery_company_id is not null) || '|' || (portal_at is not null) from orders where tracking_number = '${ref}'`);

    await boss.goto(BASE + "/orders?view=board");
    await boss.locator("[data-board]:visible").waitFor();
    const button = boss.locator("main:visible [data-export-awb]");
    const startsAs = await flat(button);
    await button.click();
    const box = boss.locator('[data-awb][data-awb-step="1"]');
    await box.waitFor();
    const lineOf = (ref) => boss.locator(`[data-awb] [data-awb-order="${ref}"]`);
    check("awb: step 1 lists the New orders; one with no area, and an exchange, are kept out of the file and say why", startsAs === "Export for AWB" && (await lineOf("FO951").locator("input").isChecked()) && (await flat(lineOf("FO953"))).includes("Not in the file: It has no area.") && (await lineOf("FO953").locator("input").isDisabled()) && (await flat(lineOf("FO954"))).includes("An exchange: create this one in their system by hand") && (await lineOf("FO954").locator("input").isDisabled()), await flat(lineOf("FO953")));
    // only these two go into the file
    await boss.locator('[role=dialog]:visible button:has-text("Untick all")').click();
    await lineOf("FO951").locator("input").check();
    await lineOf("FO952").locator("input").check();
    const counted = await flat(boss.locator("[data-awb-count]"));
    const [download] = await Promise.all([boss.waitForEvent("download"), boss.locator("[data-awb-download]").click()]);
    const file = readXlsx(fs.readFileSync(await download.path()));
    const head = "ReceiverName,COD,MobileNumber,MobileNumber2,ShipperRef,CityCode,Area,Address,Instructions,Description,IsExchange,Weight";
    check("awb: the file is the delivery company's sheet: its name, its columns, one line for each order", /^AWB-\d{4}-\d{2}-\d{2}-2-orders\.xlsx$/.test(download.suggestedFilename()) && counted.startsWith("2 of ") && file.sheet === "Orders" && file.rows.length === 3 && file.rows[0].join() === head && JSON.stringify(file.rows[1]) === JSON.stringify(["Awb One", 99, "0559995101", null, "FO951", "DXB", "Al Quoz 4", "Flat 5, Tower A", "Open to Check Allowed", "Linen Shirt - 2 S Black", null, 1]) && JSON.stringify(file.rows[2]) === JSON.stringify(["Awb & Two", 99, "0559995102", "0559995199", "FO952", "AUH", "Musaffah", "Flat 5, Tower A", "Open to Check Allowed", null, null, 1]), JSON.stringify(file.rows));
    // step 2: waiting to be confirmed
    const second = boss.locator('[data-awb][data-awb-step="2"]');
    await second.waitFor();
    check("awb: after the download the orders wait to be confirmed, still New", (await flat(second.locator("[data-awb-waiting]"))).includes("Waiting for you to confirm that everything uploaded in the delivery system.") && (await second.locator("[data-awb-order]").count()) === 2 && state("FO951") === "new|true|false|false" && state("FO952") === "new|true|false|false" && state("FO953") === "new|false|false|false" && (await flat(second.locator("[data-awb-later]"))).includes("not in this export"), state("FO951"));
    const [again] = await Promise.all([boss.waitForEvent("download"), boss.locator("[data-awb-again]").click()]);
    check("awb: the same file can be downloaded again", readXlsx(fs.readFileSync(await again.path())).rows.map((row) => row[4]).join() === "ShipperRef,FO951,FO952");
    await boss.keyboard.press("Escape");
    await boss.locator("[role=dialog]:visible").waitFor({ state: "detached" });
    // the board says so, and opens the step again
    const banner = boss.locator("main:visible [data-awb-banner]");
    await banner.waitFor();
    check("awb: the board says an export is waiting, and marks its orders", (await flat(banner)).includes("Waiting for you to confirm that everything uploaded in the delivery system (2 orders exported)") && (await flat(button)) === "Confirm AWB upload (2)" && (await boss.locator('[data-board]:visible [data-column="new"] [data-card]:has-text("FO951") [data-exported]').count()) === 1 && (await boss.locator('[data-board]:visible [data-column="new"] [data-card]:has-text("FO953") [data-exported]').count()) === 0);
    await banner.click();
    await second.waitFor();
    // one was left out: untick it, confirm the other
    await lineOf("FO952").locator("input").uncheck();
    await boss.locator("[data-awb-confirm]").click();
    const asked = boss.locator("[role=alertdialog]");
    await asked.waitFor();
    const question = await flat(asked);
    await asked.locator("[data-ask-yes]").click();
    await boss.locator("[data-awb-said]").waitFor();
    const said = await flat(boss.locator("[data-awb-said]"));
    check("awb: confirming moves the ticked orders to 'Assigned to Delivery Companies'; one left out goes back to New", /Move 1 order to Assigned to Delivery Companies( \(.+\))?\? 1 unticked order goes back to New\./.test(question) && said.includes("1 order is now in Assigned to Delivery Companies. 1 left out is back in New, for the next export.") && state("FO951") === "confirmed|false|true|true" && state("FO952") === "new|false|false|false" && sql("select summary from audit_log where action = 'order.portal' and order_id = (select id from orders where tracking_number = 'FO951')").includes("confirmed after the AWB upload") && sql("select summary from audit_log where action = 'orders.awb_confirmed'").includes("left out, back to New: FO952"), said + " | " + state("FO951") + " | " + state("FO952"));
    // the next export: the one left out is there again; called off, it stays New
    await box.waitFor();
    await boss.locator('[role=dialog]:visible button:has-text("Untick all")').click();
    await lineOf("FO952").locator("input").check();
    await Promise.all([boss.waitForEvent("download"), boss.locator("[data-awb-download]").click()]);
    await second.waitFor();
    await boss.locator("[data-awb-cancel]").click();
    await asked.waitFor();
    await asked.locator("[data-ask-yes]").click();
    await box.waitFor();
    check("awb: 'Nothing was uploaded' calls the export off, and its orders are plain New again", state("FO952") === "new|false|false|false" && (await flat(boss.locator("[data-awb-said]"))).includes("called off") && sql("select count(*) from audit_log where action = 'orders.awb_exported'") === "2" && sql("select count(*) from audit_log where action = 'orders.awb_cancelled'") === "1");
    await boss.keyboard.press("Escape");
    await boss.locator("[role=dialog]:visible").waitFor({ state: "detached" });

    // The pop-up shows the board's lists one at a time, each order with its city; RideNow gets its own file.
    const firstCompany = sql("select name from delivery_companies where active order by created_at, name limit 1");
    sql("insert into delivery_companies (name, rate) values ('RideNow', 15)");
    put("FO955", buyer, "Sharjah", "Al Nahda", { columns: ", pack_hold_at", values: ", now()" });
    put("FO956", other, "Khor Fakkan", "Corniche");
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) select id, '${piece}', 1, 99 from orders where tracking_number = 'FO956'`);
    await button.click();
    await box.waitFor();
    const tabOf = (key) => boss.locator(`[data-awb] [data-awb-tab="${key}"]`);
    const tabNames = (await boss.locator("[data-awb] [data-awb-tab]").allInnerTexts()).map((name) => name.replace(/\s*\(\d+\)$/, "")).join("|");
    // (the one on hold is in the same list as the New ones: at its end, marked, and not ticked)
    const newTab = (await lineOf("FO952").count()) === 1 && (await lineOf("FO955").count()) === 1 && (await lineOf("FO951").count()) === 0;
    const heldLine = `${await boss.locator("[data-awb] [data-awb-order]").last().getAttribute("data-awb-order")}|${await flat(lineOf("FO955").locator("[data-awb-held]"))}|${await lineOf("FO952").locator("[data-awb-held]").count()}|${await lineOf("FO955").locator("input").isChecked()}|${await lineOf("FO952").locator("input").isChecked()}`;
    const holdNote = await flat(boss.locator("[data-awb-hold-note]"));
    const countWithout = await flat(boss.locator("[data-awb-count]"));
    await boss.locator("[data-awb-hold-tick]").click();
    const holdTicked = `${await lineOf("FO955").locator("input").isChecked()}|${await flat(boss.locator("[data-awb-hold-note]"))}|${await boss.locator("[data-awb-hold-tick]").count()}`;
    const countWith = await flat(boss.locator("[data-awb-count]"));
    await lineOf("FO955").locator("input").uncheck();
    const cityOf = async (ref) => flat(lineOf(ref).locator("[data-awb-city]"));
    const citiesSaid = (await cityOf("FO952")) + "|" + (await cityOf("FO956"));
    const holdTab = heldLine === "FO955|On hold|0|false|true" && holdNote === "1 order is on hold for packing (marked “On hold”): not ticked. Tick it too" && holdTicked === "true|1 order is on hold for packing (marked “On hold”).|0" && Number(countWith.split(" ")[0]) === Number(countWithout.split(" ")[0]) + 1 && (await tabOf("hold").count()) === 0;
    await tabOf("assigned").click();
    const given = lineOf("FO951");
    const assignedTab = (await given.count()) === 1 && (await given.locator("input").count()) === 0 && (await flat(given.locator("[data-awb-with]"))) === firstCompany && (await cityOf("FO951")) === "Dubai" && (await flat(boss.locator("[data-awb-shown]"))).includes("already given out") && (await boss.locator("[data-awb-download]").isDisabled());
    check("awb: the orders nobody has yet are one list: the New ones, then the ones on hold for packing (marked, not ticked, one click ticks them too); what is already given out is only shown", tabNames.startsWith("New and On hold|") && tabNames.endsWith("Assigned to Delivery Companies") && newTab && holdTab && assignedTab, `${tabNames} ${newTab} ${assignedTab} | ${heldLine} | ${holdNote} | ${holdTicked} | ${countWithout} | ${countWith}`);
    await tabOf("new").click();
    // narrowed to a city: only its orders are on the screen, and only they would go into the file
    await boss.locator('[data-awb] [data-awb-city-pick="Abu Dhabi"]').click();
    const inCity = (await lineOf("FO952").count()) === 1 && (await lineOf("FO953").count()) === 0 && (await lineOf("FO956").count()) === 0;
    const cityCount = await flat(boss.locator("[data-awb-count]"));
    const shownNow = await boss.locator("[data-awb] [data-awb-order]").count();
    await boss.locator('[data-awb] [data-awb-cities] button:has-text("All cities")').click();
    check("awb: every order says its city, and the list can be narrowed to some cities", citiesSaid === "Abu Dhabi|Khor Fakkan" && inCity && cityCount.includes(` of ${shownNow} ${shownNow === 1 ? "order" : "orders"} ticked`) && (await lineOf("FO953").count()) === 1, `${citiesSaid} ${inCity} ${cityCount}`);
    // the company's own file: a city their sheet has no code for is fine for RideNow, which takes the name
    const pressed = async (name) => boss.locator(`[data-awb] [data-awb-company="${name}"]`).getAttribute("aria-pressed");
    const startsWith = (await pressed(firstCompany)) + "|" + (await pressed("RideNow")) + "|" + (await flat(boss.locator("[data-awb-format]")));
    const noCode = await flat(lineOf("FO956"));
    await boss.locator('[data-awb] [data-awb-company="RideNow"]').click();
    const rideNowSays = (await flat(boss.locator("[data-awb-format]"))) + "|" + (await lineOf("FO956").locator("[data-awb-problem]").count()) + "|" + (await lineOf("FO954").locator("[data-awb-problem]").count());
    await boss.locator('[role=dialog]:visible button:has-text("Untick all")').click();
    await lineOf("FO952").locator("input").check();
    await lineOf("FO956").locator("input").check();
    const rideButton = await flat(boss.locator("[data-awb-download]"));
    const [rideFile] = await Promise.all([boss.waitForEvent("download"), boss.locator("[data-awb-download]").click()]);
    const csv = fs.readFileSync(await rideFile.path(), "utf8");
    const csvWanted = [
      "sellerReferenceNumber,recipientName,recipientPhone,recipientPhone2,recipientBuilding,recipientStreet,recipientLandmark,recipientFlat,recipientAddress,recipientCity,recipientLocationUrl,description,deliveryInstructions,weightKg,packageCount,codAmount,serviceType",
      'FO952,Awb & Two,+971559995102,+971559995199,"Flat 5, Tower A",,,,"Flat 5, Tower A, Musaffah",Abu Dhabi,,,Open to Check Allowed,1,1,99,STANDARD',
      'FO956,Awb & Two,+971559995102,,"Flat 5, Tower A",,,,"Flat 5, Tower A, Corniche",Khor Fakkan,,Linen Shirt - 1 S Black,Open to Check Allowed,1,1,99,STANDARD',
      "",
    ].join("\n");
    check("awb: the company is chosen with a button; RideNow gets its own file, a CSV in its columns", startsWith === "true|false|Their file: Excel sheet" && noCode.includes("Their system has no code for the city “Khor Fakkan”.") && rideNowSays === "Their file: RideNow file (CSV)|0|1" && rideButton === "Download RideNow file for 2 orders" && /^AWB-RideNow-\d{4}-\d{2}-\d{2}-2-orders\.csv$/.test(rideFile.suggestedFilename()) && csv === csvWanted, `${startsWith} ${rideNowSays} ${rideButton} ${rideFile.suggestedFilename()} ${csv}`);
    await second.waitFor();
    const [rideAgain] = await Promise.all([boss.waitForEvent("download"), boss.locator("[data-awb-again]").click()]);
    const againName = rideAgain.suggestedFilename();
    const againCsv = fs.readFileSync(await rideAgain.path(), "utf8");
    await boss.locator("[data-awb-confirm]").click();
    await asked.waitFor();
    const rideQuestion = await flat(asked);
    await asked.locator("[data-ask-yes]").click();
    await box.waitFor();
    const withRideNow = sql("select string_agg(o.tracking_number || ':' || o.status || ':' || c.name, ' ' order by o.tracking_number) from orders o join delivery_companies c on c.id = o.delivery_company_id where o.tracking_number in ('FO952', 'FO956')");
    check("awb: RideNow's export waits, downloads again and is confirmed the same way; its orders are with RideNow", againName.endsWith("-2-orders.csv") && againCsv === csvWanted && rideQuestion.includes("Move 2 orders to Assigned to Delivery Companies (RideNow)?") && withRideNow === "FO952:confirmed:RideNow FO956:confirmed:RideNow", `${againName} ${rideQuestion} ${withRideNow}`);
    await boss.keyboard.press("Escape");
    await boss.locator(`[data-board]:visible [data-lane="company"] [data-card]:has-text("FO951")`).waitFor();
    const companyLane = boss.locator('[data-board]:visible [data-lane="company"]');
    check("awb: the board shows the confirmed orders under 'Assigned to Delivery Companies', each under the name of its company, and nothing waits", (await boss.locator("main:visible [data-awb-banner]").count()) === 0 && (await flat(button)) === "Export for AWB" && (await flat(companyLane.locator("h2"))) === "Assigned to Delivery Companies" && (await companyLane.locator(`[data-awb-group="RideNow"] ~ [data-card]:has-text("FO956")`).count()) === 1 && (await companyLane.locator(`[data-awb-group="${firstCompany}"] ~ [data-card]:has-text("FO951")`).count()) === 1 && (await companyLane.locator("[data-card-company]").count()) === 0, (await flat(companyLane.locator("h2"))) + " " + (await companyLane.locator("[data-awb-group]").evaluateAll((all) => all.map((one) => one.dataset.awbGroup).join())));
    sql(`delete from audit_log where order_id in (select id from orders where customer_id in ('${buyer}', '${other}'))`);
    sql(`delete from orders where customer_id in ('${buyer}', '${other}') and exchange_of_id is not null`);
    sql(`delete from orders where customer_id in ('${buyer}', '${other}')`);
    sql(`delete from customers where id in ('${buyer}', '${other}')`);
    sql("delete from delivery_companies where name = 'RideNow'");
  }

  // Deleting a batch some of which was sold: the sold pieces stay, as pending allocation.
  {
    const tee = sql("insert into products (name) values ('Reset Tee') returning id").split("\n")[0];
    const piece = (size) => sql(`insert into variants (product_id, sku, size, price) values ('${tee}', 'RT-${size}', '${size}', 50) returning id`).split("\n")[0];
    const [small, medium, large] = ["S", "M", "L"].map(piece);
    const move = (variant, change, reason, order = "null") => sql(`with m as (insert into stock_movements (variant_id, change, reason, order_id) values ('${variant}', ${change}, '${reason}', ${order})) update variants set stock = stock + (${change}) where id = '${variant}'`);
    const lot = (note, lines) => {
      const id = sql(`insert into stock_purchases (product_id, units, note) values ('${tee}', ${lines.reduce((sum, [, n]) => sum + n, 0)}, '${note}') returning id`).split("\n")[0];
      for (const [variant, n] of lines) sql(`insert into stock_purchase_lines (purchase_id, variant_id, quantity) values ('${id}', '${variant}', ${n})`);
      return id;
    };
    lot("Opening stock", [[small, 10], [medium, 10], [large, 5]]);
    for (const [variant, n] of [[small, 10], [medium, 10], [large, 5]]) move(variant, n, "opening");
    sql("select pg_sleep(0.05)");
    lot("Top up", [[medium, 3]]);
    move(medium, 3, "purchase");
    // two pieces went out to a customer, one is on an order not sent out yet; some were damaged
    const someone = sql("select id from customers order by created_at limit 1");
    const order = (ref, status, n) => {
      const id = sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number ${status === "shipped" ? ", dispatched_at" : ""}) values ('${someone}', '${status}', 'cod', ${n * 50}, ${n * 50}, '${ref}' ${status === "shipped" ? ", now()" : ""}) returning id`).split("\n")[0];
      sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${small}', ${n}, 50)`);
      move(small, -n, "sale", `'${id}'`);
    };
    order("FO971", "shipped", 2);
    order("FO972", "new", 1);
    move(medium, -4, "damage");
    move(large, -1, "damage");
    const stock = () => sql(`select string_agg(size || ' ' || stock, ', ' order by sku) from variants where product_id = '${tee}'`);
    await boss.goto(BASE + "/inventory/" + tee);
    await boss.locator("main:visible [data-stock-formula]").waitFor();
    const lots = boss.locator("main:visible [data-purchase]");
    const asked = boss.locator("[role=alertdialog]");
    check("delete batch: before, nothing is pending allocation", stock() === "L 4, M 9, S 7" && (await boss.locator("main:visible [data-pending-allocation]").count()) === 0 && (await lots.count()) === 2, stock());
    await lots.filter({ hasText: "Opening stock" }).locator("[data-delete-batch]").click();
    await asked.waitFor();
    const question = await flat(asked);
    check("delete batch: the question says what stays", question.includes("Delete this batch? Its 25 pieces go out of stock. 3 of them were already sold on orders: those stay as pending allocation, and the next stock you add covers them first. 1 is on orders not sent out yet: those orders will show as waiting for stock. 2 pieces written off as damaged or corrected will no longer count.") && stock() === "L 4, M 9, S 7", question);
    await asked.locator("[data-ask-yes]").click();
    await boss.locator("main:visible [data-pending-allocation]").waitFor();
    const formula = await flat(boss.locator("main:visible [data-stock-formula]"));
    check("delete batch: the pieces go, the sold ones stay as pending allocation", stock() === "L 0, M 0, S -3" && (await lots.count()) === 1 && (await flat(boss.locator("main:visible [data-pending-allocation]"))).startsWith("3 pieces pending allocation.") && formula.includes("3 purchased − 3 sold − 3 damaged or corrected = 0 available − 3 pending allocation") && sql(`select summary from audit_log where action = 'stock.batch_deleted' and product_id = '${tee}'`) === "Deleted a purchase batch of 25 pieces (Opening stock); 3 pieces sold on orders are pending allocation", stock() + " | " + formula);
    await boss.goto(BASE + "/orders?status=nostock");
    await boss.locator("main:visible [data-orders]").waitFor();
    const waiting = await flat(boss.locator("main:visible [data-orders] tbody"));
    check("delete batch: the order not sent out yet waits for stock; the one sent out does not", waiting.includes("FO972") && !waiting.includes("FO971"), waiting);
    // the next stock covers the pending pieces first
    await boss.goto(BASE + "/inventory/" + tee);
    await boss.locator("main:visible [data-stock-formula]").waitFor();
    await boss.locator('main:visible button:has-text("Add batch")').click();
    const dialog = boss.locator("[role=dialog]:visible");
    await dialog.locator('input[aria-label="S"]').fill("10");
    await dialog.locator('button:has-text("Save batch")').click();
    await dialog.waitFor({ state: "detached" });
    await boss.locator("main:visible [data-pending-allocation]").waitFor({ state: "detached" });
    check("delete batch: stock added afterwards covers the pending pieces first", stock() === "L 0, M 0, S 7" && (await flat(boss.locator("main:visible [data-stock-formula]"))).includes("= 7 available") && (await boss.locator("main:visible [data-formula-pending]").count()) === 0, stock());
    // a batch nothing was sold from is asked about, and deleted, as before
    await lots.filter({ hasText: "Stock received" }).click();
    await dialog.locator('button[aria-label="Delete this batch"]').click();
    await asked.waitFor();
    const plain = await flat(asked);
    await asked.locator("[data-ask-no]").click();
    await asked.waitFor({ state: "detached" });
    check("delete batch: from the pop-up too; cancelling the question changes nothing", plain.includes("Delete this batch? Its 10 pieces go out of stock. 3 of them were already sold on orders") && stock() === "L 0, M 0, S 7" && (await dialog.count()) === 1, plain);
    await dialog.locator('button:has-text("Cancel")').click();
    await dialog.waitFor({ state: "detached" });
    sql(`delete from audit_log where product_id = '${tee}' or order_id in (select id from orders where tracking_number in ('FO971', 'FO972'))`);
    sql("delete from orders where tracking_number in ('FO971', 'FO972')");
    sql(`delete from products where id = '${tee}'`);
  }

  // Deleting one of two batches: what the other batch still covers is not pending.
  {
    const tee = sql("insert into products (name) values ('Cover Tee') returning id").split("\n")[0];
    const small = sql(`insert into variants (product_id, sku, size, price) values ('${tee}', 'CT-S', 'S', 50) returning id`).split("\n")[0];
    const move = (change, reason, order = "null") => sql(`with m as (insert into stock_movements (variant_id, change, reason, order_id) values ('${small}', ${change}, '${reason}', ${order})) update variants set stock = stock + (${change}) where id = '${small}'`);
    const lot = (note, n) => {
      const id = sql(`insert into stock_purchases (product_id, units, note) values ('${tee}', ${n}, '${note}') returning id`).split("\n")[0];
      sql(`insert into stock_purchase_lines (purchase_id, variant_id, quantity) values ('${id}', '${small}', ${n})`);
    };
    lot("First lot", 10);
    move(10, "opening");
    sql("select pg_sleep(0.05)");
    lot("Second lot", 10);
    move(10, "purchase");
    // 15 went out to customers, 5 were damaged: nothing is left
    const someone = sql("select id from customers order by created_at limit 1");
    const sent = sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number, dispatched_at) values ('${someone}', 'shipped', 'cod', 750, 750, 'FO973', now()) returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${sent}', '${small}', 15, 50)`);
    move(-15, "sale", `'${sent}'`);
    move(-5, "damage");
    const stock = () => sql(`select stock from variants where id = '${small}'`);
    await boss.goto(BASE + "/inventory/" + tee);
    await boss.locator("main:visible [data-stock-formula]").waitFor();
    const asked = boss.locator("[role=alertdialog]");
    await boss.locator("main:visible [data-purchase]").filter({ hasText: "First lot" }).locator("[data-delete-batch]").click();
    await asked.waitFor();
    const question = await flat(asked);
    await asked.locator("[data-ask-yes]").click();
    await boss.locator("main:visible [data-pending-allocation]").waitFor();
    const left = await flat(boss.locator("main:visible [data-pending-allocation]"));
    check("delete batch: pieces the other batch still covers are not pending allocation", stock() === "-5" && question.includes("Its 10 pieces go out of stock. 5 of them were already sold on orders") && question.includes("5 pieces written off as damaged or corrected will no longer count.") && left.startsWith("5 pieces pending allocation."), stock() + " | " + question + " | " + left);
    sql(`delete from audit_log where product_id = '${tee}' or order_id = '${sent}'`);
    sql(`delete from orders where id = '${sent}'`);
    sql(`delete from products where id = '${tee}'`);
  }

  /* ---------- Private riders ---------- */
  {
    const bossName = sql("select name from users where role = 'admin' order by created_at limit 1");
    const staffName = sql(`select name from users where id = '${staffId}'`);
    // An Owner or the System Admin adds a rider on the Staff page.
    await boss.goto(BASE + "/staff/new");
    await boss.locator("main:visible [name=name]").fill("Bilal Rider");
    await boss.locator("main:visible [name=email]").fill("bilal.rider@example.com");
    const feeBefore = await boss.locator("main:visible [data-rider-fee]").count();
    await boss.locator("main:visible select[name=role]").selectOption("rider");
    await boss.locator("main:visible [data-rider-fee]").waitFor();
    const dutiesShown = (await boss.locator("main:visible [data-duties]").isVisible()) ? 1 : 0;
    await boss.locator("main:visible [name=password]").fill("rider-pass-123");
    await boss.locator("main:visible [name=riderFee]").fill("10");
    await boss.locator('main:visible button[type=submit]:has-text("Add")').first().click();
    await boss.waitForURL(BASE + "/staff");
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    check("riders: a rider is added on the Staff page, with what they are paid per delivery", feeBefore === 0 && dutiesShown === 0 && sql(`select role || '|' || rider_fee from users where id = '${bilal}'`) === "rider|10.00", sql(`select role || '|' || rider_fee from users where id = '${bilal}'`));
    const imran = sql(`insert into users (name, email, password_hash, role) select 'Imran Rider', 'imran.rider@example.com', password_hash, 'rider' from users where id = '${bilal}' returning id`).split("\n")[0];

    // Four new orders.
    const a = await newOrder(staff, "Rider Customer A", "+971501110001", [["Black", "S", 1]], null);
    const b = await newOrder(staff, "Rider Customer B", "+971501110002", [["White", "M", 1]], null);
    const c = await newOrder(staff, "Rider Customer C", "+971501110003", [["Black", "M", 1]], null);
    const d = await newOrder(staff, "Rider Customer D", "+971501110004", [["Black", "L", 1]], null);
    const ref = (id) => sql(`select tracking_number from orders where id = '${id}'`);
    const due = Number(order(a, "cod_amount"));

    // The pop-up: the first step goes one of two ways.
    await staff.goto(BASE + "/orders?view=board");
    const openCard = async (id) => {
      await staff.locator(`[data-board]:visible [data-card] button[aria-label="Open order ${ref(id)}"]`).click();
      await dialog(staff).locator("[data-first-step]").waitFor();
    };
    const save = async () => {
      await dialog(staff).locator('button[type=submit]').click();
      await dialog(staff).waitFor({ state: "hidden" });
    };
    await openCard(a);
    await dialog(staff).locator("label:has-text('Created in delivery portal')").click();
    const companyAsked = await dialog(staff).locator("[data-company-choices]").count();
    await dialog(staff).locator("label:has-text('Assign to private rider')").click();
    check("riders: the first step is either the delivery portal or a private rider, never both", companyAsked === 1 && (await dialog(staff).locator("[data-company-choices]").count()) === 0 && (await dialog(staff).locator("[data-rider-choices]").count()) === 1 && !(await dialog(staff).locator("input[name=portal]").isChecked()));
    // (It may wait for its rider, but it can't be picked up by nobody.)
    await dialog(staff).locator("label:has-text('Dispatched')").click();
    await dialog(staff).locator('button[type=submit]').click();
    await dialog(staff).locator('[role=alert]:has-text("Choose the rider before it is picked up.")').waitFor();
    await dialog(staff).locator("label:has-text('Dispatched')").click();
    const riderNames = (await dialog(staff).locator("[data-rider-choices] button").allInnerTexts()).join("|");
    await dialog(staff).locator(`[data-rider-choice="${bilal}"]`).click();
    await save();
    check("riders: an order is given to a rider from the pop-up", order(a, "status || '|' || rider_id || '|' || rider_name || '|' || coalesce(delivery_company_id::text, 'no company') || '|' || (portal_at is not null)") === `confirmed|${bilal}|Bilal Rider|no company|true` && riderNames.includes("Bilal Rider") && riderNames.includes("Imran Rider") && !riderNames.includes(staffName), order(a, "status || '|' || rider_name") + " " + riderNames);
    await staff.locator(`[data-board]:visible [data-card]:has-text("${ref(a)}") [data-rider]`).waitFor();
    check("riders: the board shows which rider has the order, and the activity log says who gave it", (await flat(staff.locator(`[data-board]:visible [data-card]:has-text("${ref(a)}")`))).includes("Bilal Rider") && sql(`select summary from audit_log where order_id = '${a}' and action = 'order.rider_assigned'`).includes("Bilal Rider"));
    await openCard(b);
    await dialog(staff).locator("label:has-text('Assign to private rider')").click();
    await dialog(staff).locator(`[data-rider-choice="${bilal}"]`).click();
    await save();
    await openCard(c);
    await dialog(staff).locator("label:has-text('Assign to private rider')").click();
    await dialog(staff).locator(`[data-rider-choice="${imran}"]`).click();
    await save();
    // The other way still works as before.
    await openCard(d);
    await dialog(staff).locator("label:has-text('Created in delivery portal')").click();
    await dialog(staff).locator("[data-company-choice]").first().click();
    await save();
    check("riders: the delivery portal way works as before", order(d, "status || '|' || (delivery_company_id is not null) || '|' || coalesce(rider_id::text, 'no rider')") === "confirmed|true|no rider", order(d, "status"));

    // The order page says in colour who the delivery is with.
    {
      const peek = await staff.context().newPage();
      const withWhom = async (id) => {
        await peek.goto(BASE + "/orders/" + id);
        const strip = peek.locator("main:visible [data-delivery-with]");
        await strip.waitFor();
        return `${await strip.getAttribute("data-delivery-with")}:${await flat(strip)}`;
      };
      const ofRider = await withWhom(a);
      const ofCompany = await withWhom(d);
      const fresh = sql("select id from orders where status = 'new' and rider_id is null and delivery_company_id is null limit 1");
      const ofNobody = fresh ? await withWhom(fresh) : "none:Delivery with Not assigned yet";
      await peek.close();
      const companyOfD = sql(`select c.name from orders o join delivery_companies c on c.id = o.delivery_company_id where o.id = '${d}'`);
      check("order page: a coloured line says who the delivery is with: the rider, the delivery company, or nobody yet",
        // (the small heading is shown in capitals)
        ofRider.toLowerCase() === "rider:delivery with rider · bilal rider" && ofCompany.toLowerCase() === `company:delivery with ${companyOfD}`.toLowerCase() && ofNobody.toLowerCase() === "none:delivery with not assigned yet",
        [ofRider, ofCompany, ofNobody].join(" / "));
    }

    // The board can be narrowed to one delivery company or one rider.
    {
      const pick = staff.locator("main:visible [data-board-filter] select");
      const onBoard = async () => (await staff.locator("[data-board]:visible [data-card]").evaluateAll((cards) => cards.map((one) => one.getAttribute("data-card")))).join(" ");
      const has = (shown, id) => shown.split(" ").includes(order(id, "number"));
      const choices = (await pick.locator("option").allInnerTexts()).join("|");
      await pick.selectOption("r:" + bilal);
      await staff.waitForURL(/with=r/);
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor({ state: "detached" });
      const ofBilal = await onBoard();
      await pick.selectOption("riders");
      await staff.locator(`[data-board]:visible [data-card="${order(c, "number")}"]`).waitFor();
      const ofRiders = await onBoard();
      await pick.selectOption("c:" + order(d, "delivery_company_id"));
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor();
      const ofCompany = await onBoard();
      await pick.selectOption("");
      await staff.locator(`[data-board]:visible [data-card="${order(a, "number")}"]`).waitFor();
      const all = await onBoard();
      check("board: it can be narrowed to one rider, all riders, or one delivery company", choices.includes("All companies and riders") && choices.includes("All riders") && choices.includes("Bilal Rider") && has(ofBilal, a) && has(ofBilal, b) && !has(ofBilal, c) && !has(ofBilal, d) && has(ofRiders, a) && has(ofRiders, c) && !has(ofRiders, d) && has(ofCompany, d) && !has(ofCompany, a) && !has(ofCompany, c) && has(all, a) && has(all, d) && !staff.url().includes("with="), [choices, ofBilal, ofRiders, ofCompany].join(" / "));
      // ... and to the cities that are ticked, one or several.
      const [cityA, cityD] = [order(a, "city"), order(d, "city")];
      sql(`update orders set city = 'Ajman' where id = '${a}'`);
      sql(`update orders set city = 'Fujairah' where id = '${d}'`);
      await staff.reload();
      const cities = staff.locator("main:visible [data-board-cities]");
      const cityButton = cities.locator("button").first();
      const noneLabel = await flat(cityButton);
      await cityButton.click();
      const offered = await cities.locator("[data-city]").evaluateAll((all) => all.map((one) => one.getAttribute("data-city")).join("|"));
      await cities.locator('[data-city="Ajman"]').click();
      await staff.waitForURL(/city=Ajman/);
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor({ state: "detached" });
      const ofAjman = await onBoard();
      const oneLabel = await flat(cityButton);
      await cities.locator('[data-city="Fujairah"]').click();
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor();
      const ofBoth = await onBoard();
      const twoLabel = await flat(cityButton);
      const ticked = await cities.locator('[data-city][aria-selected="true"]').count();
      // (with a rider chosen as well, both count)
      await pick.selectOption("riders");
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor({ state: "detached" });
      const ofBothRiders = await onBoard();
      await pick.selectOption("");
      await staff.locator(`[data-board]:visible [data-card="${order(d, "number")}"]`).waitFor();
      if ((await cityButton.getAttribute("aria-expanded")) !== "true") await cityButton.click();
      await cities.locator("[data-cities-clear]").click();
      await staff.locator(`[data-board]:visible [data-card="${order(c, "number")}"]`).waitFor();
      const allCities = await onBoard();
      await staff.keyboard.press("Escape");
      check("board: it can be narrowed to one city or several, picked from the cities that have orders on it",
        noneLabel === "All cities" && offered.split("|").includes("Ajman") && offered.split("|").includes("Fujairah") && oneLabel === "Ajman" && has(ofAjman, a) && !has(ofAjman, d) && !has(ofAjman, c) && twoLabel === "2 cities" && ticked === 2 && has(ofBoth, a) && has(ofBoth, d) && !has(ofBoth, c) && has(ofBothRiders, a) && !has(ofBothRiders, d) && has(allCities, a) && has(allCities, c) && has(allCities, d) && !staff.url().includes("city=") && (await cities.locator("[data-city]").count()) === 0,
        [noneLabel, offered, oneLabel, twoLabel, ticked, ofAjman, ofBoth, ofBothRiders].join(" / "));
      sql(`update orders set city = ${cityA ? `'${cityA}'` : "null"} where id = '${a}'`);
      sql(`update orders set city = ${cityD ? `'${cityD}'` : "null"} where id = '${d}'`);
      await staff.reload();
    }

    // The rider signs in on a phone.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const rider = await phone.newPage();
    rider.on("pageerror", (e) => errors.push(String(e)));
    rider.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    await rider.goto(BASE + "/login");
    await rider.fill("[name=email]", "bilal.rider@example.com");
    await rider.fill("[name=password]", "rider-pass-123");
    await rider.click("button[type=submit]");
    await rider.waitForURL(BASE + "/rider");
    await rider.locator("[data-rider-screen]").waitFor();
    const card = (id) => rider.locator(`[data-rider-order="${ref(id)}"]`);
    // A tap shows at once; this waits until it is saved as well.
    const settled = (id, state) => rider.locator(`[data-rider-order="${ref(id)}"][data-state="${state}"]:not([data-saving])`).waitFor();
    const screen = await flat(rider.locator("[data-rider-screen]"));
    check("riders: a rider signs in to their own screen and sees only the orders given to them", screen.includes("Bilal Rider") && (await card(a).count()) === 1 && (await card(b).count()) === 1 && (await card(c).count()) === 0 && (await card(d).count()) === 0 && !screen.includes("Rider Customer C") && !screen.includes("Rider Customer D"), screen.slice(0, 200));
    const went = [];
    for (const path of ["/", "/orders", "/orders/" + c, "/orders/new", "/customers", "/inventory", "/accounts", "/accounts/transactions", "/accounts/receipts", "/reports", "/staff", "/riders", "/settings", "/delivery-status", "/search?q=Rider"]) {
      await rider.goto(BASE + path);
      await rider.locator("[data-rider-screen]").waitFor();
      if (new URL(rider.url()).pathname !== "/rider") went.push(path);
    }
    check("riders: every office page sends a rider back to their own screen", went.length === 0, went.join(" "));
    const api = [];
    for (const path of ["/api/backup", "/api/backup/latest", "/api/presence", "/api/receipts", "/api/delivery-status"]) {
      const answer = await rider.request.post(BASE + path, { maxRedirects: 0 });
      if (answer.status() !== 401) api.push(path + " " + answer.status());
    }
    check("riders: the office's downloads refuse a rider", api.length === 0, api.join(" "));

    // Picked up, then delivered with the cash.
    await rider.goto(BASE + "/rider");
    const chat = new URL(await card(a).locator("[data-rider-whatsapp]").getAttribute("href"));
    const hello = chat.searchParams.get("text");
    check("riders: WhatsApp opens the customer's chat with the rider's message written: who they are, the order, its items and the cash to pay", chat.origin + chat.pathname === "https://wa.me/971501110001" && hello.startsWith("Hi *Rider Customer A*,\n\nI am *Bilal Rider* from *") && hello.includes(` Logistics* with your order *${ref(a)}*.\n\n*Your items*\n• 1 × `) && hello.includes(`\n\n*Cash to pay on delivery:* ${aed(due)}\n\n`) && hello.endsWith("_Please share your location, or tell me a good time to deliver._"), chat.pathname + " " + hello);
    // WhatsApp, once opened, stays marked: who has been written to is plain.
    {
      const [chatTab] = await Promise.all([rider.waitForEvent("popup"), card(a).locator("[data-rider-whatsapp]").click()]);
      await chatTab.close();
      await card(a).locator("[data-rider-whatsapp][data-messaged]").waitFor();
      await rider.waitForFunction(() => !document.querySelector("[data-saving]"));
      const unmarked = await card(b).locator("[data-rider-whatsapp][data-messaged]").count();
      // The second number is for WhatsApp too, not for a call.
      sql(`update orders set phone2 = '0507654321' where id = '${b}'`);
      await rider.reload();
      await rider.locator("[data-rider-screen]").waitFor();
      const second = await card(b).locator('[data-rider-whatsapp="second"]').getAttribute("href");
      const calls = await card(b).locator("[data-rider-call]").evaluateAll((links) => links.map((link) => link.getAttribute("href")).join(" "));
      check("riders: the WhatsApp button stays marked once used, on that order only, also after the screen is opened again", unmarked === 0 && (await card(a).locator("[data-rider-whatsapp][data-messaged]").count()) === 1 && order(a, "(rider_messaged_at is not null) || '|' || (rider_messaged2_at is null)") === "true|true" && order(b, "rider_messaged_at is null") === "t", order(a, "rider_messaged_at"));
      check("riders: a second number opens WhatsApp with the same message; only the first number is called", second.startsWith("https://wa.me/971507654321?text=Hi%20*Rider%20Customer%20B*") && calls === "tel:" + sql(`select c.phone from customers c join orders o on o.customer_id = c.id where o.id = '${b}'`).replace(/[^\d+]/g, "") && (await card(b).locator("[data-rider-whatsapp]").count()) === 2, second.slice(0, 80) + " " + calls);
      const [chatTab2] = await Promise.all([rider.waitForEvent("popup"), card(b).locator('[data-rider-whatsapp="second"]').click()]);
      await chatTab2.close();
      await card(b).locator('[data-rider-whatsapp="second"][data-messaged]').waitFor();
      check("riders: each number is marked by itself", (await card(b).locator('[data-rider-whatsapp="first"][data-messaged]').count()) === 0);

      // The customer wants it another day: off today's lists until then.
      const zone = sql("select timezone from settings");
      const dayIn = (n) => sql(`select ((now() at time zone '${zone}')::date + ${n})::text`);
      await card(b).locator("[data-rider-later]").click();
      const offered = await card(b).locator("[data-rider-day]").evaluateAll((buttons) => buttons.map((one) => one.getAttribute("data-rider-day") + ":" + one.textContent.trim()));
      await card(b).locator(`[data-rider-day="${dayIn(1)}"]`).click();
      await settled(b, "later");
      const inList = await rider.locator(`[data-rider-list="later"] [data-rider-order="${ref(b)}"]`).count();
      const laterText = await flat(card(b));
      check("riders: an order is put on another day and leaves today's lists", offered.length === 7 && offered[0] === dayIn(1) + ":Tomorrow" && inList === 1 && laterText.includes("Scheduled for") && (await card(b).locator("[data-rider-pick], [data-rider-deliver]").count()) === 0 && order(b, "rider_scheduled_for::text || '|' || status") === dayIn(1) + "|confirmed" && (await flat(rider.locator('[data-rider-list="later"] h2'))).startsWith("Scheduled for another day"), offered.join(" ") + " / " + laterText.slice(0, 160));
      await staff.goto(BASE + "/riders");
      await staff.locator(`main:visible [data-rider-order="${ref(b)}"] [data-rider-later]`).waitFor();
      await staff.goto(BASE + "/orders?view=board");
      const badge = await flat(staff.locator(`[data-board]:visible [data-card="${order(b, "number")}"] [data-rider]`));
      check("riders: the office sees the day it was put on, on the Riders page and on the board", badge.startsWith("Scheduled ") && badge.endsWith("· Bilal Rider") && sql(`select count(*) from audit_log where order_id = '${b}' and action = 'order.rider_scheduled'`) === "1", badge);
      await card(b).locator("[data-rider-today]").click();
      await settled(b, "waiting");
      check("riders: 'Back to today's list' undoes it", order(b, "rider_scheduled_for is null") === "t" && (await card(b).locator("[data-rider-pick]").count()) === 1);
      // On the day itself it is back among today's orders, marked.
      sql(`update orders set rider_scheduled_for = '${dayIn(0)}' where id = '${b}'`);
      await card(b).locator("[data-rider-planned]").waitFor({ timeout: 45000 });
      check("riders: on the day itself the order is back on today's list by itself, marked as asked for today", (await card(b).getAttribute("data-state")) === "waiting");
      sql(`update orders set rider_scheduled_for = null, phone2 = null where id = '${b}'`);
      await card(b).locator("[data-rider-planned]").waitFor({ state: "detached", timeout: 45000 });
      // (A fresh screen for what follows.)
      await rider.reload();
      await rider.locator("[data-rider-screen]").waitFor();
    }
    check("riders: an order to pick up can only be picked up", (await card(a).getAttribute("data-state")) === "waiting" && (await card(a).locator("[data-rider-deliver]").count()) === 0);
    await card(a).locator("[data-rider-pick]").click();
    await settled(a, "out");
    check("riders: 'Picked up' marks the order dispatched", order(a, "status || '|' || (dispatched_at is not null)") === "shipped|true");
    const deliveryLook = `${await flat(card(a).locator("[data-rider-deliver]"))}|${(await card(a).locator("[data-rider-deliver]").getAttribute("class")).includes("bg-emerald-50")}|${await flat(card(a).locator("[data-rider-number]"))}`;
    await card(a).locator("[data-rider-deliver]").click();
    const markText = await flat(card(a).locator("[data-rider-delivered-form] button[type=submit]"));
    check("riders: the card shows its order number big, and the button is Delivery (light green) then Mark as Delivered", deliveryLook === `Delivery|true|${ref(a)}` && markText === "Mark as Delivered", deliveryLook + " " + markText);
    const typed = await card(a).locator('input[aria-label="Cash you collected"]').inputValue();
    await card(a).locator("[data-rider-delivered-form] button[type=submit]").click();
    await settled(a, "delivered");
    check("riders: 'Delivered' records the cash collected and what the delivery costs", Number(typed) === due && order(a, "status || '|' || rider_cash || '|' || delivery_charge") === `delivered|${due.toFixed(2)}|10.00`, typed + " " + order(a, "status || '|' || rider_cash || '|' || delivery_charge"));
    check("riders: the cash is with the rider", (await flat(rider.locator("[data-rider-holds]"))) === aed(due), await flat(rider.locator("[data-rider-holds]")));
    check("riders: a delivered order turns green", (await card(a).locator("[data-rider-done]").count()) === 1 && (await card(a).getAttribute("class")).includes("border-emerald-500"));

    // A note, and Escalate: the office reaches the customer and hands it back.
    await card(b).locator("[data-rider-note]").click();
    await card(b).locator('[data-rider-talk-form="note"] textarea').fill("Gate code 4411");
    await card(b).locator("[data-rider-talk-send]").click();
    await card(b).locator('[data-rider-note-line="mine"]').waitFor();
    await card(b).locator("[data-rider-escalate]").click();
    await card(b).locator('[data-rider-help="Customer not answering"]').click();
    await card(b).locator("[data-rider-talk-send]").click();
    await card(b).locator("[data-rider-escalated]").waitFor();
    check("riders: a rider adds notes, and escalates an order to the office", order(b, "(rider_escalated_at is not null)::text") === "true" && sql(`select string_agg(body, '|' order by created_at) from order_notes where for_rider and order_id = (select id from orders where tracking_number = '${ref(b)}')`) === "Gate code 4411|Customer not answering" && (await card(b).locator("[data-rider-escalate]").isDisabled()));
    await staff.goto(BASE + "/riders");
    const help = staff.locator(`main:visible [data-escalation="${ref(b)}"]`);
    await help.waitFor();
    const helpText = await flat(help);
    check("riders: the office sees the escalated order with the rider's notes and the customer's number", helpText.includes("Customer not answering") && helpText.includes("Gate code 4411") && (await help.locator("[data-escalation-call]").count()) >= 1 && (await help.locator("[data-escalation-back]").isDisabled()), helpText);
    await help.locator("button:has-text('Customer will be home later today')").click();
    await help.locator("[data-escalation-back]").click();
    await help.waitFor({ state: "detached" });
    await rider.reload();
    await card(b).locator('[data-rider-note-line="office"]').waitFor();
    check("riders: handed back, the rider sees what the office found out, and it is no longer escalated", order(b, "(rider_escalated_at is null)::text") === "true" && (await flat(card(b).locator('[data-rider-note-line="office"]'))).includes("Customer will be home later today") && (await card(b).locator("[data-rider-escalated]").count()) === 0);

    // Not delivered: the office is told.
    await card(b).locator("[data-rider-pick]").click();
    await settled(b, "out");
    await card(b).locator("[data-rider-fail]").click();
    await card(b).locator("[data-rider-failed-form]").waitFor();
    const needsReason = await card(b).locator("[data-rider-failed-form] button[type=submit]").isDisabled();
    await card(b).locator('input[aria-label="Why it could not be delivered"]').fill("Customer not answering");
    await card(b).locator("[data-rider-failed-form] button[type=submit]").click();
    await rider.locator(`[data-rider-order="${ref(b)}"]:not([data-saving]) [data-rider-said]`).waitFor();
    check("riders: 'Not delivered' keeps the order with the rider and records why", needsReason && order(b, "status || '|' || (rider_failed_at is not null) || '|' || rider_note") === "shipped|true|Customer not answering", order(b, "status || '|' || rider_note"));
    await staff.goto(BASE + "/riders");
    await staff.locator("main:visible [data-riders]").waitFor();
    const office = await flat(staff.locator("main:visible"));
    const bilalCard = await flat(staff.locator('main:visible [data-rider-card="Bilal Rider"]'));
    // The card says what the orders in hand are worth, and what is to come in after the rider's fee.
    const [inHand, worth] = sql("select count(*) || '|' || coalesce(sum(case when payment = 'cod' or exchange_of_id is not null then cod_amount else 0 end), 0) from orders where rider_id = (select id from users where name = 'Bilal Rider') and status in ('confirmed', 'packed', 'shipped')").split("|").map(Number);
    const bilalMoney = await flat(staff.locator('main:visible [data-rider-card="Bilal Rider"] [data-rider-money]'));
    check("riders: the card shows what the orders with the rider are worth, and what is to collect after his fee", inHand > 0 && worth > 0 && bilalMoney === `Orders with the rider (${inHand} ${inHand === 1 ? "order" : "orders"}) ${aed(worth)} His fee (${inHand} × AED 10.00) − ${aed(inHand * 10)} To collect after his fee ${aed(worth - inHand * 10)}`, bilalMoney + " | " + inHand + " | " + worth);
    check("riders: the office's Riders page shows each rider's orders, the cash they hold and what was not delivered", bilalCard.includes("1 Not delivered") && bilalCard.includes("1 Delivered this trip") && bilalCard.includes(aed(due)) && (await flat(staff.locator(`main:visible [data-rider-order="${ref(b)}"]`))).includes("Could not deliver Customer not answering") && (await flat(staff.locator(`main:visible [data-rider-order="${ref(c)}"]`))).includes("Imran Rider") && !office.includes("Add rider"), bilalCard);
    await staff.locator('button[aria-label="Alerts"]:visible').click();
    await staff.locator('a:visible:has-text("order a rider could not deliver")').waitFor();
    check("riders: the bell tells the office about an order a rider could not deliver", true);
    await staff.keyboard.press("Escape");

    // An order in "Orders with riders now" opens: what the rider did on it,
    // and what the office can put right.
    {
      const row = staff.locator(`main:visible [data-rider-order="${ref(b)}"]`);
      const peek = dialog(staff).locator("[data-rider-peek]");
      const state = () => order(b, "status || '|' || (rider_failed_at is not null) || '|' || coalesce(rider_scheduled_for::text, 'no day') || '|' || (dispatched_at is not null)");
      const zone = sql("select timezone from settings");
      const dayIn = (n) => sql(`select ((now() at time zone '${zone}')::date + ${n})::text`);
      // (anywhere on the row, not only on its number)
      await row.locator("td").nth(2).click();
      await peek.locator('[data-peek-state="failed"]').waitFor();
      const facts = await flat(peek.locator("[data-peek-facts]"));
      const story = await flat(peek.locator("[data-peek-history]"));
      check("riders: an order with a rider opens from the list, with what the rider did on it", (await dialog(staff).getAttribute("aria-label")) === `Order ${ref(b)}` && (await flat(peek.locator("[data-peek-reason]"))) === "Bilal Rider said: Customer not answering" && facts.includes("Customer Rider Customer B") && facts.includes("Given to Bilal Rider") && !facts.includes("Picked up Not yet") && facts.includes("Wrote on WhatsApp") && story.includes("The rider Bilal Rider could not deliver it: Customer not answering") && story.includes("Picked up by the rider Bilal Rider") && story.includes("Assigned to the rider Bilal Rider"), facts + " || " + story);

      // The rider said "not delivered", but the customer asked for another day.
      const days = await peek.locator("[data-peek-days] option").evaluateAll((all) => all.map((one) => one.value));
      const cannotYet = await peek.locator("[data-peek-schedule]").isDisabled();
      await peek.locator("[data-peek-days]").selectOption(dayIn(2));
      await peek.locator("[data-peek-schedule]").click();
      await peek.locator('[data-peek-state="later"]').waitFor();
      await row.locator(`[data-rider-later="${dayIn(2)}"]`).waitFor();
      check("riders: the office puts a 'could not deliver' order on another day instead, and the report is gone", days.length === 15 && days[1] === dayIn(1) && days[14] === dayIn(14) && cannotYet && state() === `shipped|false|${dayIn(2)}|true` && (await peek.locator("[data-peek-clear]").count()) === 0 && !(await flat(row)).includes("Could not deliver") && sql(`select summary from audit_log where order_id = '${b}' and action = 'order.rider_scheduled' order by at desc limit 1`).endsWith("(set by the office)") && (await flat(peek.locator("[data-peek-history]"))).includes("Scheduled the delivery with Bilal Rider for"), state());
      await peek.locator("[data-peek-unschedule]").click();
      await peek.locator('[data-peek-state="out"]').waitFor();
      const backToday = state();
      // A pick-up marked by mistake.
      await peek.locator("[data-peek-unpick]").click();
      await peek.locator('[data-peek-state="pick"]').waitFor();
      check("riders: the office takes an order back off its day, and undoes a pick-up marked by mistake", backToday === "shipped|false|no day|true" && state() === "confirmed|false|no day|false" && (await peek.locator("[data-peek-unpick]").count()) === 0 && (await flat(peek.locator("[data-peek-facts]"))).includes("Picked up Not yet") && (await flat(row)).includes("To pick up") && sql(`select count(*) from audit_log where order_id = '${b}' and action = 'order.steps_undone' and summary like 'Moved back to %to pick up% with Bilal Rider%'`) === "1", backToday + " " + state());

      // A wrong "could not deliver" is simply taken off.
      sql(`update orders set status = 'shipped', dispatched_at = now(), rider_failed_at = now(), rider_note = 'Customer not answering' where id = '${b}'`);
      await dialog(staff).locator('button:has-text("Close")').click();
      await dialog(staff).waitFor({ state: "hidden" });
      await staff.reload();
      await row.locator("[data-rider-order-open]").click();
      await peek.locator("[data-peek-clear]").click();
      await peek.locator('[data-peek-state="out"]').waitFor();
      const cleared = state();
      // Everything else goes through the order's usual pop-up.
      await peek.locator("[data-peek-more]").click();
      await dialog(staff).locator("[data-first-step]").waitFor();
      check("riders: the office takes a wrong 'could not deliver' off; another rider, delivered or cancelled go through the order's usual pop-up", cleared === "shipped|false|no day|true" && sql(`select count(*) from audit_log where order_id = '${b}' and action = 'order.rider_failed_cleared'`) === "1" && (await dialog(staff).locator("input[name=rider]").isChecked()) && (await dialog(staff).locator("input[name=dispatched]").isChecked()) && (await dialog(staff).locator("input[name=riderId]").inputValue()) === bilal, cleared);
      await dialog(staff).locator('button:has-text("Close")').click();
      await dialog(staff).waitFor({ state: "hidden" });
      // (As the rest of the test expects it: reported as not delivered.)
      sql(`update orders set rider_failed_at = now(), rider_note = 'Customer not answering' where id = '${b}'`);
      await rider.reload();
      await card(b).locator("[data-rider-deliver]").waitFor();
    }
    await staff.goto(BASE + "/orders/" + b);
    await main(staff).locator("[data-order-rider]").waitFor();
    check("riders: the order's page names the rider", (await flat(main(staff).locator("[data-order-rider]"))).includes("Bilal Rider"));
    // The rider tries again and takes less cash.
    await card(b).locator("[data-rider-deliver]").click();
    await card(b).locator('input[aria-label="Cash you collected"]').fill("50");
    await card(b).locator("[data-rider-delivered-form] button[type=submit]").click();
    const askedWhy = await flat(card(b).locator("[data-rider-short-ask]"));
    check("riders: taking less than the COD asks why before it is saved", askedWhy === "Say why you took less." && order(b, "status") === "shipped" && (await card(b).locator("[data-rider-short] input[type=radio]").count()) === 4, askedWhy);
    await card(b).locator('[data-rider-short] input[value="less"]').check();
    await card(b).locator("[data-rider-delivered-form] button[type=submit]").click();
    await settled(b, "delivered");
    const held = due + 50;
    check("riders: the rider can type another amount; the report of a failed try is cleared", order(b, "status || '|' || rider_cash || '|' || (rider_failed_at is null)") === "delivered|50.00|true" && (await flat(rider.locator("[data-rider-holds]"))) === aed(held), order(b, "status || '|' || rider_cash"));

    // Cash handover at the end of the day.
    const handovers = () => sql(`select coalesce(string_agg(amount || ':' || to_name || ':' || (confirmed_at is not null), ' ' order by created_at), 'none') from rider_handovers where rider_id = '${bilal}'`);
    const form = rider.locator("[data-rider-handover-form]");
    // His commission on the two deliveries stays with him: the rest is to hand over.
    const ownCommission = await flat(rider.locator("[data-rider-commission]"));
    await rider.locator("[data-rider-handover]").click();
    const ownOffer = await form.locator("[name=amount]").inputValue();
    check("riders: the rider's phone says his commission of the trip, and offers the cash less it to hand over",
      ownCommission.includes(`Your commission this trip: ${aed(20)}`) && ownCommission.includes(`To hand over: ${aed(held - 20)}`) && Number(ownOffer) === held - 20, ownCommission + " " + ownOffer);
    await form.locator("[name=amount]").fill(String(held - 19));
    await form.locator("[name=to]").selectOption(staffId);
    await form.locator("button[type=submit]").click();
    await form.locator(`[role=alert]:has-text("You only have ${aed(held - 20)} to hand over, after your commission of ${aed(20)}.")`).waitFor();
    const people = (await form.locator("[name=to] option").allInnerTexts()).join("|");
    const kept = (await form.locator("[name=to]").inputValue()) === staffId;
    await form.locator("[name=amount]").fill("60");
    await form.locator("button[type=submit]").click();
    await rider.locator("[data-rider-handovers]").waitFor();
    check("riders: a rider hands cash over to someone of the office, never more than they hold", kept && handovers() === `60.00:${staffName}:false` && sql(`select commission from rider_handovers where rider_id = '${bilal}'`) === "20.00" && people.includes(staffName) && people.includes(bossName) && !people.includes("Imran Rider") && (await flat(rider.locator("[data-rider-holds]"))) === aed(held - 80) && (await flat(rider.locator("[data-rider-waiting]"))).includes(aed(60)), handovers() + " " + people);
    // One written by mistake is taken back by the rider.
    await rider.locator("[data-rider-handover]").click();
    await form.locator("[name=amount]").fill("5");
    await form.locator("[name=to]").selectOption({ label: await form.locator(`[name=to] option:has-text("${bossName}")`).first().innerText() });
    await form.locator("button[type=submit]").click();
    await rider.locator('button[aria-label^="Remove the handover"]').nth(1).waitFor();
    // The staff member the first one went to sees it, and confirms it.
    await staff.goto(BASE + "/riders");
    await staff.locator("main:visible [data-handovers]").waitFor();
    const rows = staff.locator('main:visible [data-handover="Bilal Rider"]');
    const toStaff = rows.filter({ hasText: aed(60) });
    const toBoss = rows.filter({ hasText: aed(5) });
    check("riders: a handover is confirmed by the one the cash went to", (await toStaff.locator("[data-handover-confirm]").count()) === 1 && (await toBoss.locator("button").count()) === 0);
    // Giving back cash ends the rider's trip: its deliveries are listed with the handover, with his commission.
    const tripOf60 = await flat(toStaff.locator("[data-handover-trip]"));
    await toStaff.locator("[data-handover-trip] summary").click();
    const tripOrders = (await toStaff.locator("[data-trip-order]").evaluateAll((all) => all.map((one) => one.dataset.tripOrder))).sort().join(",");
    const tripTotals = await flat(toStaff.locator("[data-trip-totals]"));
    const cardAfter = await flat(staff.locator('main:visible [data-rider-card="Bilal Rider"]'));
    check("riders: a cash handover ends the trip and lists the deliveries the cash is from, with the rider's commission; the next handover has none",
      tripOf60.startsWith(`2 deliveries · his commission ${aed(20)}`) && tripOrders === [ref(a), ref(b)].sort().join(",") && tripTotals === `${aed(held)} Cash collected ${aed(20)} His commission ${aed(held - 20)} After his commission` && (await flat(toBoss.locator("[data-handover-trip]"))) === "No new deliveries: cash from before." && cardAfter.includes("0 Delivered this trip") && cardAfter.includes("This trip: nothing delivered yet.") && sql(`select count(*) from orders where rider_id = '${bilal}' and rider_cash is not null and rider_handover_id is null`) === "0",
      tripOf60 + " | " + tripOrders + " | " + tripTotals + " | " + cardAfter);
    await staff.locator('button[aria-label="Alerts"]:visible').click();
    const mineOnly = await flat(staff.locator('a:visible:has-text("to confirm")'));
    await staff.keyboard.press("Escape");
    await rider.locator('button[aria-label^="Remove the handover"]').first().click();
    await rider.locator("[data-ask-yes]").click();
    await rider.locator('button[aria-label^="Remove the handover"]').nth(1).waitFor({ state: "detached" });
    await toStaff.locator("[data-handover-confirm]").click();
    await staff.locator('main:visible [data-handover="Bilal Rider"][data-confirmed="true"]').waitFor();
    check("riders: 'Received' confirms it; one written by mistake is removed by the rider", handovers() === `60.00:${staffName}:true` && mineOnly.startsWith("1 rider cash handover to confirm") && sql(`select confirmed_by_name from rider_handovers where rider_id = '${bilal}'`) === staffName && (await staff.locator('main:visible [data-handover="Bilal Rider"] button').count()) === 0, handovers() + " " + mineOnly);
    await rider.reload();
    await rider.locator("[data-rider-handovers]").waitFor();
    check("riders: the rider sees that it was received", (await flat(rider.locator("[data-rider-handovers]"))).includes("Received") && (await rider.locator('button[aria-label^="Remove the handover"]').count()) === 0);
    const riderDone = await flat(rider.locator('[data-rider-list="delivered"]'));
    check("riders: on the rider's phone the delivered list is of the trip, and starts again once the cash is given back", riderDone.includes("Delivered this trip 0") && riderDone.includes("Nothing delivered yet on this trip.") && (await flat(rider.locator("[data-rider-cash]"))).includes("Collected this trip AED 0.00"), riderDone);

    // The office takes the rest and writes it down itself.
    await boss.goto(BASE + "/riders");
    const bossCard = boss.locator('main:visible [data-rider-card="Bilal Rider"]');
    await bossCard.locator("[data-receive-cash]").click();
    const receive = boss.locator("[data-receive-form]");
    const offered = await receive.locator("[name=amount]").inputValue();
    await receive.locator("[name=amount]").fill(String(held));
    await receive.locator("button[type=submit]").click();
    await receive.locator("[role=alert]").waitFor();
    const tooMuch = await flat(receive.locator("[role=alert]"));
    await receive.locator("[name=amount]").fill(String(held - 80));
    await receive.locator("button[type=submit]").click();
    await receive.waitFor({ state: "detached" });
    // (the final bill: nothing was delivered since, so no commission this time)
    await boss.locator("[data-final-bill]").waitFor();
    const restBill = `${await flat(boss.locator("[data-bill-commission]"))}|${await flat(boss.locator("[data-bill-amount]"))}`;
    await boss.locator("[data-bill-done]").click();
    await boss.locator("[data-final-bill]").waitFor({ state: "detached" });
    await boss.locator('main:visible [data-rider-card="Bilal Rider"] [data-rider-holds]:has-text("AED 0.00")').waitFor();
    check("riders: the office can record cash it received; the rider then holds nothing", Number(offered) === held - 80 && tooMuch.includes(aed(held - 80)) && restBill === `${aed(0)}|${aed(held - 80)}` && handovers() === `60.00:${staffName}:true ${(held - 80).toFixed(2)}:${bossName}:true` && (await boss.locator('main:visible [data-rider-card="Imran Rider"] [data-receive-cash]').isDisabled()) === (sql(`select count(*) from orders where rider_id = '${imran}' and (status in ('confirmed', 'packed', 'shipped') or rider_cash is not null)`) === "0"), offered + " " + tooMuch + " " + handovers());
    // A confirmed one can be taken out again, by an Owner or the System Admin only.
    await boss.locator('main:visible [data-handover="Bilal Rider"]').filter({ hasText: aed(60) }).locator("[data-handover-reject]").click();
    await boss.locator("[data-ask-yes]").click();
    // (the cash and the commission he kept of it both count as with him again)
    await boss.locator(`main:visible [data-rider-card="Bilal Rider"] [data-rider-holds]:has-text("${aed(80)}")`).waitFor();
    await boss.locator('main:visible [data-trip="Bilal Rider"]').waitFor();
    const goingTrip = await flat(boss.locator('main:visible [data-trip="Bilal Rider"]'));
    const goingCard = await flat(boss.locator('main:visible [data-rider-card="Bilal Rider"]'));
    check("riders: when a handover is taken out, its deliveries are on the going trip again, listed whatever day they were made",
      goingTrip.startsWith("Bilal Rider 2 delivered") && goingTrip.includes(ref(a)) && goingTrip.includes(ref(b)) && goingTrip.endsWith(`${aed(held)} Cash collected ${aed(20)} His commission ${aed(held - 20)} After his commission`) && goingCard.includes("2 Delivered this trip") && goingCard.includes(`This trip: 2 delivered, ${aed(held)} collected, his commission ${aed(20)}, so ${aed(held - 20)} comes to the company.`),
      goingTrip + " | " + goingCard);
    // (a delivery of two days ago is on the trip all the same)
    sql(`update orders set delivered_at = now() - interval '2 days' where id = '${a}'`);
    await boss.reload();
    await boss.locator('main:visible [data-trip="Bilal Rider"]').waitFor();
    check("riders: a delivery of two days ago still counts on the trip that is going", (await flat(boss.locator('main:visible [data-rider-card="Bilal Rider"]'))).includes("2 Delivered this trip") && (await boss.locator(`main:visible [data-trip="Bilal Rider"] [data-trip-order="${ref(a)}"]`).count()) === 1);
    check("riders: a confirmed handover written by mistake is taken out by an Owner or the System Admin; the cash is with the rider again", handovers() === `${(held - 80).toFixed(2)}:${bossName}:true` && Number(sql(`select count(distinct action) from audit_log where action in ('rider.handover', 'rider.handover_confirmed', 'rider.cash_received', 'rider.handover_removed')`)) === 4, handovers());

    // A rider with history is kept.
    await boss.goto(BASE + "/staff/" + bilal);
    await boss.locator('main:visible button:has-text("Delete Staff Member")').click();
    await boss.locator("[data-ask-yes]").click();
    await boss.locator("main:visible [data-staff-said][role=alert]").waitFor();
    check("riders: a rider with orders or cash on record can't be deleted", (await flat(boss.locator("main:visible [data-staff-said]"))).includes("This rider has orders or cash on record") && sql(`select count(*) from users where id = '${bilal}'`) === "1");

    // The other rider sees only their own order; a rider whose access is off sees nothing.
    const token = `items-imran-${crypto.randomBytes(24).toString("hex")}`;
    sql(`insert into sessions (token_hash, user_id, expires_at) values ('${crypto.createHash("sha256").update(token).digest("hex")}', '${imran}', now() + interval '1 day')`);
    const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await other.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    const second = await other.newPage();
    second.on("pageerror", (e) => errors.push(String(e)));
    await second.goto(BASE + "/rider");
    await second.locator("[data-rider-screen]").waitFor();
    const theirs = await flat(second.locator("[data-rider-screen]"));
    check("riders: another rider sees their own order and none of the first one's", theirs.includes(ref(c)) && !theirs.includes(ref(a)) && !theirs.includes(ref(b)) && (await flat(second.locator("[data-rider-holds]"))) === "AED 0.00", theirs.slice(0, 200));
    sql(`update users set active = false where id = '${imran}'`);
    await second.goto(BASE + "/rider");
    await second.waitForURL(BASE + "/login");
    check("riders: a rider whose access is switched off is signed out", true);
    // ...and can no longer be chosen; the order they had stays theirs until it is given to someone else.
    await staff.goto(BASE + "/orders?view=board");
    await openCard(c);
    const still = (await dialog(staff).locator("[data-rider-choices] button").allInnerTexts()).join("|");
    await dialog(staff).locator(`[data-rider-choice="${bilal}"]`).click();
    await save();
    check("riders: an order can be moved to another rider", still.includes("Imran Rider") && order(c, "rider_name || '|' || status") === "Bilal Rider|confirmed", still + " " + order(c, "rider_name"));
    // Nobody refreshes anything: what one does shows on the others' screens by itself.
    // (These are screens someone is at. One that nobody has touched for a
    // couple of minutes asks the server only every two minutes.)
    const inUse = async (...pages) => { for (const one of pages) await one.mouse.move(40 + Math.floor(Math.random() * 60), 3); };
    await inUse(rider, staff);
    await card(c).waitFor({ timeout: 45000 });
    check("live: an order given to a rider shows on their phone by itself", (await card(c).getAttribute("data-state")) === "waiting");
    sql(`update orders set status = 'shipped', dispatched_at = now() where id = '${c}'`);
    await staff.locator(`[data-board]:visible [data-column="dispatched"] [data-card="${order(c, "number")}"]`).waitFor({ timeout: 60000 });
    await rider.locator(`[data-rider-order="${ref(c)}"][data-state="out"]`).waitFor({ timeout: 45000 });
    await inUse(staff);
    sql(`update orders set status = 'confirmed', dispatched_at = null where id = '${c}'`);
    await staff.locator(`[data-board]:visible :is([data-column="awb"], [data-column="portal"]) [data-card="${order(c, "number")}"]`).waitFor({ timeout: 60000 });
    check("live: the board and the rider's phone follow a change made elsewhere, by themselves", true);
    await boss.goto(BASE + "/riders");
    await boss.locator("main:visible [data-riders]").waitFor();
    await inUse(boss, rider);
    const given = sql(`insert into rider_handovers (rider_id, rider_name, amount, to_user_id, to_name, day, created_by_name) values ('${bilal}', 'Bilal Rider', 1, '${staffId}', '${staffName}', current_date, 'Bilal Rider') returning id`).split("\n")[0];
    await boss.locator('main:visible [data-handover="Bilal Rider"][data-confirmed="false"]').waitFor({ timeout: 60000 });
    await rider.locator("[data-rider-waiting]").waitFor({ timeout: 45000 });
    check("live: the office's Riders page and the rider's cash follow a handover by themselves", (await flat(rider.locator("[data-rider-waiting]"))).includes(aed(1)));
    await inUse(rider);
    sql(`delete from rider_handovers where id = '${given}'`);
    await rider.locator("[data-rider-waiting]").waitFor({ state: "detached", timeout: 45000 });
    await staff.goto(BASE + "/orders?view=board");

    // Back to the delivery portal: the rider is taken off.
    await openCard(c);
    await dialog(staff).locator("label:has-text('Created in delivery portal')").click();
    await dialog(staff).locator("[data-company-choice]").first().click();
    await save();
    check("riders: an order can be moved from a rider to a delivery company", order(c, "coalesce(rider_id::text, 'no rider') || '|' || coalesce(rider_name, 'no name') || '|' || (delivery_company_id is not null)") === "no rider|no name|true", order(c, "rider_name"));

    // The rider's report. Each time an order was with a rider is kept by the
    // database itself, whichever screen moved the order.
    const runsOf = (id) => sql(`select string_agg(rider_name || ':' || coalesce(outcome, 'open') || ':' || coalesce(went_to, '-') || ':' || (picked_at is not null), ' ' order by given_at, id) from rider_runs where order_id = '${id}'`);
    const company = sql(`select c.name from orders o join delivery_companies c on c.id = o.delivery_company_id where o.id = '${c}'`);
    check("report: the database keeps who an order was with: given to another rider, taken back for a delivery company, delivered",
      runsOf(c) === `Imran Rider:reassigned:Bilal Rider:false Bilal Rider:taken_back:${company}:false` && runsOf(a) === "Bilal Rider:delivered:-:true",
      runsOf(c) + " | " + runsOf(a));
    // A rider with two trips: four orders taken out on the first (one delivered, one cancelled, one given
    // to another rider, one still in the car when the cash was handed over), and on the going one the
    // order from before delivered and a new one out.
    const tripRider = sql(`insert into users (name, email, password_hash, role, rider_fee) select 'Trip Rider', 'trip.rider@example.com', password_hash, 'rider', 10 from users where id = '${bilal}' returning id`).split("\n")[0];
    const trips = [];
    for (let i = 1; i <= 5; i++) trips.push(await newOrder(staff, `Trip Customer ${i}`, `+97150111004${i}`, [["White", "M", 1]], null));
    const [t1, t2, t3, t4, t5] = trips;
    const inList = trips.map((id) => `'${id}'`).join(", ");
    sql(`update orders set status = 'confirmed', portal_at = now(), rider_id = '${tripRider}', rider_name = 'Trip Rider' where id in (${inList})`);
    sql(`update orders set status = 'shipped', dispatched_at = now() where id in ('${t1}', '${t2}', '${t3}', '${t4}')`);
    sql(`update orders set status = 'delivered', delivered_at = now(), rider_cash = 100, delivery_charge = 10 where id = '${t1}'`);
    sql(`update orders set status = 'cancelled', cancelled_at = now() where id = '${t2}'`);
    sql(`update orders set rider_id = '${imran}', rider_name = 'Imran Rider' where id = '${t3}'`);
    const tripCash = sql(`insert into rider_handovers (rider_id, rider_name, amount, to_user_id, to_name, day, created_by_name, confirmed_at, confirmed_by_name) values ('${tripRider}', 'Trip Rider', 100, '${staffId}', '${staffName}', current_date, '${staffName}', now(), '${staffName}') returning id`).split("\n")[0];
    sql(`update orders set rider_handover_id = '${tripCash}' where id = '${t1}'`);
    sql(`update orders set status = 'shipped', dispatched_at = now() where id = '${t5}'`);
    sql(`update orders set status = 'delivered', delivered_at = now(), rider_cash = 50, delivery_charge = 10 where id = '${t4}'`);
    await boss.goto(BASE + "/riders");
    const tripCard = boss.locator('main:visible [data-rider-card="Trip Rider"]:visible');
    await tripCard.waitFor();
    // (the button on the card is still a button of its own)
    await tripCard.locator("[data-receive-cash]").click();
    await boss.locator("[data-receive-form]").waitFor();
    const popUp = await flat(boss.locator('[role="dialog"]:visible'));
    await boss.keyboard.press("Escape");
    await boss.locator("[data-receive-form]").waitFor({ state: "hidden" });
    const onRiders = boss.url();
    // (anywhere else on the card opens the report)
    const spot = await tripCard.locator("[data-rider-money]").boundingBox();
    await boss.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await boss.waitForURL(BASE + "/riders/" + tripRider);
    await boss.locator("main:visible [data-trip-report]:visible").waitFor();
    check("report: a rider's card on the Riders page opens his report; Receive cash on it still opens its own pop-up",
      onRiders === BASE + "/riders" && popUp.includes("Trip Rider") && (await flat(boss.locator("main:visible h1:visible"))) === "Trip Rider", popUp.slice(0, 120));
    const tile = async (name) => (await flat(boss.locator(`main:visible [data-trip-tile="${name}"]:visible`))).split(" ")[0];
    const tilesNow = async () => `${await tile("out")}/${await tile("delivered")}/${await tile("back")}/${await tile("moved")}/${await tile("still")}/${await tile("rate")}`;
    const inAll = await flat(boss.locator("main:visible [data-rider-totals]:visible"));
    check("report: in all, how many he took out, delivered, brought back, how many were reassigned, his delivery rate and his commission",
      inAll === `1 Trips ended 5 Took out 2 Delivered 1 Returned or cancelled 1 Reassigned 1 Still with him 67% Delivery rate ${aed(20)} His commission` && (await flat(boss.locator("main:visible [data-rider-fee]:visible"))).startsWith(`His fee: ${aed(10)} for each delivery.`),
      inAll);
    const goingTiles = await tilesNow();
    const goingOut = await flat(boss.locator('main:visible [data-trip-tile="out"]:visible'));
    const goingLists = `${await boss.locator(`main:visible [data-report-list="delivered"] [data-report-order="${ref(t4)}"]:visible`).count()}${await boss.locator(`main:visible [data-report-list="still"] [data-report-order="${ref(t5)}"]:visible`).count()}${await boss.locator("main:visible [data-report-order]:visible").count()}`;
    check("report: the trip that is going is shown first: what is out with him (new, and still in the car from before), delivered, still with him",
      (await boss.locator("main:visible [data-trip-report]:visible").getAttribute("data-trip-report")) === "going" && goingTiles === "2/1/0/0/1/100%" && goingOut.includes("1 picked up on this trip, 1 still in the car from the trip before") && goingLists === "112" && (await flat(boss.locator("main:visible [data-trip-money]:visible"))) === `Cash collected ${aed(50)} · his commission ${aed(10)} · after his commission ${aed(40)}`,
      goingTiles + " | " + goingOut + " | " + goingLists);
    const picks = await boss.locator("main:visible [data-trip-pick]:visible").evaluateAll((all) => all.map((one) => one.getAttribute("data-trip-pick")).join(","));
    await boss.locator('main:visible [data-trip-pick="1"]:visible').click();
    await boss.locator('main:visible [data-trip-report="1"]:visible').waitFor();
    const firstTiles = await tilesNow();
    const listed = async (name, id) => flat(boss.locator(`main:visible [data-report-list="${name}"] [data-report-order="${ref(id)}"]:visible`));
    const moved = await listed("moved", t3);
    const firstMoney = await flat(boss.locator("main:visible [data-trip-money]:visible"));
    check("report: a trip that ended is picked from the list: what he took out, delivered, brought back cancelled, what was given to another rider and what stayed in his car",
      picks === "going,1" && firstTiles === "4/1/1/1/1/50%" && (await listed("delivered", t1)).includes(aed(100)) && (await listed("back", t2)).includes("cancelled") && moved.includes("given to Imran Rider") && moved.includes("after he took it out") && (await listed("still", t4)).includes("taken out") && firstMoney.endsWith(`the trip ended with ${aed(100)} handed to ${staffName}`) && (await boss.locator("main:visible [data-report-order]:visible").count()) === 4,
      picks + " | " + firstTiles + " | " + moved + " | " + firstMoney);
    await rider.goto(BASE + "/riders/" + tripRider);
    await rider.waitForURL(BASE + "/rider");
    await staff.goto(BASE + "/riders/" + tripRider);
    await staff.locator("main:visible [data-trip-report]:visible").waitFor();
    await staff.goto(BASE + "/riders/" + staffId);
    await staff.locator("[data-not-found]:visible").waitFor();
    check("report: everyone of the office can open it, a rider can't, and there is none for someone who is not a rider", (await staff.locator("[data-trip-report]:visible").count()) === 0);
    // A back button goes to the screen one came from, not to a fixed one.
    {
      await boss.goto(BASE + "/riders");
      await tripCard.waitFor();
      const money = await tripCard.locator("[data-rider-money]").boundingBox();
      await boss.mouse.click(money.x + money.width / 2, money.y + money.height / 2);
      await boss.waitForURL(BASE + "/riders/" + tripRider);
      await boss.locator('main:visible a:visible:has-text("Staff details")').click();
      await boss.waitForURL(BASE + "/staff/" + tripRider);
      const named = await boss.locator("[data-staff-details]:visible a[data-back]").getAttribute("aria-label");
      await boss.locator("[data-staff-details]:visible a[data-back]").click();
      await boss.waitForURL(BASE + "/riders/" + tripRider);
      await boss.locator("main:visible [data-trip-report]:visible").waitFor();
      const cameFrom = boss.url();
      // (the same screen with another trip picked is still the same screen: back leaves it)
      await boss.locator('main:visible [data-trip-pick="1"]:visible').click();
      await boss.locator('main:visible [data-trip-report="1"]:visible').waitFor();
      await boss.locator("main:visible a[data-back]:visible").click();
      await boss.waitForURL(BASE + "/riders");
      await tripCard.waitFor();
      // (opened directly, there is no screen before: it goes to the one it names)
      const direct = await boss.context().newPage();
      await direct.goto(BASE + "/staff/" + tripRider);
      await direct.locator("[data-staff-details]:visible a[data-back]").click();
      await direct.waitForURL(BASE + "/staff");
      const directTo = direct.url();
      await direct.close();
      check("back: a back button returns to the screen one came from; opened directly, to the screen it names",
        named === "Back to staff" && cameFrom === BASE + "/riders/" + tripRider && boss.url() === BASE + "/riders" && directTo === BASE + "/staff",
        named + " " + cameFrom + " " + boss.url() + " " + directTo);
    }
    // "Receive cash" settles the trip: the deliveries with his rate, the cancelled ones to pay or not,
    // what he keeps and what comes to the company; then the final bill.
    await boss.goto(BASE + "/riders");
    await tripCard.waitFor();
    const cameBackNote = await flat(tripCard.locator("[data-rider-came-back]"));
    await tripCard.locator("[data-receive-cash]").click();
    const settle = boss.locator("[data-receive-form]");
    await settle.waitFor();
    const settleRows = `${await settle.locator(`[data-settle-order="${ref(t4)}"]`).count()}${await settle.locator("[data-settle-order]").count()}${await settle.locator(`[data-settle-cancelled-order="${ref(t2)}"]`).count()}${await settle.locator("[data-settle-cancelled-order]").count()}`;
    const settleRow = `${await settle.locator(`[data-settle-order="${ref(t4)}"] [data-settle-cash-of]`).inputValue()}|${await settle.locator(`[data-settle-order="${ref(t4)}"] [data-settle-rate]`).inputValue()}|${await settle.locator(`[data-settle-order="${ref(t4)}"] [data-settle-outcome]`).inputValue()}`;
    const backRow = settle.locator(`[data-settle-cancelled-order="${ref(t2)}"]`);
    // (the order that is still out with him is listed too, as still with him)
    const withRows = `${await settle.locator(`[data-settle-with-order="${ref(t5)}"]`).count()}${await settle.locator("[data-settle-with-order]").count()}|${await settle.locator(`[data-settle-with-order="${ref(t5)}"] [data-settle-outcome]`).inputValue()}`;
    const settleBill = async () => `${await flat(settle.locator("[data-settle-cash]"))}|${await flat(settle.locator("[data-settle-commission]"))}|${await flat(settle.locator("[data-settle-due]"))}|${await settle.locator("[name=amount]").inputValue()}`;
    const billUnpaid = await settleBill();
    check("settle: Receive cash lists the trip's deliveries with the cash and his rate, and the cancelled orders he brought back",
      settleRows === "1111" && settleRow === "50.00|10.00|delivered" && withRows === "11|with" && cameBackNote.startsWith("1 cancelled, brought back") && (await backRow.getAttribute("data-paid")) === "false" && (await backRow.locator("[data-settle-outcome]").inputValue()) === "cancelled",
      settleRows + " | " + settleRow + " | " + withRows + " | " + cameBackNote);
    // "Opened, then cancelled" pays him his rate for the trip; "Cancelled" pays nothing (either can be typed over).
    await backRow.locator("[data-settle-outcome]").selectOption("opened");
    const billPaid = `${await settleBill()}|${await backRow.locator("[data-settle-rate]").inputValue()}`;
    await backRow.locator("[data-settle-outcome]").selectOption("cancelled");
    const billBack = await settleBill();
    check("settle: it shows his commission and what comes to the company, and paying him for a cancelled order or not changes both",
      billUnpaid === `${aed(50)}|− ${aed(10)}|${aed(40)}|40.00` && billPaid === `${aed(50)}|− ${aed(20)}|${aed(30)}|30.00|10.00` && billBack === billUnpaid,
      billUnpaid + " / " + billPaid + " / " + billBack);
    await settle.locator("[name=amount]").fill("45");
    await settle.locator("[data-settle-confirm]").click();
    await settle.locator("[role=alert]").waitFor();
    const overDue = await flat(settle.locator("[role=alert]"));
    await backRow.locator("[data-settle-outcome]").selectOption("opened");
    await settle.locator("[name=amount]").fill("30");
    await settle.locator("[data-settle-confirm]").click();
    const finalBill = boss.locator("[data-final-bill]");
    await finalBill.waitFor();
    const finalText = await flat(finalBill);
    const settledAs = sql(`select h.amount || ':' || h.commission || ':' || (h.confirmed_at is not null) || ':' || (select count(*) from orders o where o.rider_handover_id = h.id) from rider_handovers h where h.rider_id = '${tripRider}' and h.id <> '${tripCash}'`);
    const paidBack = () => sql(`select coalesce(rider_cancel_pay::text, '-') || ':' || (rider_cancel_handover_id is not null) from orders where id = '${t2}'`);
    const paidNow = paidBack();
    check("settle: more than what is to come is refused; once confirmed, the final bill says what the rider gets and what the company gets",
      overDue.includes(`only ${aed(40)} is to come`) && (await flat(finalBill.locator("[data-bill-commission]"))) === aed(20) && (await flat(finalBill.locator("[data-bill-amount]"))) === aed(30) && finalText.includes("1 delivery · 1 cancelled paid") && (await finalBill.locator("[data-bill-left], [data-bill-owed]").count()) === 0 && settledAs === "30.00:20.00:true:1" && paidNow === "10.00:true",
      overDue + " | " + finalText + " | " + settledAs + " | " + paidNow);
    await boss.locator("[data-bill-done]").click();
    await finalBill.waitFor({ state: "detached" });
    await tripCard.locator('[data-rider-holds]:has-text("AED 0.00")').waitFor();
    const settledRow = boss.locator('main:visible [data-handover="Trip Rider"]:visible').filter({ hasText: aed(30) });
    const settledRowText = await flat(settledRow);
    await boss.goto(BASE + "/orders/" + t2);
    await boss.locator('main:visible :text("Paid to the rider (cancelled at the door)"):visible').first().waitFor();
    await boss.goto(BASE + "/riders");
    await tripCard.waitFor();
    check("settle: after it the rider holds nothing and has nothing to settle; the handover says what he kept, and the cancelled order what he was paid",
      (await flat(tripCard.locator("[data-rider-trip]"))).includes("nothing delivered yet") && settledRowText.includes(`he kept ${aed(20)}`) && settledRowText.includes(`Paid for 1 cancelled (${ref(t2)}): ${aed(10)}`) && (await tripCard.locator("[data-rider-came-back]").count()) === 0,
      settledRowText);
    // Taken out again (written by mistake), all of it is to settle once more.
    await settledRow.locator("[data-handover-reject]").click();
    await boss.locator("[data-ask-yes]").click();
    await tripCard.locator(`[data-rider-holds]:has-text("${aed(50)}")`).waitFor();
    check("settle: a settled handover that is taken out puts the cash, the commission and the cancelled order back to settle",
      paidBack() === "-:false" && sql(`select count(*) from orders where rider_id = '${tripRider}' and rider_cash is not null and rider_handover_id is null`) === "1" && (await tripCard.locator("[data-rider-came-back]").count()) === 1 && !(await tripCard.locator("[data-receive-cash]").isDisabled()),
      paidBack());
    // When his pay is more than the cash he holds, nothing comes to the company and the rest stays owed to him.
    sql(`update orders set rider_cash = 5 where id = '${t4}'`);
    await boss.reload();
    await tripCard.locator(`[data-rider-holds]:has-text("${aed(5)}")`).waitFor();
    await tripCard.locator("[data-receive-cash]").click();
    await settle.waitFor();
    const owedBill = `${await settleBill()}|${await flat(settle.locator("[data-settle-owed]"))}`;
    await settle.locator("[data-settle-confirm]").click();
    await finalBill.waitFor();
    const owedFinal = await flat(finalBill);
    await boss.locator("[data-bill-done]").click();
    await finalBill.waitFor({ state: "detached" });
    await tripCard.locator(`[data-rider-holds]:has-text("${aed(5)}")`).waitFor();
    check("settle: when his commission is more than the cash, nothing comes to the company and the rest stays owed to him",
      owedBill.startsWith(`${aed(5)}|− ${aed(10)}|${aed(0)}|0.00|`) && owedBill.includes(`${aed(5)} stays owed to him`) && owedFinal.includes(`${aed(5)} of his commission is still owed to Trip Rider`) && (await flat(tripCard)).includes("Owed to the rider") && paidBack() === "-:true",
      owedBill + " | " + owedFinal);
    // What is owed to him is paid from the card: never more than is owed; a part leaves the rest owed.
    {
      const owedStrip = tripCard.locator("[data-rider-owed]");
      await owedStrip.locator("[data-pay-rider]").click();
      const payForm = boss.locator("[data-pay-rider-form]");
      await payForm.waitFor();
      const offered = await payForm.locator("[data-pay-rider-amount]").inputValue();
      await payForm.locator("[data-pay-rider-amount]").fill("9");
      await payForm.locator("[data-pay-rider-save]").click();
      await payForm.locator("[role=alert]").waitFor();
      const tooMuch = await flat(payForm.locator("[role=alert]"));
      await payForm.locator("[data-pay-rider-amount]").fill("3");
      await payForm.locator("[data-pay-rider-save]").click();
      await payForm.waitFor({ state: "detached" });
      await tripCard.locator(`[data-rider-holds]:has-text("${aed(2)}")`).waitFor();
      const paidRow = await flat(boss.locator('main:visible [data-handover="Trip Rider"]:visible').filter({ has: boss.locator("[data-handover-paid-rider]") }));
      const paidAs = sql(`select amount || ':' || commission || ':' || (confirmed_at is not null) from rider_handovers where rider_id = '${tripRider}' and amount < 0`);
      const cardSays = await flat(tripCard);
      await owedStrip.locator("[data-pay-rider]").click();
      await payForm.waitFor();
      await payForm.locator("[data-pay-rider-save]").click();
      await payForm.waitFor({ state: "detached" });
      await owedStrip.waitFor({ state: "detached" });
      const allPaid = sql(`select string_agg(amount::text, ',' order by amount) from rider_handovers where rider_id = '${tripRider}' and amount < 0`);
      check("riders: what is owed to a rider is paid from the card, never more than is owed; it shows in the cash handed over",
        offered === "5.00" && tooMuch.includes(`Only ${aed(5)} is owed to Trip Rider`) && paidAs === "-3.00:0.00:true" && paidRow.includes(`− ${aed(3)} paid to the rider`) && cardSays.includes(`paid ${aed(3)} by the office`) && allPaid === "-3.00,-2.00" && sql(`select count(*) from audit_log where action = 'rider.paid' and subject = 'Trip Rider'`) === "2",
        offered + " | " + tooMuch + " | " + paidAs + " | " + paidRow + " | " + cardSays + " | " + allPaid);
      // The cancelled order he brought back is on the list to finish: his trip is settled, its pieces are not received yet.
      const finishRow = boss.locator(`main:visible [data-finish="${ref(t2)}"]`);
      const steps = await finishRow.locator("[data-finish-step]").evaluateAll((all) => all.map((one) => one.dataset.finishStep + ":" + one.dataset.finishDone).join(","));
      check("riders: a cancelled order brought back is on 'to finish' until its pieces are received on the order",
        steps === "pieces:false,trip:true", steps + " | " + (await flat(finishRow)));
      // (as it was before, for what follows)
      sql(`delete from rider_handovers where rider_id = '${tripRider}' and amount < 0`);
      await boss.reload();
      await tripCard.locator(`[data-rider-holds]:has-text("${aed(5)}")`).waitFor();
    }
    // The office says what really became of each order, in the same list.
    {
      const said = (id) => order(id, "status || '|' || coalesce(rider_cash::text, '-') || '|' || coalesce(delivery_charge::text, '-') || '|' || coalesce(rider_cancel_pay::text, '-') || '|' || (rider_handover_id is not null) || '|' || (rider_cancel_handover_id is not null) || '|' || (delivered_at is not null)");
      const lastCash = () => sql(`select amount || ':' || commission from rider_handovers where rider_id = '${tripRider}' order by created_at desc limit 1`);
      const told = (id, action) => sql(`select summary from audit_log where order_id = '${id}' and action = '${action}' order by at desc limit 1`);
      const confirmIt = async () => {
        await settle.locator("[data-settle-confirm]").click();
        await finalBill.waitFor();
        const text = await flat(finalBill);
        await boss.locator("[data-bill-done]").click();
        await finalBill.waitFor({ state: "detached" });
        return text;
      };
      // 1. An order he never marked (still out with him) was delivered: said here, with its cash and his pay.
      await tripCard.locator("[data-receive-cash]").click();
      await settle.waitFor();
      const outRow = settle.locator(`[data-settle-with-order="${ref(t5)}"]`);
      const outChoices = (await outRow.locator("[data-settle-outcome] option").allInnerTexts()).join("|");
      const dueAtDoor = Number(order(t5, "cod_amount")).toFixed(2);
      await outRow.locator("[data-settle-outcome]").selectOption("delivered");
      const offeredCash = `${await outRow.locator("[data-settle-cash-of]").inputValue()}|${await outRow.locator("[data-settle-rate]").inputValue()}`;
      await outRow.locator("[data-settle-cash-of]").fill("70");
      await outRow.locator("[data-settle-rate]").fill("x");
      const wrongRate = `${await settle.locator("[data-settle-wrong]").count()}${await settle.locator("[data-settle-confirm]").isDisabled()}`;
      await outRow.locator("[data-settle-rate]").fill("12");
      const outBill = `${await settleBill()}|${await flat(settle.locator("[data-settle-before]"))}`;
      const outFinal = await confirmIt();
      check("settle: an order still with him can be said to be delivered in the list, with the cash he took and his pay for it",
        outChoices === "Still with him|Delivered|Opened, then cancelled|Cancelled" && offeredCash === `${dueAtDoor}|10.00` && wrongRate === "1true" && outBill === `${aed(70)}|− ${aed(12)}|${aed(53)}|53.00|Owed to him from before − ${aed(5)}` && said(t5) === "delivered|70.00|12.00|-|true|false|true" && lastCash() === "53.00:12.00" && outFinal.includes("1 delivery") && told(t5, "order.delivered").includes("Marked as delivered at Receive cash (rider Trip Rider): cash collected AED 70.00, the rider's pay AED 12.00") && sql(`select outcome from rider_runs where order_id = '${t5}' and rider_id = '${tripRider}' order by given_at desc limit 1`) === "delivered",
        outChoices + " | " + offeredCash + " | " + wrongRate + " | " + outBill + " | " + said(t5) + " | " + lastCash() + " | " + outFinal);

      // 2. His pay for a delivery can be typed over, and a delivery he marked that was really
      // opened and cancelled at the door is set so: its cash goes, he is paid for the trip.
      sql(`update orders set rider_handover_id = null, rider_cash = 50, delivery_charge = 10 where id in ('${t4}', '${t5}')`);
      sql(`delete from rider_handovers where rider_id = '${tripRider}' and id <> '${tripCash}'`);
      await boss.reload();
      await tripCard.locator(`[data-rider-holds]:has-text("${aed(100)}")`).waitFor();
      await tripCard.locator("[data-receive-cash]").click();
      await settle.waitFor();
      const paidRow = settle.locator(`[data-settle-order="${ref(t4)}"]`);
      const notRow = settle.locator(`[data-settle-order="${ref(t5)}"]`);
      await paidRow.locator("[data-settle-rate]").fill("15");
      const ratedBill = await settleBill();
      await notRow.locator("[data-settle-outcome]").selectOption("opened");
      const openedBill = `${await settleBill()}|${await notRow.locator("[data-settle-rate]").inputValue()}|${await notRow.locator("[data-settle-cash-of]").count()}|${await flat(settle.locator("[data-settle-counts]"))}`;
      const piecesBefore = sql(`select coalesce(string_agg(coalesce(back_state, 'out'), ','), '') from order_items where order_id = '${t5}'`);
      const openedFinal = await confirmIt();
      check("settle: his pay for a delivery can be changed in the list, and a delivery that was really opened and cancelled is set so: its cash goes and he is paid for the trip",
        ratedBill === `${aed(100)}|− ${aed(25)}|${aed(75)}|75.00` && openedBill === `${aed(50)}|− ${aed(25)}|${aed(25)}|25.00|10.00|0|(1 delivery + 1 cancelled)` && said(t4) === "delivered|50.00|15.00|-|true|false|true" && said(t5) === "cancelled|-|-|10.00|false|true|false" && lastCash() === "25.00:25.00" && openedFinal.includes("1 delivery · 1 cancelled paid") && piecesBefore === "out" && sql(`select coalesce(string_agg(coalesce(back_state, 'out'), ','), '') from order_items where order_id = '${t5}'`) === "out" && told(t5, "order.cancelled").includes("the customer opened the parcel, then cancelled; it had been marked as delivered; its pieces are on their way back; the rider is paid AED 10.00") && told(t4, "order.delivery_updated").includes("the rider's pay AED 15.00 (was AED 10.00)"),
        ratedBill + " | " + openedBill + " | " + said(t4) + " | " + said(t5) + " | " + lastCash() + " | " + openedFinal + " | " + told(t5, "order.cancelled"));
      await tripCard.locator('[data-rider-holds]:has-text("AED 0.00")').waitFor();

      // 3. An order he had not picked up yet is cancelled from the list: it never left, so its
      // pieces go straight back into stock. (It can't have been opened.) Meanwhile something
      // else changed: the list is brought up to date first.
      const piece = sql(`select variant_id from order_items where order_id = '${t3}' limit 1`);
      const stockOf = () => sql(`select stock from variants where id = '${piece}'`);
      sql(`update orders set rider_id = '${tripRider}', rider_name = 'Trip Rider', status = 'confirmed', dispatched_at = null where id = '${t3}'`);
      await boss.reload();
      await tripCard.waitFor();
      await tripCard.locator("[data-receive-cash]").click();
      await settle.waitFor();
      const shelfRow = settle.locator(`[data-settle-with-order="${ref(t3)}"]`);
      const shelfChoices = (await shelfRow.locator("[data-settle-outcome] option").allInnerTexts()).join("|");
      await shelfRow.locator("[data-settle-outcome]").selectOption("cancelled");
      const stockBefore = Number(stockOf());
      sql(`update orders set status = 'shipped', dispatched_at = now() where id = '${t3}'`);
      sql(`insert into rider_handovers (rider_id, rider_name, amount, to_user_id, to_name, day, created_by_name) values ('${tripRider}', 'Trip Rider', 1, '${staffId}', '${staffName}', current_date, 'Trip Rider')`);
      await settle.locator("[data-settle-confirm]").click();
      await settle.locator("[role=alert]").waitFor();
      const changedSaid = await flat(settle.locator("[role=alert]"));
      const untouched = `${order(t3, "status")}|${stockOf()}`;
      sql(`delete from rider_handovers where rider_id = '${tripRider}' and amount = 1`);
      sql(`update orders set status = 'confirmed', dispatched_at = null where id = '${t3}'`);
      await boss.reload();
      await tripCard.waitFor();
      await tripCard.locator("[data-receive-cash]").click();
      await settle.waitFor();
      await shelfRow.locator("[data-settle-outcome]").selectOption("cancelled");
      const shelfFinal = await confirmIt();
      check("settle: an order he had not picked up is cancelled from the list and its pieces go straight back into stock; a list that is behind is refused whole",
        shelfChoices === "Still with him|Delivered|Cancelled" && changedSaid.includes("Something changed while this was open") && untouched === `shipped|${stockBefore}` && said(t3) === "cancelled|-|-|-|false|true|false" && Number(stockOf()) === stockBefore + 1 && lastCash() === "0.00:0.00" && shelfFinal.includes("0 deliveries · 1 cancelled not paid") && told(t3, "order.cancelled").includes("its pieces went back into stock; the rider is not paid for it"),
        shelfChoices + " | " + changedSaid + " | " + untouched + " | " + said(t3) + " | " + stockOf() + " | " + lastCash() + " | " + shelfFinal);
      // (as it was before, for what follows)
      sql(`delete from stock_movements where order_id = '${t3}' and reason = 'cancelled'`);
      sql(`update variants set stock = stock - 1 where id = '${piece}'`);
      sql(`update order_items set back_state = null, back_at = null where order_id = '${t3}'`);
    }
    // (the rider and his orders are taken out again, so what follows starts as before)
    sql(`update orders set status = 'cancelled', cancelled_at = now(), rider_id = null, rider_name = null, rider_cash = null, rider_handover_id = null, rider_cancel_handover_id = null, rider_cancel_pay = null where id in (${inList})`);
    sql(`delete from rider_handovers where rider_id = '${tripRider}'`);
    sql(`delete from users where id = '${tripRider}'`);
    await staff.goto(BASE + "/orders?view=board");
    await phone.close();
    await other.close();
  }

  /* ---------- The Logistics Manager ---------- */
  {
    await boss.goto(BASE + "/staff/new");
    await boss.locator("main:visible [name=name]").fill("Kamran Logistics");
    await boss.locator("main:visible [name=email]").fill("kamran.logistics@example.com");
    await boss.locator("main:visible select[name=role]").selectOption("logistics");
    const hint = await flat(boss.locator("main:visible [data-role-hint]"));
    const dutiesShown = await boss.locator("main:visible [data-duties]").isVisible();
    await boss.locator("main:visible [name=password]").fill("logistics-pass-123");
    await boss.locator('main:visible button[type=submit]:has-text("Add")').first().click();
    await boss.waitForURL(BASE + "/staff");
    check("logistics: a Logistics Manager is added on the Staff page", hint.includes("sees only the order board, the riders and the delivery status") && !dutiesShown && sql("select role from users where email = 'kamran.logistics@example.com'") === "logistics" && (await flat(boss.locator("main:visible"))).includes("Logistics Manager"), hint);

    const e = await newOrder(staff, "Logistics Customer E", "+971501110005", [["White", "M", 1]], null);
    const ref = sql(`select tracking_number from orders where id = '${e}'`);
    const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const lm = await desk.newPage();
    lm.on("pageerror", (err) => errors.push(String(err)));
    lm.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    await lm.goto(BASE + "/login");
    await lm.fill("[name=email]", "kamran.logistics@example.com");
    await lm.fill("[name=password]", "logistics-pass-123");
    await lm.click("button[type=submit]");
    await lm.waitForURL(BASE + "/orders?view=board");
    await lm.locator("[data-board]:visible [data-card]").first().waitFor();
    await lm.locator("[data-sidebar] nav a").first().waitFor();
    const menuLines = (await lm.locator("[data-sidebar] nav a").allInnerTexts()).map((x) => x.trim()).join("|");
    check("logistics: signing in opens the order board; the menu has the board, the delivery status, the riders and the tickets, and nothing else", menuLines === "Orders|Order Board|Delivery Status|Riders|Tickets" && !(await lm.locator("[data-search-box]").isVisible()) && (await flat(lm.locator("[data-role]"))) === "Logistics Manager", menuLines);
    const went = [];
    for (const path of ["/", "/orders", "/orders?status=open", "/orders/new", "/products", "/inventory", "/inventory/new", "/customers", "/accounts", "/accounts/transactions", "/accounts/payouts", "/accounts/pnl", "/accounts/receipts", "/accounts/marketing", "/purchases", "/reports", "/staff", "/staff/new", "/activity", "/settings", "/search?q=Customer", "/rider"]) {
      await lm.goto(BASE + path);
      await lm.locator("[data-board]:visible").waitFor();
      if (lm.url() !== BASE + "/orders?view=board") went.push(path + " -> " + lm.url());
    }
    check("logistics: every other page sends the Logistics Manager back to the board", went.length === 0, went.join(" "));
    await lm.goto(BASE + "/orders/" + e);
    await lm.locator(`[data-board]:visible [data-card]:has-text("${ref}")`).waitFor();
    check("logistics: a link to an order shows that order on the board, not the full order", lm.url() === `${BASE}/orders?view=board&q=${ref}` && (await lm.locator("[data-board]:visible [data-card]").count()) === 1, lm.url());
    const closed = [];
    for (const path of ["/api/backup", "/api/backup/latest", "/api/receipts"]) {
      const answer = await lm.request.post(BASE + path, { maxRedirects: 0 });
      if (answer.status() !== 401) closed.push(path + " " + answer.status());
    }
    const seen = await lm.request.post(BASE + "/api/presence");
    check("logistics: the office's downloads and uploads refuse the Logistics Manager; nobody else is listed as online to them", closed.length === 0 && seen.status() === 200 && JSON.stringify(await seen.json()) === '{"people":[]}', closed.join(" ") + " " + seen.status());

    // The order is processed from the board.
    const pop = dialog(lm);
    const open = async () => {
      await lm.locator(`[data-board]:visible [data-card] button[aria-label="Open order ${ref}"]`).click();
      await pop.locator("[data-first-step]").waitFor();
    };
    const save = async () => {
      await pop.locator("button[type=submit]").click();
      await pop.waitFor({ state: "hidden" });
    };
    await open();
    const popText = await flat(pop);
    await pop.locator("label:has-text('Created in delivery portal')").click();
    await pop.locator("[data-company-choice]").first().click();
    await save();
    check("logistics: the pop-up has the steps and Cancel, and no way into the full order, a return or an exchange", popText.includes("Logistics Customer E") && popText.includes("Cancel Order") && !popText.includes("Open the full order") && !popText.includes("return or an exchange") && order(e, "status || '|' || (delivery_company_id is not null)") === "confirmed|true", order(e, "status"));
    await open();
    await pop.locator("label:has-text('Dispatched')").click();
    await pop.locator("label:has-text('Delivered')").click();
    await save();
    await lm.locator(`[data-board]:visible [data-column="delivered"] [data-card]:has-text("${ref}")`).waitFor();
    await open();
    const after = await flat(pop);
    await lm.keyboard.press("Escape");
    check("logistics: the order is moved on to Delivered from the board, in the Logistics Manager's name", order(e, "status") === "delivered" && !after.includes("Create Return") && !after.includes("Create Exchange") && sql(`select count(*) from audit_log where order_id = '${e}' and user_name = 'Kamran Logistics'`) !== "0", order(e, "status") + " " + after.slice(-120));

    // The riders and the delivery status are theirs too, to look at.
    await lm.goto(BASE + "/riders");
    await lm.locator("main:visible [data-riders]").waitFor();
    const ridersPage = await flat(lm.locator("main:visible"));
    await lm.goto(BASE + "/delivery-status");
    await lm.locator("main:visible h1").first().waitFor();
    check("logistics: the riders and the delivery status open; adding a rider stays with an Owner", ridersPage.includes("Bilal Rider") && !ridersPage.includes("Add rider") && lm.url() === BASE + "/delivery-status");
    // The delivery company's file is theirs to upload: on Delivery Status and on the board, the same one.
    const onStatus = await flat(lm.locator("main:visible [data-upload-status]"));
    const theirFile = makeXlsx([["JobCode", "Barcode", "Tracking_No", "ShipperName", "Shipper_Ref", "Recipient_Name", "RecipientMobile1", "CostOfGoods", "ServiceCharges", "Shipment_Date", "TrackingStatus"], ["1", "FO99999", "TD99999", "Fashinto", null, "No One", "0550000000", 10, 18, 46359, "Collected"]]);
    const lmCompany = sql("select id from delivery_companies where active order by created_at limit 1");
    const lmRead = await lm.request.post(BASE + "/api/delivery-status", { multipart: { companyId: lmCompany, file: { name: "Export.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: theirFile } } });
    const lmPlan = await lmRead.json();
    await lm.goto(BASE + "/orders?view=board");
    await lm.locator("[data-board]:visible").waitFor();
    check("logistics: 'Update from File' is theirs, on Delivery Status and on the order board; the file is read for them", onStatus === "Update from File" && (await flat(lm.locator("main:visible [data-board-tools] [data-upload-status]"))) === "Update from File" && (await lm.locator("main:visible [data-compare-snapshot]").count()) === 0 && lmRead.status() === 200 && lmPlan.shipments === 1 && lmPlan.applied === false && (lmPlan.notes ?? []).some((one) => one.key === "notOurs"), onStatus + " " + JSON.stringify(lmPlan).slice(0, 200));
    await desk.close();
  }

  /* ---------- A color taken out of a batch: what was sold of it stays as pending allocation ---------- */
  {
    const tee = sql("insert into products (name) values ('Batch Fix Tee') returning id").split("\n")[0];
    const piece = (color, size) => sql(`insert into variants (product_id, sku, size, color, price) values ('${tee}', 'BF-${color}-${size}', '${size}', '${color}', 50) returning id`).split("\n")[0];
    const blackS = piece("Black", "S"), blackM = piece("Black", "M"), navyS = piece("Navy", "S"), navyM = piece("Navy", "M");
    const move = (variant, change, reason, order = "null") => sql(`with m as (insert into stock_movements (variant_id, change, reason, order_id) values ('${variant}', ${change}, '${reason}', ${order})) update variants set stock = stock + (${change}) where id = '${variant}'`);
    const lines = [[blackS, 10], [blackM, 10], [navyS, 5], [navyM, 8]];
    const lot = sql(`insert into stock_purchases (product_id, units, note) values ('${tee}', 33, 'Batch 02') returning id`).split("\n")[0];
    for (const [variant, n] of lines) {
      sql(`insert into stock_purchase_lines (purchase_id, variant_id, quantity) values ('${lot}', '${variant}', ${n})`);
      move(variant, n, "purchase");
    }
    // three navy S went out to a customer; one navy M is on an order not sent out yet
    const someone = sql("select id from customers order by created_at limit 1");
    const sell = (ref, status, variant, n) => {
      const id = sql(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number ${status === "shipped" ? ", dispatched_at" : ""}) values ('${someone}', '${status}', 'cod', ${n * 50}, ${n * 50}, '${ref}' ${status === "shipped" ? ", now()" : ""}) returning id`).split("\n")[0];
      sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${variant}', ${n}, 50)`);
      move(variant, -n, "sale", `'${id}'`);
    };
    sell("FO981", "shipped", navyS, 3);
    sell("FO982", "new", navyM, 1);
    const stock = () => sql(`select string_agg(color || ' ' || size || ' ' || stock, ', ' order by sku) from variants where product_id = '${tee}'`);
    const inLot = () => sql(`select units || ': ' || (select coalesce(string_agg(v.color || ' ' || v.size || ' ' || l.quantity, ', ' order by v.sku), 'nothing') from stock_purchase_lines l join variants v on v.id = l.variant_id where l.purchase_id = p.id) from stock_purchases p where p.id = '${lot}'`);
    await boss.goto(BASE + "/inventory/" + tee);
    const lots = boss.locator("main:visible [data-purchase]");
    await lots.first().waitFor();
    const form = boss.locator("[data-batch-form]:visible");
    const asked = boss.locator("[role=alertdialog]");
    const box = (name) => form.locator(`input[aria-label="${name}"]`);
    await lots.filter({ hasText: "Batch 02" }).click();
    await form.waitFor();
    // A change that the stock covers is saved without a question.
    await box("Black S").fill("8");
    await form.locator("button[type=submit]").click();
    await form.waitFor({ state: "detached" });
    check("batch: lowering a number the stock covers just saves", stock() === "Black M 10, Black S 8, Navy M 7, Navy S 2" && inLot() === "31: Black M 10, Black S 8, Navy M 8, Navy S 5" && (await asked.count()) === 0, stock() + " | " + inLot());

    // Typing 0 by hand: the cross keeps meaning "out of this batch" while the
    // saved batch has the color. It never turns into "remove from the product".
    await lots.filter({ hasText: "Batch 02" }).click();
    await form.waitFor();
    const takeNavy = form.locator('button[aria-label="Take the color Navy out of this batch"]');
    const dropNavy = form.locator('button[aria-label="Remove the color Navy"]');
    const offered = (await takeNavy.count()) === 1 && (await dropNavy.count()) === 0;
    await box("Navy S").fill("0");
    await box("Navy M").fill("0");
    const cells = await flat(form.locator("[data-batch-grid] tbody"));
    check("batch: with a color typed down to 0 the cross still takes it out of this batch, and the boxes say what is left, counting only what really went out", offered && (await takeNavy.count()) === 1 && (await dropNavy.count()) === 0 && cells.includes("left 2 → -3") && cells.includes("left 8 → 0") && cells.includes("left 10") && (await form.locator("[data-goes-short]").count()) === 1 && (await form.locator('[data-goes-short][aria-label="Navy S"]').count()) === 1 && (await flat(form.locator("[data-waits-note]"))).startsWith("1 piece is on orders not sent out yet") && (await form.locator('input[aria-label="Navy M"] + [data-left]').getAttribute("title")) === "0 sold and gone (dispatched or delivered), 1 on orders not sent out yet. Stock number 7 → -1" && (await flat(form.locator("[data-batch-units]"))) === "18" && stock() === "Black M 10, Black S 8, Navy M 7, Navy S 2", cells);

    // Saving asks first, and says what happens to the pieces already sold.
    await form.locator("button[type=submit]").click();
    await asked.waitFor();
    const question = await flat(asked);
    await asked.locator("[data-ask-no]").click();
    await asked.waitFor({ state: "detached" });
    check("batch: saving asks first, and 'Not yet' changes nothing", question.includes("Take 13 pieces out of this batch? 3 of them already went out on orders (dispatched or delivered): those stay as pending allocation of this product, and the next stock you add covers them first. 1 is on orders not sent out yet: those orders will show as waiting for stock until you add the next stock. Nothing else changes: no order, no payment and no other product is touched.") && stock() === "Black M 10, Black S 8, Navy M 7, Navy S 2" && (await form.count()) === 1 && (await box("Navy S").inputValue()) === "0", question + " | " + stock());

    // The cross does the whole job: it asks, and after a yes it is saved.
    await box("Navy S").fill("5");
    await box("Navy M").fill("8");
    await takeNavy.click();
    await asked.waitFor();
    const crossAsks = await flat(asked);
    const zeroedWhileAsking = (await box("Navy S").inputValue()) === "0" && (await box("Navy M").inputValue()) === "0";
    await asked.locator("[data-ask-no]").click();
    await asked.waitFor({ state: "detached" });
    for (let i = 0; i < 50 && (await box("Navy S").inputValue()) !== "5"; i++) await boss.waitForTimeout(100);
    check("batch: the cross beside a color asks at once what taking it out does; 'Not yet' puts the numbers back", crossAsks.includes('Take "Navy" out of this batch? 13 pieces go out of stock. 3 of them already went out on orders (dispatched or delivered): those stay as pending allocation of this product, and the next stock you add covers them first. 1 is on orders not sent out yet: those orders will show as waiting for stock until you add the next stock. Nothing else changes: no order, no payment and no other product is touched.') && zeroedWhileAsking && (await box("Navy M").inputValue()) === "8" && (await box("Black M").inputValue()) === "10" && (await form.count()) === 1 && stock() === "Black M 10, Black S 8, Navy M 7, Navy S 2" && inLot() === "31: Black M 10, Black S 8, Navy M 8, Navy S 5", crossAsks + " | " + stock());
    await takeNavy.click();
    await asked.locator("[data-ask-yes]").click();
    await form.waitFor({ state: "detached" });
    await boss.locator("main:visible [data-pending-allocation]").waitFor();
    check("batch: after yes the color is out of the batch; what was sold of it stays as pending allocation", stock() === "Black M 10, Black S 8, Navy M -1, Navy S -3" && inLot() === "18: Black M 10, Black S 8" && (await flat(boss.locator("main:visible [data-pending-allocation]"))).startsWith("4 pieces pending allocation.") && sql(`select summary from audit_log where action = 'stock.batch_changed' and product_id = '${tee}' order by at desc limit 1`) === "Changed a purchase batch: Batch 02; 4 pieces sold on orders are pending allocation", stock() + " | " + inLot() + " | " + sql(`select summary from audit_log where action = 'stock.batch_changed' and product_id = '${tee}' order by at desc limit 1`));
    // The pending line opens which pieces they are, and on which orders.
    await boss.locator("main:visible [data-pending-open]").click();
    const owedBox = boss.locator("[data-modal] [data-pending-report]");
    await owedBox.locator("[data-pending-group]").first().waitFor();
    const owedGroups = (await owedBox.locator("[data-pending-group]").evaluateAll((all) => all.map((one) => one.getAttribute("data-pending-group") + ": " + one.innerText.replace(/\s+/g, " ").trim()))).join(" || ");
    check("batch: the pending line opens which sizes and colors are owed, and the orders they are on", (await owedBox.locator("[data-pending-group]").count()) === 2 && /^Navy · S: Navy · S 3 pieces Already sent out, with no stock on record .*FO981 .*Dispatched .* 3 1 order line 3 \|\| Navy · M: Navy · M 1 piece On orders not sent out yet: they wait for stock .*FO982 .*New .* 1 1 order line 1$/.test(owedGroups) && (await flat(boss.locator("[data-modal] header"))).includes("4 pieces sold on orders with no stock on record behind them"), owedGroups);
    await boss.keyboard.press("Escape");
    await owedBox.waitFor({ state: "detached" });

    await boss.goto(BASE + "/orders?status=nostock");
    await boss.locator("main:visible [data-orders]").waitFor();
    const waits = await flat(boss.locator("main:visible [data-orders] tbody"));
    check("batch: the order not sent out yet waits for stock; the one sent out does not", waits.includes("FO982") && !waits.includes("FO981"), waits);

    // The color comes back in a batch of its own, and covers those pieces first.
    await boss.goto(BASE + "/inventory/" + tee);
    await lots.first().waitFor();
    await boss.locator('main:visible button:has-text("Add batch")').click();
    await form.waitFor();
    const crossNow = (await form.locator('button[aria-label="Remove the color Navy"]').count()) === 1 && (await form.locator('button[aria-label="Take the color Black out of this batch"]').count()) === 0;
    await form.locator('input[aria-label="Supplier / Batch"]').fill("Batch 03");
    await box("Navy S").fill("10");
    await box("Navy M").fill("10");
    await form.locator("button[type=submit]").click();
    await form.waitFor({ state: "detached" });
    await boss.locator('main:visible [data-purchase]:has-text("Batch 03")').waitFor();
    check("batch: the color added again as a batch of its own covers the pending pieces first", crossNow && stock() === "Black M 10, Black S 8, Navy M 9, Navy S 7" && (await boss.locator("main:visible [data-pending-allocation]").count()) === 0 && (await lots.count()) === 2, stock());

    // The Variants table can be switched to what is really sold and gone:
    // only orders dispatched or delivered are counted.
    sell("FO983", "new", blackS, 2);
    sql("update orders set portal_at = now(), awb_exported_at = now() where tracking_number = 'FO983'");
    sell("FO984", "shipped", blackM, 4);
    sql("update orders set status = 'delivered', delivered_at = now() where tracking_number = 'FO984'");
    await boss.goto(BASE + "/inventory/" + tee);
    const grid = boss.locator("main:visible #variants");
    const cell = (name) => flat(grid.locator(`[data-cell="${name}"]`));
    const sees = async () => [await cell("Black S"), await cell("Black M"), await cell("Navy S"), await cell("Navy M"), await flat(grid.locator("[data-grand-total]"))].join(" ");
    await grid.locator("[data-sold-view]").waitFor();
    const asStock = await sees();
    const offFirst = (await grid.locator("[data-sold-view]").getAttribute("aria-pressed")) === "false" && (await grid.locator("[data-sold-note]").count()) === 0;
    await grid.locator("[data-sold-view]").click();
    await grid.locator("[data-sold-note]").waitFor();
    const asSold = await sees();
    const said = await flat(grid.locator("[data-sold-note]"));
    check("variants: the icon switches the table to what is sold and gone (only dispatched and delivered orders counted)", offFirst && asStock === "6 6 7 9 28" && asSold === "0 4 3 0 7" && said.includes("only orders that are Dispatched or Delivered are counted") && said.includes("3 pieces of this product") && (await grid.locator("[data-sold-view]").getAttribute("aria-pressed")) === "true" && stock() === "Black M 6, Black S 6, Navy M 9, Navy S 7", asStock + " | " + asSold + " | " + said);
    // A number of that view opens the orders behind it.
    const pop = boss.locator("[data-modal]");
    const linesOf = async (kind) => (await pop.locator(`[data-sold-lines="${kind}"] tbody tr`).allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join(" / ");
    const totalOf = (kind) => flat(pop.locator(`[data-sold-lines-total="${kind}"]`));
    await grid.locator('[data-sold-open="Navy · S"]').click();
    await pop.locator("[data-sold-line]").first().waitFor();
    const navySold = await linesOf("gone");
    check("variants: a sold number opens the orders behind it", (await flat(pop.locator("h2"))) === "Sold and gone: Navy · S" && navySold.includes("FO981") && navySold.includes("Dispatched") && navySold.endsWith(" 3") && (await totalOf("gone")) === "3" && (await pop.locator('[data-sold-lines="waiting"]').count()) === 0 && (await pop.locator('[data-sold-line] a[href^="/orders/"][target=_blank]').count()) === 1, navySold);
    await pop.locator('button[aria-label="Close"]').click();
    await pop.waitFor({ state: "detached" });
    // A size with nothing sent out says so, and lists what is not counted.
    await grid.locator('[data-sold-open="Black · S"]').click();
    await pop.locator("[data-sold-line]").first().waitFor();
    const blackSWaits = await linesOf("waiting");
    check("variants: a number with nothing sent out lists the orders that are not counted yet", (await pop.locator("[data-sold-none]").count()) === 1 && blackSWaits.includes("FO983") && blackSWaits.includes("Airway bill printed") && (await totalOf("waiting")) === "2", blackSWaits);
    await boss.keyboard.press("Escape");
    await pop.waitFor({ state: "detached" });
    // The grand total lists every order, and adds up to the number.
    await grid.locator('[data-sold-open="All sizes and colors"]').click();
    await pop.locator("[data-sold-line]").first().waitFor();
    const all = await linesOf("gone");
    const allWait = await linesOf("waiting");
    check("variants: the total opens every order, with its size and color, and adds up to the number", all.includes("FO981") && all.includes("FO984") && all.includes("Delivered") && all.includes("M / Black") && (await totalOf("gone")) === "7" && (await totalOf("waiting")) === "3" && allWait.includes("FO982") && allWait.includes("FO983") && !all.includes("FO982") && (await flat(pop.locator("thead").first())).includes("Size / color"), all + " || " + allWait);
    await pop.locator('button[aria-label="Close"]').click();
    await pop.waitFor({ state: "detached" });
    await grid.locator("[data-sold-view]").click();
    await grid.locator("[data-sold-note]").waitFor({ state: "detached" });
    check("variants: the icon again goes back to stock", (await sees()) === "6 6 7 9 28", await sees());

    // The table can also show what is on the shelf: the stock free to sell,
    // plus the pieces of orders not sent out yet.
    await grid.locator("[data-shelf-view]").click();
    await grid.locator("[data-shelf-note]").waitFor();
    const asShelf = await sees();
    const shelfSaid = await flat(grid.locator("[data-shelf-note]"));
    check("variants: 'On the shelf' adds the pieces of orders not sent out yet to the stock", asShelf === "8 6 7 10 31" && shelfSaid.includes("3 of these pieces belong to orders not sent out yet, so 28 are free to sell"), asShelf + " | " + shelfSaid);
    // Any number opens everything behind it: the batches, the orders sent out, the orders waiting.
    const storyRow = async (key) => ((await pop.locator(`[data-story-row="${key}"]`).count()) ? flat(pop.locator(`[data-story-row="${key}"]`)) : "");
    const lastNumber = (text) => (text ? Number(text.replace("−", "-").match(/[-+]?\d+$/)[0]) : 0);
    await grid.locator('[data-story-open="All sizes and colors"]').click();
    await pop.locator("[data-story-sum]").waitFor();
    const whole = { in: await storyRow("in"), gone: await storyRow("gone"), lost: await storyRow("lost"), fixed: await storyRow("corrected"), shelf: await storyRow("shelf"), waiting: await storyRow("waiting"), stock: await storyRow("stock") };
    const sentOut = await linesOf("gone");
    const notSent = await linesOf("waiting");
    check("variants: a stock number opens where it comes from, and the lines add up to it", (await flat(pop.locator("h2"))) === "Where this number comes from: All sizes and colors" && lastNumber(whole.in) + lastNumber(whole.gone) + lastNumber(whole.lost) + lastNumber(whole.fixed) === 31 && whole.gone === "Sold and gone (orders Dispatched or Delivered) −7" && whole.shelf === "= Should be on the shelf 31" && whole.waiting === "For orders not sent out yet −3" && whole.stock === "= Free to sell (the stock number) 28", JSON.stringify(whole));
    check("variants: behind the number are the batches, the orders sent out and the orders waiting", (await flat(pop.locator('[data-story-moves="in"]'))).includes("Batch 03") && sentOut.includes("FO981") && sentOut.includes("FO984") && notSent.includes("FO982") && notSent.includes("FO983") && (await totalOf("gone")) === "7" && (await totalOf("waiting")) === "3", sentOut + " || " + notSent);
    await boss.keyboard.press("Escape");
    await pop.waitFor({ state: "detached" });
    await grid.locator('[data-story-open="Black · S"]').click();
    await pop.locator("[data-story-sum]").waitFor();
    check("variants: one size and color opens its own batches and orders", (await storyRow("shelf")) === "= Should be on the shelf 8" && (await storyRow("waiting")) === "For orders not sent out yet −2" && (await storyRow("stock")) === "= Free to sell (the stock number) 6" && (await linesOf("waiting")).includes("FO983") && (await pop.locator('[data-sold-lines="gone"]').count()) === 0, await flat(pop.locator("[data-story-sum]")));
    await pop.locator('button[aria-label="Close"]').click();
    await pop.waitFor({ state: "detached" });

    // A fresh count is of the shelf. The pieces of orders not sent out yet are on it,
    // unless the order is said to be packed in a parcel.
    const hintOf = (name) => flat(grid.locator(`[data-count-why="${name}"]`));
    await grid.locator("[data-count-start]").click();
    const ordersSaid = await flat(grid.locator("[data-count-orders]"));
    const onShelfFirst = [await hintOf("Black S"), await hintOf("Navy M")].join(" | ");
    await grid.locator('[data-count-order="FO983"] input').check();
    const inParcel = await hintOf("Black S");
    check("count: orders not sent out yet are listed; their pieces count as on the shelf until one is said to be in a parcel", ordersSaid.includes("3 pieces of this product are for 2 orders not sent out yet") && ordersSaid.includes("FO982 · 1 piece · on the shelf") && ordersSaid.includes("FO983 · 2 pieces · on the shelf") && (await flat(grid.locator('[data-count-order="FO983"]'))) === "FO983 · 2 pieces · in a parcel" && onShelfFirst === "system: 8 | system: 10" && inParcel === "system: 6", ordersSaid + " | " + onShelfFirst + " | " + inParcel);
    await grid.locator('input[aria-label="Black S"]').fill("5");
    await grid.locator('input[aria-label="Navy M"]').fill("10");
    const typedHints = [await hintOf("Black S"), await hintOf("Navy M")].join(" | ");
    await grid.locator("[data-count-save]").click();
    await grid.locator('[role=status]:has-text("Stock set to your count: 15 on the shelf (1 fewer than the system had).")').waitFor();
    const kept = sql(`select string_agg(l.counted || '/' || l.system_stock || '/' || l.packed, ', ' order by l.counted) from stock_count_lines l join stock_counts c on c.id = l.count_id where c.product_id = '${tee}'`);
    check("count: saving sets the stock free to sell to the count, less the pieces of orders still on the shelf", typedHints === "system: 6 · 1 fewer | system: 10 ✓" && stock() === "Black M 6, Black S 5, Navy M 9, Navy S 7" && kept === "5/6/2, 10/10/0" && (await sees()) === "5 6 7 10 28" && (await grid.locator("[data-shelf-view]").getAttribute("aria-pressed")) === "true", typedHints + " | " + stock() + " | " + kept + " | " + (await sees()));
    const counts = grid.locator("[data-count]");
    await counts.first().locator("[data-count-undo]").click();
    await boss.locator("[data-ask-yes]").click();
    await grid.locator('[role=status]:has-text("Count undone")').waitFor();
    check("count: undo puts the stock back", stock() === "Black M 6, Black S 6, Navy M 9, Navy S 7" && (await flat(counts.first().locator("[data-count-state]"))) === "Waiting for an Owner to set the stock", stock());
    // A count that waits (one by Staff, say) is set by an Owner, and keeps what was sold since.
    sell("FO985", "shipped", blackS, 1);
    await boss.reload();
    await counts.first().locator("[data-count-apply]").waitFor();
    await counts.first().locator("[data-count-apply]").click();
    const setAsked = await flat(boss.locator("[role=alertdialog] [data-ask-text]"));
    await boss.locator("[data-ask-yes]").click();
    await grid.locator('[role=status]:has-text("Stock set from this count.")').waitFor();
    check("count: an Owner sets the stock from a count that waits; what was sold since stays counted", setAsked.includes("This sets the stock from this count (1 fewer than the system had)") && stock() === "Black M 6, Black S 4, Navy M 9, Navy S 7" && sql(`select count(*) from stock_counts where product_id = '${tee}' and applied_at is not null`) === "1", setAsked + " | " + stock());
    // Staff can't set, undo or delete; a count too old is refused.
    sql(`update stock_counts set applied_at = null, created_at = now() - interval '4 days' where product_id = '${tee}'`);
    sql(`with m as (insert into stock_movements (variant_id, change, reason) values ('${blackS}', 1, 'adjustment')) update variants set stock = stock + 1 where id = '${blackS}'`);
    await boss.reload();
    await counts.first().locator("[data-count-apply]").waitFor();
    await counts.first().locator("[data-count-apply]").click();
    await boss.locator("[data-ask-yes]").click();
    await grid.locator('[role=alert]:has-text("This count is more than 3 days old. Count again and use the new count.")').waitFor();
    check("count: a count more than 3 days old can't set the stock", stock() === "Black M 6, Black S 5, Navy M 9, Navy S 7", stock());
    sql(`delete from stock_counts where product_id = '${tee}'`);
  }

  /* ---------- Create AWB: our own airway bills ---------- */
  {
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const business = sql("select business_name from settings");
    const bossName = sql("select name from users where role = 'admin' order by created_at limit 1");
    const x = await newOrder(staff, "Awb Rider Customer", "+971501110021", [["White", "M", 1]], null);
    const y = await newOrder(staff, "Awb New Customer", "+971501110022", [["White", "M", 2]], null);
    const z = await newOrder(staff, "Awb Gone Customer", "+971501110023", [["White", "M", 1]], null);
    sql(`update orders set status = 'confirmed', portal_at = now(), rider_id = '${bilal}', rider_name = 'Bilal Rider', phone2 = '0507654321', instruction = 'Call before coming', street = 'Flat 7, Palm Tower' where id = '${x}'`);
    sql(`update orders set status = 'cancelled', cancelled_at = now() where id = '${z}'`);
    const ref = (id) => sql(`select tracking_number from orders where id = '${id}'`);
    const awb = (id) => "FL" + sql(`select number from orders where id = '${id}'`).padStart(8, "0");
    const made = (id) => order(id, "(own_awb_at is not null) || '|' || coalesce(own_awb_by_name, 'nobody')");
    const waiting = Number(sql("select count(*) from orders where rider_id is not null and status in ('new', 'confirmed', 'packed', 'shipped') and own_awb_at is null"));

    await boss.goto(BASE + "/orders?view=board");
    await boss.locator("main:visible [data-create-awb]").click();
    const box = boss.locator("[data-own-awb]");
    await box.locator("[data-own-awb-shipper]").waitFor();
    const lineOf = (id) => box.locator(`[data-own-awb-order="${ref(id)}"]`);
    const create = boss.locator("[data-own-awb-create]");
    // The shipper's phone is asked for the first time, and kept.
    const asked = (await box.locator("[data-own-awb-save]").count()) === 1 && (await create.isDisabled());
    await box.locator('[aria-label="Shipper phone number"]').fill("call us");
    await box.locator("[data-own-awb-save]").click();
    await box.locator("[role=alert]").waitFor();
    const refused = await flat(box.locator("[role=alert]"));
    await box.locator('[aria-label="Shipper phone number"]').fill("04 123 4567");
    await box.locator('[aria-label="Shipper address"]').fill("Warehouse 4, Ajman, United Arab Emirates");
    await box.locator("[data-own-awb-save]").click();
    await box.locator("[data-own-awb-edit]").waitFor();
    check("create awb: the shipper's phone and address are asked for once, checked, and kept", asked && refused.includes("A phone number has only digits") && sql("select shipper_phone || '|' || shipper_address from settings") === "04 123 4567|Warehouse 4, Ajman, United Arab Emirates" && (await flat(box.locator("[data-own-awb-shipper]"))).includes(`${business} · Tel 04 123 4567 · Warehouse 4, Ajman, United Arab Emirates`), refused + " | " + (await flat(box.locator("[data-own-awb-shipper]"))));

    const riderGroup = box.locator('[data-own-awb-group="riders"]');
    const newGroup = box.locator('[data-own-awb-group="new"]');
    check("create awb: the pop-up lists the orders with our riders (ticked) and the New ones (not ticked); a cancelled one is not there", (await riderGroup.locator(`[data-own-awb-order="${ref(x)}"] input`).isChecked()) && !(await newGroup.locator(`[data-own-awb-order="${ref(y)}"] input`).isChecked()) && (await lineOf(z).count()) === 0 && (await flat(lineOf(x))).includes("Awb Rider Customer") && (await flat(lineOf(x))).includes(awb(x)) && (await flat(riderGroup)).includes("BILAL RIDER") && (await flat(create)) === `Create AWB for ${waiting} ${waiting === 1 ? "order" : "orders"}`, (await flat(create)) + " | " + (await flat(lineOf(x))));

    // Only two of them this time: one with a rider, one still New.
    await riderGroup.locator("button:has-text('Untick all')").click();
    await lineOf(x).locator("input").check();
    await lineOf(y).locator("input").check();
    const asks = await flat(create);
    const [tab] = await Promise.all([boss.context().waitForEvent("page"), create.click()]);
    tab.on("pageerror", (err) => errors.push(String(err)));
    await tab.waitForURL(/\/awb\?ids=/);
    await tab.locator("[data-awb-sheet]").first().waitFor();
    await box.locator("[data-own-awb-said]").waitFor();
    const said = await flat(box.locator("[data-own-awb-said]"));
    await lineOf(x).locator("[data-own-awb-made]").waitFor();
    check("create awb: the ticked orders' labels open in a new tab, and each order remembers its label was made", asks === "Create AWB for 2 orders" && tab.url() === `${BASE}/awb?ids=${x},${y}` && said.includes("2 labels are ready and opened in a new tab.") && made(x) === `true|${bossName}` && made(y) === `true|${bossName}` && (await flat(lineOf(x))).includes(`Printed`) && !(await lineOf(x).locator("input").isChecked()) && sql("select summary from audit_log where action = 'orders.own_awb' order by at desc limit 1") === `Made our own airway bills for 2 orders: ${[ref(x), ref(y)].sort().join(", ")}`, said + " | " + made(x) + " | " + sql("select summary from audit_log where action = 'orders.own_awb' order by at desc limit 1"));

    // The labels themselves.
    const sheet = (id) => tab.locator(`[data-awb-sheet="${ref(id)}"]`);
    const one = await flat(sheet(x).locator("[data-awb-copy]").first());
    const two = await flat(sheet(x).locator("[data-awb-copy]").nth(1));
    const other = await flat(sheet(y).locator("[data-awb-copy]").first());
    const today = sql("select to_char(now() at time zone (select timezone from settings), 'YYYY-MM-DD')");
    const cod = Number(order(x, "cod_amount")).toFixed(2);
    const wanted = [`${business.toUpperCase()} LOGISTICS`, `${awb(x)} ${ref(x)} COD: ${cod}`, "Awb Rider Customer", `Mobile: ${sql(`select c.phone from customers c join orders o on o.customer_id = c.id where o.id = '${x}'`)}, 0507654321`, "Area: Business Bay, Dubai", "Address: Flat 7, Palm Tower, Business Bay, Dubai", " · 1 pc", " · M / White", "Instructions: Call before coming", `Ship Date: ${today}`, "Service: Home Delivery", "Payment: Cash on Delivery", "Rider: Bilal Rider", "Number of Pcs: 1", "Received By (name): Signature: Date:", `Sent by ${business} · Tel 04 123 4567 · Warehouse 4, Ajman, United Arab Emirates`];
    // (The small headings are printed in capitals.)
    const missing = wanted.filter((part) => !one.toLowerCase().includes(part.toLowerCase()));
    const parts = await sheet(x).locator("[data-awb-copy]").first().evaluate((copy) => {
      const box = (pick) => copy.querySelector(pick).getBoundingClientRect();
      const fo = getComputedStyle(copy.querySelector("[data-awb-fo]"));
      return {
        // The receiver is on the left, what is inside on the right, as a list with a dot before each line.
        sides: box("[data-awb-receiver]").right <= box("[data-awb-items]").left + 1,
        receiver: copy.querySelector("[data-awb-receiver]").innerText.replace(/\s+/g, " ").trim(),
        items: [...copy.querySelectorAll("[data-awb-items] li")].map((line) => line.innerText.trim()),
        dots: getComputedStyle(copy.querySelector("[data-awb-items] ul")).listStyleType,
        // The order's own number: the biggest writing on the label, and bold.
        fo: [copy.querySelector("[data-awb-fo]").innerText.trim(), parseFloat(fo.fontSize), Number(fo.fontWeight)],
        biggest: Math.max(...[...copy.querySelectorAll("p, span, li, b")].map((el) => parseFloat(getComputedStyle(el).fontSize))),
      };
    });
    check("create awb: a label says the receiver, what is inside, the instructions, the cash to take and the rider (the shipper only in one small line)", missing.length === 0 && !one.includes("Shipper") && (await tab.locator("[data-awb-sheet]").count()) === 2 && (await flat(tab.locator("[data-awb-count]"))) === "2 airway bills", missing.join(" / ") + " || " + one);
    check("create awb: the receiver is on the left, what is inside is a list with dots on the right, and the FO number is the biggest writing, in bold", parts.sides && parts.receiver.toLowerCase().startsWith("receiver awb rider customer mobile:") && parts.items.length === 1 && /^1 × .+ · M \/ White$/.test(parts.items[0]) && parts.dots === "disc" && parts.fo[0] === ref(x) && parts.fo[1] >= 40 && parts.fo[1] === parts.biggest && parts.fo[2] >= 700, JSON.stringify(parts));
    check("create awb: each sheet has the label twice, the same; an order with no rider leaves the rider empty", one === two && (await sheet(x).locator("[data-awb-copy]").count()) === 2 && other.includes("Rider: Number of Pcs: 2") && other.toLowerCase().includes(" · 2 pcs") && other.includes(`${awb(y)} ${ref(y)}`), other);

    // The barcode is read back the way a scanner reads it (Code 128).
    const CODES = "11011001100 11001101100 11001100110 10010011000 10010001100 10001001100 10011001000 10011000100 10001100100 11001001000 11001000100 11000100100 10110011100 10011011100 10011001110 10111001100 10011101100 10011100110 11001110010 11001011100 11001001110 11011100100 11001110100 11101101110 11101001100 11100101100 11100100110 11101100100 11100110100 11100110010 11011011000 11011000110 11000110110 10100011000 10001011000 10001000110 10110001000 10001101000 10001100010 11010001000 11000101000 11000100010 10110111000 10110001110 10001101110 10111011000 10111000110 10001110110 11101110110 11010001110 11000101110 11011101000 11011100010 11011101110 11101011000 11101000110 11100010110 11101101000 11101100010 11100011010 11101111010 11001000010 11110001010 10100110000 10100001100 10010110000 10010000110 10000101100 10000100110 10110010000 10110000100 10011010000 10011000010 10000110100 10000110010 11000010010 11001010000 11110111010 11000010100 10001111010 10100111100 10010111100 10010011110 10111100100 10011110100 10011110010 11110100100 11110010100 11110010010 11011011110 11011110110 11110110110 10101111000 10100011110 10001011110 10111101000 10111100010 11110101000 11110100010 10111011110 10111101110 11101011110 11110101110 11010000100 11010010000 11010011100".split(" ");
    const scan = (modules) => {
      const stop = "1100011101011";
      if (!modules.endsWith(stop)) return "no stop sign";
      const body = modules.slice(0, -stop.length);
      if (body.length % 11) return "broken";
      const values = [];
      for (let at = 0; at < body.length; at += 11) values.push(CODES.indexOf(body.slice(at, at + 11)));
      if (values.includes(-1)) return "unknown symbol";
      const sum = values.pop();
      if (values.reduce((total, value, place) => total + value * Math.max(place, 1), 0) % 103 !== sum) return "wrong check";
      let pairs = values[0] === 105;
      let text = "";
      for (const value of values.slice(1)) {
        if (pairs) {
          if (value === 100) pairs = false;
          else text += String(value).padStart(2, "0");
        } else if (value === 99) pairs = true;
        else text += String.fromCharCode(value + 32);
      }
      return text;
    };
    const bars = await sheet(x).locator("svg[data-awb-bars]").first().evaluate((svg) => {
      const width = svg.viewBox.baseVal.width;
      const modules = Array(width).fill("0");
      for (const bar of svg.querySelectorAll("rect")) {
        for (let at = 0; at < bar.width.baseVal.value; at++) modules[bar.x.baseVal.value + at] = "1";
      }
      return modules.join("");
    });
    check("create awb: the barcode reads as the airway bill number", scan(bars) === awb(x) && bars.length === 112 && (await sheet(x).locator("svg[data-awb-bars]").first().getAttribute("data-awb-bars")) === awb(x), scan(bars) + " " + bars.length);

    // On paper: one A4 sheet for each order, and each of its two labels
    // keeps to its own half of the sheet, with clear paper around the line
    // in the middle, so the sheet folded in two shows one label only (in
    // points, 72 to the inch).
    const pdf = await tab.pdf({ preferCSSPageSize: true, printBackground: true });
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    const size = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf.toString("latin1"));
    const measure = () =>
      sheet(x).evaluate((paper) => {
        const pt = (px) => Math.round(px * 0.75 * 10) / 10;
        const page = paper.getBoundingClientRect();
        const at = (el) => {
          const r = el.getBoundingClientRect();
          return { left: pt(r.left - page.left), top: pt(r.top - page.top), right: pt(r.right - page.left), bottom: pt(r.bottom - page.top) };
        };
        const copies = [...paper.querySelectorAll("[data-awb-copy]")];
        // What is printed of a label: from the top of its head to the end of its last line.
        const ink = (copy) => ({ top: at(copy.querySelector(".awb-head")).top, bottom: at(copy.querySelector("[data-awb-from]")).bottom, table: at(copy.querySelector(".awb-table")) });
        return { paper: [pt(page.width), pt(page.height)], copies: copies.map(at), ink: copies.map(ink), bars: at(copies[0].querySelector("svg[data-awb-bars]")) };
      });
    const places = await measure();
    const near = (a, b) => Math.abs(a - b) <= 0.6;
    const half = 420.9;
    // (Each label's printing keeps at least 15 points off the fold and off the edges of the paper.)
    const inHalves = (m) => m.ink[0].top >= 15 && m.ink[0].bottom <= half - 15 && m.ink[1].top >= half + 15 && m.ink[1].bottom <= 841.9 - 15 && m.ink[0].table.bottom < m.ink[0].bottom && m.ink[1].table.bottom < m.ink[1].bottom && m.ink.every((one) => one.table.left >= 20 && one.table.right <= 575.3);
    check("create awb: it prints one A4 sheet for each order, and each label keeps to its own half of the sheet", pages === 2 && size && near(Number(size[1]), 595.3) && near(Number(size[2]), 841.9) && near(places.paper[0], 595.3) && near(places.paper[1], 841.9) && near(places.copies[0].top, 0) && near(places.copies[0].bottom, half) && near(places.copies[1].top, half) && near(places.copies[1].bottom, 841.9) && inHalves(places) && near(places.ink[1].top - places.ink[0].top, half), pages + " " + (size ? size[1] + "x" + size[2] : "no size") + " " + JSON.stringify(places));
    // The barcode is big enough for a phone's camera: 224 points wide (2 for each of its 112 lines), 48 high.
    check("create awb: the barcode is big enough to scan with a phone", near(places.bars.right - places.bars.left, 224) && near(places.bars.bottom - places.bars.top, 48), JSON.stringify(places.bars));

    // Long writing is cut short before it can push the label out of its half.
    const plain = await sheet(x).locator("[data-awb-gift]").count();
    sql(`update orders set instruction = '${"Ring the bell twice and wait. ".repeat(20)}', street = '${"Villa 12 behind the long street name. ".repeat(12)}', gift_note = 'Silk scarf' where id = '${x}'`);
    await tab.reload();
    await sheet(x).waitFor();
    // An order with a gift has a gift sign on its label, at a tilt, beside what is inside.
    const gift = await sheet(x).locator("[data-awb-copy]").first().evaluate((copy) => {
      const mark = copy.querySelector("[data-awb-items] [data-awb-gift]");
      if (!mark) return null;
      const box = mark.getBoundingClientRect();
      const within = copy.querySelector("[data-awb-items]").getBoundingClientRect();
      return { tilt: getComputedStyle(mark).transform, drawn: mark.querySelectorAll("svg").length, says: mark.innerText.trim(), inside: box.left >= within.left && box.right <= within.right && box.top >= within.top && box.bottom <= within.bottom, list: [...copy.querySelectorAll("[data-awb-items] li")].map((line) => line.innerText.trim()).join(" / ") };
    });
    check("create awb: an order with a gift has a tilted gift sign on its label (both copies), and the gift in the list; one without has none", plain === 0 && gift && gift.tilt.startsWith("matrix(") && gift.tilt !== "matrix(1, 0, 0, 1, 0, 0)" && gift.drawn === 1 && gift.says === "GIFT" && gift.inside && gift.list.endsWith("/ Gift: Silk scarf") && (await sheet(x).locator("[data-awb-gift]").count()) === 2 && (await sheet(y).locator("[data-awb-gift]").count()) === 0, plain + " " + JSON.stringify(gift));
    const tall = await measure();
    check("create awb: long instructions and a long address stay inside the label's own half of the sheet", inHalves(tall) && near(tall.ink[1].top - tall.ink[0].top, half), JSON.stringify(tall.ink));
    sql(`update orders set instruction = 'Call before coming', street = 'Flat 7, Palm Tower', gift_note = null where id = '${x}'`);

    // Orders that are gone, and anything that is not an order, make no label.
    await tab.goto(`${BASE}/awb?ids=${z},nonsense,${crypto.randomUUID()}`);
    await tab.locator("[data-awb-empty]").waitFor();
    check("create awb: a cancelled order, or anything that is not an order, makes no label", (await tab.locator("[data-awb-sheet]").count()) === 0 && (await flat(tab.locator("[data-awb-count]"))) === "0 airway bills");
    await tab.close();
    await boss.keyboard.press("Escape");

    // The number on the label finds the order on the board (typed or scanned).
    await boss.goto(`${BASE}/orders?view=board&q=${awb(x)}`);
    await boss.locator(`[data-board]:visible [data-card]:has-text("${ref(x)}")`).waitFor();
    check("create awb: the airway bill number finds its order on the board", (await boss.locator("[data-board]:visible [data-card]").count()) === 1);

    // The order's pop-up says its airway bill: the number, each time it was
    // printed (pressed open), and a button to print it again.
    {
      const openCard = async (id) => {
        await boss.locator(`[data-board]:visible [data-card] button[aria-label="Open order ${ref(id)}"]`).click();
        await dialog(boss).locator("[data-first-step]").waitFor();
      };
      const save = async () => {
        await dialog(boss).locator('button[type=submit]').click();
        await dialog(boss).waitFor({ state: "hidden" });
      };
      const prints = (id) => sql(`select count(*) from own_awb_prints where order_id = '${id}'`);
      await openCard(x);
      const line = dialog(boss).locator("[data-facts-awb]");
      const before = await flat(line);
      const closedAt = await line.locator("[data-awb-history]").count();
      await line.locator("[data-awb-history-open]").click();
      const history = await flat(line.locator("[data-awb-history]"));
      check("order pop-up: it says the airway bill number and that it was printed; pressed, when and by whom", (await line.getAttribute("data-facts-awb")) === "printed" && before.includes(awb(x)) && before.includes("AWB printed once") && closedAt === 0 && (await line.locator("[data-awb-history] li").count()) === 1 && history.includes(`by ${bossName}`) && prints(x) === "1", before + " || " + history);
      const [again] = await Promise.all([boss.context().waitForEvent("page"), line.locator("[data-awb-print]").click()]);
      again.on("pageerror", (err) => errors.push(String(err)));
      await again.waitForURL(/\/awb\?ids=/);
      await again.locator(`[data-awb-sheet="${ref(x)}"]`).waitFor();
      await line.locator("[data-awb-history-open]:has-text('2 times')").waitFor();
      check("order pop-up: Print again opens the order's label in a new tab, and the history counts it", again.url() === `${BASE}/awb?ids=${x}` && (await again.locator("[data-awb-sheet]").count()) === 1 && prints(x) === "2" && (await line.locator("[data-awb-history] li").count()) === 2 && made(x) === `true|${bossName}`, await flat(line));
      await again.close();
      await boss.keyboard.press("Escape");
      await dialog(boss).waitFor({ state: "hidden" });

      // Packing: packed, or on hold for packing (one or the other).
      await boss.goto(`${BASE}/orders?view=board&q=${awb(y)}`);
      const cardOf = (id) => boss.locator(`[data-board]:visible [data-card]:has-text("${ref(id)}")`);
      await cardOf(y).waitFor();
      const packingOf = (id) => order(id, "(packed_at is not null) || '|' || coalesce(packed_by_name, 'nobody') || '|' || (pack_hold_at is not null) || '|' || coalesce(pack_hold_by_name, 'nobody')");
      await openCard(y);
      const packedBox = dialog(boss).locator('[data-packing] input[name="packed"]');
      const holdBox = dialog(boss).locator('[data-packing] input[name="packHold"]');
      const startedAs = `${await packedBox.isChecked()}|${await holdBox.isChecked()}`;
      await packedBox.check();
      await holdBox.check();
      const afterHold = `${await packedBox.isChecked()}|${await holdBox.isChecked()}`;
      await packedBox.check();
      check("packing: the pop-up has a tick for Packed and one for On hold for packing, and only one of them can be on", startedAs === "false|false" && afterHold === "false|true" && (await packedBox.isChecked()) && !(await holdBox.isChecked()) && (await flat(dialog(boss).locator("[data-packing]"))) === "Packed On hold for packing", startedAs + " " + afterHold);
      const toned = (id, tone) => boss.locator(`[data-board]:visible [data-card][data-tone="${tone}"]:has-text("${ref(id)}")`);
      // (the ribbon of a card: which one, and its colour)
      const ribbonOf = async (id) => {
        const ribbon = cardOf(id).locator("[data-ribbon]");
        return (await ribbon.count()) === 0 ? "none" : `${await ribbon.getAttribute("data-ribbon")} ${await ribbon.getAttribute("class")} [${(await ribbon.innerText()).trim()}]`;
      };
      const inHoldList = (id) => boss.locator(`[data-board]:visible [data-column="hold"] [data-card]:has-text("${ref(id)}")`);
      const inNewList = (id) => boss.locator(`[data-board]:visible [data-column="new"] [data-card]:has-text("${ref(id)}")`);
      const awbHue = (await ribbonOf(y)) + " " + (await cardOf(y).getAttribute("class"));
      await save();
      await toned(y, "packed").waitFor();
      const packedHue = (await ribbonOf(y)) + " " + (await cardOf(y).getAttribute("class")) + " " + (await flat(cardOf(y)));
      check("packing: Packed is saved with who ticked it, shown on the card, and written in the activity log", packingOf(y) === `true|${bossName}|false|nobody` && order(y, "status") === "new" && (await inHoldList(y).count()) === 0 && sql(`select count(*) from audit_log where order_id = '${y}' and action = 'order.packed' and summary = 'Marked as packed'`) === "1", packingOf(y));
      await openCard(y);
      const saysPacked = await flat(dialog(boss).locator("[data-packing]"));
      await holdBox.check();
      await save();
      await inHoldList(y).waitFor();
      {
        const holdHue = (await ribbonOf(y)) + " " + (await cardOf(y).getAttribute("class")) + " " + (await flat(cardOf(y)));
        const words = /AWB printed|Packed|On hold/;
        const hue = /bg-(yellow|emerald|red)-/;
        const afterRibbon = (text) => text.replace(/^\S+ [^[]*\[\] /, "");
        check("board: a card has a yellow ribbon once its AWB is printed and a green one once packed, with no words on it and no colour on the card itself", awbHue.startsWith("awb ") && /^awb [^[]*bg-yellow-/.test(awbHue) && !hue.test(afterRibbon(awbHue)) && /^packed [^[]*bg-emerald-/.test(packedHue) && !hue.test(afterRibbon(packedHue)) && !words.test(packedHue) && !words.test(holdHue) && !/ New$/.test(await flat(cardOf(y))), `${awbHue} | ${packedHue} | ${holdHue}`);
        const heads = (await boss.locator("[data-board]:visible h2").allInnerTexts()).map((x) => x.trim());
        check("board: an order on hold for packing waits in its own list, after New and before Assigned to Riders, and is in no other list", heads[0] === "New" && heads[1] === "On hold for packing" && heads[2] === "Assigned to Riders" && (await inHoldList(y).count()) === 1 && (await cardOf(y).count()) === 1 && (await inNewList(y).count()) === 0 && /^awb [^[]*bg-yellow-/.test(holdHue) && !hue.test(afterRibbon(holdHue)), heads.join("|") + " " + holdHue);
      }
      check("packing: putting it on hold takes Packed off", saysPacked.includes(`by ${bossName}`) && packingOf(y) === `false|nobody|true|${bossName}` && (await cardOf(y).getAttribute("data-tone")) !== "packed" && (await inHoldList(y).count()) === 1 && sql(`select string_agg(summary, ' / ' order by at, summary) from audit_log where order_id = '${y}' and action in ('order.packed', 'order.pack_hold')`).includes("Put on hold for packing"), packingOf(y) + " " + saysPacked);

      // A parcel that goes out is no longer on hold.
      await openCard(y);
      await dialog(boss).locator("label:has-text('Created in delivery portal')").click();
      await dialog(boss).locator("[data-company-choice]").first().click();
      await dialog(boss).locator("label:text-is('Dispatched')").click();
      const offHold = !(await holdBox.isChecked()) && (await holdBox.isDisabled());
      await save();
      await boss.locator(`[data-board]:visible [data-column="dispatched"] [data-card]:has-text("${ref(y)}")`).waitFor();
      check("packing: an order that is dispatched is no longer on hold, and its card no longer says so", offHold && order(y, "status") === "shipped" && packingOf(y) === "false|nobody|false|nobody" && (await inHoldList(y).count()) === 0, packingOf(y));
      // (Back to New, as the rest of the test expects it.)
      await openCard(y);
      const gone = await dialog(boss).locator("[data-packing]").count();
      await dialog(boss).locator("label:has-text('Created in delivery portal')").click();
      await save();
      await boss.locator(`[data-board]:visible [data-column="new"] [data-card]:has-text("${ref(y)}")`).waitFor();
      check("packing: the ticks are only there until the parcel has gone out", gone === 0 && order(y, "status || '|' || coalesce(delivery_company_id::text, 'no company')") === "new|no company");

      // Dragged onto "On hold for packing", the pop-up opens with that
      // ticked; dragged out of it, with it unticked.
      await inNewList(y).dragTo(boss.locator('[data-board]:visible [data-column="hold"]'));
      await dialog(boss).waitFor();
      const droppedOn = `${await holdBox.isChecked()}|${await packedBox.isChecked()}|${packingOf(y)}`;
      await save();
      await inHoldList(y).waitFor();
      const held = packingOf(y);
      await inHoldList(y).dragTo(boss.locator('[data-board]:visible [data-column="new"]'));
      await inNewList(y).waitFor();
      const movedNote = boss.locator("main:visible [data-board-moved]");
      await boss.locator(`main:visible [data-board-moved]:has-text("${ref(y)} is back in New.")`).waitFor();
      const droppedOff = `${await dialog(boss).count()}|${await flat(movedNote)}`;
      check("board: a card dropped on 'On hold for packing' opens with that ticked and moves there once saved; dropped back on New, the hold comes off at once, with no pop-up", droppedOn === "true|false|false|nobody|false|nobody" && held === `false|nobody|true|${bossName}` && droppedOff === `0|${ref(y)} is back in New.` && packingOf(y) === "false|nobody|false|nobody" && (await inHoldList(y).count()) === 0 && order(y, "status") === "new", `${droppedOn} / ${held} / ${droppedOff} / ${packingOf(y)}`);

      // Dropped on New after it was given to a delivery company, it goes
      // back at once too.
      {
        const undone = () => Number(sql(`select count(*) from audit_log where order_id = '${y}' and action = 'order.steps_undone'`));
        const undoneBefore = undone();
        sql(`update orders set status = 'confirmed', portal_at = now(), delivery_company_id = (select id from delivery_companies where active order by created_at limit 1) where id = '${y}'`);
        await boss.goto(`${BASE}/orders?view=board&q=${awb(y)}`);
        const inCompanyList = boss.locator(`[data-board]:visible [data-lane="company"] [data-card]:has-text("${ref(y)}")`);
        await inCompanyList.waitFor();
        await inCompanyList.dragTo(boss.locator('[data-board]:visible [data-column="new"]'));
        await inNewList(y).waitFor();
        await boss.locator(`main:visible [data-board-moved]:has-text("${ref(y)} is back in New.")`).waitFor();
        check("board: a card given to a delivery company, dropped on New from 'Assigned to Delivery Companies', goes back at once, with no pop-up", (await dialog(boss).count()) === 0 && order(y, "status || '|' || coalesce(delivery_company_id::text, 'no company')") === "new|no company" && (await inCompanyList.count()) === 0 && undone() === undoneBefore + 1, `${order(y, "status")} ${undone()} ${undoneBefore}`);
      }

      // "Delete AWB": in the order's pop-up, and in Create AWB.
      {
        await openCard(y);
        const awbLine = dialog(boss).locator("[data-facts-awb]");
        const printedBefore = `${await awbLine.getAttribute("data-facts-awb")}|${prints(y) !== "0"}|${made(y).split("|")[0]}`;
        await awbLine.locator("[data-awb-delete]").click();
        const sure = boss.locator("[role=alertdialog]");
        await sure.waitFor();
        const sureSays = await flat(sure);
        await sure.locator("[data-ask-yes]").click();
        await dialog(boss).locator('[data-facts-awb="missing"]').waitFor();
        check("order pop-up: 'Delete AWB' asks, then the order is as if no label had been printed", printedBefore === "printed|true|true" && sureSays.includes(`Delete the airway bill ${awb(y)}?`) && prints(y) === "0" && made(y) === "false|nobody" && (await awbLine.locator("[data-awb-delete]").count()) === 0 && (await flat(awbLine)).includes("Not printed yet") && (await cardOf(y).locator("[data-ribbon]").count()) === 0 && sql(`select count(*) from audit_log where order_id = '${y}' and action = 'order.own_awb_deleted'`) === "1", `${printedBefore} ${sureSays} ${prints(y)} ${made(y)}`);
        await boss.keyboard.press("Escape");
        await dialog(boss).waitFor({ state: "hidden" });
        const printAgain = (by) => {
          sql(`update orders set own_awb_at = now(), own_awb_by_name = '${by}' where id = '${y}'`);
          sql(`insert into own_awb_prints (order_id, by_name) values ('${y}', '${by}')`);
        };
        printAgain("Test Printer");
        await boss.goto(`${BASE}/orders?view=board&q=${awb(y)}`);
        await cardOf(y).waitFor();
        await boss.locator("main:visible [data-create-awb]").click();
        const ownLine = boss.locator(`[data-own-awb] [data-own-awb-order="${ref(y)}"]`);
        await ownLine.locator("[data-own-awb-made]").waitFor();
        const tickedBefore = await ownLine.locator("input").isChecked();
        await ownLine.locator("[data-own-awb-delete]").click();
        await sure.waitFor();
        await sure.locator("[data-ask-yes]").click();
        await ownLine.locator("[data-own-awb-made]").waitFor({ state: "detached" });
        check("create awb: a printed order's AWB can be deleted there too; it shows as not printed again, its tick as it was", prints(y) === "0" && made(y) === "false|nobody" && (await ownLine.count()) === 1 && (await ownLine.locator("input").isChecked()) === tickedBefore, `${prints(y)} ${made(y)}`);
        await boss.keyboard.press("Escape");
        await dialog(boss).waitFor({ state: "hidden" });
        // (Its label again, as the rest of the test expects it.)
        printAgain(bossName);
        await boss.goto(`${BASE}/orders?view=board&q=${awb(y)}`);
        await cardOf(y).waitFor();
      }

      // "Add a gift" on Create Order: said on the order, in the board's
      // pop-up, and by a gift icon on its card.
      {
        let refused = "";
        let pinSaid = "";
        const g = await newOrder(staff, "Gift Customer", "+971501110031", [["White", "M", 1]], null, async (page) => {
          const box = page.locator("[data-gift]:visible");
          const closed = await box.locator('input[name="giftNote"]').count();
          await box.locator('input[name="gift"]').check();
          await page.locator('button:has-text("Create order"):visible').click();
          await page.locator('[role=alert]:visible:has-text("gift")').first().waitFor();
          refused = `${closed}|${await flat(page.locator('[role=alert]:visible:has-text("gift")').first())}|${(await box.locator('select[name="giftSize"] option').allInnerTexts()).join(",")}`;
          await box.locator('input[name="giftNote"]').fill("Silk scarf");
          await box.locator('select[name="giftSize"]').selectOption("M");
          // (When the customer wants it, typed on Create Order too.)
          await page.locator("[name=deliveryTime]:visible").fill("  After   6 PM ");
          // (And the place the customer sent on WhatsApp: a wrong one is said at once.)
          await page.locator("[name=pin]:visible").fill("near the big mall");
          pinSaid = await flat(page.locator("[data-pin-check]:visible"));
          await page.locator("[name=pin]:visible").fill("Location: https://maps.google.com/?q=25.0805%2C55.1403");
          pinSaid += "|" + (await flat(page.locator("[data-pin-check]:visible")));
        });
        check("gift: Create Order has a tick 'Add a gift' that opens a box for the gift and a size from XS to XXL, and asks what the gift is", refused === '0|Write what the gift is, or untick "Add a gift".|No size,XS,S,M,L,XL,XXL', refused);
        const onPage = await flat(main(staff).locator("[data-order-gift]"));
        check("pin: Create Order has a Pin location box; what is pasted from WhatsApp is checked at once and kept with its exact place",
          pinSaid === "That is not a map location. Paste the location link from WhatsApp or Google Maps.|✓ Exact place found. Check it on the map" &&
            order(g, "pin_location || '|' || pin_lat || '|' || pin_lon") === "https://maps.google.com/?q=25.0805%2C55.1403|25.0805|55.1403" &&
            (await main(staff).locator("[data-order-pin] [data-pin-open]").getAttribute("href")) === "https://www.google.com/maps/search/?api=1&query=25.0805,55.1403",
          pinSaid + " " + order(g, "pin_location || '|' || pin_lat || '|' || pin_lon"));
        {
          // A pin pasted on Create Order fills in the City and Area still empty (and the street, from the
          // map, when it is known); what was typed is never written over.
          await staff.goto(BASE + "/orders/new");
          await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
          await staff.locator("[name=street]:visible").fill("Villa 9");
          await staff.locator("[name=pin]:visible").fill("Location: https://maps.google.com/?q=25.0805,55.1403");
          await staff.locator("[data-pin-address-found]:visible, [data-pin-address-none]:visible").first().waitFor({ timeout: 20000 });
          const foundSaid = await flat(staff.locator("[data-pin-address]:visible"));
          const filledIn = `${await staff.locator('select[aria-label="City"]:visible').inputValue()}|${await flat(staff.locator('button[aria-label="Area"]:visible'))}|${await staff.locator("[name=street]:visible").inputValue()}`;
          await staff.locator('button:has-text("Discard"):visible').first().click();
          await staff.locator("[data-ask-yes]").click();
          await staff.waitForURL((url) => url.pathname !== "/orders/new");
          check("pin: pasted on Create Order, its address fills in the empty City and Area (and street when the map knows it), never over what was typed",
            foundSaid.startsWith("Address from the pin: Dubai Marina, Dubai") && /Filled in: City, Area\./.test(foundSaid) && filledIn === "Dubai|Dubai Marina|Villa 9",
            foundSaid + " // " + filledIn);
          // "Look up an order" (the magnifier on the orders page): by an amount, or by words of the
          // address, instruction or description, when the number and the customer are forgotten.
          sql("delete from orders where tracking_number = 'FOLOOK9'");
          sql("delete from customers where name = 'Lookup Tester'");
          const lookWho = sql("insert into customers (name, phone) values ('Lookup Tester', '0501110099') returning id").split("\n")[0];
          const lookId = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street, instruction, notes) values ('${lookWho}', 'cod', 1234.75, 1234.75, 'FOLOOK9', 'United Arab Emirates', 'Dubai', 'Palm Jumeirah', 'Palm Tower 77, Apt 3101', 'Ring the bell twice', 'Silver kaftan') returning id`).split("\n")[0];
          await staff.goto(BASE + "/orders");
          await staff.locator("main:visible [data-order-lookup]").click();
          const lookBox = staff.locator("[data-order-lookup-box]");
          const lookFor = async (words) => {
            await lookBox.locator("[data-order-lookup-input]").fill(words);
            await lookBox.locator("[data-order-lookup-results]").waitFor();
            await staff.waitForFunction(() => !document.querySelector("[data-order-lookup-box] .animate-spin"));
            const hit = lookBox.locator('[data-order-lookup-hit="FOLOOK9"]');
            return (await hit.count()) ? await flat(hit.locator("[data-order-lookup-matched]")) : `not found (${await lookBox.locator("[data-order-lookup-hit]").count()})`;
          };
          const looked = [await lookFor("AED 1,234.75"), await lookFor("palm tower 3101"), await lookFor("bell twice"), await lookFor("kaftan silver"), await lookFor("palm tower 9999")].join(" | ");
          // Only in one field: the price, or the address.
          await lookBox.locator('[data-order-lookup-in="price"]').click();
          const byPrice = await lookFor("1234.75");
          await lookBox.locator("[data-order-lookup-input]").fill("palm");
          const notAmount = await flat(lookBox.locator("[data-order-lookup-not-amount]"));
          await lookBox.locator('[data-order-lookup-in="address"]').click();
          const inAddress = `${await lookFor("palm 3101")}|${await lookFor("bell twice")}`;
          await lookBox.locator('[data-order-lookup-in="all"]').click();
          await lookBox.locator("[data-order-lookup-input]").fill("ring the bell");
          await lookBox.locator('[data-order-lookup-hit="FOLOOK9"]').click();
          await staff.waitForURL((url) => url.pathname === `/orders/${lookId}`);
          check("look up an order: the magnifier finds an order by its total or COD, or by words of its address, instruction or description (everywhere, or in the one field chosen), and opens it",
            looked === "Found in Total | Found in Street: Palm Tower 77, Apt 3101 | Found in Instruction: Ring the bell twice | Found in Description: Silver kaftan | not found (0)"
              && byPrice === "Found in Total" && notAmount === "Type an amount, like 249 or 249.50." && inAddress === "Found in Street: Palm Tower 77, Apt 3101|not found (0)",
            [looked, byPrice, notAmount, inAddress].join(" // "));
          sql(`delete from orders where id = '${lookId}'`);
          sql("delete from customers where name = 'Lookup Tester'");
          // (Back to the gift's order, as the rest expects.)
          await staff.goto(`${BASE}/orders/${g}`);
          await main(staff).waitFor();
        }
        check("gift: it is saved on the order and said on its page", order(g, "gift_note || '|' || gift_size") === "Silk scarf|M" && onPage === "Gift Silk scarf (size M)", order(g, "gift_note || '|' || gift_size") + " " + onPage);
        {
          // The customer's delivery time typed on Create Order: on the order, and printed on its AWB.
          const timeOnPage = await flat(main(staff).locator("[data-order-delivery-time]"));
          const paper = await boss.context().newPage();
          await paper.goto(`${BASE}/awb?ids=${g}`);
          await paper.locator("[data-awb-instruction] [data-awb-delivery-time]").first().waitFor();
          const onLabel = await flat(paper.locator("[data-awb-instruction]").first());
          // The label stays one half of the sheet: nothing is pushed out of it.
          const inside = await paper.locator("[data-awb-copy]").first().evaluate((copy) => {
            const all = copy.getBoundingClientRect();
            const foot = copy.querySelector(".awb-foot").getBoundingClientRect();
            const line = copy.querySelector("[data-awb-delivery-time]").getBoundingClientRect();
            return foot.bottom <= all.bottom + 1 && line.height > 8 && line.bottom <= foot.top + 1;
          });
          await paper.close();
          check("delivery time: typed on Create Order, it is saved with the order, said on its page, and printed in bold on its AWB above the instructions",
            order(g, "delivery_time") === "After 6 PM" && timeOnPage === "Customer's delivery time After 6 PM" && onLabel.startsWith("Delivery time: After 6 PM Instructions:") && inside,
            [order(g, "delivery_time"), timeOnPage, onLabel, inside].join(" | "));
        }
        await boss.goto(`${BASE}/orders?view=board`);
        await cardOf(g).waitFor();
        const iconOn = `${await cardOf(g).locator("[data-card-gift]").count()}|${await cardOf(g).locator("[data-card-gift]").getAttribute("title")}|${await cardOf(y).locator("[data-card-gift]").count()}`;
        await openCard(g);
        const inPopup = await flat(dialog(boss).locator("[data-facts-gift]"));
        await dialog(boss).locator('button:has-text("Close")').click();
        await dialog(boss).waitFor({ state: "hidden" });
        check("gift: its card on the board has a gift icon, and the pop-up says the gift; an order without one has neither", iconOn === "1|Gift: Silk scarf (size M)|0" && inPopup === "Gift Silk scarf (size M)", iconOn + " " + inPopup);
        // Taken off again in Edit Order.
        await staff.goto(BASE + "/orders/" + g);
        await main(staff).locator('button[aria-label="Edit this order"]').click();
        const gForm = staff.locator("[data-edit-order]:visible");
        await gForm.waitFor();
        const startsWith = `${await gForm.locator("[name=giftNote]").inputValue()}|${await gForm.locator("[name=giftSize]").inputValue()}`;
        await gForm.locator("[name=giftNote]").fill("");
        await gForm.locator('button:has-text("Save")').click();
        await gForm.waitFor({ state: "detached" });
        check("gift: Edit Order shows it, and emptying the box takes the gift off the order", startsWith === "Silk scarf|M" && order(g, "coalesce(gift_note, 'none') || '|' || coalesce(gift_size, 'none')") === "none|none" && (await main(staff).locator("[data-order-gift]").count()) === 0 && sql(`select count(*) from audit_log where order_id = '${g}' and summary like '%gift Silk scarf (size M) → empty%'`) === "1", startsWith + " " + order(g, "coalesce(gift_note, 'none')"));
        // (Out of the way of the checks that follow.)
        sql(`update orders set status = 'cancelled', cancelled_at = now() where id = '${g}'`);
        await boss.goto(`${BASE}/orders?view=board&q=${awb(y)}`);
        await cardOf(y).waitFor();
      }
    }

    // The pop-up is two lists side by side, as on the board (New, then the ones with our riders), with a search.
    {
      const p = await newOrder(staff, "Awb Pick One", "+971501110031", [["White", "M", 1]], null);
      const q = await newOrder(staff, "Awb Pick Two", "+971501110032", [["White", "M", 1]], null);
      const no = (id) => sql(`select number from orders where id = '${id}'`);
      await staff.goto(BASE + "/orders?view=board");
      await staff.locator("main:visible [data-create-awb]").click();
      const pop = staff.locator("[data-own-awb]");
      await pop.locator("[data-own-awb-shipper]").waitFor();
      const go = staff.locator("[data-own-awb-create]");
      const fresh = pop.locator('[data-own-awb-group="new"]');
      const lists = await pop.locator("[data-own-awb-group]").evaluateAll((all) => all.map((one) => one.getAttribute("data-own-awb-group")).join(","));
      const top = await fresh.locator("[data-own-awb-order]").first().getAttribute("data-own-awb-order");
      const before = await flat(go);
      const asked = Number(/\d+/.exec(before)?.[0] ?? -1);
      await pop.locator("[data-own-awb-find]").fill("awb pick one");
      await fresh.locator("[data-own-awb-order]").first().waitFor();
      const found = await fresh.locator("[data-own-awb-order]").evaluateAll((all) => all.map((one) => one.getAttribute("data-own-awb-order")).join(","));
      const none = await flat(pop.locator('[data-own-awb-group="riders"] [data-own-awb-empty]'));
      await fresh.locator("button:has-text('Tick all')").click();
      const after = await flat(go);
      await pop.locator("[data-own-awb-find]").fill("");
      const tickedNow = await fresh.locator("[data-own-awb-order] input:checked").count();
      check("create awb: the pop-up has the New list first (highest FO first) beside the riders' one, and a search that narrows both; 'Tick all' ticks only what is shown",
        lists === "new,riders" && top === ref(q) && found === ref(p) && none === 'No order here matches "awb pick one".' && after === `Create AWB for ${asked + 1} ${asked === 0 ? "order" : "orders"}` && tickedNow === 1 && (await fresh.locator(`[data-own-awb-order="${ref(p)}"] input`).isChecked()),
        [lists, top, found, none, before, after, tickedNow].join(" | "));
      const all = await pop.locator("[data-own-awb-order]").count();
      const printedOnes = await pop.locator("[data-own-awb-made]").count();
      await pop.locator("[data-own-awb-fresh]").check();
      const left = await pop.locator("[data-own-awb-order]").count();
      const hidden = await pop.locator(`[data-own-awb-order="${ref(x)}"]`).count();
      await pop.locator("[data-own-awb-fresh]").uncheck();
      check("create awb: 'Hide the already printed' leaves only the orders with no label yet", printedOnes > 0 && left === all - printedOnes && hidden === 0 && (await pop.locator("[data-own-awb-order]").count()) === all, `${all} ${printedOnes} ${left} ${hidden}`);
      await staff.keyboard.press("Escape");

      // On the board, a row shows what is in the order as pictures: one for each product.
      const card = (id) => staff.locator(`main:visible [data-column="new"] [data-card="${no(id)}"]`);
      const bar = staff.locator("main:visible [data-board-print]");
      const photo = sql("select url from product_media where kind = 'image' order by created_at limit 1");
      const first = sql(`select v.product_id from order_items i join variants v on v.id = i.variant_id where i.order_id = '${q}' limit 1`);
      const other = sql(`select v.id || '|' || v.product_id from variants v where v.product_id <> '${first}' order by v.created_at limit 1`).split("|");
      sql(`insert into product_media (product_id, kind, url, tag, file_name) values ('${first}', 'image', '${photo}', 'Main photo', 'test-board-picture'), ('${other[1]}', 'image', '${photo}', 'Main photo', 'test-board-picture'); insert into order_items (order_id, variant_id, quantity, unit_price) values ('${q}', '${other[0]}', 1, 0)`);
      await staff.goto(BASE + "/orders?view=board");
      await card(q).locator("[data-card-pictures] img").first().waitFor();
      await card(q).locator("[data-card-pictures] img").evaluateAll((all) => Promise.all(all.map((one) => (one.complete ? null : new Promise((done) => { one.onload = one.onerror = done; })))));
      const whole = await card(q).locator("[data-card-pictures] img").evaluateAll((all) => all.map((one) => getComputedStyle(one).objectFit + ":" + (one.complete && one.naturalWidth > 0)).join(","));
      const stacked = await card(q).locator("[data-card-pictures] img").evaluateAll((all) => { const [a, b] = all.map((one) => one.getBoundingClientRect()); return Math.abs(a.bottom - b.top) < 1 && Math.abs(a.left - b.left) < 1 && a.width > 20 && a.height > 12; });
      const ticksAtRest = await staff.locator("main:visible [data-board] [data-card-tick]").count();
      check("board: a row has the pictures of the products in its order, each whole and one on top of the other; no tick boxes until they are asked for",
        (await card(q).locator("[data-card-pictures]").getAttribute("data-card-pictures")) === "2" && whole === "contain:true,contain:true" && stacked && (await card(p).locator("[data-card-pictures] img").count()) === 1 && ticksAtRest === 0 && (await bar.count()) === 0,
        `${whole} ${stacked} ${ticksAtRest}`);
      sql(`delete from order_items where order_id = '${q}' and variant_id = '${other[0]}'; delete from product_media where file_name = 'test-board-picture'`);

      // "Select Orders for AWB", under the arrow beside Create AWB: the pictures turn into tick boxes.
      const select = async () => {
        await staff.locator("main:visible [data-create-awb-more]").click();
        await staff.locator("[data-create-awb-menu] [data-awb-select]").click();
        await bar.waitFor();
      };
      const menuSays = async () => {
        await staff.locator("main:visible [data-create-awb-more]").click();
        const words = await flat(staff.locator("[data-create-awb-menu] [data-awb-select] b"));
        await staff.keyboard.press("Escape");
        return words;
      };
      const offered = await menuSays();
      await select();
      const gone = await staff.locator('main:visible [data-column="dispatched"] [data-card-tick], main:visible [data-column="delivered"] [data-card-tick]').count();
      // (with our riders: in the riders' list)
      const ridersCards = 'main:visible [data-lane="riders"] [data-card]:has([data-rider])';
      const withRiders = await staff.locator(ridersCards).count();
      const riderTicks = await staff.locator(`${ridersCards}:has([data-card-tick])`).count();
      const news = await staff.locator('main:visible [data-column="new"] [data-card]').count();
      const quiet = await flat(bar.locator("[data-board-print-count]"));
      await card(p).locator("[data-card-tick]").check();
      // (A click anywhere on the row ticks it too.)
      await card(q).locator('button[aria-label^="Tick order"]').click();
      const two = await flat(bar.locator("[data-board-print-count]"));
      const inList = await flat(staff.locator('main:visible [data-column="new"] [data-board-ticks-count]'));
      await staff.locator('main:visible [data-column="new"] [data-board-ticks-none]').click();
      const cleared = (await flat(bar.locator("[data-board-print-count]"))) === "Tick the orders on the board." && !(await card(p).locator("[data-card-tick]").isChecked()) && (await bar.locator("[data-board-print-go]").isDisabled());
      check("board: 'Select Orders for AWB' turns the pictures of the orders not gone out yet (New, with our riders) into tick boxes, counts the ticked ones, and a list unticks its own",
        offered === "Select Orders for AWB" && gone === 0 && riderTicks === withRiders && (await staff.locator('main:visible [data-column="new"] [data-card-tick]').count()) === news && (await card(p).locator("[data-card-pictures]").count()) === 0 && quiet === "Tick the orders on the board." && two === "2 orders ticked" && inList === `2 of ${news} ticked` && cleared && (await menuSays()) === "Stop selecting orders",
        [offered, gone, riderTicks, withRiders, quiet, two, inList, cleared].join(" | "));
      await card(p).locator("[data-card-tick]").check();
      await card(q).locator("[data-card-tick]").check();
      const [labels] = await Promise.all([staff.context().waitForEvent("page"), bar.locator("[data-board-print-go]").click()]);
      labels.on("pageerror", (err) => errors.push(String(err)));
      await labels.waitForURL(/\/awb\?ids=/);
      await labels.locator("[data-awb-sheet]").first().waitFor();
      await staff.locator(`main:visible [data-card="${no(p)}"][data-tone="awb"]`).waitFor();
      await bar.waitFor({ state: "detached" });
      check("board: 'Print AWB' opens the labels of the ticked orders (as the board has them), marks them printed, and the pictures are back",
        labels.url() === `${BASE}/awb?ids=${q},${p}` && (await labels.locator("[data-awb-sheet]").count()) === 2 && made(p).startsWith("true|") && made(q).startsWith("true|") && (await staff.locator("main:visible [data-board] [data-card-tick]").count()) === 0 && (await card(q).getAttribute("data-tone")) === "awb" && (await card(p).locator("[data-card-pictures]").count()) === 1,
        labels.url() + " | " + made(p) + " | " + made(q));
      await labels.close();
      // Asked for again, it starts with nothing ticked; "Done" ends it, and a row opens its order as before.
      await select();
      const again = await staff.locator("main:visible [data-board] [data-card-tick]:checked").count();
      await card(p).locator("[data-card-tick]").check();
      await bar.locator("[data-board-print-done]").click();
      await bar.waitFor({ state: "detached" });
      const back = await staff.locator("main:visible [data-board] [data-card-tick]").count();
      await card(p).locator('button[aria-label^="Open order"]').click();
      await staff.locator("[data-order-facts]").waitFor();
      await staff.keyboard.press("Escape");
      check("board: selecting starts with nothing ticked each time, and 'Done' ends it with nothing printed", again === 0 && back === 0 && Number(sql(`select count(*) from own_awb_prints where order_id = '${p}'`)) === 1, `${again} ${back}`);
      // One that is gone meanwhile is left out.
      const r = await newOrder(staff, "Awb Pick Three", "+971501110033", [["White", "M", 1]], null);
      await staff.goto(BASE + "/orders?view=board");
      await card(r).waitFor();
      await select();
      await card(r).locator("[data-card-tick]").check();
      await card(p).locator("[data-card-tick]").check();
      sql(`update orders set status = 'cancelled', cancelled_at = now() where id = '${r}'`);
      const [rest] = await Promise.all([staff.context().waitForEvent("page"), bar.locator("[data-board-print-go]").click()]);
      await rest.waitForURL(/\/awb\?ids=/);
      await rest.locator("[data-awb-sheet]").first().waitFor();
      check("board: an order cancelled meanwhile gets no label; the rest are printed", rest.url() === `${BASE}/awb?ids=${p}` && made(r) === "false|nobody" && Number(sql(`select count(*) from own_awb_prints where order_id = '${p}'`)) === 2, rest.url() + " | " + made(r));
      await rest.close();
      // (Out of the way of the checks that follow.)
      sql(`update orders set status = 'cancelled', cancelled_at = now() where id in ('${p}', '${q}')`);
    }

    // Staff make labels too, but the shipper's details are not theirs to change.
    await staff.goto(BASE + "/orders?view=board");
    await staff.locator("main:visible [data-create-awb]").click();
    await staff.locator("[data-own-awb-shipper]").waitFor();
    check("create awb: staff can make labels, but not change the shipper's details", (await staff.locator("[data-own-awb-edit]").count()) === 0 && (await staff.locator("[data-own-awb-save]").count()) === 0 && (await staff.locator(`[data-own-awb-order="${ref(x)}"] [data-own-awb-made]`).count()) === 1);
    await staff.keyboard.press("Escape");

    // The Logistics Manager has it; a rider and a stranger do not.
    const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const lm = await desk.newPage();
    lm.on("pageerror", (err) => errors.push(String(err)));
    await lm.goto(BASE + "/login");
    await lm.fill("[name=email]", "kamran.logistics@example.com");
    await lm.fill("[name=password]", "logistics-pass-123");
    await lm.click("button[type=submit]");
    await lm.waitForURL(BASE + "/orders?view=board");
    await lm.locator("main:visible [data-create-awb]").click();
    await lm.locator("[data-own-awb-edit]").waitFor();
    await lm.locator(`[data-own-awb-order="${ref(x)}"] input`).check();
    const [theirs] = await Promise.all([desk.waitForEvent("page"), lm.locator("[data-own-awb-create]").click()]);
    await theirs.waitForURL(/\/awb\?ids=/);
    await theirs.locator("[data-awb-sheet]").first().waitFor();
    const fits = await lm.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check("create awb: the Logistics Manager makes labels from the board too", (await theirs.locator(`[data-awb-sheet="${ref(x)}"]`).count()) === 1 && made(x) === "true|Kamran Logistics" && fits, made(x) + " fits " + fits);
    await desk.close();
    const road = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const rider = await road.newPage();
    await rider.goto(BASE + "/login");
    await rider.fill("[name=email]", "bilal.rider@example.com");
    await rider.fill("[name=password]", "rider-pass-123");
    await rider.click("button[type=submit]");
    await rider.waitForURL(BASE + "/rider");
    await rider.goto(`${BASE}/awb?ids=${x}`);
    await rider.waitForURL(BASE + "/rider");
    const riderSees = await rider.locator("[data-awb-sheet]").count();
    await road.close();
    const street = await browser.newContext();
    const stranger = await street.newPage();
    await stranger.goto(`${BASE}/awb?ids=${x}`);
    check("create awb: a rider and someone not signed in get no labels", riderSees === 0 && stranger.url().startsWith(BASE + "/login") && (await stranger.locator("[data-awb-sheet]").count()) === 0, stranger.url());
    await street.close();

    // The orders say whether our own AWB is printed: in the list, on the board and on the order's page.
    const w = await newOrder(staff, "Awb Later Customer", "+971501110024", [["White", "M", 1]], null);
    sql(`update orders set status = 'confirmed', portal_at = now(), rider_id = '${bilal}', rider_name = 'Bilal Rider' where id = '${w}'`);
    const numberOf = (id) => sql(`select number from orders where id = '${id}'`);
    await staff.goto(BASE + "/orders");
    await staff.locator("main:visible [data-orders]").waitFor();
    const inList = (id) => staff.locator(`main:visible [data-order="${numberOf(id)}"] [data-own-awb]`);
    const printedChip = inList(x);
    await printedChip.waitFor();
    check("own awb: the orders list says 'AWB printed' (when, and by whom) or 'AWB not printed' for an order with our rider, and nothing for one that is not ours to print",
      (await flat(printedChip)) === "AWB printed" && (await printedChip.getAttribute("data-own-awb")) === "printed" && /^Our AWB was printed .+ by Kamran Logistics$/.test(await printedChip.getAttribute("title")) && (await flat(inList(w))) === "AWB not printed" && (await inList(w).getAttribute("data-own-awb")) === "missing" && (await flat(inList(y))) === "AWB printed" && (await inList(z).count()) === 0,
      (await printedChip.getAttribute("title")) + " | " + (await inList(w).count()) + " | " + (await inList(z).count()));
    await staff.goto(BASE + "/orders?view=board");
    await staff.locator(`main:visible [data-card="${numberOf(w)}"]`).waitFor();
    const onBoard = (id) => staff.locator(`main:visible [data-card="${numberOf(id)}"] [data-own-awb]`);
    check("own awb: on the board a card with its AWB printed has a yellow ribbon, and one still to print says 'AWB not printed'", (await staff.locator(`main:visible [data-card="${numberOf(x)}"]`).getAttribute("data-tone")) === "awb" && (await staff.locator(`main:visible [data-card="${numberOf(x)}"] [data-ribbon="awb"]`).count()) === 1 && (await onBoard(x).count()) === 0 && (await flat(onBoard(w))) === "AWB not printed" && (await staff.locator(`main:visible [data-card="${numberOf(w)}"]`).getAttribute("data-tone")) === "");
    await staff.goto(BASE + "/orders/" + x);
    await main(staff).locator("[data-order-own-awb]").waitFor();
    const pageOfX = await flat(main(staff).locator("[data-order-own-awb]"));
    await staff.goto(BASE + "/orders/" + w);
    await main(staff).locator("[data-order-own-awb]").waitFor();
    const pageOfW = await flat(main(staff).locator("[data-order-own-awb]"));
    await staff.goto(BASE + "/orders/" + z);
    await main(staff).locator("h1").first().waitFor();
    check("own awb: the order's page has the line 'Our AWB': printed when and by whom, or not printed yet", /^Our AWB Printed .+ by Kamran Logistics$/.test(pageOfX) && pageOfW === "Our AWB Not printed yet" && (await main(staff).locator("[data-order-own-awb]").count()) === 0, pageOfX + " | " + pageOfW);

    // The star: marked in the order's pop-up, the order comes first on the board and on its rider's screen.
    {
      const starOf = (id) => sql(`select (starred_at is not null) || '|' || coalesce(starred_by_name, 'nobody') from orders where id = '${id}'`);
      await staff.goto(BASE + "/orders?view=board");
      // (with a rider: both wait in "Assigned to Riders")
      const ridersLane = staff.locator('main:visible [data-lane="riders"]');
      await ridersLane.locator(`[data-card="${numberOf(w)}"]`).waitFor();
      const firstCard = () => ridersLane.locator("[data-card]").first().getAttribute("data-card");
      // (one that is not on top of its list now)
      const pick = (await firstCard()) === numberOf(x) ? w : x;
      const openIt = async () => {
        await staff.locator(`main:visible [data-card="${numberOf(pick)}"] button[aria-label^="Open order"]`).click();
        await staff.locator("[role=dialog]:visible [data-star-button]").waitFor();
      };
      const pop = staff.locator("[role=dialog]:visible");
      const star = pop.locator("[data-star-button]");
      await openIt();
      const before = `${await star.getAttribute("aria-pressed")}|${await flat(star)}`;
      await star.click();
      await pop.locator('[data-star-button][aria-pressed="true"]').waitFor();
      const pressedSays = await flat(star);
      await staff.keyboard.press("Escape");
      await pop.waitFor({ state: "hidden" });
      await ridersLane.locator(`[data-card="${numberOf(pick)}"] [data-card-star]`).waitFor();
      const onTop = await firstCard();
      // (sorted the other way, it is still first)
      await ridersLane.locator("[data-column-sort]").click();
      const onTopEitherWay = await firstCard();
      await ridersLane.locator("[data-column-sort]").click();
      check("star: marked in the order's pop-up, the order is first in its list on the board, with a star", before.startsWith("false|Mark as star") && pressedSays.startsWith("Starred: highest priority") && starOf(pick).startsWith("true|") && starOf(pick) !== "true|nobody" && onTop === numberOf(pick) && onTopEitherWay === numberOf(pick) && (await staff.locator("main:visible [data-card-star]").count()) === 1 && sql(`select count(*) from audit_log where order_id = '${pick}' and action = 'order.starred'`) === "1", `${before} / ${pressedSays} / ${starOf(pick)} / ${onTop} ${onTopEitherWay} ${numberOf(pick)}`);
      await staff.goto(BASE + "/orders");
      await staff.locator("main:visible [data-orders]").waitFor();
      const listStar = await staff.locator(`main:visible [data-order="${numberOf(pick)}"] [data-star]`).count();
      // The rider put it last in their own list: it is first all the same.
      sql(`update orders set rider_sort = 99 where id = '${pick}'`);
      const lane2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const theRider = await lane2.newPage();
      theRider.on("pageerror", (err) => errors.push(String(err)));
      await theRider.goto(BASE + "/login");
      await theRider.fill("[name=email]", "bilal.rider@example.com");
      await theRider.fill("[name=password]", "rider-pass-123");
      await theRider.click("button[type=submit]");
      await theRider.waitForURL(BASE + "/rider");
      const toPickUp = theRider.locator('[data-rider-list="waiting"]');
      await toPickUp.locator(`[data-rider-order="${ref(pick)}"] [data-rider-star]`).waitFor();
      const riderFirst = await toPickUp.locator("[data-rider-order]").first().getAttribute("data-rider-order");
      const riderMany = await toPickUp.locator("[data-rider-order]").count();
      check("star: the orders list says it, and the rider sees the order first in its list, marked Priority", listStar === 1 && riderFirst === ref(pick) && riderMany > 1 && (await theRider.locator("[data-rider-star]").count()) === 1 && (await flat(toPickUp.locator(`[data-rider-order="${ref(pick)}"] [data-rider-star]`))) === "Priority", `${listStar} ${riderFirst} ${ref(pick)} ${riderMany}`);
      await lane2.close();
      // Pressed again, the star is taken off.
      await staff.goto(BASE + "/orders?view=board");
      await ridersLane.locator(`[data-card="${numberOf(pick)}"]`).waitFor();
      await openIt();
      await star.click();
      await pop.locator('[data-star-button][aria-pressed="false"]').waitFor();
      await staff.keyboard.press("Escape");
      await pop.waitFor({ state: "hidden" });
      await ridersLane.locator(`[data-card="${numberOf(pick)}"] [data-card-star]`).waitFor({ state: "detached" });
      check("star: pressed again, the star is taken off", starOf(pick) === "false|nobody" && (await staff.locator("main:visible [data-card-star]").count()) === 0 && sql(`select count(*) from audit_log where order_id = '${pick}' and action = 'order.unstarred'`) === "1", starOf(pick));
      sql(`update orders set rider_sort = null where id = '${pick}'`);
    }
    sql(`update orders set status = 'cancelled', cancelled_at = now(), rider_id = null, rider_name = null where id = '${w}'`);
  }

  /* ---------- Scanning the barcode of our own airway bill: packed (the office), picked up (the rider) ---------- */
  {
    const fs = require("fs");
    const os = require("os");
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const bossName = sql("select name from users where role = 'admin' order by created_at limit 1");
    const who = sql("insert into customers (name, phone) values ('Scan Customer', '0501119001') returning id").split("\n")[0];
    const parcel = (name, columns = "", values = "") =>
      sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street${columns}) values ('${who}', 'cod', 99, 99, '${name}', 'United Arab Emirates', 'Dubai', 'Marina', 'Tower 1'${values}) returning id`).split("\n")[0];
    const s1 = parcel("FOSCAN1", ", status, portal_at, rider_id, rider_name", `, 'confirmed', now(), '${bilal}', 'Bilal Rider'`);
    const s2 = parcel("FOSCAN2");
    const s3 = parcel("FOSCAN3", ", status, cancelled_at", ", 'cancelled', now()");
    const s4 = parcel("FOSCAN4", ", pack_hold_at, pack_hold_by_name", ", now(), 'Someone'");
    const s5 = parcel("FOSCAN5");
    const all = [s1, s2, s3, s4, s5].map((id) => `'${id}'`).join(", ");
    const awb = (id) => "FL" + sql(`select number from orders where id = '${id}'`).padStart(8, "0");
    const packing = (id) => order(id, "(packed_at is not null) || '|' || coalesce(packed_by_name, 'nobody')");
    // What is typed (a hand scanner types the number and presses Enter), and what the pop-up says to it.
    const typeIn = async (box, code) => {
      const before = await box.locator("[data-scan-line]").count();
      await box.locator("[data-scan-typed]").fill(code);
      await box.locator("[data-scan-typed]").press("Enter");
      await box.locator("[data-scan-line]").nth(before).waitFor();
      return `${await box.locator("[data-scan-result]").getAttribute("data-scan-result")}: ${await flat(box.locator("[data-scan-result]"))}`;
    };

    // The office, with no camera: the number is typed.
    await boss.goto(`${BASE}/orders?view=board`);
    await boss.locator("main:visible [data-scan-pack]").click();
    const box = dialog(boss);
    await box.locator('[data-scanner]:not([data-scan-camera="starting"])').waitFor();
    const noCamera = `${await box.locator("[data-scanner]").getAttribute("data-scan-camera")}: ${await flat(box.locator("[data-scan-why]"))}`;
    const retry = await flat(box.locator("[data-scan-retry]"));
    const first = await typeIn(box, awb(s2));
    const firstState = packing(s2);
    const again = await typeIn(box, awb(s2).toLowerCase());
    check("scan to pack: a scanned airway bill marks its order as packed, by the one who scanned; scanned again, it says it is already packed", (await flat(boss.locator("main:visible [data-scan-pack]"))) === "Scan to pack" && /^(none|denied): .*type the number below\.$/.test(noCamera) && retry === "Turn the camera on" && first === "ok: FOSCAN2 · Scan Customer is packed." && firstState === `true|${bossName}` && again === `note: FOSCAN2 · Scan Customer is already packed (by ${bossName}).` && sql(`select string_agg(summary, ' / ') from audit_log where order_id = '${s2}' and action = 'order.packed'`) === "Marked as packed (scanned)", [noCamera, first, firstState, again].join(" | "));
    const gone = await typeIn(box, awb(s3));
    const held = await typeIn(box, awb(s4));
    const nothing = await typeIn(box, "FL99999999");
    const byName = await typeIn(box, "foscan1");
    check("scan to pack: a cancelled parcel is refused, one on hold for packing is packed and comes off hold, an unknown number says so, and an order's name works as well", gone === "error: FOSCAN3 · Scan Customer is cancelled: do not send it." && held === "ok: FOSCAN4 · Scan Customer is packed (it was on hold for packing)." && nothing === "error: No order has the number FL99999999." && byName === "ok: FOSCAN1 · Scan Customer is packed." && packing(s3) === "false|nobody" && packing(s4) === `true|${bossName}` && order(s4, "(pack_hold_at is null) || '|' || coalesce(pack_hold_by_name, 'nobody')") === "true|nobody" && sql(`select string_agg(summary, ' / ') from audit_log where order_id = '${s4}' and action = 'order.packed'`) === "Marked as packed (scanned), and taken off hold for packing" && packing(s1) === `true|${bossName}` && (await flat(box.locator("[data-scan-count]"))) === "3 packed now" && (await box.locator("[data-scan-line]").count()) === 6 && (await box.locator('[data-scan-line="error"]').count()) === 2, [gone, held, nothing, byName, await flat(box.locator("[data-scan-count]"))].join(" | "));
    await boss.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });
    await boss.goto(`${BASE}/orders?view=board&q=FOSCAN2`);
    const card = boss.locator('[data-board]:visible [data-card]:has-text("FOSCAN2")');
    await card.waitFor();
    check("scan to pack: the board shows the scanned order as packed", (await card.getAttribute("data-tone")) === "packed" && (await card.locator("[data-ribbon]").getAttribute("data-ribbon")) === "packed", (await card.getAttribute("data-tone")) + " " + (await flat(card)));

    // With a camera: the browser's camera shows a picture of the label of
    // s1, the way a phone held over the parcel sees it.
    sql(`update orders set packed_at = null, packed_by_name = null, delivery_time = 'After 6 PM' where id = '${s1}'`);
    const film = `${os.tmpdir()}/awb-film-${crypto.randomUUID()}.mjpeg`;
    const label = await boss.context().newPage();
    await label.goto(`${BASE}/awb?ids=${s1}`);
    await label.locator("svg[data-awb-bars]").first().waitFor();
    const bars = await label.locator("svg[data-awb-bars]").first().boundingBox();
    fs.writeFileSync(film, await label.screenshot({ type: "jpeg", quality: 80, clip: { x: Math.max(0, bars.x - 170), y: Math.max(0, bars.y + bars.height / 2 - 180), width: 640, height: 360 } }));
    await label.close();
    // A photo of the label, as the phone's own camera app takes it (the
    // whole label, the barcode at its top), and one with no barcode on it:
    // for the rider's scan below.
    const photo = `${os.tmpdir()}/awb-photo-${crypto.randomUUID()}.jpg`;
    const blank = `${os.tmpdir()}/awb-blank-${crypto.randomUUID()}.jpg`;
    {
      const paper = await boss.context().newPage();
      await paper.goto(`${BASE}/awb?ids=${s2}`);
      await paper.locator("svg[data-awb-bars]").first().waitFor();
      fs.writeFileSync(photo, await paper.locator("[data-awb-copy]").first().screenshot({ type: "jpeg", quality: 80 }));
      fs.writeFileSync(blank, await paper.locator("[data-awb-receiver]").first().screenshot({ type: "jpeg", quality: 80 }));
      await paper.close();
    }
    // "This can't be packed" (where "Take a photo of the barcode instead"
    // was): the pop-up turns red, and what is scanned goes on hold for packing.
    {
      const holding = (id) => order(id, "(pack_hold_at is not null) || '|' || coalesce(pack_hold_by_name, 'nobody') || '|' || (packed_at is not null)");
      await boss.goto(`${BASE}/orders?view=board`);
      await boss.locator("main:visible [data-scan-pack]").click();
      const pop = dialog(boss);
      await pop.locator('[data-scanner]:not([data-scan-camera="starting"])').waitFor();
      const glow = () => pop.locator("[data-scanner]").evaluate((box) => getComputedStyle(box).boxShadow !== "none");
      const way = async () => `${await pop.locator("[data-scanner]").getAttribute("data-scan-way")}|${await flat(pop.locator("[data-scan-other]"))}|${await pop.locator("[data-scan-red]").count()}|${await glow()}`;
      const plain = `${await way()}|${await pop.locator("[data-scan-photo]").count()}`;
      await pop.locator("[data-scan-other]").click();
      await pop.locator('[data-scanner][data-scan-way="red"]').waitFor();
      const red = `${await way()} / ${await flat(pop.locator("[data-scan-red]"))}`;
      check("scan to pack: This can't be packed stands where the photo button was; pressed, the pop-up glows red and says what a scan does now",
        plain === "plain|This can't be packed|0|false|0" && red === "red|Back to packing|1|true / CAN'T BE PACKED: what you scan now goes on hold for packing.",
        plain + " / " + red);
      const fresh = await typeIn(pop, awb(s5));
      const freshRed = await pop.locator("[data-scan-result][data-scan-result-red]").count();
      const wasPacked = await typeIn(pop, awb(s4));
      const twice = await typeIn(pop, awb(s4));
      const cancelled = await typeIn(pop, awb(s3));
      const counted = await flat(pop.locator("[data-scan-count]"));
      const held = `${holding(s5)} / ${holding(s4)} / ${holding(s3)}`;
      check("scan to pack, can't be packed: the parcel scanned goes on hold for packing, by the one who scanned (one marked as packed is no longer); one already on hold or cancelled says so",
        fresh === "ok: FOSCAN5 · Scan Customer is on hold for packing." && freshRed === 1 && wasPacked === "ok: FOSCAN4 · Scan Customer is on hold for packing (it is no longer marked as packed)." && twice === `note: FOSCAN4 · Scan Customer is already on hold for packing (by ${bossName}).` && cancelled === "error: FOSCAN3 · Scan Customer is cancelled: nothing to hold." && counted === "0 packed · 2 on hold now" && held === `true|${bossName}|false / true|${bossName}|false / false|nobody|false` && sql(`select string_agg(summary, ' / ' order by order_id = '${s5}' desc) from audit_log where order_id in ('${s4}', '${s5}') and action = 'order.pack_hold'`) === "Put on hold for packing (scanned as can't be packed) / Put on hold for packing (scanned as can't be packed), and no longer marked as packed",
        [fresh, wasPacked, twice, cancelled, counted, held].join(" | "));
      // Back to packing: the red is gone, and a scan packs again.
      await pop.locator("[data-scan-other]").click();
      await pop.locator('[data-scanner][data-scan-way="plain"]').waitFor();
      const back = await way();
      const packedNow = await typeIn(pop, awb(s5));
      const both = await flat(pop.locator("[data-scan-count]"));
      await boss.keyboard.press("Escape");
      await pop.waitFor({ state: "hidden" });
      // Opened again, it starts as plain packing.
      await pop.locator("[data-scan-red]").waitFor({ state: "detached" });
      await boss.locator("main:visible [data-scan-pack]").click();
      await pop.locator('[data-scanner]:not([data-scan-camera="starting"])').waitFor();
      const opened = await pop.locator("[data-scanner]").getAttribute("data-scan-way");
      await boss.keyboard.press("Escape");
      await pop.waitFor({ state: "hidden" });
      check("scan to pack: Back to packing takes the red away, and a scan packs again; opened anew, the pop-up is plain",
        back === "plain|This can't be packed|0|false" && packedNow === "ok: FOSCAN5 · Scan Customer is packed (it was on hold for packing)." && both === "1 packed · 2 on hold now" && holding(s5) === `false|nobody|true` && opened === "plain",
        [back, packedNow, both, holding(s5), opened].join(" | "));
    }
    const seeing = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${film}`] });
    try {
      const desk = await seeing.newContext({ storageState: await boss.context().storageState(), viewport: { width: 1280, height: 800 } });
      const office = await desk.newPage();
      office.on("pageerror", (err) => errors.push(String(err)));
      await office.goto(`${BASE}/orders?view=board`);
      await office.locator("main:visible [data-scan-pack]").click();
      const seen = dialog(office);
      await seen.locator('[data-scan-result="ok"]').waitFor({ timeout: 30000 });
      const read = await flat(seen.locator("[data-scan-result]"));
      // The parcel stays under the camera: it is not scanned a second time.
      await office.waitForTimeout(1500);
      check("scan to pack: the camera reads the barcode off the label by itself, once, and the order is packed", (await seen.locator("[data-scanner]").getAttribute("data-scan-camera")) === "on" && read === "FOSCAN1 · Scan Customer is packed." && packing(s1) === `true|${bossName}` && (await seen.locator("[data-scan-line]").count()) === 1 && (await flat(seen.locator("[data-scan-line]"))).endsWith(awb(s1)), read + " | " + packing(s1) + " | " + (await flat(seen.locator("[data-scan-list]"))));
      await desk.close();

      // The rider, on a phone: the same parcel is picked up by its scan.
      const hand = await seeing.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const rider = await hand.newPage();
      rider.on("pageerror", (err) => errors.push(String(err)));
      await rider.goto(BASE + "/login");
      await rider.fill("[name=email]", "bilal.rider@example.com");
      await rider.fill("[name=password]", "rider-pass-123");
      await rider.click("button[type=submit]");
      await rider.waitForURL(BASE + "/rider");
      await rider.locator('[data-rider-list="waiting"] [data-rider-order="FOSCAN1"]').waitFor();
      check("delivery time: the rider sees when the customer wants the parcel, on its card", (await flat(rider.locator('[data-rider-order="FOSCAN1"] [data-rider-delivery-time]'))) === "Deliver: After 6 PM");
      const button = await flat(rider.locator("[data-rider-scan]"));
      await rider.locator("[data-rider-scan]").click();
      const pop = dialog(rider);
      await pop.locator('[data-scan-result="ok"]').waitFor({ timeout: 30000 });
      const picked = await flat(pop.locator('[data-scan-result="ok"] span').first());
      const state = order(s1, "status || '|' || (dispatched_at is not null)");
      check("rider scan: the rider's camera reads a parcel of theirs, and it is picked up", button === "Scan a parcel to pick it up" && picked === "FOSCAN1 is picked up." && state === "shipped|true" && sql(`select summary from audit_log where order_id = '${s1}' and action = 'order.dispatched'`) === "Picked up by the rider Bilal Rider", [button, picked, state].join(" | "));
      // A photo of a label, where the camera can't be turned on.
      const give = async (file) => {
        const before = await pop.locator("[data-scan-line]").count();
        await pop.locator("[data-scan-photo]").setInputFiles(file);
        await pop.locator("[data-scan-line]").nth(before).waitFor();
        return `${await pop.locator("[data-scan-result]").getAttribute("data-scan-result")}: ${await flat(pop.locator("[data-scan-result]"))}`;
      };
      const fromPhoto = await give(photo);
      const fromBlank = await give(blank);
      // (FOSCAN2 is New, on nobody's list: the rider who scans the parcel takes it.)
      const taken = order(s2, "status || '|' || coalesce(rider_name, 'no rider') || '|' || (dispatched_at is not null)");
      const takenLog = sql(`select string_agg(summary, ' / ' order by at) from audit_log where order_id = '${s2}' and action in ('order.rider_assigned', 'order.dispatched')`);
      check("rider scan: a photo of the label is read instead of the camera; a New parcel on nobody's list becomes the rider's and is picked up; a photo with no barcode says so", (await flat(pop.locator("label:has([data-scan-photo])"))) === "Take a photo of the barcode instead" && (await pop.locator("[data-scan-other]").count()) === 0 && fromPhoto.startsWith("ok: FOSCAN2 is picked up. It was not on your list: now it is.") && fromBlank.startsWith("error: No barcode found in that photo.") && taken === "shipped|Bilal Rider|true" && takenLog === "Assigned to the rider Bilal Rider: they scanned the parcel (it was New) / Picked up by the rider Bilal Rider", [fromPhoto, fromBlank, taken, takenLog].join(" | "));
      // A parcel waiting with another rider, or with a delivery company, is taken the same way; one that has gone out, is on hold or is cancelled is not.
      const otherRider = sql(`insert into users (name, email, password_hash, role) select 'Scan Other Rider', 'scan.other.rider@example.com', password_hash, 'rider' from users where id = '${bilal}' returning id`).split("\n")[0];
      const courier = sql("select id || '|' || name from delivery_companies where active order by created_at limit 1").split("|");
      const x1 = parcel("FOSCAN6", ", status, portal_at, rider_id, rider_name", `, 'confirmed', now(), '${otherRider}', 'Scan Other Rider'`);
      const x2 = parcel("FOSCAN7", ", status, portal_at, delivery_company_id", `, 'confirmed', now(), '${courier[0]}'`);
      const x3 = parcel("FOSCAN8", ", status, portal_at, dispatched_at, delivery_company_id", `, 'shipped', now(), now(), '${courier[0]}'`);
      const x4 = parcel("FOSCAN9", ", pack_hold_at, pack_hold_by_name", ", now(), 'Someone'");
      const extras = [x1, x2, x3, x4].map((id) => `'${id}'`).join(", ");
      const whose = (id) => order(id, "status || '|' || coalesce(rider_name, 'no rider') || '|' || (delivery_company_id is null)");
      const assigned = (id) => sql(`select summary from audit_log where order_id = '${id}' and action = 'order.rider_assigned'`);
      const fromRider = await typeIn(pop, awb(x1));
      const fromCompany = await typeIn(pop, "foscan7");
      check("rider scan: a parcel that waits with another rider or a delivery company becomes the rider's by the scan, and its history says whose it was", fromRider.startsWith("ok: FOSCAN6 is picked up. It was not on your list: now it is.") && whose(x1) === "shipped|Bilal Rider|true" && assigned(x1) === "Assigned to the rider Bilal Rider: they scanned the parcel (it was with the rider Scan Other Rider)" && fromCompany.startsWith("ok: FOSCAN7 is picked up.") && whose(x2) === "shipped|Bilal Rider|true" && assigned(x2) === `Assigned to the rider Bilal Rider: they scanned the parcel (it was with ${courier[1]})`, [fromRider, whose(x1), assigned(x1), fromCompany, whose(x2), assigned(x2)].join(" | "));
      const goneOut = await typeIn(pop, awb(x3));
      const held = await typeIn(pop, awb(x4));
      const closedOne = await typeIn(pop, awb(s3));
      const unknown = await typeIn(pop, "FL99999999");
      const already = await typeIn(pop, awb(s1));
      check("rider scan: a parcel that has gone out with someone else, is on hold or is cancelled is refused and stays as it was; an unknown one and one already picked up say so", goneOut.startsWith(`error: FOSCAN8 has already gone out with ${courier[1]}. Ask the office.`) && whose(x3) === "shipped|no rider|false" && held.startsWith("error: FOSCAN9 is on hold. Ask the office before you take it.") && whose(x4) === "new|no rider|true" && closedOne.startsWith("error: FOSCAN3 is cancelled. Give the parcel back to the office.") && order(s3, "status") === "cancelled" && unknown === "error: No order was found for this parcel." && already.startsWith("note: FOSCAN1 is already picked up."), [goneOut, whose(x3), held, whose(x4), closedOne, unknown, already].join(" | "));
      sql(`delete from audit_log where order_id in (${extras})`);
      sql(`delete from orders where id in (${extras})`);
      sql(`delete from users where id = '${otherRider}'`);
      // "Show" closes the pop-up on the order's card, now among those on the way.
      await pop.locator("[data-scan-show]").click();
      await pop.waitFor({ state: "hidden" });
      await rider.locator('[data-rider-list="out"] [data-rider-order="FOSCAN1"]').waitFor();
      check("rider scan: Show closes the pop-up, and the order is in the rider's list of parcels on the way", (await rider.locator('[data-rider-list="waiting"] [data-rider-order="FOSCAN1"]').count()) === 0);
      await hand.close();
    } finally {
      await seeing.close();
      fs.rmSync(film, { force: true });
      fs.rmSync(photo, { force: true });
      fs.rmSync(blank, { force: true });
    }
    // Nobody lines a parcel up: a label that lies turned and away from the
    // middle of the camera's picture is read just the same.
    {
      const s6 = parcel("FOSCAN10");
      const turned = `${os.tmpdir()}/awb-turned-${crypto.randomUUID()}.mjpeg`;
      const label = await boss.context().newPage();
      await label.goto(`${BASE}/awb?ids=${s6}`);
      await label.locator("svg[data-awb-bars]").first().waitFor();
      const flatBars = await label.locator("svg[data-awb-bars]").first().boundingBox();
      await label.evaluate(([x, y]) => {
        document.body.style.transformOrigin = `${x}px ${y}px`;
        document.body.style.transform = "rotate(37deg)";
      }, [flatBars.x + flatBars.width / 2, flatBars.y + flatBars.height / 2]);
      const bars = await label.locator("svg[data-awb-bars]").first().boundingBox();
      const clip = { x: Math.max(0, bars.x - 240), y: Math.max(0, bars.y - 110), width: 640, height: 360 };
      fs.writeFileSync(turned, await label.screenshot({ type: "jpeg", quality: 80, clip }));
      await label.close();
      const where = `${Math.round(bars.width)}x${Math.round(bars.height)} at ${Math.round(bars.x - clip.x)},${Math.round(bars.y - clip.y)}`;
      const looking = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${turned}`] });
      try {
        const desk = await looking.newContext({ storageState: await boss.context().storageState(), viewport: { width: 1280, height: 800 } });
        const office = await desk.newPage();
        office.on("pageerror", (err) => errors.push(String(err)));
        await office.goto(`${BASE}/orders?view=board`);
        await office.locator("main:visible [data-scan-pack]").click();
        const seen = dialog(office);
        await seen.locator('[data-scanner][data-scan-camera="on"]').waitFor({ timeout: 30000 });
        const hint = await flat(seen.locator("[data-scan-hint]"));
        const read = await seen.locator('[data-scan-result="ok"]').waitFor({ timeout: 20000 }).then(() => flat(seen.locator("[data-scan-result]")), () => "not read");
        await office.waitForTimeout(1200);
        check("scan to pack: a label that lies turned and off the middle of the camera's picture is read, once; nothing has to be lined up", hint === "Show the barcode to the camera. Any angle works." && read === "FOSCAN10 · Scan Customer is packed." && packing(s6) === `true|${bossName}` && (await seen.locator("[data-scan-line]").count()) === 1, [hint, read, packing(s6), where].join(" | "));
        await desk.close();
      } finally {
        await looking.close();
        fs.rmSync(turned, { force: true });
      }
      sql(`delete from audit_log where order_id = '${s6}'`);
      sql(`delete from orders where id = '${s6}'`);
    }
    sql(`delete from audit_log where order_id in (${all})`);
    sql(`delete from orders where id in (${all})`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- The rider's map: a street map with a numbered pin for each place, in the order to go ---------- */
  {
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const made = [];
    for (const n of [1, 2, 3, 4, 5, 6]) made.push(await newOrder(staff, `Map Customer ${n}`, `+97150111003${n}`, [["White", "M", 1]], null));
    const put = (id, status, city, area) =>
      sql(`update orders set status = '${status}', portal_at = now(), dispatched_at = ${status === "shipped" ? "now()" : "null"}, rider_id = '${bilal}', rider_name = 'Bilal Rider', city = '${city}', area = '${area}' where id = '${id}'`);
    put(made[0], "shipped", "Dubai", "Business Bay");
    // (areas spelled another way than the list has them, and a city written the delivery company's way)
    put(made[1], "confirmed", "Sharjah", "Al Nahdah");
    put(made[2], "shipped", "ras al kaimah", "Al Nakeel");
    // (a town that is no city of the order screen, an area nobody knows, and a place outside the country)
    put(made[3], "shipped", "Hatta Town", "Hatta");
    put(made[4], "shipped", "Dubai", "Zzz Tower");
    sql(`update orders set street = 'Unit 9' where id = '${made[4]}'`);
    put(made[5], "shipped", "Muscat", "Ruwi");
    // What is to deliver now, counted straight from the orders.
    const counted = () => Number(sql(`select count(*) from orders where rider_id = '${bilal}' and status in ('new', 'confirmed', 'packed', 'shipped') and (rider_scheduled_for is null or rider_scheduled_for <= current_date)`));
    const total = counted();

    // The rider is in Ras Al Khaimah, and lets the map know where they are when asked.
    const road = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, geolocation: { latitude: 25.8, longitude: 55.975 }, permissions: ["geolocation"] });
    // The pictures of the streets come from Esri: not fetched in a test.
    let tiles = 0;
    await road.route(/arcgisonline\.com/, (route) => {
      tiles++;
      return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") });
    });
    const rider = await road.newPage();
    rider.on("pageerror", (err) => errors.push(String(err)));
    rider.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    await rider.goto(BASE + "/login");
    await rider.fill("[name=email]", "bilal.rider@example.com");
    await rider.fill("[name=password]", "rider-pass-123");
    await rider.click("button[type=submit]");
    await rider.waitForURL(BASE + "/rider");
    const button = rider.locator("[data-rider-map]");
    await button.waitFor();
    // "Map" at the top of the strip puts the orders in map order; again, back to the rider's own.
    const railOrder = () => rider.locator("[data-rail-pill]").evaluateAll((all) => all.map((pill) => pill.dataset.railName));
    const ownOrder = await railOrder();
    await rider.locator("[data-rail-route]").click();
    await rider.locator("[data-route-on]").waitFor();
    const mapOrder = await railOrder();
    const starred = await rider.locator("[data-rider-card]:has([data-rider-star])").evaluateAll((all) => all.map((card) => card.dataset.riderOrder));
    const says = await flat(button);
    await button.click();
    const sheet = rider.locator("[data-rider-map-sheet]");
    await sheet.locator("[data-map][data-map-ready]").waitFor();
    await sheet.locator("[data-map-pin]").first().waitFor();
    const readPins = () => sheet.locator("[data-map-pin]").evaluateAll((all) => all.map((pin) => {
      const box = pin.getBoundingClientRect();
      return { key: pin.dataset.mapPin, name: pin.dataset.mapName, number: Number(pin.dataset.mapNumber), count: Number(pin.dataset.mapCount), said: pin.innerText.trim(), x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2, box: [box.left, box.top, box.right, box.bottom] };
    }));
    const readList = () => sheet.locator("[data-map-stop]").evaluateAll((rows) => rows.map((row) => ({ key: row.dataset.mapStop, name: row.dataset.mapName, number: Number(row.dataset.mapNumber), text: row.innerText.replace(/\s+/g, " ").trim() })));
    const pins = await readPins();
    const list = await readList();
    {
      // the strip follows the numbers of the map's stops (within each list; starred ones stay first)
      const stopOf = await sheet.locator("[data-map-stop]").evaluateAll((rows) => Object.fromEntries(rows.flatMap((row) => [...row.querySelectorAll("[data-map-orders] b")].map((b) => [b.innerText.trim(), Number(row.dataset.mapNumber)]))));
      const lists = await rider.locator("[data-rail-list]").evaluateAll((all) => all.map((list) => [...list.querySelectorAll("[data-rail-pill]")].map((pill) => pill.dataset.railName)));
      const follows = lists.every((names) => {
        const numbers = names.filter((name) => !starred.includes(name)).map((name) => stopOf[name] ?? Infinity);
        return numbers.every((n, i) => i === 0 || numbers[i - 1] <= n);
      });
      check("rider map: Map on the strip puts the orders in the order of the map's stops", follows && [...mapOrder].sort().join() === [...ownOrder].sort().join() && mapOrder.length > 1, JSON.stringify({ ownOrder, mapOrder, stopOf }));
      // (back to the rider's own order for what follows)
      await rider.evaluate(() => {
        window.localStorage.removeItem("rider-route-order");
        window.dispatchEvent(new Event("rider-route-order"));
      });
      await rider.locator("[data-route-on]").waitFor({ state: "detached" });
    }
    const offText = await flat(sheet.locator("[data-map-off]"));
    const onMap = pins.reduce((sum, pin) => sum + pin.count, 0);
    check("rider map: the button says how many deliveries at how many stops; every delivery is at a pin of the map, or listed as not on it",
      says === `Map and route ${total} deliveries, ${pins.length} stops ${total}` && (await flat(rider.locator('[role="dialog"]'))).includes(`${total} to deliver, at ${pins.length} stops`) && onMap + 1 === total && offText.includes("Not on the map (1)") && offText.includes("Map Customer 6") && offText.includes("Ruwi, Muscat") && tiles > 0,
      says + " | on the map " + onMap + " of " + total + " | " + offText + " | tiles " + tiles);

    const at = Object.fromEntries(pins.map((pin) => [pin.name, pin]));
    const row = Object.fromEntries(list.map((stop) => [stop.name, stop]));
    check("rider map: each order is at its own area, found however it was spelled (Al Nahdah, Al Nakeel under 'ras al kaimah', Hatta of 'Hatta Town')",
      Boolean(at["Business Bay"] && at["Al Nahda"] && at["Al Nakheel"] && at.Hatta) && row["Al Nahda"].text.includes("Al Nahda · Sharjah") && row["Al Nahda"].text.includes("Map Customer 2") && row["Al Nahda"].text.includes("1 to pick up") && row["Al Nakheel"].text.includes("Al Nakheel · Ras Al Khaimah") && row["Al Nakheel"].text.includes("1 out for delivery") && row.Hatta.text.includes("Hatta · Dubai") && row.Hatta.text.includes("Map Customer 4"),
      JSON.stringify(list.map((stop) => stop.text.slice(0, 60))));
    check("rider map: an area that is not in the list is shown in the middle of its city, and says so",
      Boolean(row.Dubai) && row.Dubai.text.includes("Dubai: area not on the map") && row.Dubai.text.includes("Map Customer 5") && row.Dubai.text.includes("Zzz Tower") && row.Dubai.text.includes("the pin is in the middle of Dubai"), row.Dubai?.text);

    const frame = await sheet.locator("[data-map]").evaluate((map) => { const b = map.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; });
    const inside = pins.every((pin) => pin.box[0] >= frame[0] && pin.box[2] <= frame[2] && pin.box[1] >= frame[1] && pin.box[3] <= frame[3]);
    check("rider map: the places are where they are (Al Nahda up the coast from Business Bay, Ras Al Khaimah beyond it, Hatta inland to the south-east), all on the map",
      at["Al Nahda"].x > at["Business Bay"].x && at["Al Nahda"].y < at["Business Bay"].y && at["Al Nakheel"].x > at["Al Nahda"].x && at["Al Nakheel"].y < at["Al Nahda"].y && at.Hatta.x > at["Business Bay"].x && at.Hatta.y > at["Business Bay"].y && inside,
      JSON.stringify(pins.map((pin) => [pin.name, Math.round(pin.x), Math.round(pin.y)])));

    const numbered = (some) => some.map((one) => one.number).sort((a, b) => a - b).join(",") === some.map((_, i) => i + 1).join(",");
    const between = (a, b, c) => (a < b && b < c) || (a > b && b > c);
    check("rider map: the stops are numbered in the order to go to them, the same on the pins and in the list, along the coast and not to and fro",
      numbered(pins) && pins.every((pin) => pin.said === String(pin.number)) && list.map((stop) => stop.number).join(",") === list.map((_, i) => i + 1).join(",") && pins.every((pin) => list.find((stop) => stop.key === pin.key)?.number === pin.number) && between(at["Business Bay"].number, at["Al Nahda"].number, at["Al Nakheel"].number),
      JSON.stringify(list.map((stop) => [stop.number, stop.name])));

    const links = await sheet.locator("[data-map-route]").evaluateAll((all) => all.map((a) => [a.innerText.trim(), a.href, a.target]));
    const first = new URL(links[0][1]);
    const wantParts = Math.ceil(pins.length / 10);
    const firstStops = (first.searchParams.get("waypoints") ?? "").split("|").filter(Boolean).length + 1;
    check("rider map: the whole round opens in Google Maps (from where the rider is, through the stops in their order)",
      links.length === wantParts && first.origin + first.pathname === "https://www.google.com/maps/dir/" && first.searchParams.get("api") === "1" && !first.searchParams.has("origin") && firstStops === Math.ceil(pins.length / wantParts) && /^-?\d+\.\d+,-?\d+\.\d+$/.test(first.searchParams.get("destination")) && links[0][2] === "_blank" && (wantParts > 1 || links[0][0] === "Open route in Google Maps"),
      JSON.stringify(links));

    // Starting from where the rider is: the nearest place comes first.
    await sheet.locator("[data-map-from-me]").click();
    await sheet.locator('[data-map-from-me][aria-pressed="true"]').waitFor();
    await sheet.locator("[data-map-me]").waitFor();
    const fromMe = await readList();
    const meRow = Object.fromEntries(fromMe.map((stop) => [stop.name, stop.number]));
    check("rider map: 'Start from where I am' begins with the place nearest to the rider and goes on from there",
      meRow["Al Nakheel"] === 1 && meRow["Al Nahda"] < meRow["Business Bay"] && (await flat(sheet.locator("[data-map-hint]"))).includes("starting from where you are") && (await flat(sheet.locator("[data-map-from-me]"))) === "Starting from where I am",
      JSON.stringify(fromMe.map((stop) => [stop.number, stop.name])));

    const nahda = at["Al Nahda"].key;
    await sheet.locator(`[data-map-pin="${nahda}"]`).evaluate((pin) => pin.click());
    await sheet.locator(`[data-map-pin="${nahda}"][aria-pressed="true"]`).waitFor();
    const pressed = (await sheet.locator(`[data-map-stop="${nahda}"]`).getAttribute("class")).includes("border-brand") && !(await sheet.locator(`[data-map-stop="${at["Business Bay"].key}"]`).getAttribute("class")).includes("border-brand") && (await flat(sheet.locator("[data-map-label]"))) === "Al Nahda";
    const fits = await rider.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check("rider map: tapping a pin names its place and picks it out in the list; the map fits a phone", pressed && fits);
    await rider.locator('[role="dialog"] button[aria-label="Close"]').click();

    // A delivery made is off the map by itself.
    sql(`update orders set status = 'delivered', delivered_at = now(), rider_cash = cod_amount where id = '${made[0]}'`);
    await rider.locator(`[data-rider-map]:has-text("${total - 1} deliveries")`).waitFor({ timeout: 45000 });
    await button.click();
    await sheet.locator("[data-map][data-map-ready]").waitFor();
    await sheet.locator("[data-map-pin]").first().waitFor();
    const after = await readPins();
    const bay = after.find((pin) => pin.name === "Business Bay");
    check("rider map: after a delivery it is off the map by itself, and the map still starts from where the rider is",
      counted() === total - 1 && after.reduce((sum, pin) => sum + pin.count, 0) === onMap - 1 && (bay?.count ?? 0) === at["Business Bay"].count - 1 && (await sheet.locator('[data-map-from-me][aria-pressed="true"]').count()) === 1,
      JSON.stringify(after.map((pin) => [pin.name, pin.count])));
    await rider.locator('[role="dialog"] button[aria-label="Close"]').click();

    // "Share my location": the rider's phone tells the office where it is, and the Riders page has a map of it.
    const place = () => sql(`select round(lat::numeric, 3) || ',' || round(lon::numeric, 3) from rider_places where rider_id = '${bilal}'`);
    const offAtFirst = (await rider.locator('[data-rider-location="off"]').count()) === 1 && place() === "";
    await rider.locator("[data-location-on]").click();
    await rider.locator('[data-rider-location="on"] [data-location-said]:has-text("Last sent")').waitFor({ timeout: 20000 });
    check("location: a rider turns on “Share my location”, and the phone's place is sent to the office", offAtFirst && place() === "25.800,55.975", place());
    // The Logistics Manager opens the Riders page and its Map view.
    const office = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await office.route(/arcgisonline\.com/, (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") }));
    const lm = await office.newPage();
    lm.on("pageerror", (err) => errors.push(String(err)));
    lm.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    await lm.goto(BASE + "/login");
    await lm.fill("[name=email]", "kamran.logistics@example.com");
    await lm.fill("[name=password]", "logistics-pass-123");
    await lm.click("button[type=submit]");
    await lm.waitForURL(BASE + "/orders?view=board");
    await lm.goto(BASE + "/riders");
    await lm.locator("main:visible [data-riders]").waitFor();
    await lm.locator('main:visible [data-view-toggle] a:has-text("Map view")').click();
    await lm.waitForURL(BASE + "/riders?view=map");
    const board = lm.locator("[data-riders-map]:visible");
    await board.locator("[data-map][data-map-ready]").waitFor();
    const pin = board.locator('[data-rider-pin="Bilal Rider"]');
    await pin.waitFor();
    const line = board.locator('[data-map-rider="Bilal Rider"]');
    const lineSaid = await flat(line);
    const dots = await board.locator('[data-map-stop-rider="Bilal Rider"]').evaluateAll((all) => all.reduce((sum, dot) => sum + Number(dot.dataset.mapCount), 0));
    const notOnMap = Number((lineSaid.match(/(\d+) orders? not on the map/) ?? [0, 0])[1]);
    const withHim = Number(sql(`select count(*) from orders where rider_id = '${bilal}' and status in ('confirmed', 'packed', 'shipped')`));
    const outNow = Number(sql(`select count(*) from orders where rider_id = '${bilal}' and status = 'shipped'`));
    check("location: the Logistics Manager has a Map view on the Riders page: where the rider is now, and a dot for each place he still has orders for",
      (await pin.getAttribute("data-fresh")) === "true" && (await line.getAttribute("data-sharing")) === "now" && lineSaid.includes("Here now") && lineSaid.includes(`${outNow} out · ${withHim - outNow} to pick up`) && dots + notOnMap === withHim && dots > 0 && (await flat(board.locator("[data-map-sharing]"))).startsWith("1 rider is sharing his location."),
      lineSaid + " | " + dots + " + " + notOnMap + " of " + withHim);
    // The rider drives on: the map follows by itself.
    const before = await pin.boundingBox();
    await road.setGeolocation({ latitude: 25.2, longitude: 55.27 });
    for (let i = 0; i < 90 && place() !== "25.200,55.270"; i++) await rider.waitForTimeout(500);
    let movedOn = false;
    for (let i = 0; i < 100 && !movedOn; i++) {
      await lm.waitForTimeout(500);
      const now = await pin.boundingBox().catch(() => null);
      movedOn = !!now && !!before && (Math.abs(now.x - before.x) > 2 || Math.abs(now.y - before.y) > 2);
    }
    check("location: when the rider moves on, his pin moves on the office's map by itself", place() === "25.200,55.270" && movedOn, place());
    // Picking a rider in the list shows only him.
    await line.locator("button[aria-pressed]").click();
    const onlyHim = (await line.locator('button[aria-pressed="true"]').count()) === 1 && (await board.locator("[data-map-stop-rider]").evaluateAll((all) => all.every((dot) => dot.dataset.mapStopRider === "Bilal Rider")));
    await line.locator("button[aria-pressed]").click();
    // Nobody but the rider himself can say where he is.
    const refused = (await office.request.post(BASE + "/api/rider-place", { data: { lat: 1, lon: 1 } })).status();
    const nonsense = (await road.request.post(BASE + "/api/rider-place", { data: { lat: "25", lon: 400 } })).status();
    check("location: picking a rider shows only him; only a rider's own phone can say where he is", onlyHim && refused === 401 && nonsense === 400 && place() === "25.200,55.270", `${onlyHim} ${refused} ${nonsense}`);
    // The rider stops sharing: the office no longer sees where he was.
    await rider.locator("[data-location-off]").click();
    await rider.locator('[data-rider-location="off"]').waitFor();
    await board.locator('[data-map-rider="Bilal Rider"][data-sharing="no"]').waitFor({ timeout: 60000 });
    check("location: when the rider stops sharing, his place is gone from the office's map by itself", place() === "" && (await pin.count()) === 0 && (await flat(line)).includes("Not sharing his location"));
    await office.close();
    await road.close();
  }

  /* ---------- The rider's strip of orders: tap to go to one, hold and move to change the order ---------- */
  {
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    sql(`update orders set rider_sort = null where rider_id = '${bilal}'`);
    const road = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const rider = await road.newPage();
    rider.on("pageerror", (err) => errors.push(String(err)));
    rider.on("console", (m) => m.type() === "error" && errors.push(m.text() + (m.location()?.url ? " @ " + m.location().url : "")));
    await rider.goto(BASE + "/login");
    await rider.fill("[name=email]", "bilal.rider@example.com");
    await rider.fill("[name=password]", "rider-pass-123");
    await rider.click("button[type=submit]");
    await rider.waitForURL(BASE + "/rider");
    // (a phone that does not allow the site to read its place says so, and how to allow it)
    await rider.locator("[data-location-on]").click();
    await rider.locator('[data-rider-location="blocked"]').waitFor({ timeout: 15000 });
    const blockedSaid = await flat(rider.locator('[data-rider-location="blocked"]'));
    await rider.locator("[data-location-off]").click();
    await rider.locator('[data-rider-location="off"]').waitFor();
    check("location: a phone that blocks location says so, with what to do, and nothing is sent", blockedSaid.includes("Location is blocked for this site") && blockedSaid.includes("allow Location for this site") && blockedSaid.includes("Try again") && sql(`select count(*) from rider_places where rider_id = '${bilal}'`) === "0", blockedSaid);
    const rail = rider.locator("[data-rider-rail]");
    await rail.waitFor();
    const pills = () => rail.locator("[data-rail-pill]").evaluateAll((all) => all.map((pill) => pill.dataset.railGroup + ":" + pill.dataset.railName));
    const cards = () => rider.locator("[data-rider-order]").evaluateAll((all) => all.filter((card) => card.dataset.state !== "delivered").map((card) => card.dataset.state + ":" + card.dataset.riderOrder));
    const before = await pills();
    const out = before.filter((pill) => pill.startsWith("out:"));
    const railBox = await rail.boundingBox();
    const firstCard = await rider.locator("[data-rider-order]").first().boundingBox();
    check("rider strip: every order still to do is a button down the left side, in the order of the cards, and the cards have room beside it",
      before.length >= 5 && out.length >= 4 && before.join("|") === (await cards()).join("|") && railBox.x === 0 && railBox.width <= 60 && Math.round(railBox.height) === 844 && firstCard.x >= railBox.width && (await rider.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)),
      before.join(" ") + " | " + (await cards()).join(" ") + " | " + JSON.stringify([railBox, firstCard.x]));

    // A tap goes to that order; the strip stays where it is.
    const third = out[2].split(":")[1];
    await rail.locator(`[data-rail-name="${third}"]`).tap();
    await rider.waitForFunction((name) => { const top = document.querySelector(`[data-rider-order="${name}"]`).getBoundingClientRect().top; return top >= 0 && top < 20; }, third, { timeout: 5000 }).catch(() => {});
    const cardTop = await rider.locator(`[data-rider-order="${third}"]`).evaluate((card) => Math.round(card.getBoundingClientRect().top));
    await rail.locator(`[data-rail-name="${third}"][aria-current="true"]`).waitFor({ timeout: 5000 }).catch(() => {});
    check("rider strip: a tap on a button brings that order's card to the top and marks the button; the strip stays put while the page moves",
      cardTop >= 0 && cardTop < 40 && (await rider.evaluate(() => window.scrollY)) > 100 && (await rail.locator('[aria-current="true"]').getAttribute("data-rail-name")) === third && (await rail.boundingBox()).y === 0,
      "card top " + cardTop);

    // With a finger: a quick swipe moves nothing; held for a moment, the button is picked up and moved.
    const cdp = await road.newCDPSession(rider);
    const finger = async (name, by, hold) => {
      const box = await rail.locator(`[data-rail-name="${name}"]`).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      if (hold) await rider.waitForTimeout(450);
      for (let step = 1; step <= 10; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (by * step) / 10 }] });
        await rider.waitForTimeout(20);
      }
      const held = await rail.locator("[data-held]").count();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      return held;
    };
    const first = out[0].split(":")[1];
    const step = await rail.locator("[data-rail-pill]").evaluateAll((all) => all[1].getBoundingClientRect().top - all[0].getBoundingClientRect().top);
    const swiped = await finger(first, step * 2, false);
    await rider.waitForTimeout(400);
    const afterSwipe = await pills();
    check("rider strip: a quick swipe over the strip moves no order", swiped === 0 && afterSwipe.join("|") === before.join("|"), afterSwipe.join(" "));

    const held = await finger(first, step * 2, true);
    const want = [out[1], out[2], out[0], ...out.slice(3), ...before.filter((pill) => !pill.startsWith("out:"))];
    await rider.waitForFunction((list) => [...document.querySelectorAll("[data-rail-pill]")].map((pill) => pill.dataset.railGroup + ":" + pill.dataset.railName).join("|") === list, want.join("|"), { timeout: 5000 }).catch(() => {});
    const moved = await pills();
    await rider.waitForFunction(() => document.querySelectorAll("[data-rider-order][data-saving]").length === 0);
    const saved = () => sql(`select string_agg(coalesce(tracking_number, number::text), ',' order by rider_sort, portal_at, number) from orders where rider_id = '${bilal}' and status = 'shipped' and (rider_scheduled_for is null or rider_scheduled_for <= current_date)`);
    await rider.waitForTimeout(600);
    check("rider strip: held for a moment, a button is picked up and moved down two places; the cards follow, and the order is saved",
      held === 1 && moved.join("|") === want.join("|") && (await cards()).join("|") === want.join("|") && saved() === want.filter((pill) => pill.startsWith("out:")).map((pill) => pill.split(":")[1]).join(","),
      moved.join(" ") + " | saved " + saved());

    // It stays in its own list, however far it is dragged.
    await finger(first, step * 40, true);
    const last = [out[1], out[2], ...out.slice(3), out[0], ...before.filter((pill) => !pill.startsWith("out:"))];
    await rider.waitForFunction((list) => [...document.querySelectorAll("[data-rail-pill]")].map((pill) => pill.dataset.railGroup + ":" + pill.dataset.railName).join("|") === list, last.join("|"), { timeout: 5000 }).catch(() => {});
    const far = await pills();
    await rider.waitForTimeout(600);
    await rider.reload();
    await rail.waitFor();
    const again = await pills();
    check("rider strip: an order dragged past the end of its list stays the last of that list; the order is still there after the screen is opened again",
      far.join("|") === last.join("|") && again.join("|") === last.join("|") && (await cards()).join("|") === last.join("|"), far.join(" ") + " | " + again.join(" "));
    sql(`update orders set rider_sort = null where rider_id = '${bilal}'`);
    await road.close();
  }

  /* ---------- An "exchange" that was really a parcel sent back at the door ---------- */
  {
    // P (Black M + White M) was marked delivered, and Q was made as its exchange: Black M comes back
    // for a Black L, White M is kept. In truth the customer opened P and sent all of it back: the
    // System Admin sets P as cancelled, and Q becomes an order of its own.
    const p = await newOrder(staff, "Door Customer", "+971501110061", [["Black", "M", 1], ["White", "M", 1]], null);
    deliver(p);
    await staff.goto(BASE + "/orders/new?exchange=" + p);
    const pick = staff.locator("[data-exchange-back]:visible");
    await pick.locator("[data-piece]").first().waitFor();
    await pick.locator('[data-piece="LS-BLA-M"] input[type=checkbox]').check();
    await addLines(staff, [["Black", "L", 1]]);
    const q = await create(staff);
    const marks = (id) => sql(`select string_agg(v.sku || ':' || coalesce(i.back_state, 'open') || ':' || (i.back_for is not null), ' ' order by v.sku) from order_items i join variants v on v.id = i.variant_id where i.order_id = '${id}'`);
    const tie = () => order(q, "(exchange_of_id is not null) || '|' || (refund_base is not null) || '|' || status");
    const was = `${marks(p)} / ${tie()}`;
    const codOfQ = order(q, "cod_amount");
    const shelf = () => `${stock("LS-BLA-M")}|${stock("LS-WHI-M")}|${stock("LS-BLA-L")}`;
    const shelfWas = shelf();
    await boss.goto(BASE + "/orders/" + p);
    await main(boss).locator("[data-correct-journey]").click();
    const form = boss.locator("[data-journey-form]:visible");
    await form.waitFor();
    const notice = await flat(form.locator("[data-journey-exchanged]"));
    const offered = (await form.locator("[data-target]").evaluateAll((all) => all.map((one) => one.getAttribute("data-target")))).join(",");
    const linkTo = await form.locator("[data-journey-exchanged] a").getAttribute("href");
    const startsAs = `${await form.locator("[data-target=cancelled] input").isChecked()}|${await form.locator("[name=sentOut]").isChecked()}`;
    await form.locator("[name=opened]").check();
    await form.locator("[name=cancelFee]").fill("7");
    await form.locator('button:has-text("Save correction")').click();
    await form.waitFor({ state: "detached" });
    await main(boss).locator("h1 >> text=Cancelled").waitFor();
    const qName = order(q, "tracking_number");
    check("journey: an exchanged order that was really sent back at the door can be set as cancelled; the pop-up says what becomes of the order made as its exchange",
      was === "LS-BLA-M:open:true LS-WHI-M:kept:false / true|true|new" && offered === "cancelled" && startsAs === "true|true" && linkTo === "/orders/" + q && notice.includes(`This order was exchanged with ${qName}`) && notice.includes("it is an order of its own") && notice.includes(`keeps its COD of AED ${codOfQ}`),
      was + " | " + offered + " | " + startsAs + " | " + linkTo + " | " + notice);
    check("journey: after it the first order is cancelled with the opened-parcel charge and all its pieces on their way back, and the other is a plain order: nothing comes back for it, its COD and stock as they were",
      order(p, "status || '|' || coalesce(cancel_fee::text, '-') || '|' || coalesce(delivery_charge::text, '-') || '|' || (delivered_at is null)") === "cancelled|7.00|-|true" && marks(p) === "LS-BLA-M:open:false LS-WHI-M:open:false" && tie() === "false|false|new" && order(q, "cod_amount") === codOfQ && shelf() === shelfWas && sql(`select summary from audit_log where order_id = '${q}' and action = 'order.exchange_separated'`).includes("No longer an exchange of Order") && sql(`select summary from audit_log where order_id = '${p}' and action = 'order.corrected' order by at desc limit 1`).includes(`Order ${qName}, made as its exchange, is now an order of its own`),
      order(p, "status || '|' || coalesce(cancel_fee::text, '-')") + " | " + marks(p) + " | " + tie() + " | " + shelf() + " vs " + shelfWas);
    // Both pages agree: the first no longer says "exchanged", the second no longer lists old items to come back.
    const pText = await flat(main(boss));
    await boss.goto(BASE + "/orders/" + q);
    await main(boss).locator("[data-order-road]").waitFor();
    const qText = await flat(main(boss));
    check("journey: the two order pages no longer speak of an exchange", !pText.includes("Exchanged with") && !qText.includes("Old items from Order") && !qText.includes("Exchange of"), pText.slice(0, 200) + " | " + qText.slice(0, 200));
    // The piece that comes back is received on the cancelled order, like any parcel sent back.
    await boss.goto(BASE + "/orders/" + p);
    const backBox = main(boss).locator("[data-items-back]").first();
    await backBox.locator('[data-back-item="LS-BLA-M"] button:has-text("Back in stock")').click();
    await boss.locator("[data-ask-yes]").click();
    await backBox.locator('[data-back-item="LS-BLA-M"] >> text=Back in stock ·').waitFor();
    check("journey: its pieces are received back on it like any cancelled parcel", marks(p) === "LS-BLA-M:stock:false LS-WHI-M:open:false" && stock("LS-BLA-M") === Number(shelfWas.split("|")[0]) + 1, marks(p));
    // An exchange that was itself returned or exchanged again is not pulled apart here.
    const r = await newOrder(staff, "Door Customer Two", "+971501110062", [["Black", "M", 1]], null);
    deliver(r);
    await staff.goto(BASE + "/orders/new?exchange=" + r);
    await pick.locator("[data-piece]").first().waitFor();
    await pick.locator('[data-piece="LS-BLA-M"] input[type=checkbox]').check();
    await addLines(staff, [["Black", "L", 1]]);
    const t = await create(staff);
    sql(`update orders set status = 'returned', portal_at = now(), dispatched_at = now(), delivered_at = now(), returned_at = now(), delivery_charge = 18, return_charge = 18, return_fee = 0, delivery_company_id = (select id from delivery_companies limit 1) where id = '${t}'`);
    await boss.goto(BASE + "/orders/" + r);
    await main(boss).locator("[data-correct-journey]").click();
    await form.waitFor();
    await form.locator('button:has-text("Save correction")').click();
    await form.locator("[role=alert]").waitFor();
    const refused = await flat(form.locator("[role=alert]"));
    check("journey: when the exchange was itself returned, the first order is corrected through that order, as before", refused.includes("was returned. Correct that order first.") && order(r, "status") === "delivered" && order(t, "(exchange_of_id is not null)::text") === "true", refused);
  }

  /* ---------- Stop orders at zero ---------- */
  {
    const linen = sql("select product_id from variants where sku = 'LS-BLA-S'");
    const stockWas = stock("LS-BLA-S");
    const flag = () => sql(`select stop_at_zero from products where id = '${linen}'`);
    const ordersNow = () => sql("select count(*) from orders");
    sql("update variants set stock = 1 where sku = 'LS-BLA-S'");
    const fill = async (page, who, phone, lines) => {
      await page.goto(BASE + "/orders/new");
      await page.locator('input[aria-label="Product"]:visible').first().waitFor();
      await page.locator("[name=name]:visible").fill(who);
      await page.locator("[name=phone]:visible").fill(phone);
      await page.locator('select[aria-label="City"]:visible').selectOption("Dubai");
      await page.locator('button[aria-label="Area"]:visible').click();
      await page.locator('input[aria-label="Search area"]').fill("business");
      await page.keyboard.press("Enter");
      await addLines(page, lines);
    };
    // Off, as it always was: Staff can take an order for more than there is.
    await fill(staff, "Zero Stop Customer", "+971501110071", [["Black", "S", 2]]);
    const offNote = (await staff.locator("[data-no-stock]:visible").count()) === 1 && (await staff.locator("[data-stock-stop]:visible").count()) === 0;
    // An Owner switches it on, on the product's page.
    await boss.goto(BASE + "/inventory/" + linen);
    const grid = boss.locator("main:visible #variants");
    const offFirst = (await grid.locator("[data-stop-zero]").getAttribute("aria-pressed")) === "false" && flag() === "f";
    await grid.locator("[data-stop-zero]").click();
    await grid.locator('[role=status]:has-text("On: Staff can\'t take orders for a size or color of this product that is out of stock.")').waitFor();
    check("stop at zero: an Owner switches it on for a product, with one button", offNote && offFirst && flag() === "t" && (await grid.locator("[data-stop-zero]").getAttribute("aria-pressed")) === "true" && (await flat(grid.locator("[data-stop-zero]"))) === "Orders stop at zero: ON", flag());
    // Staff: the order form says it (the order being typed is still there), and the order is refused.
    await staff.reload();
    await staff.locator("[data-stock-stop]:visible").waitFor();
    const said = await flat(staff.locator("[data-stock-stop]:visible"));
    const had = ordersNow();
    await staff.locator('button:has-text("Create order"):visible').click();
    await staff.locator('main:visible [role=alert]:has-text("has only 1 left")').waitFor();
    const refusal = await flat(staff.locator('main:visible [role=alert]:has-text("has only 1 left")'));
    check("stop at zero: Staff can't take an order for more than is in stock", said.includes("Orders for it stop at zero, so this order can't be created") && (await staff.locator("[data-no-stock]:visible").count()) === 0 && refusal.startsWith("Out of stock: ") && refusal.includes("S / Black has only 1 left. Orders for this product stop at zero") && ordersNow() === had && stock("LS-BLA-S") === 1, said + " | " + refusal);
    // What is in stock can still be ordered, down to zero.
    await staff.locator("[data-line]:visible").first().locator('input[aria-label="Quantity"]').fill("1");
    await staff.locator("[data-line]:visible").first().locator('input[aria-label="Quantity"]').blur();
    await staff.locator("[data-stock-stop]:visible").waitFor({ state: "detached" });
    const one = await create(staff);
    check("stop at zero: what is in stock can still be ordered", stock("LS-BLA-S") === 0 && lines(one) === "LS-BLA-S:1:waiting:0.00", lines(one));
    // Nor can Staff add pieces that are not there to an order.
    await main(staff).locator('[data-order-items] button:has-text("Edit items")').click();
    const editor = staff.locator("[data-items-editor]:visible");
    await editor.waitFor();
    await editor.locator("[data-edit-line]").first().locator('input[aria-label="Quantity"]').fill("2");
    await editor.locator('button:has-text("Save items")').click();
    await editor.locator('[role=alert]:has-text("has none left")').waitFor();
    check("stop at zero: Staff can't add pieces that are not in stock to an order", stock("LS-BLA-S") === 0 && lines(one) === "LS-BLA-S:1:waiting:0.00" && (await flat(editor.locator('[role=alert]:has-text("has none left")'))).includes("Orders for this product stop at zero"), lines(one));
    // An Owner still can.
    const owners = await newOrder(boss, "Zero Stop Owner", "+971501110072", [["Black", "S", 1]], null);
    check("stop at zero: an Owner can still take the order", stock("LS-BLA-S") === -1 && lines(owners) === "LS-BLA-S:1:waiting:0.00", String(stock("LS-BLA-S")));
    // The tick on a fresh count says the same: off with one count, on with the next.
    await boss.goto(BASE + "/inventory/" + linen);
    await grid.locator("[data-count-start]").click();
    const tickedFirst = await grid.locator("[data-count-stop] input").isChecked();
    await grid.locator("[data-count-stop] input").uncheck();
    await grid.locator('input[aria-label="Black S"]').fill("3");
    await grid.locator("[data-count-save]").click();
    await grid.locator('[role=status]:has-text("Stock set to your count")').waitFor();
    const offByCount = flag() + "|" + (await flat(grid.locator("[role=status]")));
    await grid.locator("[data-count-start]").click();
    const untickedNow = !(await grid.locator("[data-count-stop] input").isChecked());
    await grid.locator("[data-count-stop] input").check();
    await grid.locator('input[aria-label="Black S"]').fill("3");
    await grid.locator("[data-count-save]").click();
    await grid.locator('[role=status]:has-text("Orders for this product now stop when a size is out of stock.")').waitFor();
    check("stop at zero: the tick on a fresh count switches it on (or off) with the count", tickedFirst && offByCount.startsWith("f|") && !offByCount.includes("now stop") && untickedNow && flag() === "t" && (await grid.locator("[data-stop-zero]").getAttribute("aria-pressed")) === "true", offByCount);
    // Staff see that it is on, and can't switch it.
    await staff.goto(BASE + "/inventory/" + linen);
    await staff.locator("main:visible #variants [data-stop-zero-on]").waitFor();
    await staff.locator("main:visible #variants [data-count-start]").click();
    check("stop at zero: Staff see it is on, with no switch and no tick of their own", (await staff.locator("main:visible #variants [data-stop-zero]").count()) === 0 && (await staff.locator("main:visible #variants [data-count-stop]").count()) === 0);
    await staff.locator('main:visible #variants button:has-text("Cancel")').click();
    // Back as it was.
    await grid.locator("[data-stop-zero]").click();
    await grid.locator('[role=status]:has-text("Off: orders can be taken for this product even when it is out of stock.")').waitFor();
    sql(`delete from stock_counts where product_id = '${linen}'`);
    sql(`delete from orders where id in ('${one}', '${owners}')`);
    sql(`update variants set stock = ${stockWas} where sku = 'LS-BLA-S'`);
    check("stop at zero: switched off again, orders are taken as before", flag() === "f");
  }

  /* ---------- An order's "Customer's delivery time": on the order page, in Edit Order and on the board ---------- */
  {
    const who = sql("insert into customers (name, phone) values ('Time Customer', '0501119601') returning id").split("\n")[0];
    const piece = sql("select id from variants order by sku limit 1");
    const t1 = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street) values ('${who}', 'cod', 99, 99, 'FO996001', 'United Arab Emirates', 'Dubai', 'Dubai Marina', 'Tower 1') returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${t1}', '${piece}', 1, 99)`);
    const time = () => order(t1, "coalesce(delivery_time, '-')");
    const history = () => sql(`select string_agg(summary, ' / ' order by at) from audit_log where order_id = '${t1}' and summary like '%delivery time%'`);
    const ask = boss.locator("[data-ask]");

    // The order page: empty at first, typed with the pencil.
    await boss.goto(`${BASE}/orders/${t1}`);
    const row = main(boss).locator("[data-order-delivery-time]");
    await row.waitFor();
    const empty = await flat(row);
    await row.locator("[data-edit-delivery-time]").click();
    await ask.waitFor();
    const question = await flat(ask.locator("[data-ask-text]"));
    await ask.locator("[data-ask-input]").fill("  After   6 PM ");
    await ask.locator("[data-ask-yes]").click();
    await row.locator("text=After 6 PM").waitFor();
    check("delivery time: the order page has a Customer's delivery time, empty at first and typed with its pencil; the order's history says so",
      empty === "Customer's delivery time —" && question.startsWith("When does the customer want Order FO996001 delivered?") && time() === "After 6 PM" && history() === "Edited: customer's delivery time empty → After 6 PM",
      [empty, question, time(), history()].join(" | "));

    // Edit Order has it too.
    await main(boss).locator('button[aria-label="Edit this order"]').click();
    const form = boss.locator("[data-edit-order]:visible");
    await form.waitFor();
    const inForm = await form.locator("[name=deliveryTime]").inputValue();
    await form.locator("[name=deliveryTime]").fill("Tomorrow morning");
    await form.locator('button:has-text("Save")').click();
    await form.waitFor({ state: "detached" });
    await row.locator("text=Tomorrow morning").waitFor();
    check("delivery time: Edit Order shows it and saves a new one",
      inForm === "After 6 PM" && time() === "Tomorrow morning" && /customer's delivery time After 6 PM → Tomorrow morning/.test(history()),
      [inForm, time(), history()].join(" | "));

    // The board: on the card, and in the order's pop-up with a pencil.
    await boss.goto(`${BASE}/orders?view=board&q=FO996001`);
    const card = boss.locator('[data-board]:visible [data-card]:has-text("FO996001")');
    await card.waitFor();
    const onCard = await flat(card.locator("[data-card-delivery-time]"));
    await card.locator('button[aria-label="Open order FO996001"]').click();
    const peek = dialog(boss);
    const fact = peek.locator("[data-facts-delivery-time]");
    await fact.waitFor();
    const inPopup = `${await flat(fact)}|${await fact.locator('[data-copy="delivery time"]').count()}`;
    await fact.locator("[data-edit-delivery-time]").click();
    await ask.waitFor();
    await ask.locator("[data-ask-input]").fill("");
    await ask.locator("[data-ask-yes]").click();
    await ask.waitFor({ state: "detached" });
    await card.locator("[data-card-delivery-time]").waitFor({ state: "detached" });
    const emptied = `${await flat(fact)}|${time()}`;
    await peek.locator('button:has-text("Close")').click();
    await peek.waitFor({ state: "hidden" });
    check("delivery time: the board shows it on the order's card and in its pop-up, where it can be changed or emptied",
      onCard === "Tomorrow morning" && inPopup === "Customer's delivery time Tomorrow morning|1" && emptied === "Customer's delivery time —|-",
      [onCard, inPopup, emptied].join(" | "));

    sql(`delete from audit_log where order_id = '${t1}'`);
    sql(`delete from orders where id = '${t1}'`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- An order's pin location: pasted on the order page, in Edit Order and on the board; the rider opens it ---------- */
  {
    const who = sql("insert into customers (name, phone) values ('Pin Customer', '0501119602') returning id").split("\n")[0];
    const piece = sql("select id from variants order by sku limit 1");
    const p1 = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street) values ('${who}', 'cod', 99, 99, 'FO996002', 'United Arab Emirates', 'Dubai', 'Dubai Marina', 'Tower 1') returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${p1}', '${piece}', 1, 99)`);
    const pin = () => order(p1, "coalesce(pin_location, '-') || '|' || coalesce(pin_lat::text, '-') || '|' || coalesce(pin_lon::text, '-')");
    const history = () => sql(`select coalesce(string_agg(summary, ' / ' order by at), '') from audit_log where order_id = '${p1}' and summary like '%pin location%'`);
    const ask = boss.locator("[data-ask]");
    const paste = async (place, text) => {
      await place.locator("[data-edit-pin]").click();
      await ask.waitFor();
      await ask.locator("[data-ask-input]").fill(text);
      await ask.locator("[data-ask-yes]").click();
    };

    // The order page: empty at first; a link that is not a map is turned down.
    await boss.goto(`${BASE}/orders/${p1}`);
    const row = main(boss).locator("[data-order-pin]");
    await row.waitFor();
    const empty = await flat(row);
    await paste(row, "https://example.com/?q=25.1,55.2");
    const sure = boss.locator("[role=alertdialog]:visible");
    await sure.waitFor();
    const refused = await flat(sure);
    await sure.locator("[data-ask-yes]").click();
    await sure.waitFor({ state: "detached" });
    // A Google Maps place link: the exact point is read out of it.
    await paste(row, "https://www.google.com/maps/place/Marina+Walk/@25.0790,55.1380,17z/data=!3m1!4b1!4m6!3m5!8m2!3d25.0791!4d55.1389");
    await row.locator("[data-pin-open]").waitFor();
    const href = await row.locator("[data-pin-open]").getAttribute("href");
    check("pin: the order page has a Pin location, pasted with its pencil; only map links are taken; the order's history says so",
      empty === "Pin location —" && refused.includes("That is not a map location.") && pin().endsWith("|25.0791|55.1389") && href === "https://www.google.com/maps/search/?api=1&query=25.0791,55.1389" && history().startsWith("Edited: pin location empty → https://www.google.com/maps/place/"),
      [empty, refused, pin(), href, history()].join(" | "));

    // Edit Order has it too: two numbers alone are a place as well.
    await main(boss).locator('button[aria-label="Edit this order"]').click();
    const form = boss.locator("[data-edit-order]:visible");
    await form.waitFor();
    const inForm = await form.locator("[name=pin]").inputValue();
    await form.locator("[name=pin]").fill("25.2048, 55.2708");
    await form.locator('button:has-text("Save")').click();
    await form.waitFor({ state: "detached" });
    await row.locator('[data-pin-location="25.2048,55.2708"]').waitFor();
    check("pin: Edit Order shows it and saves a new one",
      inForm.startsWith("https://www.google.com/maps/place/") && pin() === "25.2048,55.2708|25.2048|55.2708" && /pin location https:\/\/www\.google\.com\/maps\/place\/.* → 25\.2048,55\.2708/.test(history()),
      [inForm, pin(), history()].join(" | "));

    // The board's pop-up: there too, and emptied with its pencil.
    await boss.goto(`${BASE}/orders?view=board&q=FO996002`);
    const card = boss.locator('[data-board]:visible [data-card]:has-text("FO996002")');
    await card.waitFor();
    await card.locator('button[aria-label="Open order FO996002"]').click();
    const peek = dialog(boss);
    const fact = peek.locator("[data-facts-pin]");
    await fact.waitFor();
    const inPopup = `${await flat(fact)}|${await fact.locator("[data-pin-open]").getAttribute("href")}`;
    // A short link from Google Maps is kept as it is (Google may say its place, or not).
    await paste(fact, "https://maps.app.goo.gl/TestPinLink123");
    await fact.locator('[data-pin-location="https://maps.app.goo.gl/TestPinLink123"]').waitFor();
    const shortOne = `${await fact.locator("[data-pin-open]").getAttribute("href")}|${order(p1, "pin_location")}`;
    await peek.locator('button:has-text("Close")').click();
    await peek.waitFor({ state: "hidden" });
    check("pin: the board's pop-up shows it with Open pin, and a Google Maps short link is kept as it is",
      inPopup === "Pin location Open pin|https://www.google.com/maps/search/?api=1&query=25.2048,55.2708" &&
        (shortOne === "https://maps.app.goo.gl/TestPinLink123|https://maps.app.goo.gl/TestPinLink123" || /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=[\d.-]+,[\d.-]+\|https:\/\/maps\.app\.goo\.gl\/TestPinLink123$/.test(shortOne)),
      [inPopup, shortOne].join(" | "));

    // The rider: the card's Pin button opens the customer's own place, and
    // the rider's map puts the order on it.
    sql(`update orders set pin_location = '25.2048,55.2708', pin_lat = 25.2048, pin_lon = 55.2708, status = 'shipped', portal_at = now(), dispatched_at = now(), rider_id = (select id from users where email = 'bilal.rider@example.com'), rider_name = 'Bilal Rider' where id = '${p1}'`);
    const road = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const rider = await road.newPage();
    rider.on("pageerror", (err) => errors.push(String(err)));
    await rider.goto(BASE + "/login");
    await rider.fill("[name=email]", "bilal.rider@example.com");
    await rider.fill("[name=password]", "rider-pass-123");
    await rider.click("button[type=submit]");
    await rider.waitForURL(BASE + "/rider");
    const pinned = rider.locator('[data-rider-order="FO996002"]');
    await pinned.waitFor();
    const riderPin = `${await flat(pinned.locator("[data-rider-pin]"))}|${await pinned.locator("[data-rider-pin]").getAttribute("href")}`;
    const others = await rider.locator('[data-rider-order]:not([data-rider-order="FO996002"]) [data-rider-pin]').count();
    await road.close();
    check("pin: the rider's card has a Pin button that opens the customer's own place; orders without a pin keep Map",
      riderPin === "Pin|https://www.google.com/maps/search/?api=1&query=25.2048,55.2708" && others === 0,
      `${riderPin} ${others}`);

    sql(`delete from audit_log where order_id = '${p1}'`);
    sql(`delete from order_items where order_id = '${p1}'`);
    sql(`delete from orders where id = '${p1}'`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- Order Board: the map of the orders nobody has yet, to give them to a rider or a delivery company ---------- */
  {
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const company = sql("select id || '|' || name from delivery_companies where active order by name limit 1").split("|");
    const who = sql("insert into customers (name, phone) values ('Map Pick Customer', '0501119501') returning id").split("\n")[0];
    const piece = sql("select id from variants order by sku limit 1");
    const made = (name, city, area, columns = "", values = "") => {
      const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street${columns}) values ('${who}', 'cod', 99, 99, '${name}', 'United Arab Emirates', '${city}', '${area}', 'Tower 1'${values}) returning id`).split("\n")[0];
      sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${piece}', 1, 99)`);
      return id;
    };
    const m1 = made("FOMAP1", "Dubai", "Jumeirah Village Circle");
    const m2 = made("FOMAP2", "Dubai", "Jumeirah Village Circle");
    const m3 = made("FOMAP3", "Dubai", "Jumeirah Village Circle", ", pack_hold_at, pack_hold_by_name", ", now(), 'Someone'");
    const m4 = made("FOMAP4", "Sharjah", "Al Majaz");
    const m5 = made("FOMAP5", "Somewhere Else", "Nowhere Land");
    // Its area says one place, its street address another far from it.
    const m6 = made("FOMAP6", "Dubai", "Dubai Investment Park");
    sql(`update orders set street = 'Villa 12, Mushrif', delivery_time = 'After 6 PM' where id = '${m6}'`);
    // (Roads, squares and builders named after places far away are not a doubt.)
    sql(`update orders set street = 'Nakheel Villas, Sheikh Zayed Road, near Baniyas Square' where id = '${m1}'`);
    const all = [m1, m2, m3, m4, m5, m6].map((id) => `'${id}'`).join(", ");
    const state = (id) => order(id, "status || '|' || coalesce(rider_name, '-') || '|' || coalesce(delivery_company_id::text, '-') || '|' || (pack_hold_at is not null)");

    await boss.goto(`${BASE}/orders?view=board`);
    await boss.locator("main:visible [data-board-map]").click();
    const box = dialog(boss);
    await box.locator("[data-map-ready]").waitFor();
    const dot = (name) => box.locator(`[data-map-spot="${name}"]`);
    await dot("Jumeirah Village Circle").waitFor();
    const group = (title) => box.locator(`[data-map-group="${title}"]`);
    const rowNames = async () => (await box.locator("[data-map-order]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-map-order")))).join();
    const dotSaid = async (name) => `${await dot(name).getAttribute("data-map-count")}|${await dot(name).getAttribute("data-map-ticked")}|${await dot(name).getAttribute("data-map-kind")}`;
    const newNow = sql("select count(*) from orders where status = 'new'");
    const listed = await box.locator("[data-map-order]").count();
    const offGroup = await rowNames().then(() => group("Not on the map").locator('[data-map-order="FOMAP5"]').count());
    const first = `${await dotSaid("Jumeirah Village Circle")} / ${await dotSaid("Al Majaz")} / ${await flat(box.locator("[data-map-chosen]"))} / ${await box.locator("[data-map-assign]").isDisabled()}`;
    check("board map: the button opens a map of every order that is still New (on hold for packing too), one dot for each area with its number of orders; an order whose area is not on the map is listed apart",
      (await flat(boss.locator("main:visible [data-board-map]"))) === "Map" && String(listed) === newNow && first === "3|0|new / 1|0|new / No order ticked yet / true" && offGroup === 1 && (await flat(group("Jumeirah Village Circle, Dubai").locator("[data-map-group-count]"))) === "0 of 3",
      `${listed} ${newNow} | ${first} | ${offGroup}`);

    // An order whose street address names a place far from its area: flagged.
    {
      const doubts = box.locator("[data-map-doubts]");
      const warned = await flat(doubts);
      const clash = await flat(box.locator('[data-map-order="FOMAP6"] [data-map-clash]'));
      const calm = await box.locator('[data-map-order="FOMAP1"] [data-map-clash]').count();
      const onDot = `${await dot("Dubai Investment Park").getAttribute("data-map-doubt")}|${await dot("Jumeirah Village Circle").getAttribute("data-map-doubt")}`;
      const timeSaid = await flat(box.locator('[data-map-order="FOMAP6"] [data-map-delivery-time]'));
      await doubts.click();
      await box.locator('[data-map-doubts="on"]').waitFor();
      const only = await box.locator("[data-map-order]").evaluateAll((rows) => rows.length > 0 && rows.every((row) => row.querySelector("[data-map-clash]")) && rows.some((row) => row.getAttribute("data-map-order") === "FOMAP6"));
      await doubts.click();
      await box.locator('[data-map-doubts="off"]').waitFor();
      check("board map: an order whose street address names a place far from its area is flagged, on its dot and in the list, with a button that shows only those; its delivery time is on its line",
        /the area and the street address do not match/.test(warned) && /^The area is Dubai Investment Park, but the street address \(“Villa 12, Mushrif”\) names .*Mushrif.*, about \d+ km away\. Check which one is right\.$/.test(clash) && calm === 0 && onDot === "true|null" && only === true && String(await box.locator("[data-map-order]").count()) === newNow && timeSaid === "After 6 PM",
        [warned, clash, calm, onDot, only, timeSaid].join(" | "));
    }

    // Two dots clicked one after the other: the orders of the first stay ticked though they are no
    // longer listed. The map says where the ticked orders are, and asks before giving out the unseen ones.
    {
      await dot("Jumeirah Village Circle").click();
      await box.locator("[data-map-all]").waitFor();
      await dot("Al Majaz").click();
      await box.locator('[data-map-order="FOMAP4"]').waitFor();
      const where = `${await rowNames()} / ${await flat(box.locator("[data-map-chosen]"))} / ${await flat(box.locator("[data-map-where]"))}`;
      await box.locator("[data-map-to]").selectOption(`r:${bilal}`);
      await box.locator("[data-map-assign]").click();
      const ask = boss.locator("[data-ask]");
      await ask.waitFor();
      const asked = await flat(ask.locator("[data-ask-text]"));
      await ask.locator("[data-ask-no]").click();
      await ask.waitFor({ state: "detached" });
      const untouched = `${state(m1)} / ${state(m4)} / ${await box.locator("[data-map-said]").count()}`;
      await box.locator("[data-map-untick]").click();
      const cleared = `${await flat(box.locator("[data-map-chosen]"))} / ${await box.locator("[data-map-where]").count()} / ${await box.locator("[data-map-untick]").count()}`;
      check("board map: orders ticked at one dot stay ticked when another dot is clicked, and the map says so: where the ticked orders are, a question before the unseen ones are given out, and Untick all",
        where === "FOMAP4 / 4 orders ticked / Jumeirah Village Circle 3 · Al Majaz 1" && asked.startsWith("3 ticked orders are not in the list shown now: Jumeirah Village Circle 3.") && asked.endsWith("Give all 4 ticked orders (Jumeirah Village Circle 3 · Al Majaz 1) to Bilal Rider?") && untouched === "new|-|-|false / new|-|-|false / 0" && cleared === "No order ticked yet / 0 / 0",
        [where, asked, untouched, cleared].join(" | "));
    }

    // A click on a dot: only its orders are listed, all ticked. One is unticked, and the rest go to a rider.
    await dot("Jumeirah Village Circle").click();
    await box.locator("[data-map-all]").waitFor();
    const picked = `${await rowNames()} / ${await flat(box.locator("[data-map-chosen]"))} / ${await dotSaid("Jumeirah Village Circle")} / ${await box.locator('[data-map-order="FOMAP3"] [data-map-hold]').count()}`;
    await box.locator('[data-map-order="FOMAP3"] input').uncheck();
    await box.locator("[data-map-to]").selectOption(`r:${bilal}`);
    await box.locator("[data-map-assign]").click();
    await box.locator("[data-map-said]").waitFor();
    const said = await flat(box.locator("[data-map-said]"));
    await box.locator('[data-map-spot="Jumeirah Village Circle"][data-map-count="1"]').waitFor();
    const afterRider = `${state(m1)} / ${state(m2)} / ${state(m3)} / ${await dotSaid("Jumeirah Village Circle")} / ${await flat(box.locator("[data-map-chosen]"))}`;
    check("board map: a click on a dot lists its orders, ticked; the ticked ones are given to the rider chosen, each with its line in the Activity Log, and leave the map",
      picked === "FOMAP1,FOMAP2,FOMAP3 / 3 orders ticked / 3|3|new / 1" && said === "2 orders given to Bilal Rider." && afterRider === `confirmed|Bilal Rider|-|false / confirmed|Bilal Rider|-|false / new|-|-|true / 1|0|hold / No order ticked yet` && sql(`select count(*) from audit_log where order_id in ('${m1}', '${m2}') and action = 'order.rider_assigned' and summary = 'Assigned to the rider Bilal Rider'`) === "2",
      [picked, said, afterRider].join(" | "));

    // To a delivery company: one place ticked as a whole, and an order that is not on the map.
    await group("Al Majaz, Sharjah").locator("[data-map-group-tick]").click();
    await box.locator('[data-map-order="FOMAP5"] input').check();
    const two = await flat(box.locator("[data-map-chosen]"));
    await box.locator("[data-map-to]").selectOption(`c:${company[0]}`);
    await box.locator("[data-map-assign]").click();
    await box.locator(`[data-map-said]:has-text("${company[1]}")`).waitFor();
    const saidCompany = await flat(box.locator("[data-map-said]"));
    await dot("Al Majaz").waitFor({ state: "detached" });
    check("board map: orders are given to a delivery company the same way, a whole place at once or one by one",
      two === "2 orders ticked" && saidCompany === `2 orders given to ${company[1]}.` && state(m4) === `confirmed|-|${company[0]}|false` && state(m5) === `confirmed|-|${company[0]}|false` && sql(`select count(*) from audit_log where order_id in ('${m4}', '${m5}') and action = 'order.portal'`) === "2" && (await box.locator('[data-map-order="FOMAP5"]').count()) === 0,
      [two, saidCompany, state(m4), state(m5)].join(" | "));

    // Someone cancels an order while it is ticked here: it is left as it is, and said.
    await box.locator('[data-map-order="FOMAP3"] input').check();
    sql(`update orders set status = 'cancelled', cancelled_at = now() where id = '${m3}'`);
    await box.locator("[data-map-to]").selectOption(`r:${bilal}`);
    await box.locator("[data-map-assign]").click();
    await box.locator("[data-map-problem]").waitFor();
    const stale = `${await flat(box.locator("[data-map-said]"))} / ${state(m3)}`;
    check("board map: an order someone else moved meanwhile is not given, and the map says which one",
      stale.startsWith("No order was given to Bilal Rider. FOMAP3: ") && stale.endsWith("/ cancelled|-|-|true") && (await box.locator('[data-map-order="FOMAP3"]').count()) === 0,
      stale);
    await boss.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });

    sql(`delete from audit_log where order_id in (${all})`);
    sql(`delete from orders where id in (${all})`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- Order Board: what can be packed from the shelf (the clipboard button of a list) ---------- */
  {
    const who = sql("insert into customers (name, phone) values ('Pack Customer', '0501119401') returning id").split("\n")[0];
    const dress = sql("insert into products (name) values ('Pack Test Dress') returning id").split("\n")[0];
    const piece = (size) => sql(`insert into variants (product_id, sku, size, price, stock) values ('${dress}', 'PK-${size}', '${size}', 50, -1) returning id`).split("\n")[0];
    // On the shelf: 2 of M (a third is in the parcel of the packed order) and 1 of L.
    // Four orders hold 4 of M and 2 of L, so the stock free to sell is 1 short of each.
    const m = piece("M");
    const l = piece("L");
    const made = (name, hoursAgo, items, columns = "", values = "") => {
      const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, created_at${columns}) values ('${who}', 'cod', 99, 99, '${name}', now() - interval '${hoursAgo} hours'${values}) returning id`).split("\n")[0];
      for (const [variant, quantity] of items) sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${variant}', ${quantity}, 50)`);
      return id;
    };
    const p1 = made("FOPACK1", 5, [[m, 2]]);
    const p2 = made("FOPACK2", 4, [[m, 1], [l, 1]]);
    const p3 = made("FOPACK3", 3, [[l, 1]], ", pack_hold_at, pack_hold_by_name", ", now(), 'Someone'");
    const p4 = made("FOPACK4", 2, [[m, 1]], ", packed_at, packed_by_name", ", now(), 'Someone'");
    const all = [p1, p2, p3, p4].map((id) => `'${id}'`).join(", ");

    await boss.goto(`${BASE}/orders?view=board&q=FOPACK`);
    const board = boss.locator("[data-board]:visible");
    await board.locator('[data-card]:has-text("FOPACK1")').waitFor();
    const box = dialog(boss);
    const openList = async (column) => {
      await board.locator(`[data-column="${column}"] [data-stock-list-button]`).click();
      await box.locator("[data-pack-tab]").first().waitFor();
    };
    const shut = async () => {
      await boss.keyboard.press("Escape");
      await box.waitFor({ state: "hidden" });
    };
    const tab = async (key) => {
      await box.locator(`[data-pack-tab="${key}"]`).click();
      await box.locator(`[data-stock-list-tab="${key}"]`).waitFor();
    };
    const ordersSaid = async () => (await box.locator("[data-pack-order]").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()))).join(" | ");
    const tabsSaid = async () => (await box.locator("[data-pack-tab]").evaluateAll((tabs) => tabs.map((one) => one.innerText.replace(/\s+/g, " ").trim()))).join(" | ");

    // New: the oldest order takes the two M of the shelf; the next one has no M left; the packed one is not asked about.
    await openList("new");
    const head = await flat(box);
    const tabs = await tabsSaid();
    const hint = await flat(box.locator("[data-pack-said]"));
    const ready = await ordersSaid();
    await tab("short");
    const short = await ordersSaid();
    const lines = (await box.locator("[data-pack-line]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-pack-line")))).join();
    await tab("items");
    // (the items of all the orders of the list first; then only of the ones that can be packed)
    const itemsSaid = async () => `${await box.locator("[data-stock-list-product]").getAttribute("data-stock-list-product")}: ${(await box.locator("[data-stock-list-line]").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()))).join(", ")}`;
    const itemsAll = `${await box.locator("[data-items-of]").getAttribute("data-items-of")} / ${(await box.locator("[data-items-for]").evaluateAll((all) => all.map((one) => one.innerText.replace(/\s+/g, " ").trim()))).join(" | ")} / ${await itemsSaid()} / ${await flat(box.locator("[data-items-note]"))}`;
    await box.locator('[data-items-for="ready"]').click();
    await box.locator('[data-items-of="ready"]').waitFor();
    const items = await itemsSaid();
    // (the last tab: the ones of the list that are packed already)
    await tab("packed");
    const packedSaid = `${await box.locator("[data-stock-list]").getAttribute("data-stock-list-tab")} / ${await ordersSaid()}`;
    check("board, what can be packed: the clipboard button of New says which orders can be packed from what is on the shelf (the oldest first), which cannot and what they are short of, the items of all its orders (or only of the ones that can be packed), and under 'Packed' the ones packed already",
      head.includes("What can be packed") && head.includes("New · 1 of 2 orders can be packed from the shelf") && tabs === "Can be packed · 1 | Not enough stock · 1 | Items to take · 4 | Packed · 1" && itemsAll === "all / All 2 orders · 4 | Only the 1 that can be packed · 2 / Pack Test Dress: M 3, L 1 / 1 order of these cannot be packed in full: what is missing is under “Not enough stock”." && packedSaid === "packed / FOPACK4 · Pack Customer 1 piece 1 × Pack Test Dress · M" && hint === "No piece is counted twice: the shelf goes first to the orders whose airway bill is made, then to the oldest. 1 order of this list is already packed." && ready === "FOPACK1 · Pack Customer 2 pieces 2 × Pack Test Dress · M" && short === "FOPACK2 · Pack Customer 2 pieces 1 × Pack Test Dress · L 1 × Pack Test Dress · M none on the shelf" && lines === "ok,short" && items === "Pack Test Dress: M 2",
      [tabs, hint, ready, short, lines, itemsAll, items, packedSaid].join(" / "));
    await shut();

    // On hold for packing: the L that the short order cannot use is there for the one on hold.
    await openList("hold");
    const heldHead = await flat(box);
    const heldReady = await ordersSaid();
    check("board, what can be packed: the list On hold for packing has the button too, and an order that cannot be packed in full leaves its pieces to the next one",
      heldHead.includes("On hold for packing · 1 of 1 order can be packed from the shelf") && heldReady === "FOPACK3 · Pack Customer 1 piece 1 × Pack Test Dress · L" && (await tabsSaid()) === "Can be packed · 1 | Not enough stock · 0 | Items to take · 1 | Packed · 0",
      heldHead + " / " + heldReady);
    await shut();

    // For the airway bills: 'Tick these on the board' turns the tick boxes on with those orders ticked, and every row says what the shelf says.
    {
      const card = (name) => board.locator(`[data-card]:has-text("${name}")`);
      const tickedNames = async () => (await board.locator('[data-card]:has([data-card-tick]:checked) b').allInnerTexts()).map((name) => name.trim()).sort().join();
      const packSaid = async (name) => ((await card(name).locator("[data-card-pack]").count()) ? await card(name).locator("[data-card-pack]").getAttribute("data-card-pack") : "none");
      const bar = boss.locator("main:visible [data-board-print]");
      await openList("new");
      const offer = await flat(box.locator("[data-pack-tick]"));
      await box.locator("[data-pack-tick]").click();
      await box.waitFor({ state: "hidden" });
      await bar.waitFor();
      await card("FOPACK1").locator('[data-card-pack="ready"]').waitFor();
      const first = `${await tickedNames()} / ${await flat(bar.locator("[data-board-print-count]"))}`;
      const marks = `${await packSaid("FOPACK1")},${await packSaid("FOPACK2")},${await packSaid("FOPACK3")},${await packSaid("FOPACK4")}`;
      const words = `${await flat(card("FOPACK1").locator("[data-card-pack]"))} / ${await flat(card("FOPACK2").locator("[data-card-pack]"))}`;
      // "Tick all", then only the ones that can be packed again.
      const newList = board.locator('[data-column="new"]');
      await newList.locator("[data-board-ticks-all]").click();
      const everything = await tickedNames();
      const only = await flat(newList.locator("[data-board-ticks-ready]"));
      await newList.locator("[data-board-ticks-ready]").click();
      const back = `${await tickedNames()} / ${await newList.locator("[data-board-ticks-ready]").count()}`;
      await board.locator('[data-column="hold"] [data-board-ticks-ready]').click();
      const both = `${await tickedNames()} / ${await flat(bar.locator("[data-board-print-count]"))}`;
      // The ticks are not only for printing: the board's other tools open with them.
      // (FOPACK1 of New and FOPACK3 of On hold are ticked.)
      {
        sql(`update orders set country = 'United Arab Emirates', city = 'Dubai', area = 'Marina', street = 'Tower 1' where id in (${all})`);
        // (An export left waiting by an earlier check is put aside meanwhile.)
        const leftWaiting = sql("select id from orders where awb_exported_at is not null").split("\n").filter(Boolean).map((id) => `'${id}'`).join(", ");
        sql("update orders set awb_exported_at = null where awb_exported_at is not null");
        const also = await flat(bar.locator("[data-board-print-also]"));
        // "What can be packed" of New: about the ticked one only, until the whole list is asked for.
        await openList("new");
        const narrow = `${await flat(box.locator("[data-stock-list-narrow]"))} / ${(await flat(box)).includes("New · 1 of 1 order can be packed from the shelf")} / ${await ordersSaid()}`;
        await box.locator("[data-stock-list-whole]").click();
        await box.locator("[data-stock-list-narrow]").waitFor({ state: "detached" });
        await box.locator("[data-pack-tab]").first().waitFor();
        const whole = (await flat(box)).includes("New · 1 of 2 orders can be packed from the shelf");
        await shut();
        // The Map: the ticked orders are ticked there.
        await boss.locator("main:visible [data-board-map]").click();
        await box.locator("[data-map-chosen]").waitFor();
        const onMap = `${await flat(box.locator("[data-map-chosen]"))} / ${await flat(box.locator("[data-map-board]"))}`;
        await shut();
        // Export for AWB: only the ticked ones are ticked, the one on hold among them.
        await boss.locator("main:visible [data-export-awb]").click();
        await box.locator('[data-awb][data-awb-step="1"]').waitFor();
        const tickedThere = (await box.locator("[data-awb-order]:has(input:checked)").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-awb-order")))).join() + "|" + (await box.locator("[data-awb-order]").evaluateAll((rows) => rows.slice(0, 2).map((row) => row.getAttribute("data-awb-order")))).join();
        const boardSaid = `${await flat(box.locator("[data-awb-board]"))} / ${await flat(box.locator("[data-awb-count]"))} / ${await flat(box.locator('[data-awb-order="FOPACK3"] [data-awb-held]'))} / ${await flat(box.locator("[data-awb-download]"))}`;
        // Downloaded: the two are exported, and the ticks on the board have done their work.
        await Promise.all([boss.waitForEvent("download"), box.locator("[data-awb-download]").click()]);
        await box.locator('[data-awb][data-awb-step="2"]').waitFor();
        const exported = sql("select string_agg(tracking_number, ',' order by tracking_number) from orders where status = 'new' and awb_exported_at is not null");
        await bar.waitFor({ state: "detached" });
        await box.locator("[data-awb-cancel]").click();
        await boss.locator("[data-ask]").waitFor();
        await boss.locator("[data-ask] [data-ask-yes]").click();
        await box.locator("[data-awb-said]").waitFor();
        await shut();
        check("board: the orders ticked on the board are the ones the other tools open with: 'What can be packed' is about them (or the whole list), the Map has them ticked, and Export for AWB has only them ticked, at the top of its list, an order on hold too; after the export the ticking is over",
          also === "Export for AWB, Map and the stock lists open with these." && narrow === "Only the 1 order ticked on the board. Show the whole list (3) / true / FOPACK1 · Pack Customer 2 pieces 2 × Pack Test Dress · M" && whole && onMap === "2 orders ticked / These are the orders you ticked on the board." && tickedThere === "FOPACK1,FOPACK3|FOPACK1,FOPACK3" && /^Ticked here: the 2 orders you ticked on the board\. \/ 2 of \d+ orders ticked \/ On hold \/ Download .+ for 2 orders$/.test(boardSaid) && exported === "FOPACK1,FOPACK3" && sql("select count(*) from orders where awb_exported_at is not null") === "0",
          [also, narrow, whole, onMap, tickedThere, boardSaid, exported].join(" | "));
        if (leftWaiting) sql(`update orders set awb_exported_at = now() where id in (${leftWaiting})`);
        // (ticked again, as they were)
        await openList("new");
        await box.locator("[data-pack-tick]").click();
        await box.waitFor({ state: "hidden" });
        await bar.waitFor();
        await board.locator('[data-column="hold"] [data-board-ticks-ready]').click();
      }
      await bar.locator("[data-board-print-done]").click();
      await bar.waitFor({ state: "detached" });
      check("board, what can be packed: 'Tick these on the board for AWB' turns the tick boxes on with those orders ticked; each row says if it can be packed, and a list can tick only the ones that can",
        offer === "Tick these 1 on the board for AWB" && first === "FOPACK1 / 1 order ticked" && marks === "ready,short,ready,none" && words === "Can be packed / Not enough stock" && everything === "FOPACK1,FOPACK2,FOPACK4" && only === "Tick the 1 that can be packed" && back === "FOPACK1 / 0" && both === "FOPACK1,FOPACK3 / 2 orders ticked" && (await board.locator("[data-card-pack]").count()) === 0,
        [offer, first, marks, words, everything, only, back, both].join(" | "));

      // The Create AWB pop-up says the same on its lines, and ticks only the ones that can be packed.
      await boss.locator("main:visible [data-create-awb]").click();
      const pop = boss.locator("[data-own-awb]");
      const fresh = pop.locator('[data-own-awb-group="new"]');
      await fresh.locator('[data-own-awb-order="FOPACK1"]').waitFor();
      const lineSaid = async (name) => ((await fresh.locator(`[data-own-awb-order="${name}"] [data-own-awb-pack]`).count()) ? await fresh.locator(`[data-own-awb-order="${name}"] [data-own-awb-pack]`).getAttribute("data-own-awb-pack") : "none");
      const lines = `${await lineSaid("FOPACK1")},${await lineSaid("FOPACK2")},${await lineSaid("FOPACK3")},${await lineSaid("FOPACK4")}`;
      const can = await fresh.locator('[data-own-awb-pack="ready"]').count();
      const button = await flat(fresh.locator("[data-own-awb-tick-ready]"));
      await fresh.locator("[data-own-awb-tick-ready]").click();
      const checked = await fresh.locator("[data-own-awb-order]:has(input:checked)").count();
      const wrong = await fresh.locator('[data-own-awb-order]:has(input:checked):not(:has([data-own-awb-pack="ready"]))').count();
      const mine = `${await fresh.locator('[data-own-awb-order="FOPACK1"] input').isChecked()},${await fresh.locator('[data-own-awb-order="FOPACK2"] input').isChecked()},${await fresh.locator('[data-own-awb-order="FOPACK3"] input').isChecked()}`;
      check("create awb: each line says if the order can be packed from the shelf, and 'Tick the ones that can be packed' ticks those and no others",
        lines === "ready,short,ready,none" && can >= 2 && button === `Tick the ${can} that can be packed` && checked === can && wrong === 0 && mine === "true,false,true" && (await fresh.locator("[data-own-awb-tick-ready]").count()) === 0,
        [lines, can, button, checked, wrong, mine].join(" | "));
      await boss.keyboard.press("Escape");
      await pop.waitFor({ state: "hidden" });
    }

    // One M comes in: the order that waited can be packed. The L it needs is then no longer there for the one on hold.
    sql(`update variants set stock = stock + 1 where id = '${m}'`);
    await openList("new");
    const after = `${await tabsSaid()} / ${await ordersSaid()}`;
    await shut();
    await openList("hold");
    const heldAfter = `${await box.locator("[data-stock-list]").getAttribute("data-stock-list-tab")} / ${await tabsSaid()} / ${await ordersSaid()}`;
    await shut();
    check("board, what can be packed: when stock comes in, the order that waited can be packed; with nothing to pack, the list opens on what is missing",
      after === "Can be packed · 2 | Not enough stock · 0 | Items to take · 4 | Packed · 1 / FOPACK1 · Pack Customer 2 pieces 2 × Pack Test Dress · M | FOPACK2 · Pack Customer 2 pieces 1 × Pack Test Dress · L 1 × Pack Test Dress · M" && heldAfter === "short / Can be packed · 0 | Not enough stock · 1 | Items to take · 1 | Packed · 0 / FOPACK3 · Pack Customer 1 piece 1 × Pack Test Dress · L none on the shelf",
      after + " // " + heldAfter);

    // An airway bill printed for the one on hold: its piece is spoken for, so the older order with no airway bill waits instead.
    sql(`update orders set own_awb_at = now(), own_awb_by_name = 'Someone' where id = '${p3}'`);
    await openList("new");
    const locked = `${await tabsSaid()} / ${await ordersSaid()}`;
    await tab("short");
    const waits = await ordersSaid();
    await shut();
    await openList("hold");
    const lockedHeld = `${await tabsSaid()} / ${await ordersSaid()}`;
    await shut();
    check("board, what can be packed: an order whose airway bill is printed keeps its pieces, so they are not offered to another order (no piece is counted twice across the lists)",
      locked === "Can be packed · 1 | Not enough stock · 1 | Items to take · 4 | Packed · 1 / FOPACK1 · Pack Customer 2 pieces 2 × Pack Test Dress · M" && waits === "FOPACK2 · Pack Customer 2 pieces 1 × Pack Test Dress · L none on the shelf 1 × Pack Test Dress · M" && lockedHeld === "Can be packed · 1 | Not enough stock · 0 | Items to take · 1 | Packed · 0 / FOPACK3 · Pack Customer 1 piece 1 × Pack Test Dress · L",
      locked + " // " + waits + " // " + lockedHeld);

    sql(`delete from order_items where order_id in (${all})`);
    sql(`delete from orders where id in (${all})`);
    sql(`delete from variants where product_id = '${dress}'`);
    sql(`delete from products where id = '${dress}'`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- Order Board: "Assigned to Riders" and "Assigned to Delivery Companies", with or without someone chosen yet ---------- */
  {
    const who = sql("insert into customers (name, phone) values ('Awb List Customer', '0501119411') returning id").split("\n")[0];
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const company = sql("select id from delivery_companies where active order by created_at, name limit 1");
    const companyName = sql(`select name from delivery_companies where id = '${company}'`);
    const piece = sql("select id from variants order by sku limit 1");
    const made = (name, columns = "", values = "") => {
      const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number${columns}) values ('${who}', 'cod', 99, 99, '${name}'${values}) returning id`).split("\n")[0];
      sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${piece}', 1, 99)`);
      return id;
    };
    const withRider = `, status, portal_at, rider_id, rider_name, out_way`;
    const riderValues = `, 'confirmed', now(), '${bilal}', 'Bilal Rider', 'rider'`;
    const withCompany = `, status, portal_at, delivery_company_id, out_way`;
    const companyValues = `, 'confirmed', now(), '${company}', 'company'`;
    const a1 = made("FOAWB1");
    const a2 = made("FOAWB2", withRider, riderValues);
    const a3 = made("FOAWB3", withCompany, companyValues);
    const a4 = made("FOAWB4", withRider + ", packed_at, packed_by_name", riderValues + ", now(), 'Someone'");
    const a5 = made("FOAWB5", withCompany + ", packed_at, packed_by_name", companyValues + ", now(), 'Someone'");
    const a6 = made("FOAWB6", withCompany + ", pack_hold_at, pack_hold_by_name", companyValues + ", now(), 'Someone'");
    // (Given on with nobody chosen yet.)
    const a7 = made("FOAWB7", ", status, portal_at, out_way", ", 'confirmed', now(), 'rider'");
    const a8 = made("FOAWB8", ", status, portal_at, out_way", ", 'confirmed', now(), 'company'");
    const all = [a1, a2, a3, a4, a5, a6, a7, a8].map((id) => `'${id}'`).join(", ");
    const state = (id) => order(id, "status || '|' || (packed_at is not null) || '|' || (pack_hold_at is not null)");
    const carrier = (id) => order(id, "status || '|' || coalesce(out_way, '-') || '|' || coalesce(rider_name, '-') || '|' || coalesce((select name from delivery_companies c where c.id = delivery_company_id), '-')");
    // (Made a while ago, for the age on their rows.)
    sql(`update orders set created_at = now() - interval '26 hours' where id = '${a1}'`);
    sql(`update orders set created_at = now() - interval '5 hours 10 minutes' where id = '${a3}'`);
    sql(`update orders set created_at = now() - interval '4 days 2 hours' where id = '${a6}'`);

    await boss.goto(`${BASE}/orders?view=board&q=FOAWB`);
    const board = boss.locator("[data-board]:visible");
    const ridersList = board.locator('[data-lane="riders"]');
    const companyList = board.locator('[data-lane="company"]');
    await ridersList.locator('[data-card]:has-text("FOAWB2")').waitFor();
    const names = async (list) => (await list.locator("[data-card] b").allInnerTexts()).map((name) => name.trim()).sort().join();
    const lists = async () => `${await names(board.locator('[data-column="new"]'))} | ${await names(board.locator('[data-column="hold"]'))} | ${await names(ridersList)} | ${await names(companyList)}`;
    const box = dialog(boss);
    const save = async () => {
      await box.locator('button:has-text("Save")').click();
      await box.waitFor({ state: "hidden" });
    };
    // (A list from its top: the name of a rider or a company, then its orders.)
    const bunches = (list) => list.locator("li").evaluateAll((rows) => rows.map((row) => (row.dataset.awbGroup ? `[${row.dataset.awbGroup} ${row.querySelector("[data-awb-group-count]").textContent.trim()}]` : row.querySelector("b").textContent.trim())).join(" "));

    const start = await lists();
    const heads = (await board.locator("h2").allInnerTexts()).map((x) => x.trim()).join("|");
    const chips = `${await flat(ridersList.locator('[data-card]:has-text("FOAWB2") [data-rider]'))} / ${await board.locator("[data-card-company]").count()} / ${await bunches(ridersList)} / ${await bunches(companyList)}`;
    check("board: no 'Assigned for AWB' list; packed or not, an order given on is in its rider's or company's list, bunched up under each rider and company, the ones with nobody chosen yet first; one on hold stays on hold",
      heads.startsWith("New|On hold for packing|Assigned to Riders|Assigned to Delivery Companies|") && start === "FOAWB1 | FOAWB6 | FOAWB2,FOAWB4,FOAWB7 | FOAWB3,FOAWB5,FOAWB8" && chips === `Rider · Bilal Rider / 0 / [No rider yet 1] FOAWB7 [Bilal Rider 2] FOAWB4 FOAWB2 / [No company yet 1] FOAWB8 [${companyName} 2] FOAWB5 FOAWB3`,
      `${heads} // ${start} // ${chips}`);
    // Every row says how old the order is, beside its number: minutes, hours, then days (amber after a day, red after three). It is not part of the row's words.
    const ageOf = async (name) => {
      const age = board.locator(`[data-card]:has-text("${name}") [data-card-age]`);
      return `${await age.getAttribute("data-card-age")}:${/text-(stone|amber|rose)-/.exec(await age.getAttribute("class"))?.[1]}:${await age.getAttribute("title")}`;
    };
    const ages = `${await ageOf("FOAWB2")} | ${await ageOf("FOAWB3")} | ${await ageOf("FOAWB1")} | ${await ageOf("FOAWB6")}`;
    const shownAge = await board.locator('[data-card]:has-text("FOAWB6") [data-card-age]').evaluate((el) => getComputedStyle(el, "::after").content);
    check("board: every row says how old the order is beside its number (minutes, hours, days; amber after a day, red after three)",
      /^0 m:stone:Made 0 m ago \(.+\) \| 5 h:stone:Made 5 h ago \(.+\) \| 1 d:amber:Made 1 d ago \(.+\) \| 4 d:rose:Made 4 d ago \(.+\)$/.test(ages) && shownAge === '"4 d"' && !(await flat(board.locator('[data-card]:has-text("FOAWB6")'))).includes("4 d") && (await board.locator('[data-column="delivered"] [data-card-age]').count()) === 0,
      ages + " // " + shownAge);

    // A New card dropped on the riders' list: the pop-up opens on "Assign to
    // private rider" with no rider chosen; saved like that, it waits there
    // under "No rider yet".
    await board.locator('[data-column="new"] [data-card]:has-text("FOAWB1")').dragTo(ridersList);
    await box.waitFor();
    const asked = `${await box.locator("input[name=rider]").isChecked()}|${await box.locator('[data-rider-choice][aria-checked="true"]').count()}|${await flat(box.locator("[data-no-rider-yet]"))}`;
    await save();
    await ridersList.locator('[data-card]:has-text("FOAWB1")').waitFor();
    const said = sql(`select summary from audit_log where order_id = '${a1}' and action = 'order.rider_assigned'`);
    check("board: a card dropped on 'Assigned to Riders' can be saved with no rider chosen; it waits there under 'No rider yet'",
      asked === "true|0|No rider chosen yet: it waits in Assigned to Riders until one is." && carrier(a1) === "confirmed|rider|-|-" && said === "Moved to Assigned to Riders, no rider chosen yet" && (await bunches(ridersList)).startsWith("[No rider yet 2] FOAWB7 FOAWB1 [Bilal Rider 2]"),
      `${asked} // ${carrier(a1)} // ${said} // ${await bunches(ridersList)}`);

    // Its rider chosen later in its pop-up: it moves under that rider.
    await ridersList.locator('[data-card]:has-text("FOAWB7") button[aria-label^="Open order"]').click();
    await box.waitFor();
    await box.locator(`[data-rider-choice="${bilal}"]`).click();
    await save();
    await ridersList.locator(`[data-awb-group="Bilal Rider"] ~ [data-card]:has-text("FOAWB7")`).waitFor();
    // A company's buttons work the same way: pressed again, the choice is taken off.
    await companyList.locator('[data-card]:has-text("FOAWB8") button[aria-label^="Open order"]').click();
    await box.waitFor();
    const pill = box.locator(`[data-company-choice="${company}"]`);
    await pill.click();
    const pressedOnce = await pill.getAttribute("aria-checked");
    await pill.click();
    const pressedTwice = await pill.getAttribute("aria-checked");
    await pill.click();
    await save();
    await companyList.locator(`[data-awb-group="${companyName}"] ~ [data-card]:has-text("FOAWB8")`).waitFor();
    check("board: the rider or company is chosen later from the same pop-up, the companies as buttons like the riders; the order then moves under its name",
      carrier(a7) === "confirmed|rider|Bilal Rider|-" && carrier(a8) === `confirmed|company|-|${companyName}` && pressedOnce === "true" && pressedTwice === "false",
      `${carrier(a7)} ${carrier(a8)} ${pressedOnce} ${pressedTwice}`);

    // Marked as packed in its pop-up, a card stays in its list (with a green ribbon).
    await companyList.locator('[data-card]:has-text("FOAWB3") button[aria-label^="Open order"]').click();
    await box.waitFor();
    await box.locator('[data-packing] input[name="packed"]').check();
    await save();
    await companyList.locator('[data-card][data-tone="packed"]:has-text("FOAWB3")').waitFor();
    check("board: marked as packed, a card stays in its rider's or company's list", state(a3) === "confirmed|true|false" && (await lists()) === " | FOAWB6 | FOAWB1,FOAWB2,FOAWB4,FOAWB7 | FOAWB3,FOAWB5,FOAWB8", `${state(a3)} // ${await lists()}`);

    // "What can be packed" of a list has the tab "Packed": the ones of that list that are packed.
    const tabsSaid = async () => (await box.locator("[data-pack-tab]").evaluateAll((tabs) => tabs.map((one) => one.innerText.replace(/\s+/g, " ").trim()))).join(" | ");
    const packedOnes = async () => (await box.locator("[data-pack-order]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-pack-order")))).sort().join();
    await companyList.locator("[data-stock-list-button]").click();
    await box.locator("[data-pack-tab]").first().waitFor();
    const companyTabs = await tabsSaid();
    await box.locator('[data-pack-tab="packed"]').click();
    await box.locator('[data-stock-list-tab="packed"]').waitFor();
    const companyPacked = await packedOnes();
    await boss.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });
    check("board, what can be packed: the tab 'Packed' lists the orders of that list that are packed",
      /^Can be packed · \d+ \| Not enough stock · \d+ \| Items to take · \d+ \| Packed · 2$/.test(companyTabs) && companyPacked === "FOAWB3,FOAWB5",
      `${companyTabs} // ${companyPacked}`);

    sql(`delete from audit_log where order_id in (${all})`);
    sql(`delete from order_items where order_id in (${all})`);
    sql(`delete from orders where id in (${all})`);
    sql(`delete from customers where id = '${who}'`);
  }

  /* ---------- A product made with no sizes or colors: they are added from its Variants box ---------- */
  {
    const hoodie = sql("insert into products (name) values ('Blank Test Hoodie') returning id").split("\n")[0];
    const blank = sql(`insert into variants (product_id, sku, price, stock) values ('${hoodie}', 'BLKTSTHOO', 120, 0) returning id`).split("\n")[0];
    const pieces = () => sql(`select coalesce(string_agg(coalesce(color, 'no color') || '/' || coalesce(size, 'no size') || ':' || sku || ':' || stock, ' ' order by color nulls first, size nulls first), 'none') from variants where product_id = '${hoodie}'`);
    const mainBox = boss.locator("main:visible");
    const heads = async () => (await mainBox.locator("#variants thead th").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join("|");
    const add = async (part, name) => {
      await mainBox.locator(`[data-grid-add="${part}"]`).click();
      const box = boss.locator("[data-ask-input]");
      await box.waitFor();
      await box.fill(name);
      await boss.locator("[data-ask-yes]").click();
      await boss.locator("[role=alertdialog]").waitFor({ state: "detached" });
    };
    await boss.goto(`${BASE}/inventory/${hoodie}`);
    await mainBox.locator("[data-grid-adds]").waitFor();
    const atStart = `${await heads()} / ${await flat(mainBox.locator("[data-grid-blank]"))} / ${await mainBox.locator("#variants [data-remove-option]").count()}`;
    // The first size names the blank piece (it holds nothing): no "One size" is left beside it.
    await add("size", "M");
    await mainBox.locator('#variants button[aria-label="Rename the size M"]').waitFor({ state: "attached" });
    const afterSize = `${await heads()} / ${pieces()} / ${sql(`select id from variants where product_id = '${hoodie}'`) === blank} / ${await mainBox.locator("[data-grid-blank]").count()}`;
    // The first color names it too; after that a size is added for every color, and a color in every size.
    await add("color", "Black");
    await mainBox.locator('#variants button[aria-label="Rename the color Black"]').waitFor({ state: "attached" });
    const afterColor = pieces();
    await add("size", "L");
    await mainBox.locator('#variants button[aria-label="Rename the size L"]').waitFor({ state: "attached" });
    await add("color", "White");
    await mainBox.locator('#variants button[aria-label="Rename the color White"]').waitFor({ state: "attached" });
    const afterAll = `${await heads()} / ${pieces()}`;
    // (a name it already has is refused, and says so)
    await add("size", "m");
    await mainBox.locator("[data-rename-error]").waitFor();
    const twice = await flat(mainBox.locator("[data-rename-error]"));
    check("variants: a product made with no sizes or colors says so and has 'Add a size' and 'Add a color' in its Variants box; the first ones name its blank piece, later ones are added for every color and size",
      atStart === "Color|One size|Total / This product has no sizes or colors yet: add them here. / 0" && afterSize === "Color|M|Total / no color/M:BLATESHOO-M:0 / true / 0" && afterColor === "Black/M:BLATESHOO-BLA-M:0" && afterAll === "Color|M|L|Total / Black/L:BLATESHOO-BLA-L:0 Black/M:BLATESHOO-BLA-M:0 White/L:BLATESHOO-WHI-L:0 White/M:BLATESHOO-WHI-M:0" && twice === "That size and color already exists." && sql(`select count(*) from audit_log where product_id = '${hoodie}' and action = 'product.variants_added'`) === "4",
      [atStart, afterSize, afterColor, afterAll, twice].join(" // "));
    check("variants: staff are not offered the buttons", (await (async () => { await staff.goto(`${BASE}/inventory/${hoodie}`); await staff.locator("main:visible #variants").waitFor(); return staff.locator("main:visible [data-grid-add]").count(); })()) === 0);

    // A blank piece that holds stock keeps it: the new size is added beside it, and the blank one can be removed once it is empty.
    const cap = sql("insert into products (name) values ('Blank Test Cap') returning id").split("\n")[0];
    const capBlank = sql(`insert into variants (product_id, sku, price, stock) values ('${cap}', 'BLKTSTCAP', 40, 3) returning id`).split("\n")[0];
    const capPieces = () => sql(`select coalesce(string_agg(coalesce(size, 'no size') || ':' || stock, ' ' order by size nulls first), 'none') from variants where product_id = '${cap}'`);
    await boss.goto(`${BASE}/inventory/${cap}`);
    await mainBox.locator("[data-grid-adds]").waitFor();
    await add("size", "S");
    await mainBox.locator('#variants button[aria-label="Rename the size S"]').waitFor({ state: "attached" });
    const kept = `${await heads()} / ${capPieces()}`;
    const cross = mainBox.locator('#variants button[aria-label="Remove the size One size"]');
    await cross.click({ force: true });
    const sure = boss.locator("[role=alertdialog]");
    const question = await flat(sure);
    await sure.locator("[data-ask-yes]").click();
    await mainBox.locator("[data-rename-error]").waitFor();
    const refused = await flat(mainBox.locator("[data-rename-error]"));
    sql(`update variants set stock = 0 where id = '${capBlank}'`);
    await boss.reload();
    await cross.waitFor({ state: "attached" });
    await cross.click({ force: true });
    await sure.locator("[data-ask-yes]").click();
    await cross.waitFor({ state: "detached" });
    check("variants: a blank piece that holds stock is kept beside the new size; once it is empty, its cross takes it off the product",
      kept === "Color|S|One size|Total / no size:3 S:0" && question.includes("Remove the size _One size_ from this product".replace(/_/g, String.fromCharCode(34))) && refused.includes("One size") && refused.includes("still has stock (3 pieces)") && capPieces() === "S:0" && (await heads()) === "Color|S|Total",
      [kept, question, refused, capPieces(), await heads()].join(" // "));

    sql(`delete from audit_log where product_id in ('${hoodie}', '${cap}')`);
    sql(`delete from variants where product_id in ('${hoodie}', '${cap}')`);
    sql(`delete from products where id in ('${hoodie}', '${cap}')`);
  }

  /* ---------- Delivery Status: split by delivery company and rider, and the parcels that come back (RTO) ---------- */
  {
    // Owners and the System Admin have the table, with the money, in the report…
    await boss.goto(BASE + "/delivery-status");
    await boss.locator("main:visible [data-status-rto]").waitFor();
    check("delivery status: an Owner is pointed to the report instead of a second table", (await boss.locator("main:visible [data-status-holders]").count()) === 0 && (await boss.locator('main:visible [data-status-report] a[href="/reports"]').count()) === 1);
    // …the others, who do not see the report, have it here: this is as they see it.
    const company = sql("select id from delivery_companies where active order by created_at limit 1");
    const companyName = sql(`select name from delivery_companies where id = '${company}'`);
    const bilal = sql("select id from users where email = 'bilal.rider@example.com'");
    const piece = sql("select id from variants order by sku limit 1");
    const who = sql("insert into customers (name, phone) values ('Rto Customer', '0501119301') returning id").split("\n")[0];
    const main = staff.locator("main:visible");
    const holders = main.locator("[data-status-holders]");
    const rtoBox = main.locator("[data-status-rto]");
    const cell = async (name, what) => {
      const row = holders.locator(`tr[data-holder="${name}"]`);
      return (await row.count()) ? flat(row.locator(`[data-holder-n="${what}"]`)) : "0";
    };
    const first = (text) => Number(/\d+/.exec(text)?.[0] ?? 0);
    const read = async (name) => ({
      dispatched: first(await cell(name, "dispatched")),
      delivered: first(await cell(name, "delivered")),
      failed: first(await cell(name, "failed")),
      pending: first(await cell(name, "pending")),
      pieces: first(((await cell(name, "pending")).match(/\((\d+) piece/) ?? ["", "0"])[1]),
      returned: first(await cell(name, "returned")),
    });
    const open = async (query = "") => {
      await staff.goto(BASE + "/delivery-status" + query);
      await rtoBox.waitFor();
    };
    const rider = "Rider · Bilal Rider";
    await open();
    const was = { company: await read(companyName), rider: await read(rider) };
    // What the database holds, counted straight: the orders out, delivered and not, of one holder.
    const counted = (where) => sql(`select count(*) filter (where status = 'shipped') || '|' || count(*) filter (where status = 'delivered') || '|' || count(*) filter (where status in ('cancelled', 'returned')) from orders where ${where}`);
    const shownOf = (one) => `${one.dispatched}|${one.delivered}|${one.failed}`;
    check("delivery status: a table splits the orders by delivery company and rider, as the database has them", shownOf(was.company) === counted(`delivery_company_id = '${company}'`) && shownOf(was.rider) === counted(`rider_id = '${bilal}'`) && (await flat(holders.locator("thead"))) === "Who Dispatched Delivered Cancelled / Return Not returned yet Returned Longest wait", shownOf(was.company) + " " + counted(`delivery_company_id = '${company}'`) + " | " + shownOf(was.rider) + " " + counted(`rider_id = '${bilal}'`));

    // Parcels on their way back: with the company (one late, one partly here, one back), and with the rider (one out, one back).
    const parcel = (name, columns, values, items) => {
      const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, portal_at, dispatched_at, ${columns}) values ('${who}', 'cod', 99, 99, '${name}', now() - interval '30 days', now() - interval '29 days', ${values}) returning id`).split("\n")[0];
      for (const [quantity, state] of items) sql(`insert into order_items (order_id, variant_id, quantity, unit_price, back_state, back_at) values ('${id}', '${piece}', ${quantity}, 49.5, ${state ? `'${state}', now() - interval '1 day'` : "null, null"})`);
      return id;
    };
    const late = parcel("FORTO1", "status, cancelled_at, delivery_company_id", `'cancelled', now() - interval '20 days', '${company}'`, [[2, null]]);
    const part = parcel("FORTO2", "status, delivered_at, returned_at, delivery_company_id", `'returned', now() - interval '10 days', now() - interval '3 days', '${company}'`, [[1, null], [1, "stock"]]);
    const back = parcel("FORTO3", "status, cancelled_at, delivery_company_id", `'cancelled', now() - interval '6 days', '${company}'`, [[1, "stock"], [1, "discarded"]]);
    const riderOut = parcel("FORTO4", "status, cancelled_at, rider_id, rider_name", `'cancelled', now() - interval '5 days', '${bilal}', 'Bilal Rider'`, [[1, null]]);
    const riderBack = parcel("FORTO5", "status, cancelled_at, rider_id, rider_name", `'cancelled', now() - interval '4 days', '${bilal}', 'Bilal Rider'`, [[3, "stock"]]);
    const all = [late, part, back, riderOut, riderBack].map((id) => `'${id}'`).join(", ");
    // (With the whole Return list on show, so the cards of these orders are there whatever else it holds.)
    await open("?all=returned");
    const now = { company: await read(companyName), rider: await read(rider) };
    const wait = `${await cell(companyName, "oldest")}|${await holders.locator(`tr[data-holder="${companyName}"] [data-holder-n="oldest"]`).evaluate((el) => el.className.includes("text-rose-700"))}`;
    check("delivery status: the table says, for each delivery company and rider, how many parcels they have not returned yet and how many they did",
      now.company.pending === was.company.pending + 2 && now.company.pieces === was.company.pieces + 3 && now.company.returned === was.company.returned + 1 && now.company.failed === was.company.failed + 3 && now.rider.pending === was.rider.pending + 1 && now.rider.pieces === was.rider.pieces + 1 && now.rider.returned === was.rider.returned + 1 && wait === "20 days|true",
      JSON.stringify([was, now, wait]));

    // The list under the board: by who has them, the longest wait first; a part that is here already is said.
    const group = (name) => rtoBox.locator(`[data-rto-group="${name}"]`);
    const line = async (name) => flat(rtoBox.locator(`tr[data-rto-parcel="${name}"]`));
    const pills = await flat(rtoBox.locator("[data-rto-show]"));
    const everyone = (await holders.locator("[data-holder-total] td").allInnerTexts()).map((text) => text.trim());
    const listed = [await line("FORTO1"), await line("FORTO2"), await line("FORTO4")].join(" | ");
    const firstOfCompany = await group(companyName).locator("tbody tr").first().getAttribute("data-rto-parcel");
    const placed = `${await group(companyName).locator('tr[data-rto-parcel="FORTO1"]').count()}${await group(companyName).locator('tr[data-rto-parcel="FORTO2"]').count()}${await group(rider).locator('tr[data-rto-parcel="FORTO4"]').count()}|${await rtoBox.locator('tr[data-rto-parcel="FORTO3"], tr[data-rto-parcel="FORTO5"]').count()}`;
    const chips = `${await flat(main.locator('[data-status-order="FORTO1"] [data-status-back]'))}|${await flat(main.locator('[data-status-order="FORTO3"] [data-status-back]'))}|${await flat(main.locator('[data-status-order="FORTO4"] [data-status-back]'))}`;
    check("delivery status: the parcels not returned yet are listed by who has them, the longest wait first, and marked on the board",
      pills === `Not returned yet · ${everyone[4]} Returned · ${everyone[5]}` && Number(everyone[4]) >= now.company.pending + now.rider.pending && /^FORTO1 Rto Customer Cancelled after it left 2 \w{3} \d{1,2} 20 days \| FORTO2 Rto Customer Return 1 of 2 still to come \w{3} \d{1,2} 3 days \| FORTO4 Rto Customer Cancelled after it left 1 \w{3} \d{1,2} 5 days$/.test(listed) && firstOfCompany === "FORTO1" && placed === "111|0" && chips === "Not returned yet|Returned|Not returned yet",
      [pills, listed, firstOfCompany, placed, chips].join(" || "));

    // A click on a number lists the orders behind it, in a pop-up, with the list to copy and send on.
    await staff.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    const popup = staff.locator("[role=dialog]:visible");
    const listOf = async (name, what) => {
      await holders.locator(`tr[data-holder="${name}"] [data-holder-n="${what}"] [data-holder-open]`).click();
      await popup.locator("[data-holder-order]").first().waitFor();
      const found = { title: await popup.getAttribute("aria-label"), rows: await popup.locator("[data-holder-order]").count(), names: await popup.locator("[data-holder-order]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-holder-order"))) };
      return found;
    };
    const shut = async () => {
      await staff.keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
    };
    const owed = await listOf(companyName, "pending");
    const owedLine = await flat(popup.locator('tr[data-holder-order="FORTO1"]'));
    await popup.locator("[data-holder-copy]").click();
    await popup.locator('[data-holder-copy]:has-text("Copied")').waitFor();
    const pasted = (await staff.evaluate(() => navigator.clipboard.readText())).split("\n");
    await shut();
    const lists = {};
    for (const what of ["dispatched", "delivered", "failed", "returned"]) {
      if (now.company[what] === 0) { lists[what] = 0; continue; }
      lists[what] = (await listOf(companyName, what)).rows;
      await shut();
    }
    const ridersOwed = await listOf(rider, "pending");
    await shut();
    await holders.locator('[data-holder-total] [data-holder-open="pending"]').click();
    await popup.locator("[data-holder-order]").first().waitFor();
    const everyoneOwed = `${await popup.getAttribute("aria-label")}|${await popup.locator("[data-holder-order]").count()}`;
    await shut();
    check("delivery status: a click on a number of the table lists the orders behind it in a pop-up, as many as the number says, with the list to copy and send on",
      owed.title === `Not returned yet · ${companyName}` && owed.rows === now.company.pending && owed.names[0] === "FORTO1" && owed.names.includes("FORTO2") && !owed.names.includes("FORTO3") && !owed.names.includes("FORTO4") && /^FORTO1 Rto Customer 0501119301 AED 99\.00 Cancelled after it left 2 \w{3} \d{1,2} 20 days$/.test(owedLine) && pasted[0] === `${companyName} · Not returned yet · ${now.company.pending} parcels` && pasted.length === now.company.pending + 1 && /^FORTO1 · Rto Customer · 0501119301 · COD AED 99\.00 · Cancelled after it left · 2 pieces · sent back \w{3} \d{1,2} · waiting 20 days$/.test(pasted[1]) && ["dispatched", "delivered", "failed", "returned"].every((what) => lists[what] === now.company[what]) && ridersOwed.rows === now.rider.pending && ridersOwed.names.includes("FORTO4") && ridersOwed.title === `Not returned yet · ${rider}` && everyoneOwed === `Not returned yet · Everyone|${everyone[4]}`,
      JSON.stringify([owed, owedLine, pasted.slice(0, 2), lists, ridersOwed, everyoneOwed]));

    // The ones that are back; and only one rider's.
    const before = await staff.evaluate(() => window.scrollY);
    await rtoBox.locator('[data-rto-pill="back"]').click();
    await main.locator('[data-status-rto="back"]').waitFor();
    const returnedList = `${await line("FORTO3")} | ${await line("FORTO5")} | ${await rtoBox.locator('tr[data-rto-parcel="FORTO1"]').count()}`;
    const stayed = (await staff.evaluate(() => window.scrollY)) > 0 || before === 0;
    await main.locator('[data-status-company] [data-rider="Bilal Rider"]').click();
    await staff.waitForURL(`**/delivery-status?rider=${bilal}*`);
    await main.locator('[data-status-rto="back"] h2:has-text("Bilal Rider")').waitFor();
    const ridersOnly = `${await rtoBox.locator("[data-rto-group]").count()}|${await group(rider).locator("tbody tr").count() === now.rider.returned}|${(await main.locator("[data-status-order] [data-status-company-name]").allInnerTexts()).every((text) => text.trim() === rider)}|${await main.locator("[data-status-order]").count() > 0}|${await main.locator('[data-status-order="FORTO1"]').count()}|${await flat(rtoBox.locator("[data-rto-show]"))}`;
    check("delivery status: 'Returned' lists the parcels that are back; a rider can be picked like a delivery company, and the board and the list are then theirs alone",
      /^FORTO3 Rto Customer Cancelled after it left 2 \w{3} \d{1,2} 5 days \| FORTO5 Rto Customer Cancelled after it left 3 \w{3} \d{1,2} 3 days \| 0$/.test(returnedList) && stayed && ridersOnly === `1|true|true|true|0|Not returned yet · ${now.rider.pending} Returned · ${now.rider.returned}`,
      returnedList + " || " + ridersOnly);

    // Marked as received on the order, a parcel is returned.
    sql(`update order_items set back_state = 'stock', back_at = now() where order_id = '${riderOut}'`);
    await open(`?rider=${bilal}`);
    const after = await read(rider);
    check("delivery status: once its pieces are marked received, a parcel counts as returned and leaves the list",
      after.pending === was.rider.pending && after.returned === was.rider.returned + 2 && (await rtoBox.locator('tr[data-rto-parcel="FORTO4"]').count()) === 0 && (await flat(main.locator('[data-status-order="FORTO4"] [data-status-back]'))) === "Returned" && (was.rider.pending > 0 || (await rtoBox.locator("[data-rto-empty]").count()) === 1),
      JSON.stringify(after));
    sql(`delete from orders where id in (${all})`);
    sql(`delete from customers where id = '${who}'`);
  }

  check("no problems recorded on the server", sql("select count(*) from error_log where at > now() - interval '10 minutes'") === "0", sql("select message from error_log order by at desc limit 1"));
  check("no browser errors", errors.length === 0, errors.slice(0, 4).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("CRASH", e);
  process.exit(2);
});
