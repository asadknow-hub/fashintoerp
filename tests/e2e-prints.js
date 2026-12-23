// Products whose customers choose a print: the switch and the list on the
// product's page, the print on an order from typing it in to packing it, and
// that stock stays one number for each size and color. Run after the other
// suites, on the data they leave behind (server on port 3000). It leaves one
// order with prints behind, for the safety copy (restore-check.js).
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const path = require("path");
const BASE = process.env.BASE ?? "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
// (The query goes inside double quotes: never a double quote or a dollar sign in one.)
const sql = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const ALL = "GZM SND QMR SNW VLT FSWF KHR HZE XYM DNE";

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(`${m.text()} ${m.location().url}`));
    return page;
  };
  const signedIn = async (role) => {
    const token = `prints-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = '${role}' and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    context.setDefaultTimeout(15_000);
    return watch(await context.newPage());
  };
  const boss = await signedIn("admin");
  const staff = await signedIn("staff");

  // What a run that stopped halfway left goes; one made-up hoodie is made.
  sql("delete from audit_log where order_id in (select o.id from orders o join customers c on c.id = o.customer_id where c.name like 'Print Tester%')");
  sql("delete from order_items where order_id in (select o.id from orders o join customers c on c.id = o.customer_id where c.name like 'Print Tester%')");
  sql("delete from stock_movements where variant_id in (select id from variants where sku like 'PRHT-%')");
  sql("delete from orders where customer_id in (select id from customers where name like 'Print Tester%')");
  sql("delete from customers where name like 'Print Tester%'");
  sql("delete from products where sku = 'PRHT'");
  sql(`delete from prints where name not in ('${ALL.split(" ").join("', '")}')`);
  for (const [at, name] of ALL.split(" ").entries()) sql(`update prints set active = true, position = ${at + 1} where name = '${name}'`);
  const product = sql("insert into products (name, sku) values ('Print Test Hoodie', 'PRHT') returning id").split("\n")[0];
  for (const [color, short] of [["Black", "BLA"], ["Gray", "GRA"]]) for (const size of ["S", "M"]) {
    sql(`insert into variants (product_id, sku, size, color, price, cost, stock) values ('${product}', 'PRHT-${short}-${size}', '${size}', '${color}', 110, 40, 10)`);
  }
  const stock = (sku) => Number(sql(`select stock from variants where sku = '${sku}'`));
  const linesOf = (id) => sql(`select string_agg(v.sku || ':' || i.quantity || ':' || coalesce(i.print, 'none'), ' ' order by v.sku, i.print) from order_items i join variants v on v.id = i.variant_id where i.order_id = '${id}'`);

  /* ---------- The switch on the product's page ---------- */
  const block = (page) => page.locator("main:visible [data-prints-block]");
  const flip = (page) => page.locator("main:visible [data-printed]");
  const openProduct = async (page) => {
    await page.goto(BASE + "/inventory/" + product);
    await page.locator("main:visible [data-stock-formula]").waitFor();
  };
  await openProduct(staff);
  check("prints: Staff can't switch them", (await flip(staff).count()) === 0);
  await openProduct(boss);
  const offAtFirst = (await flip(boss).getAttribute("data-printed")) === "no" && (await block(boss).locator("[data-prints-offered]").count()) === 0;
  await flip(boss).click();
  await boss.locator("[data-ask-yes]").click();
  await boss.locator('main:visible [data-printed="yes"]').waitFor();
  const offered = async () => (await block(boss).locator("[data-prints-offered] li").allInnerTexts()).map((x) => x.trim()).join(" ");
  check("prints: a product is sold plain until \"Customers choose\" is switched on; then it shows the ten prints",
    offAtFirst && (await offered()) === ALL && sql(`select printed from products where id = '${product}'`) === "t" &&
      sql(`select count(*) from audit_log where product_id = '${product}' and action = 'product.prints_on'`) === "1", await offered());
  check("prints: a product that is not in Shopify says the prints go with it when it is created", (await flat(block(boss))).includes("When you create it in Shopify, the prints go with it") && (await block(boss).locator("[data-prints-send]").count()) === 0);
  const seen = await boss.evaluate(async () => {
    const one = document.querySelector("main [data-prints-offered] li span span");
    const url = /url\("([^"]+)"\)/.exec(getComputedStyle(one).maskImage || getComputedStyle(one).webkitMaskImage)?.[1];
    return url ? (await fetch(url)).status : 0;
  });
  check("prints: their pictures are there", seen === 200, String(seen));
  const outside = await fetch(BASE + "/prints/gzm.png", { redirect: "manual" });
  const code = await fetch(BASE + "/shop/print-page.liquid", { redirect: "manual" });
  check("prints: the store can fetch a print's picture without signing in; the page's code is for signed-in people only", outside.status === 200 && outside.headers.get("content-type") === "image/png" && code.status >= 300 && code.status < 400, `${outside.status} ${code.status}`);

  /* ---------- The page's code, to paste in Shopify ---------- */
  await boss.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await block(boss).locator("[data-prints-page]").click();
  const steps = boss.locator("[data-shop-page]:visible");
  await steps.locator("[data-copy-page]:enabled").click();
  await steps.locator("[data-copy-page]", { hasText: "Copied" }).waitFor();
  const copied = await boss.evaluate(() => navigator.clipboard.readText());
  check("prints: the page's code is copied whole, and fits in Shopify's box (50 KB)", copied.includes("product.metafields.fashinto.prints") && copied.includes("properties") && copied.trim().endsWith('<script type="application/ld+json">{{ product | structured_data }}</script>') && copied.length < 50_000 && (await flat(steps)).includes("Name it print"), String(copied.length));
  await boss.keyboard.press("Escape");

  /* ---------- The list of prints ---------- */
  await block(boss).locator("[data-prints-edit]").click();
  const list = boss.locator("[data-print-list]:visible");
  const row = (name) => list.locator(`[data-print-row="${name}"]`);
  const names = async () => (await list.locator("[data-print-row]").evaluateAll((all) => all.map((one) => one.dataset.printRow))).join(" ");
  const said = async (words) => {
    const line = list.locator("[data-print-list-said]", { hasText: words });
    await line.waitFor({ timeout: 10_000 }).catch(() => {});
    return (await line.count()) === 1 ? "" : await list.innerText();
  };
  // Two pictures: one with a background, one see-through with room around it.
  const picture = async (clear) =>
    Buffer.from(
      (await boss.evaluate((clear) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 400;
        const pen = canvas.getContext("2d");
        if (!clear) { pen.fillStyle = "#fff"; pen.fillRect(0, 0, 400, 400); }
        pen.fillStyle = "#000";
        pen.fillRect(100, 50, 200, 250);
        return canvas.toDataURL("image/png");
      }, clear)).split(",")[1], "base64");
  const file = list.locator("[data-print-file]");
  await file.setInputFiles({ name: "with-background.png", mimeType: "image/png", buffer: await picture(false) });
  let wrong = await said("The picture has a background");
  check("prints: a picture with a background is refused, saying what to do", wrong === "" && (await list.locator("[data-print-add]").isDisabled()), wrong);
  await file.setInputFiles({ name: "moon_cat.png", mimeType: "image/png", buffer: await picture(true) });
  const name = list.locator('input[aria-label="Name of the print"]');
  await list.locator("[data-print-add]:enabled").waitFor();
  const guessed = await name.inputValue();
  await name.fill("gzm");
  await list.locator("[data-print-add]").click();
  wrong = await said("There is a print called GZM already");
  check("prints: the same name is refused, also in small letters", guessed === "MOON CAT" && wrong === "", guessed + " / " + wrong);
  await name.fill("Moon, cat");
  await list.locator("[data-print-add]").click();
  wrong = await said("can't have commas");
  await name.fill("  MOON   CAT ");
  await list.locator("[data-print-add]").click();
  wrong += await said("MOON CAT is added");
  await row("MOON CAT").waitFor();
  const size = await boss.evaluate(async (url) => { const one = await createImageBitmap(await (await fetch(url)).blob()); return `${one.width}x${one.height}`; }, sql("select url from prints where name = 'MOON CAT'"));
  check("prints: a new print is added last, its picture cut to the shape itself", wrong === "" && (await names()) === ALL + " MOON CAT" && size === "200x250", [wrong, await names(), size].join(" / "));
  await row("SND").locator('button[aria-label="Move SND up"]').click();
  await list.locator('[data-print-row="SND"] + [data-print-row="GZM"]').waitFor();
  await row("DNE").locator('button[aria-pressed="true"]').click();
  await row("DNE").locator('button[aria-pressed="false"]').waitFor();
  check("prints: one can be moved up and switched off", sql("select string_agg(name, ' ' order by position) from prints where active") === "SND GZM QMR SNW VLT FSWF KHR HZE XYM MOON CAT" && (await names()) === "SND GZM QMR SNW VLT FSWF KHR HZE XYM DNE MOON CAT", await names());
  await boss.keyboard.press("Escape");
  check("prints: the product's page shows them so", (await offered()) === "SND GZM QMR SNW VLT FSWF KHR HZE XYM MOON CAT", await offered());

  /* ---------- An order typed in ---------- */
  const before = stock("PRHT-BLA-M");
  await staff.goto(BASE + "/orders/new");
  await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
  await staff.locator("[name=name]:visible").fill("Print Tester One");
  await staff.locator("[name=phone]:visible").fill("+971 55 771 0001");
  await staff.locator('select[aria-label="City"]:visible').selectOption("Dubai");
  await staff.locator('button[aria-label="Area"]:visible').click();
  await staff.locator('input[aria-label="Search area"]').fill("business");
  await staff.keyboard.press("Enter");
  const line = (n) => staff.locator("[data-line]:visible").nth(n);
  const fill = async (n, color, size) => {
    await line(n).locator('input[aria-label="Product"]').click();
    await line(n).locator('input[aria-label="Product"]').fill("print test");
    await staff.keyboard.press("Enter");
    for (const [label, value] of [["Color", color], ["Size", size]]) {
      const select = line(n).locator(`select[aria-label="${label}"]`);
      const texts = await select.locator("option").allInnerTexts();
      await select.selectOption({ index: texts.findIndex((text) => text.startsWith(value + " —")) });
    }
  };
  await fill(0, "Black", "M");
  await line(0).locator("[data-prints]").waitFor();
  const asks = { shut: await staff.locator('button:has-text("Create order"):visible').isDisabled(), problem: await line(0).getAttribute("data-problem"), words: await flat(line(0).locator("[data-prints]")), hold: await flat(staff.locator("[data-hold]:visible")) };
  await staff.locator("[data-hold]:visible").click();
  const taken = await staff.waitForFunction(() => document.activeElement?.closest("[data-prints]") !== null && document.activeElement !== document.body, null, { timeout: 5000 }).then(() => true, () => false);
  check("prints: an order can't be created without the print; the line under the button takes you to it", asks.shut && asks.problem === "print" && asks.words.startsWith("Choose the print") && !asks.words.includes("DNE") && taken, JSON.stringify(asks) + taken);
  await line(0).locator('[data-prints] button[aria-label="SND"]').click();
  // The same size and color once more, with another print.
  await staff.locator('button[aria-label="Add another item"]:visible').click();
  await fill(1, "Black", "M");
  await line(1).locator('[data-prints] button[aria-label="QMR"]').click();
  // (The number of the order is looked up meanwhile.)
  await staff.locator("[data-hold]:visible").waitFor({ state: "detached", timeout: 10_000 }).catch(async () => console.log("still asks:", await flat(staff.locator("[data-hold]:visible"))));
  await staff.locator('button:has-text("Create order"):visible').click({ timeout: 5000 });
  await staff.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  const order = staff.url().split("/").pop();
  const page = staff.locator("[data-order-page]:visible");
  await page.locator("[data-item-print]").first().waitFor();
  check("prints: two pieces of one size and color with two prints stay two lines, and both leave the one stock number",
    linesOf(order) === "PRHT-BLA-M:1:QMR PRHT-BLA-M:1:SND" && stock("PRHT-BLA-M") === before - 2, `${linesOf(order)} ${stock("PRHT-BLA-M")} vs ${before}`);
  check("prints: the order's page says each print", (await page.locator("[data-item-print]").allInnerTexts()).map((x) => x.trim()).sort().join("|") === "Print: QMR|Print: SND" && (await page.locator("[data-no-print]").count()) === 0);

  // Another print chosen afterwards, on the order.
  await page.locator('[data-order-items] button:has-text("Edit items")').click();
  const editor = staff.locator("[data-items-editor]:visible");
  await editor.waitFor();
  await editor.locator("[data-edit-line]", { has: staff.locator('[data-prints] button[aria-checked="true"][aria-label="QMR"]') }).locator('[data-prints] button[aria-label="HZE"]').click();
  await editor.locator('button:has-text("Save items")').click();
  await editor.waitFor({ state: "detached" });
  await page.locator("[data-item-print]", { hasText: "HZE" }).waitFor();
  const timeline = await flat(page.locator("[data-order-timeline]"));
  check("prints: another print is set with Edit items; the stock does not move, and it is written down",
    linesOf(order) === "PRHT-BLA-M:1:HZE PRHT-BLA-M:1:SND" && stock("PRHT-BLA-M") === before - 2 && /QMR/.test(timeline) && /HZE/.test(timeline), linesOf(order) + " / " + timeline.slice(0, 400));

  /* ---------- An order whose print nobody knows (as one from the store) ---------- */
  const who = sql("insert into customers (name, phone) values ('Print Tester Two', '0557710002') returning id").split("\n")[0];
  const unknown = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street) values ('${who}', 'cod', 110, 110, 'FOPRT2', 'United Arab Emirates', 'Dubai', 'Business Bay', 'Tower 1') returning id`).split("\n")[0];
  sql(`insert into order_items (order_id, variant_id, quantity, unit_price) select '${unknown}', id, 1, 110 from variants where sku = 'PRHT-GRA-S'`);
  await staff.goto(BASE + "/orders/" + unknown);
  await page.locator("[data-no-print]").waitFor();
  check("prints: an order that came in without its print says so on its page", (await flat(page.locator("[data-no-print]"))).includes("The print is not chosen for 1 piece"));
  await boss.goto(BASE + "/orders?view=board");
  await boss.locator("main:visible [data-scan-pack]").click();
  const scanner = boss.locator('[role="dialog"]:visible');
  await scanner.locator('[data-scanner]:not([data-scan-camera="starting"])').waitFor();
  const scan = async (code) => {
    const had = await scanner.locator("[data-scan-line]").count();
    await scanner.locator("[data-scan-typed]").fill(code);
    await scanner.locator("[data-scan-typed]").press("Enter");
    await scanner.locator("[data-scan-line]").nth(had).waitFor();
    return `${await scanner.locator("[data-scan-result]").getAttribute("data-scan-result")}: ${await flat(scanner.locator("[data-scan-result]"))}`;
  };
  const refused = await scan("FOPRT2");
  check("prints: it can't be packed until its print is chosen", refused.startsWith("error: ") && refused.includes("the print is not chosen yet") && sql(`select packed_at is null from orders where id = '${unknown}'`) === "t", refused.slice(0, 300));
  await page.locator('[data-order-items] button:has-text("Edit items")').click();
  await editor.waitFor();
  await editor.locator('[data-prints] button[aria-label="VLT"]').click();
  await editor.locator('button:has-text("Save items")').click();
  await editor.waitFor({ state: "detached" });
  await page.locator("[data-no-print]").waitFor({ state: "detached" });
  const packed = await scan("FOPRT2");
  check("prints: with its print chosen it is packed", packed.startsWith("ok: ") && linesOf(unknown) === "PRHT-GRA-S:1:VLT" && sql(`select packed_at is not null from orders where id = '${unknown}'`) === "t", linesOf(unknown));

  // The same rule by hand, with "Update Steps" on the order.
  const third = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street) values ('${who}', 'cod', 110, 110, 'FOPRT3', 'United Arab Emirates', 'Dubai', 'Business Bay', 'Tower 1') returning id`).split("\n")[0];
  sql(`insert into order_items (order_id, variant_id, quantity, unit_price) select '${third}', id, 1, 110 from variants where sku = 'PRHT-GRA-S'`);
  sql(`update orders set created_at = now() - interval '20 days' where id = '${unknown}'`);
  await staff.goto(BASE + "/orders/" + third);
  await page.locator("[data-no-print]").waitFor();
  await page.locator('button:has-text("Update Steps")').click();
  const progress = staff.locator('[role="dialog"]:visible');
  await progress.waitFor();
  await progress.locator("input[name=packed]").evaluate((box) => box.click());
  await progress.locator("button[type=submit]").click();
  const halted = await flat(progress.locator('[role="alert"]').first());
  check("prints: nor can it be packed by hand", halted.includes("The print is not chosen yet") && sql(`select packed_at is null from orders where id = '${third}'`) === "t", halted);
  await staff.keyboard.press("Escape");

  // Sold plain before its customers could choose: "No print" says so.
  await staff.goto(BASE + "/orders/" + third);
  await page.locator('[data-order-items] button:has-text("Edit items")').click();
  await editor.waitFor();
  await editor.locator('[data-prints] button[aria-label="No print"]').click();
  await editor.locator('button:has-text("Save items")').click();
  await editor.waitFor({ state: "detached" });
  await page.locator("[data-no-print]").waitFor({ state: "detached" });
  const plain = await flat(page.locator("[data-order-items]"));
  check("prints: a piece that was sold plain can be set to \"No print\"", linesOf(third) === "PRHT-GRA-S:1:Plain" && plain.includes("No print") && !plain.includes("Plain"), linesOf(third) + " / " + plain.slice(0, 300));
  await staff.goto(BASE + "/orders/new");
  await staff.locator('input[aria-label="Product"]:visible').first().waitFor();
  await fill(0, "Gray", "S");
  await line(0).locator("[data-prints]").waitFor();
  const offeredNew = await line(0).locator('[data-prints] button[aria-label="No print"]').count();
  check("prints: a new order is not offered \"No print\"", offeredNew === 0, String(offeredNew));
  // An order typed in twice is noticed, also when only one of the two says
  // the print; with another print it is another order.
  const twins = async (print) => {
    sql(`update orders set created_at = now() where id = '${unknown}'`);
    sql(`update order_items set print = ${print} where order_id = '${third}'`);
    await boss.goto(BASE + "/orders");
    await boss.locator("main:visible [data-find-duplicates]").click();
    await boss.locator("[data-duplicates] [data-duplicates-count]").waitFor();
    return (await boss.locator('[data-duplicate-group="same"] [data-duplicate-order="FOPRT3"]').count()) > 0;
  };
  // (An older order of the same with another print does not hide them.)
  const older = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, status, created_at) values ('${who}', 'cod', 110, 110, 'FOPRT4', 'delivered', now() - interval '30 days') returning id`).split("\n")[0];
  sql(`insert into order_items (order_id, variant_id, quantity, unit_price, print) select '${older}', id, 1, 110, 'SND' from variants where sku = 'PRHT-GRA-S'`);
  const seenTwice = [await twins("null"), await twins("'VLT'"), await twins("'SND'")];
  check("prints: the same pieces ordered twice are noticed, also when one of the two has no print yet; not with two different prints", seenTwice.join() === "true,true,false", seenTwice.join());

  // Set to a print by mistake: it can be set back to "No print" afterwards.
  await staff.goto(BASE + "/orders/" + third);
  await page.locator('[data-order-items] button:has-text("Edit items")').click();
  await editor.waitFor();
  await editor.locator('[data-prints] button[aria-label="No print"]').click();
  await editor.locator('button:has-text("Save items")').click();
  await editor.waitFor({ state: "detached" });
  check("prints: a print chosen by mistake can be set back to \"No print\"", linesOf(third) === "PRHT-GRA-S:1:Plain", linesOf(third));
  // The look-up finds it by the words the pages use.
  await staff.goto(BASE + "/orders");
  await staff.locator("main:visible [data-order-lookup]").click();
  const look = staff.locator("[data-order-lookup-box]");
  await look.locator("[data-order-lookup-input]").fill("no print");
  const hit = look.locator('[data-order-lookup-hit="FOPRT3"]');
  await hit.waitFor({ timeout: 10_000 }).catch(() => {});
  const how = (await hit.count()) ? await flat(hit) : "not found";
  check("prints: the order look-up finds \"no print\"", how.includes("no print") && !how.includes("Plain"), how);
  await staff.keyboard.press("Escape");
  // A piece that was sold plain is exchanged for a plain one.
  sql(`update orders set status = 'delivered', dispatched_at = now() - interval '2 days', delivered_at = now() - interval '1 day' where id = '${third}'`);
  await staff.goto(BASE + "/orders/new?exchange=" + third);
  await staff.locator("[data-exchange-back]:visible").waitFor();
  await fill(0, "Gray", "M");
  await line(0).locator('[data-prints] button[aria-label="No print"]').click();
  await staff.locator('input[aria-label="COD"]:visible').fill("20");
  await staff.locator('button:has-text("Create order"):visible').click({ timeout: 8000 });
  await staff.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  const swap = staff.url().split("/").pop();
  check("prints: a piece that was sold plain can be exchanged for a plain one", linesOf(swap) === "PRHT-GRA-M:1:Plain", linesOf(swap));

  /* ---------- Taking a print away ---------- */
  await openProduct(boss);
  await block(boss).locator("[data-prints-edit]").click();
  await list.waitFor();
  check("prints: one that orders have can't be removed, only switched off", await row("SND").locator('button[aria-label="Remove SND"]').isDisabled());
  await row("MOON CAT").locator('button[aria-label="Remove MOON CAT"]').click();
  await boss.locator("[data-ask-yes]").click();
  await row("MOON CAT").waitFor({ state: "detached" });
  await row("GZM").locator('button[aria-label="Move GZM up"]').click();
  await list.locator('[data-print-row="GZM"] + [data-print-row="SND"]').waitFor();
  await row("DNE").locator('button[aria-pressed="false"]').click();
  await row("DNE").locator('button[aria-pressed="true"]').waitFor();
  check("prints: one that no order has is removed for good", (await names()) === ALL && sql("select count(*) from prints") === "10", await names());
  await boss.keyboard.press("Escape");

  /* ---------- Switched off again ---------- */
  await flip(boss).click();
  await boss.locator("[data-ask-yes]").click();
  await boss.locator('main:visible [data-printed="no"]').waitFor();
  check("prints: switched off, the orders keep their prints", linesOf(order) === "PRHT-BLA-M:1:HZE PRHT-BLA-M:1:SND");
  // …also when the size is changed afterwards.
  await staff.goto(BASE + "/orders/" + order);
  await page.locator('[data-order-items] button:has-text("Edit items")').click();
  await editor.waitFor();
  const sized = editor.locator("[data-edit-line]", { has: staff.locator('[data-prints] button[aria-checked="true"][aria-label="HZE"]') }).locator('select[aria-label="Size and color"]');
  const kinds = await sized.locator("option").allInnerTexts();
  await sized.selectOption({ index: kinds.findIndex((text) => text.startsWith("S Black")) });
  await editor.locator('button:has-text("Save items")').click();
  await editor.waitFor({ state: "detached" });
  check("prints: …and when the size is changed then", linesOf(order) === "PRHT-BLA-M:1:SND PRHT-BLA-S:1:HZE", linesOf(order) + " / " + kinds.join(","));
  // (Left on, for the safety copy: a product with prints, and orders with them.)
  sql(`update products set printed = true where id = '${product}'`);

  /* ---------- A product prepared with its photos (scripts/add-prepared.ts) ---------- */
  {
    const HOODIE = "6b0f3a52-7c1e-4d0b-9a44-2f5f0c8e1d10";
    const DATABASE = "postgres://erp:erp@127.0.0.1:5432/fashinto";
    const update = () =>
      execSync("npx tsx scripts/add-prepared.ts", { cwd: path.join(__dirname, ".."), env: { ...process.env, DATABASE_URL: DATABASE, BLOB_READ_WRITE_TOKEN: "" } }).toString().trim();
    sql(`delete from products where id = '${HOODIE}'`);
    const first = update();
    await boss.goto(BASE + "/inventory/" + HOODIE);
    await flip(boss).waitFor();
    const main = boss.locator("main:visible");
    const pictures = await main.locator("[data-gallery-thumbs] img").evaluateAll((all) => Promise.all(all.map((one) => one.decode().then(() => one.naturalWidth > 0, () => false))));
    const made = sql(`select count(*) || ' ' || count(distinct color) || ' ' || count(distinct size) || ' ' || min(price) || ' ' || max(price) || ' ' || sum(stock) || ' ' || sum(cost) from variants where product_id = '${HOODIE}'`);
    check("prepared: the update adds it with its colors, sizes, price and prints, no pieces and no cost",
      first === "Added Graphic Hoodie." && made === "30 6 5 110.00 110.00 0 0.00" && (await flip(boss).getAttribute("data-printed")) === "yes" && (await flat(main)).includes("Graphic Hoodie"), first + " / " + made);
    const marked = sql(`select string_agg(tag || ' ' || color, ', ' order by created_at) from product_media where product_id = '${HOODIE}'`);
    check("prepared: it has a photo for each color, the first one as its main photo",
      pictures.length === 6 && pictures.every(Boolean) && marked === "Main photo Black, Gallery Gray, Gallery Navy, Gallery Blue, Gallery Green, Gallery Maroon", pictures.join() + " / " + marked);
    sql(`update products set name = 'Printed Hoodie', archived = true where id = '${HOODIE}'`);
    const second = update();
    check("prepared: it is never added twice, also when it was renamed or archived since", second === "" && sql("select count(*) from products where name in ('Graphic Hoodie', 'Printed Hoodie')") === "1", second);
    sql(`delete from products where id = '${HOODIE}'`);
    sql("insert into products (name) values (' graphic hoodie')");
    const third = update();
    check("prepared: one added by hand is left alone", third === "" && sql("select count(*) from products where lower(name) like '%graphic hoodie%'") === "1", third);
    sql("delete from products where name = ' graphic hoodie'");
    sql(`delete from audit_log where product_id = '${HOODIE}'`);
  }

  check("prints: no errors on the pages", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.log("CRASH", err);
  process.exit(1);
});
