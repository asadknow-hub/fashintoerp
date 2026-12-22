// The report (one page, and the details under it), checked against figures counted straight from the
// database. Both suites call this, each on the data it has at that point,
// so the same sums are tried on plain orders and on returns, exchanges and
// part returns.
//
//   page   a signed-in Owner or Admin
//   sql    runs a query, gives back the first value as text
//   label  goes in front of each check's name
module.exports = async function reportChecks({ page, BASE, check, sql, label }) {
  const main = page.locator("main:visible");
  const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
  // The first number in a text: "AED 1,234.50" -> 1234.5, "− AED 3.00" -> -3.
  const num = (text) => {
    const found = text.match(/[\d,]+(\.\d+)?/);
    if (!found) return NaN;
    const value = Number(found[0].replace(/,/g, ""));
    return /[−-]\s*(AED\s*)?[\d]/.test(text.slice(0, found.index + 1)) ? -value : value;
  };
  const near = (a, b) => Math.abs(a - b) < 0.006;
  const n = (query) => Number(sql(query));
  const open = async (query, mark) => {
    await page.goto(BASE + "/reports" + query);
    await main.locator(mark).waitFor();
  };
  const tile = async (group, name) => num(await main.locator(`[data-tiles="${group}"] [data-tile="${name}"] span`).nth(1).innerText());
  const share = async (box, name) => Number((await main.locator(`${box} [data-share="${name}"] b`).innerText()).trim());
  const sumLine = async (name) => num(await main.locator(`[data-sum="${name}"] dd`).innerText());
  const foot = async (table) => (await main.locator(`[data-report-table="${table}"] tfoot td, [data-report-table="${table}"] tfoot th`).allInnerTexts()).map((text) => text.trim());
  const say = (name, ok, detail) => check(`${label}: ${name}`, ok, ok ? "" : String(detail));

  /* ---------- the one page ---------- */
  await open("?period=all", "[data-bridge]");
  const parts = (await main.locator("[data-part] h2").allInnerTexts()).map((text) => text.trim()).join(",");
  const more = (await main.locator("[data-report-more] a").evaluateAll((list) => list.map((one) => `${one.dataset.more}:${one.getAttribute("aria-expanded")}`))).join(",");
  say("the report is one page in four parts, with the details closed", parts === "Orders,Who delivered,Money,Needs you" && more === "orders:false,products:false,people:false,returns:false" && (await main.locator("[data-report-detail], [data-report-tabs]").count()) === 0, parts + " " + more);
  // From sales to profit: every line adds up to the next.
  const bridge = {};
  for (const name of ["sales", "charges", "refunds", "income", "goods", "gross", "marketing", "salaries", "expenses", "net"]) bridge[name] = await sumLine(name);
  const maybe = async (name) => ((await main.locator(`[data-sum="${name}"]`).count()) ? sumLine(name) : 0);
  bridge.otherIn = await maybe("other-in");
  bridge.short = await maybe("short");
  say("money: sales less what riders did not collect, charges and refunds is the income", near(bridge.sales + bridge.short + bridge.charges + bridge.refunds, bridge.income), JSON.stringify(bridge));
  const uncollected = n("select coalesce(sum(greatest(cod_amount - rider_cash - case when rider_short_decision = 'paid' then rider_short_amount else 0 end, 0)), 0) from orders where rider_cash is not null and delivered_at is not null and status in ('delivered', 'returned') and (payment = 'cod' or exchange_of_id is not null)");
  say("money: what riders did not collect is what the database holds", near(-bridge.short, uncollected), `${bridge.short} / ${uncollected}`);
  // Salaries: what was paid on the Staff page and with payouts, each dirham once.
  const paidSalaries = n("select coalesce((select sum(amount - deducted) from salary_payments where payout_id is null), 0) + coalesce((select sum(amount) from transactions where direction = 'out' and stock_purchase_id is null and category = 'salaries'), 0) + coalesce((select sum(greatest(d.amount, coalesce((select sum(s.amount - s.deducted) from salary_payments s where s.payout_id = d.id), 0))) from payout_draws d where d.purpose = 'salaries'), 0)");
  say("money: salaries are those of the Staff page and the payouts for salaries, counted once", near(-bridge.salaries, paidSalaries), `${bridge.salaries} / ${paidSalaries}`);
  const otherSpent = n("select coalesce((select sum(amount) from transactions where direction = 'out' and stock_purchase_id is null and category not in ('marketing', 'personal', 'salaries')), 0) + coalesce((select sum(amount) from payout_draws where purpose in ('subscriptions', 'misc')), 0)");
  say("money: other expenses leave out stock, marketing and what owners took", near(-bridge.expenses, otherSpent), `${bridge.expenses} / ${otherSpent}`);
  say("money: income less the cost of the goods is the profit on the goods", near(bridge.income + bridge.goods, bridge.gross), JSON.stringify(bridge));
  say("money: profit less marketing, salaries and expenses is the net", near(bridge.gross + bridge.marketing + bridge.salaries + bridge.expenses + bridge.otherIn, bridge.net), JSON.stringify(bridge));
  const delivered = n("select coalesce(sum(case when payment = 'cod' or exchange_of_id is not null then cod_amount else total end), 0) from orders where delivered_at is not null and status in ('delivered', 'returned')");
  say("money: what delivered orders brought in is what the database holds", near(bridge.sales, delivered), `${bridge.sales} / ${delivered}`);
  // (Marketing follows the history of what was typed in, day by day, as the P&L page does.)
  const spent = n("select coalesce(sum(after - before), 0) from marketing_spend_log");
  say("money: marketing is everything spent on it", near(-bridge.marketing, spent), `${bridge.marketing} / ${spent}`);

  /* ---------- the board at the top: every order counted once ---------- */
  {
    // Every order as the database holds it, and what became of it, worked
    // out here on its own: an exchange's new order is never an order; it
    // makes the first order of its chain "exchanged" (or "returned", when
    // anything of the chain was sent back).
    const all = (sql("select string_agg(id || ':' || status || ':' || coalesce(exchange_of_id::text, '') || ':' || (case when payment = 'cod' then cod_amount else total end) || ':' || coalesce(delivery_charge, 0), ',') from orders") || "").split(",").filter(Boolean).map((text) => {
      const [id, status, of, worth, charge] = text.split(":");
      return { id, status, of, worth: Number(worth), charge: Number(charge) };
    });
    const sums = { total: [0, 0], delivered: [0, 0], exchanged: [0, 0], both: [0, 0], returned: [0, 0], cancelled: [0, 0], out: [0, 0], waiting: [0, 0] };
    for (const first of all.filter((one) => !one.of)) {
      const chain = [];
      for (let layer = [first.id]; layer.length; ) {
        const next = all.filter((one) => layer.includes(one.of) && one.status !== "cancelled");
        chain.push(...next);
        layer = next.map((one) => one.id);
      }
      const back = first.status === "returned" || chain.some((one) => one.status === "returned");
      const fate = first.status === "cancelled" ? "cancelled" : back && chain.length ? "both" : back ? "returned" : chain.length ? "exchanged" : first.status === "delivered" ? "delivered" : first.status === "shipped" ? "out" : "waiting";
      for (const key of ["total", fate]) {
        sums[key][0]++;
        sums[key][1] += first.worth;
      }
    }
    const shown = {};
    for (const key of ["total", "delivered", "exchanged", "returned", "cancelled", "out", "waiting"]) {
      const box = main.locator(`[data-fate="${key}"]`);
      shown[key] = [num(await box.locator("[data-fate-n]").innerText()), num(await box.locator("[data-fate-worth]").innerText())];
    }
    const want = { ...sums, returned: [sums.returned[0] + sums.both[0], sums.returned[1] + sums.both[1]] };
    const exchanges = all.filter((one) => one.of).length;
    const places = ["delivered", "exchanged", "returned", "cancelled", "out", "waiting"];
    say("orders: the total is every order a customer placed, with no exchange order among them", shown.total[0] === sums.total[0] && near(shown.total[1], sums.total[1]) && shown.total[0] === all.length - exchanges, `${JSON.stringify(shown.total)} / ${JSON.stringify(sums.total)} of ${all.length} with ${exchanges} exchange orders`);
    say("orders: each place an order can be is what the database holds, and they add up to the total", places.every((key) => shown[key][0] === want[key][0] && near(shown[key][1], want[key][1])) && places.reduce((total, key) => total + shown[key][0], 0) === shown.total[0], JSON.stringify(shown) + " / " + JSON.stringify(want));
    await open("?period=all&more=orders", "[data-genius-days]");
    const board = main.locator("[data-genius-days]");
    // The chart: each row adds up to its sum, and the rows to every order.
    const rows = {};
    for (const key of ["delivered", "exchanged", "returned", "cancelled", "open"]) {
      const cells = (await board.locator(`[data-genius-row="${key}"] > span`).allInnerTexts()).slice(1).map(Number);
      rows[key] = [Number((await board.locator(`[data-genius-row="${key}"] [data-genius-sum]`).innerText()).replace(/,/g, "")), cells.reduce((total, value) => total + value, 0), cells.length];
    }
    const bars = await board.locator("[data-genius-bar]").count();
    say("board: the chart's rows add up, day by day, to every order", Object.values(rows).every((row) => row[0] === row[1] && row[2] === bars) && bars > 0 && rows.delivered[0] === sums.delivered[0] && rows.exchanged[0] === sums.exchanged[0] && rows.returned[0] === sums.returned[0] + sums.both[0] && rows.cancelled[0] === sums.cancelled[0] && rows.open[0] === sums.out[0] + sums.waiting[0] && Object.values(rows).reduce((total, row) => total + row[0], 0) === sums.total[0], JSON.stringify(rows) + " " + bars + " / " + JSON.stringify(sums));
    const doors = (await board.locator("[data-genius-doors] > span").allInnerTexts()).slice(1).map(Number).reduce((total, value) => total + value, 0);
    const reachedDoor = n("select count(*) from orders where delivered_at is not null and status in ('delivered', 'returned')");
    say("chart: its last line is every parcel delivered, by the day it was", doors === reachedDoor && num((await board.locator("[data-genius-doors] [data-genius-sum]").innerText())) === reachedDoor, `${doors} / ${reachedDoor}`);
  }

  // The chart is cut up by day, by week or by month, over the period chosen.
  {
    const board = main.locator("[data-genius-days]");
    const seen = {};
    const stays = [];
    for (const by of ["day", "week", "month"]) {
      const pill = board.locator(`[data-genius-by] a:has-text("${by[0].toUpperCase() + by.slice(1)}")`);
      await pill.scrollIntoViewIfNeeded();
      const topBefore = await pill.evaluate((el) => el.getBoundingClientRect().top);
      await pill.click();
      await page.waitForURL(`**/reports?*by=${by}*`);
      await board.locator(`[data-genius-by] a[aria-current]:has-text("${by[0].toUpperCase() + by.slice(1)}")`).waitFor();
      await page.waitForTimeout(250);
      // (Where the screen is after the click: it must not go back up.)
      stays.push(`${Math.abs((await pill.evaluate((el) => el.getBoundingClientRect().top)) - topBefore) < 3}:${(await page.evaluate(() => window.scrollY)) > 100}`);
      const cells = [];
      for (const key of ["delivered", "exchanged", "returned", "cancelled", "open"]) cells.push(...(await board.locator(`[data-genius-row="${key}"] > span`).allInnerTexts()).slice(1).map(Number));
      seen[by] = { title: await flat(board.locator("[data-genius-days-title]")), bars: await board.locator("[data-genius-bar]").count(), orders: cells.reduce((total, value) => total + value, 0), total: num(await main.locator('[data-fate="total"] [data-fate-n]').innerText()), url: page.url() };
    }
    say("board: the chart can be shown by day, by week or by month, and always holds every order", seen.day.title === "Orders by Day" && seen.week.title === "Orders by Week" && seen.month.title === "Orders by Month" && seen.day.bars >= seen.week.bars && seen.week.bars >= seen.month.bars && seen.month.bars >= 1 && ["day", "week", "month"].every((by) => seen[by].orders === seen[by].total && seen[by].url.includes("period=all")), JSON.stringify(seen));
    say("board: a click on how the chart is cut leaves the screen where it is (it does not go back up)", stays.join(" ") === "true:true true:true true:true", stays.join(" "));
    await main.locator('[data-report-period] a:has-text("Last 7 days")').click();
    await page.waitForURL("**/reports?*period=7*");
    say("board: another period keeps how the chart is cut", page.url().includes("by=month") && page.url().includes("more=orders"), page.url());
  }

  // A detail opens under the report, keeps the period, and closes again.
  await open("?period=all", "[data-report-more]");
  await main.locator('[data-more="products"]').click();
  await main.locator("[data-report-products]").waitFor();
  say("a detail opens under the report and keeps the period that was chosen", /period=all/.test(page.url()) && /more=products/.test(page.url()) && (await main.locator("[data-part]").count()) === 4 && (await main.locator("[data-report-stock]").count()) === 1, page.url());
  await main.locator('[data-report-period] a:has-text("Last 7 days")').click();
  await page.waitForURL("**/reports?*period=7*");
  await main.locator("[data-report-products]").waitFor();
  say("a period keeps the detail that was open", /more=products/.test(page.url()) && (await main.locator('[data-report-more] a[aria-expanded="true"]').getAttribute("data-more")) === "products", page.url());
  await main.locator('[data-more="products"]').click();
  await main.locator("[data-report-detail]").waitFor({ state: "detached" });
  say("a second click closes it", !/more=/.test(page.url()) && /period=7/.test(page.url()), page.url());

  /* ---------- Orders ---------- */
  await open("?period=all&more=orders", "[data-report-orders]");
  const received = await tile("orders", "received");
  const taken = n("select count(*) from orders where exchange_of_id is null");
  say("orders: orders taken is every order that is not an exchange", received === taken, `${received} / ${taken}`);
  const stands = {
    new: "status = 'new'",
    portal: "status in ('confirmed', 'packed')",
    shipped: "status = 'shipped'",
    delivered: "status = 'delivered'",
    "returned-part": "status = 'returned' and return_amount is not null",
    returned: "status = 'returned' and return_amount is null",
    refused: "status = 'cancelled' and dispatched_at is not null",
    cancelled: "status = 'cancelled' and dispatched_at is null",
  };
  let funnel = 0;
  const wrong = [];
  for (const [name, where] of Object.entries(stands)) {
    const shown = await share("[data-funnel]", name);
    const real = n(`select count(*) from orders where exchange_of_id is null and ${where}`);
    funnel += shown;
    if (shown !== real) wrong.push(`${name}: ${shown} / ${real}`);
  }
  say("orders: each step of what became of them is right", wrong.length === 0, wrong.join(", "));
  say("orders: the steps add up to the orders taken", funnel === received, `${funnel} / ${received}`);
  const swaps = n("select count(*) from orders where exchange_of_id is not null");
  say("orders: exchanges are counted apart", (await tile("orders", "exchanges")) === swaps, swaps);
  const stand = await tile("orders", "sales");
  const cityFoot = await foot("cities");
  const cityRows = (await main.locator('[data-report-table="cities"] tbody tr [data-label="Orders"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("orders: the cities add up to the orders taken", cityRows === received, `${cityRows} / ${received} ${cityFoot.join("|")}`);
  const days = (await main.locator("[data-weekdays] [data-share] b").allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("orders: the days of the week add up to the orders taken", days === received, `${days} / ${received}`);

  /* ---------- Products ---------- */
  await open("?period=all&more=products", "[data-report-products]");
  const sold = await tile("products", "units");
  const brought = await tile("products", "revenue");
  say("products: the pieces sold bring in the sales that stand", near(brought, stand), `${sold}, ${brought} / ${stand}`);
  const cost = await tile("products", "cost");
  const gain = await tile("products", "profit");
  say("products: profit is what they brought in less what they cost", near(brought - cost, gain), `${brought} - ${cost} / ${gain}`);
  const rows = main.locator('[data-report-table="products"] tbody tr[data-row]');
  const column = async (name) => (await rows.locator(`[data-label="${name}"]`).allInnerTexts()).map((text) => num(text) || 0);
  const soldRows = (await column("Sold")).reduce((sum, value) => sum + value, 0);
  const inStock = (await column("In stock")).reduce((sum, value) => sum + value, 0);
  say("products: the rows add up to the tile", soldRows === sold, `${soldRows} / ${sold}`);
  const shelf = n("select coalesce(sum(greatest(v.stock, 0)), 0) from variants v join products p on p.id = v.product_id where p.archived = false");
  say("products: stock in the table is the stock on the shelf", inStock === shelf, `${inStock} / ${shelf}`);
  const sizes = (await main.locator("[data-by-size] [data-share] b").allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("products: the sizes add up to the pieces sold", (await main.locator("[data-by-size] [data-share]").count()) === 0 ? sold === 0 : sizes === sold, `${sizes} / ${sold}`);
  const sent = await tile("products", "sent");
  const sentReal = n("select coalesce(sum(i.quantity), 0) from order_items i join orders o on o.id = i.order_id where o.dispatched_at is not null");
  say("products: pieces sent out is every piece on an order that left", sent === sentReal, `${sent} / ${sentReal}`);
  // Sorting: a click on a heading turns the rows around.
  if ((await rows.count()) > 1) {
    const names = () => rows.locator("[data-main]").allInnerTexts();
    await main.locator('[data-report-table="products"] [data-sort-by="0"]').click();
    const up = (await names()).map((text) => text.trim());
    await main.locator('[data-report-table="products"] [data-sort-by="0"]').click();
    const down = (await names()).map((text) => text.trim());
    say("products: a click on a heading sorts the table, a second click turns it round", up.join("|") === [...up].sort((a, b) => a.localeCompare(b)).join("|") && down.join("|") === [...up].reverse().join("|"), up.join("|") + " / " + down.join("|"));
  }

  /* ---------- Returns ---------- */
  await open("?period=all&more=returns", "[data-report-returns]");
  const back = {
    returned: n("select count(*) from orders where status = 'returned'"),
    refused: n("select count(*) from orders where status = 'cancelled' and dispatched_at is not null"),
    cancelled: n("select count(*) from orders where status = 'cancelled' and dispatched_at is null"),
    exchanges: n("select count(*) from orders where exchange_of_id is not null and status <> 'cancelled'"),
  };
  const backShown = { returned: await tile("returns", "returned"), refused: await tile("returns", "refused"), cancelled: await tile("returns", "cancelled"), exchanges: await tile("returns", "exchanges") };
  say("returns: returned, refused, cancelled and exchanged are counted right", JSON.stringify(back) === JSON.stringify(backShown), JSON.stringify(backShown) + " / " + JSON.stringify(back));
  say("returns: refunds are the refunds under Money", near(await tile("returns", "refunds"), -bridge.refunds), `${await tile("returns", "refunds")} / ${bridge.refunds}`);
  if (await main.locator("[data-back-cost]").count()) {
    const parts = {};
    for (const name of ["return-charges", "covered", "first-trips", "fees", "discarded", "total"]) parts[name] = await sumLine(name);
    say("returns: what it cost adds up", near(parts["return-charges"] + parts.covered + parts["first-trips"] + parts.fees + parts.discarded, parts.total) && near(parts.total, await tile("returns", "cost")), JSON.stringify(parts));
    const charges = n("select coalesce(sum(return_charge), 0) from orders where status = 'returned'");
    const fees = n("select coalesce(sum(cancel_fee), 0) from orders where status = 'cancelled'");
    say("returns: return charges and refused-parcel charges are what the database holds", near(parts["return-charges"], charges) && near(parts.fees, fees), `${parts["return-charges"]} / ${charges}, ${parts.fees} / ${fees}`);
  }

  /* ---------- Who delivered ---------- */
  await open("?period=all", "[data-who-table]");
  {
    const table = main.locator("[data-who-table]");
    const names = ["out", "delivered", "failed", "success", "days", "pending", "cod", "charges", "owed"];
    const read = (rows) => rows.evaluateAll((list, names) => list.map((row) => [row.dataset.who ?? "Everyone", ...names.map((name) => row.querySelector(`[data-n="${name}"]`).innerText.trim())]), names);
    const lines = await read(table.locator("tbody tr"));
    const [all] = await read(table.locator("[data-who-total]"));
    const value = (text) => (text === "—" ? 0 : num(text));
    const holder = "coalesce(d.name, o.rider_name || ' (rider)', 'Not given to anyone')";
    const from = "from orders o left join delivery_companies d on d.id = o.delivery_company_id";
    const real = (sql(`select string_agg(t.who || ':' || t.out || ':' || t.delivered || ':' || t.failed || ':' || t.cod || ':' || t.charges, '~') from (
      select ${holder} as who, count(*) filter (where o.status = 'shipped') as out, count(*) filter (where o.status = 'delivered') as delivered,
        count(*) filter (where o.status in ('cancelled', 'returned')) as failed,
        coalesce(sum(o.cod_amount) filter (where o.delivered_at is not null and o.status in ('delivered', 'returned')), 0) as cod,
        coalesce(sum(o.delivery_charge) filter (where o.delivered_at is not null and o.status in ('delivered', 'returned')), 0)
          + coalesce(sum(o.return_charge) filter (where o.status = 'returned'), 0)
          + coalesce(sum(coalesce(o.cancel_fee, 0) + coalesce(o.rider_cancel_pay, 0)) filter (where o.status = 'cancelled'), 0) as charges
      ${from} where o.status in ('shipped', 'delivered', 'cancelled', 'returned') group by 1) t`) || "").split("~").filter(Boolean).map((text) => text.split(":"));
    const off = real.filter(([name, out, delivered, failed, cod, charges]) => {
      const row = lines.find((one) => one[0] === name);
      return !row || value(row[1]) !== Number(out) || value(row[2]) !== Number(delivered) || value(row[3]) !== Number(failed) || !near(value(row[7]), Number(cod)) || !near(value(row[8]), Number(charges));
    });
    say("who delivered: every company and rider has what the database holds of theirs", real.length > 0 && off.length === 0, JSON.stringify(off) + " / " + JSON.stringify(lines));
    const adds = [1, 2, 3, 6, 7, 8, 9].filter((at) => !near(lines.reduce((total, row) => total + value(row[at]), 0), value(all[at])));
    say("who delivered: the last line adds the others up", adds.length === 0, JSON.stringify(all) + " wrong at " + adds.join(","));
    say("who delivered: what they charged is the charges under Money", near(value(all[8]), -bridge.charges), `${all[8]} / ${bridge.charges}`);
    // Success: what reached the customer (also when it was sent back later), of what went out.
    const went = `o.status in ('delivered', 'returned') or (o.status = 'cancelled' and (o.dispatched_at is not null or o.courier_kind in ('opened', 'returned') or coalesce(o.cancel_fee, 0) > 0))`;
    const rate = `coalesce(round(100.0 * count(*) filter (where o.status in ('delivered', 'returned')) / nullif(count(*) filter (where ${went}), 0)) || '%', '—')`;
    const rates = (sql(`select string_agg(t.who || ':' || t.rate, '~') from (select ${holder} as who, ${rate} as rate ${from} where o.delivery_company_id is not null or o.rider_name is not null group by 1) t`) || "").split("~").filter(Boolean).map((text) => text.split(":"));
    const wrong = rates.filter(([name, rate]) => lines.some((row) => row[0] === name && row[4] !== rate));
    const allRate = sql(`select ${rate} ${from} where o.delivery_company_id is not null or o.rider_name is not null`);
    say("who delivered: success is what reached the customer, of what went out", rates.length > 0 && wrong.length === 0 && all[4] === allRate, JSON.stringify(wrong) + ` / ${all[4]} / ${allRate} / ` + JSON.stringify(lines));
    const later = n("select count(*) from orders where status = 'returned'");
    say("who delivered: parcels sent back after their delivery are explained", later === 0 ? (await main.locator("[data-who-later]").count()) === 0 : (await flat(main.locator("[data-who-later]"))).startsWith(`${later} more parcel`), String(later));
    // A company owes what no accepted statement covers, and the accepted statements it has not paid.
    const unpaid = n("select coalesce(sum(stated_total), 0) from delivery_receipts where accepted_at is not null and received_at is null");
    const open = n(`select coalesce(sum(t.due), 0) from (
      select (case when o.status in ('delivered', 'returned') and o.delivered_at is not null then o.cod_amount - coalesce(o.delivery_charge, 0) else 0 end)
        - (case when o.status = 'returned' then coalesce(o.return_charge, 0) else 0 end) - (case when o.status = 'cancelled' then coalesce(o.cancel_fee, 0) else 0 end)
        - coalesce((select sum(l.to_settle + case when l.sorted_at is not null then coalesce(l.claim, 0) else 0 end) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where l.order_id = o.id and r.accepted_at is not null), 0) as due
      from orders o where o.delivery_company_id is not null and ((o.status in ('delivered', 'returned') and o.delivered_at is not null) or (o.status = 'cancelled' and coalesce(o.cancel_fee, 0) <> 0))) t`);
    const owes = lines.filter((row) => !row[0].endsWith("(rider)")).reduce((total, row) => total + value(row[9]), 0);
    say("who delivered: a company owes what is on no accepted statement, and the accepted ones not paid", near(owes, open + unpaid), `${owes} / ${open} + ${unpaid}`);
    const need = main.locator('[data-need="unpaid"]');
    const many = n("select count(*) from delivery_receipts where accepted_at is not null and received_at is null");
    say("needs you: accepted statements not paid yet, with their money", many === 0 ? (await need.count()) === 0 : near(num(await need.innerText()), unpaid) && (await need.innerText()).includes(`on ${many} accepted statement`), `${many} / ${unpaid}`);
    // What the delivered orders brought in, paid to the business already or not.
    if (bridge.sales >= 0.005) {
      const said = (await main.locator("[data-money-paid] b").allInnerTexts()).map(num);
      const inHand = n(`select coalesce(sum(case when o.payment = 'cod' or o.exchange_of_id is not null then o.cod_amount else o.total end), 0) from orders o
        where o.delivered_at is not null and o.status in ('delivered', 'returned') and o.rider_id is null and ((o.payment = 'prepaid' and o.exchange_of_id is null)
          or exists (select 1 from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where l.order_id = o.id and r.accepted_at is not null and r.received_at is not null
            and l.status ~* '\\mdelivered\\M' and l.status !~* '(cancel|return|\\mrto\\M|un-?delivered|not\\s+delivered)'))`);
      const byRider = n("select coalesce(sum(case when payment = 'cod' or exchange_of_id is not null then cod_amount else total end), 0) from orders where rider_id is not null and delivered_at is not null and status in ('delivered', 'returned')");
      say("money: what was paid to the business and what was not make up the sales", said.length === 2 && near(said[0] + said[1], bridge.sales) && said[0] > inHand - 0.006 && said[0] < inHand + byRider + 0.006, `${said} / ${bridge.sales} / ${inHand} + up to ${byRider}`);
    }
    say("who delivered: a line with nothing to show is left out", lines.every((row) => row.slice(1).some((text) => !/^(0|—|0%)$/.test(text))), JSON.stringify(lines));
    const cash = n("select coalesce(sum(coalesce((select sum(o.rider_cash) from orders o where o.rider_id = u.id), 0) - coalesce((select sum(h.amount + coalesce(h.commission, 0)) from rider_handovers h where h.rider_id = u.id), 0)), 0) from users u where u.role = 'rider'");
    const held = lines.filter((row) => row[0].endsWith("(rider)")).reduce((total, row) => total + value(row[9]), 0);
    say("who delivered: a rider owes the cash they hold", near(held, cash), `${held} / ${cash}`);
    const swaps = n("select count(*) from orders where status = 'delivered' and exchange_of_id is not null");
    const plain = n("select count(*) from orders where status = 'delivered' and exchange_of_id is null");
    const why = main.locator("[data-who-why]");
    say("who delivered: the parcels are explained as orders and exchange parcels", swaps === 0 ? (await why.count()) === 0 : (await flat(why)).startsWith(`${(swaps + plain).toLocaleString("en")} parcels delivered = ${plain.toLocaleString("en")} customer orders + ${swaps.toLocaleString("en")} exchange parcel`), (await why.count()) ? await flat(why) : "none");
    // A number opens the list of its orders, as long as the number says.
    const biggest = lines.reduce((best, row) => (value(row[2]) > value(best[2]) ? row : best), lines[0]);
    if (value(biggest[2]) > 0) {
      await table.locator(`tr[data-who="${biggest[0]}"] [data-n="delivered"] button`).click();
      const popup = page.locator("[role=dialog]:visible");
      await popup.locator("[data-holder-order]").first().waitFor();
      const listed = await popup.locator("[data-holder-order]").count();
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
      say("who delivered: a click on a number lists its orders", listed === value(biggest[2]), `${listed} / ${biggest[2]}`);
    }
  }

  /* ---------- People ---------- */
  await open("?period=all&more=people", "[data-report-people]");
  const buyers = n("select count(distinct customer_id) from orders where exchange_of_id is null");
  const twice = n("select count(*) from (select customer_id from orders where exchange_of_id is null group by 1 having count(*) > 1) t");
  say("people: customers who ordered, and those who ordered more than once", (await tile("people", "buyers")) === buyers && (await tile("people", "twice")) === twice && (await tile("people", "ever")) === buyers, `${await tile("people", "buyers")} / ${buyers}, ${await tile("people", "twice")} / ${twice}`);
  const staffOrders = (await main.locator('[data-report-table="staff"] tbody tr[data-row] [data-label="Orders"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("people: the orders of the staff add up to the orders taken", staffOrders === taken, `${staffOrders} / ${taken}`);
  // Over a week, new customers and returning ones make up everyone who ordered.
  await open("?period=7&more=people", "[data-report-people]");
  const week = { buyers: await tile("people", "buyers"), fresh: await tile("people", "fresh"), again: await tile("people", "again") };
  const zone = sql("select timezone from settings limit 1");
  const weekStart = `((date_trunc('day', now() at time zone '${zone}') - interval '6 days') at time zone '${zone}')`;
  const weekBuyers = n(`select count(distinct customer_id) from orders where exchange_of_id is null and created_at >= ${weekStart}`);
  const weekAgain = n(`select count(distinct o.customer_id) from orders o where o.exchange_of_id is null and o.created_at >= ${weekStart} and exists (select 1 from orders e where e.customer_id = o.customer_id and e.exchange_of_id is null and e.created_at < ${weekStart})`);
  say("people: new and returning customers of the week", week.buyers === weekBuyers && week.again === weekAgain && week.fresh + week.again === week.buyers, JSON.stringify(week) + ` / ${weekBuyers}, ${weekAgain}`);

  /* ---------- Stock ---------- */
  await open("?period=all&more=products", "[data-report-stock]");
  const worth = n("select coalesce(sum(greatest(v.stock, 0) * v.cost), 0) from variants v join products p on p.id = v.product_id where p.archived = false");
  say("stock: pieces on the shelf and what they are worth", (await tile("stock", "units")) === shelf && near(await tile("stock", "cost"), worth), `${await tile("stock", "units")} / ${shelf}, ${await tile("stock", "cost")} / ${worth}`);
  const lowOut = n("select count(*) from variants v join products p on p.id = v.product_id where p.archived = false and v.stock <= v.low_stock_at");
  say("stock: sizes and colors low or out", (await tile("stock", "low")) === lowOut, `${await tile("stock", "low")} / ${lowOut}`);
  const bought = n("select coalesce(sum(total_cost), 0) from stock_purchases");
  say("stock: what was bought is every batch", near(await sumLine("bought"), bought), `${await sumLine("bought")} / ${bought}`);

  /* ---------- a day, a range, and nonsense ---------- */
  const today = sql(`select (now() at time zone '${zone}')::date::text`);
  const todayOrders = n(`select count(*) from orders where exchange_of_id is null and (created_at at time zone '${zone}')::date = '${today}'`);
  await open(`?from=${today}&to=${today}&more=orders`, "[data-report-picked]");
  say("a single day shows only that day's orders", (await tile("orders", "received")) === todayOrders, `${await tile("orders", "received")} / ${todayOrders}`);
  await open("?from=2020-01-01&to=2020-01-03&more=orders", "[data-report-picked]");
  say("a stretch with no orders shows none", (await tile("orders", "received")) === 0 && /1.*3 Jan 2020|Jan 2020/.test(await flat(main.locator("[data-report-picked]"))), await flat(main.locator("[data-report-picked]")));
  await main.locator("[data-report-clear]").click();
  await page.waitForURL((url) => !/from=/.test(String(url)));
  await main.locator("[data-report-orders]").waitFor();
  say("the cross takes the days off and keeps the detail", (await main.locator("[data-report-picked]").count()) === 0 && /more=orders/.test(page.url()), page.url());
  // The calendar: a click on a day shows that day.
  await main.locator("[data-custom-period]").click();
  const calendar = main.locator("[data-period-form]");
  await calendar.waitFor();
  await calendar.locator(`[data-day="${today}"]`).click();
  await page.waitForURL(`**/reports?*from=${today}*`);
  await main.locator("[data-report-picked]").waitFor();
  say("a day clicked on the calendar is the day shown", /more=orders/.test(page.url()) && new RegExp(`to=${today}`).test(page.url()) && (await tile("orders", "received")) === todayOrders, page.url());
  // It opens for every stretch, with no broken figure in it.
  const broken = [];
  for (const tab of ["", "orders", "products", "returns", "people"]) {
    for (const query of ["period=7", "period=30", "period=90", "period=all", `from=${today}&to=${today}`, "from=2020-01-01&to=2020-01-03", "from=junk&to=also", "period=never"]) {
      const answer = await page.goto(`${BASE}/reports?${query}${tab ? `&more=${tab}` : ""}`);
      await main.locator("[data-report-more]").waitFor();
      const text = await main.innerText();
      if (answer.status() !== 200 || /NaN|undefined|Infinity|went wrong|couldn't be loaded/i.test(text)) broken.push(`${tab} ${query}`);
    }
  }
  // The old addresses of the tabs open the detail that has them now.
  const olds = [];
  for (const [tab, now] of [["orders", "orders"], ["products", "products"], ["stock", "products"], ["returns", "returns"], ["people", "people"], ["delivery", ""], ["overview", ""]]) {
    await page.goto(`${BASE}/reports?tab=${tab}`);
    await main.locator("[data-report-more]").waitFor();
    const open = (await main.locator("[data-report-detail]").count()) ? await main.locator("[data-report-detail]").getAttribute("data-report-detail") : "";
    if (open !== now) olds.push(`${tab}: ${open}`);
  }
  say("an old address of a tab opens the detail that has it now", olds.length === 0, olds.join(", "));
  say("the report and every detail open for every stretch of time, with no broken figure", broken.length === 0, broken.join(", "));
};
