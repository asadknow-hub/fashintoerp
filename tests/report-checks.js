// The report tabs, checked against figures counted straight from the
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

  /* ---------- the tabs and the period ---------- */
  await open("?period=all", "[data-bridge]");
  const tabs = (await main.locator("[data-report-tabs] a").allInnerTexts()).map((text) => text.trim());
  say("the report has its seven tabs", tabs.join(",") === "Overview,Orders,Products,Returns,Delivery,People,Stock", tabs.join(","));
  const cards = await flat(main.locator("[data-report-cards]"));
  const card = (name) => num((cards.match(new RegExp(name + " (.*?AED )?-?[\\d,.]+")) || [""])[0].replace(name, ""));
  const overview = {
    sales: card("Sales"),
    income: card("Income"),
    profit: card("Profit"),
    units: card("Units Sold"),
    stock: card("Stock on hand"),
    saleOrders: Number((cards.match(/Sales AED -?[\d,.]+ (\d+) order/) || [0, NaN])[1]),
  };
  // From sales to profit: every line adds up to the next.
  const bridge = {};
  for (const name of ["sales", "charges", "refunds", "income", "goods", "gross", "marketing", "salaries", "expenses", "net"]) bridge[name] = await sumLine(name);
  const maybe = async (name) => ((await main.locator(`[data-sum="${name}"]`).count()) ? sumLine(name) : 0);
  bridge.otherIn = await maybe("other-in");
  bridge.short = await maybe("short");
  bridge.lost = await maybe("lost");
  say("overview: sales less what riders did not collect, charges and refunds is the income", near(bridge.sales + bridge.short + bridge.charges + bridge.refunds, bridge.income) && near(bridge.income, overview.income), JSON.stringify(bridge) + cards);
  say("overview: income less the cost of the goods is the profit on the goods", near(bridge.income + bridge.goods, bridge.gross) && near(bridge.gross, overview.profit), JSON.stringify(bridge) + cards);
  say("overview: profit less lost goods, marketing, salaries and expenses is the net", near(bridge.gross + bridge.lost + bridge.marketing + bridge.salaries + bridge.expenses + bridge.otherIn, bridge.net), JSON.stringify(bridge));
  const delivered = n("select coalesce(sum(case when payment = 'cod' or exchange_of_id is not null then cod_amount else total end), 0) from orders where delivered_at is not null and status in ('delivered', 'returned')");
  say("overview: what delivered orders brought in is what the database holds", near(bridge.sales, delivered), `${bridge.sales} / ${delivered}`);
  // (Marketing follows the history of what was typed in, day by day, as the P&L page does.)
  const spent = n("select coalesce(sum(after - before), 0) from marketing_spend_log");
  say("overview: marketing is everything spent on it", near(-bridge.marketing, spent), `${bridge.marketing} / ${spent}`);

  const uncollected = n("select coalesce(sum(greatest(cod_amount - rider_cash - case when rider_short_decision = 'paid' then rider_short_amount else 0 end, 0)), 0) from orders where rider_cash is not null and delivered_at is not null and status in ('delivered', 'returned') and (payment = 'cod' or exchange_of_id is not null)");
  say("overview: what riders did not collect is what the database holds", near(-bridge.short, uncollected), `${bridge.short} / ${uncollected}`);
  // Salaries: what was paid on the Staff page and with payouts, each dirham once.
  const paidSalaries = n("select coalesce((select sum(amount - deducted) from salary_payments where payout_id is null), 0) + coalesce((select sum(amount) from transactions where direction = 'out' and stock_purchase_id is null and category = 'salaries'), 0) + coalesce((select sum(greatest(d.amount, coalesce((select sum(s.amount - s.deducted) from salary_payments s where s.payout_id = d.id), 0))) from payout_draws d where d.purpose = 'salaries'), 0)");
  say("overview: salaries are those of the Staff page and the payouts for salaries, counted once", near(-bridge.salaries, paidSalaries), `${bridge.salaries} / ${paidSalaries}`);
  const otherSpent = n("select coalesce((select sum(amount) from transactions where direction = 'out' and stock_purchase_id is null and category not in ('marketing', 'personal', 'salaries')), 0) + coalesce((select sum(amount) from payout_draws where purpose in ('subscriptions', 'misc')), 0)");
  say("overview: other expenses leave out stock, marketing and what owners took", near(-bridge.expenses, otherSpent), `${bridge.expenses} / ${otherSpent}`);
  const goods = n("select coalesce((select sum(i.quantity * i.unit_cost) from order_items i join orders o on o.id = i.order_id where o.delivered_at is not null and o.status in ('delivered', 'returned')), 0) - coalesce((select sum(i.quantity * i.unit_cost) from order_items i join orders o on o.id = i.order_id where i.back_state = 'stock' and o.delivered_at is not null), 0)");
  say("overview: the goods cost what the pieces that went out cost, less those back in stock", near(-bridge.goods, goods), `${bridge.goods} / ${goods}`);
  // What the delivered orders brought in, paid to the business already or not.
  if (bridge.sales >= 0.005) {
    const said = (await main.locator("[data-money-paid] b").allInnerTexts()).map(num);
    const inHand = n(`select coalesce(sum(case when o.payment = 'cod' or o.exchange_of_id is not null then o.cod_amount else o.total end), 0) from orders o
      where o.delivered_at is not null and o.status in ('delivered', 'returned') and o.rider_id is null and ((o.payment = 'prepaid' and o.exchange_of_id is null)
        or exists (select 1 from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where l.order_id = o.id and r.accepted_at is not null and r.received_at is not null
          and l.status ~* '\\mdelivered\\M' and l.status !~* '(cancel|return|\\mrto\\M|un-?delivered|not\\s+delivered)'))`);
    const byRider = n("select coalesce(sum(case when payment = 'cod' or exchange_of_id is not null then cod_amount else total end), 0) from orders where rider_id is not null and delivered_at is not null and status in ('delivered', 'returned')");
    say("overview: what was paid to the business and what was not make up the sales", said.length === 2 && near(said[0] + said[1], bridge.sales) && said[0] > inHand - 0.006 && said[0] < inHand + byRider + 0.006, `${said} / ${bridge.sales} / ${inHand} + up to ${byRider}`);
  }
  // The delivery companies' money is the same money as in the sum above.
  if (await main.locator("[data-payouts] tfoot").count()) {
    const all = (await main.locator("[data-payouts] tfoot td").allInnerTexts()).map(num);
    const cod = n("select coalesce(sum(cod_amount), 0) from orders where delivered_at is not null and status in ('delivered', 'returned')") - uncollected;
    say("overview: what the delivery companies and riders collected, kept and leave", near(all[2], cod) && near(-Math.abs(all[3]), bridge.charges) && near(all[4], cod + bridge.charges), `${all} / ${cod} / ${bridge.charges}`);
  }
  // Accepted statements whose money has not come in are waiting for someone.
  const unpaid = n("select coalesce(sum(stated_total), 0) from delivery_receipts where accepted_at is not null and received_at is null");
  {
    const need = main.locator('[data-need="unpaid"]');
    const many = n("select count(*) from delivery_receipts where accepted_at is not null and received_at is null");
    say("overview: accepted statements not paid yet, with their money", many === 0 ? (await need.count()) === 0 : near(num(await need.innerText()), unpaid) && (await need.innerText()).includes(`on ${many} accepted statement`), `${many} / ${unpaid}`);
  }

  // Stock: what all of it cost, and the part of the bills not paid yet.
  {
    const line = async (name) => num(await main.locator("dl a", { hasText: name }).locator("dd").innerText());
    const all = n("select coalesce(sum(total_cost), 0) from stock_purchases");
    const left = n("select coalesce(sum(greatest(p.total_cost - coalesce((select sum(t.amount) from transactions t where t.stock_purchase_id = p.id), 0), 0)), 0) from stock_purchases p");
    say("overview: what the stock bought cost, and what is still to pay for it", near(await line("Stock bought, at cost"), all) && near(await line("Still to pay for it"), left), `${await line("Stock bought, at cost")} / ${all}, ${await line("Still to pay for it")} / ${left}`);
  }
  // The parcels delivered are the customers' orders and the exchanges.
  if (bridge.sales >= 0.005) {
    const parcels = n("select count(*) from orders where delivered_at is not null and status in ('delivered', 'returned')");
    const swaps = n("select count(*) from orders where delivered_at is not null and status in ('delivered', 'returned') and exchange_of_id is not null");
    const said = await flat(main.locator('[data-sum="sales"] dt'));
    say("overview: the parcels delivered, with how many of them are exchanges", said.includes(`${parcels} ${parcels === 1 ? "parcel" : "parcels"}`) && (swaps === 0 || said.includes(`(${parcels - swaps} ${parcels - swaps === 1 ? "order" : "orders"} + ${swaps} ${swaps === 1 ? "exchange" : "exchanges"})`)), `${said} / ${parcels} ${swaps}`);
  }

  /* ---------- the board at the top: every order counted once ---------- */
  let returnsOnBoard = 0;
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
    const clean = [];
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
      if (fate === "delivered") clean.push(first);
    }
    const board = main.locator("[data-genius]");
    const cardOf = async (key) => [num(await board.locator(`[data-genius-card="${key}"] [data-genius-n]`).innerText()), num(await board.locator(`[data-genius-card="${key}"] [data-genius-worth]`).innerText())];
    const same = (got, want) => got[0] === want[0] && near(got[1], want[1]);
    const shown = { total: await cardOf("total"), cancelled: await cardOf("cancelled"), exchanged: await cardOf("exchanged"), returned: await cardOf("returned") };
    const exchanges = all.filter((one) => one.of).length;
    say("board: Total Orders is every order a customer placed, with no exchange order among them", same(shown.total, sums.total) && shown.total[0] === all.length - exchanges, `${JSON.stringify(shown.total)} / ${JSON.stringify(sums.total)} of ${all.length} with ${exchanges} exchange orders`);
    returnsOnBoard = shown.returned[0];
    say("board: cancelled, exchanged and returned orders are what the database holds", same(shown.cancelled, sums.cancelled) && same(shown.exchanged, sums.exchanged) && same(shown.returned, [sums.returned[0] + sums.both[0], sums.returned[1] + sums.both[1]]), JSON.stringify(shown) + " / " + JSON.stringify(sums));
    // The picture of sets: every order is in one place only, and the
    // places add up to the total, to the order.
    const places = ["delivered", "exchanged", "both", "returned", "cancelled", "out", "waiting"];
    const drawing = board.locator('[data-venn-drawing="wide"]');
    const drawn = {};
    for (const key of [...places, "total"]) drawn[key] = Number((await drawing.locator(`[data-venn="${key}"] [data-venn-n]`).textContent()).replace(/,/g, ""));
    const reached = await drawing.locator("[data-venn-reached]").textContent();
    const sumLine = await flat(board.locator("[data-genius-sum-line]"));
    say("board: the picture has every order in one place only, and its places add up to Total Orders exactly", places.every((key) => drawn[key] === sums[key][0]) && drawn.total === sums.total[0] && places.reduce((total, key) => total + drawn[key], 0) === shown.total[0] && reached.trim() === `Reached the customer · ${(sums.delivered[0] + sums.exchanged[0] + sums.both[0] + sums.returned[0]).toLocaleString("en")}` && Number((await board.locator("[data-genius-sum-total]").innerText()).replace(/,/g, "")) === shown.total[0] && sumLine.startsWith(`Successful ${sums.delivered[0]} + Exchanged ${sums.exchanged[0]} + Exchanged, then returned ${sums.both[0]} + Returned ${sums.returned[0]} + Cancelled ${sums.cancelled[0]} + Being delivered ${sums.out[0]} + Not sent out yet ${sums.waiting[0]} =`) && sumLine.endsWith("Total Orders"), JSON.stringify(drawn) + " " + reached + " | " + sumLine + " / " + JSON.stringify(sums));
    const stat = async (key) => num(await board.locator(`[data-genius-stat="${key}"] [data-genius-value]`).innerText());
    const line = async (key) => num(await board.locator(`[data-genius-line="${key}"] dd`).innerText());
    const live = { out: await stat("out"), waiting: await stat("waiting"), delivered: await stat("delivered"), revenue: await stat("revenue"), stock: await line("stock"), delivery: await line("delivery"), total: await line("total") };
    const cost = clean.length ? n(`select coalesce(sum(quantity * unit_cost), 0) from order_items where order_id in (${clean.map((one) => `'${one.id}'`).join(", ")})`) : 0;
    const charges = clean.reduce((total, one) => total + one.charge, 0);
    const cleanShort = clean.length ? n(`select coalesce(sum(greatest(cod_amount - rider_cash - case when rider_short_decision = 'paid' then rider_short_amount else 0 end, 0)), 0) from orders where rider_cash is not null and (payment = 'cod' or exchange_of_id is not null) and id in (${clean.map((one) => `'${one.id}'`).join(", ")})`) : 0;
    say("board: being delivered, fully delivered and what those brought in", live.out === sums.out[0] && live.waiting === sums.waiting[0] && live.delivered === sums.delivered[0] && near(live.revenue, sums.delivered[1] - cleanShort), JSON.stringify(live) + " / " + JSON.stringify(sums));
    say("board: the cost of the delivered orders is their stock and their delivery", near(live.stock, cost) && near(live.delivery, charges) && near(live.total, cost + charges), JSON.stringify(live) + ` / ${cost} + ${charges}`);
    // Why Delivery Status has another number: it counts parcels.
    const parcels = n("select count(*) from orders where status = 'delivered'");
    const swapped = n("select count(*) from orders where status = 'delivered' and exchange_of_id is not null");
    const why = parcels ? await flat(board.locator("[data-genius-parcels]")) : "";
    say("board: it says how the number on Delivery Status is made up", parcels === 0 || why.startsWith(`Delivery Status shows ${parcels} ${parcels === 1 ? "parcel" : "parcels"} delivered for the same days. It counts parcels on the day they arrived (${parcels - swapped} customer ${parcels - swapped === 1 ? "order" : "orders"} + ${swapped} exchange ${swapped === 1 ? "parcel" : "parcels"})`), `${parcels} ${swapped} ${why}`);
    const later = n("select count(*) from orders where status = 'returned' and delivered_at is not null");
    say("board: it says how many more arrived and were sent back later", parcels === 0 || later === 0 ? !why.includes("sent back later") : why.includes(`${later} more ${later === 1 ? "parcel" : "parcels"} arrived in these days and ${later === 1 ? "was" : "were"} sent back later`), `${later} ${why}`);
    // The chart: each row adds up to its sum, and the rows to every order.
    const rows = {};
    for (const key of ["delivered", "exchanged", "returned", "cancelled", "open"]) {
      const cells = (await board.locator(`[data-genius-row="${key}"] > span`).allInnerTexts()).slice(1).map(Number);
      rows[key] = [Number((await board.locator(`[data-genius-row="${key}"] [data-genius-sum]`).innerText()).replace(/,/g, "")), cells.reduce((total, value) => total + value, 0), cells.length];
    }
    const bars = await board.locator("[data-genius-bar]").count();
    say("board: the chart's rows add up, day by day, to every order", Object.values(rows).every((row) => row[0] === row[1] && row[2] === bars) && bars > 0 && rows.delivered[0] === sums.delivered[0] && rows.exchanged[0] === sums.exchanged[0] && rows.returned[0] === sums.returned[0] + sums.both[0] && rows.cancelled[0] === sums.cancelled[0] && rows.open[0] === sums.out[0] + sums.waiting[0] && Object.values(rows).reduce((total, row) => total + row[0], 0) === sums.total[0], JSON.stringify(rows) + " " + bars + " / " + JSON.stringify(sums));
  }

  // The chart is cut up by day, by week or by month, over the duration chosen.
  {
    const board = main.locator("[data-genius]");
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
      seen[by] = { title: await flat(board.locator("[data-genius-days-title]")), bars: await board.locator("[data-genius-bar]").count(), orders: cells.reduce((total, value) => total + value, 0), total: num(await board.locator('[data-genius-card="total"] [data-genius-n]').innerText()), url: page.url() };
    }
    say("board: the chart can be shown by day, by week or by month, and always holds every order", seen.day.title === "Orders by Day" && seen.week.title === "Orders by Week" && seen.month.title === "Orders by Month" && seen.day.bars >= seen.week.bars && seen.week.bars >= seen.month.bars && seen.month.bars >= 1 && ["day", "week", "month"].every((by) => seen[by].orders === seen[by].total && seen[by].url.includes("period=all")), JSON.stringify(seen));
    const durations = (await board.locator("[data-genius-duration] a").allInnerTexts()).map((text) => text.trim());
    await board.locator('[data-genius-duration] a:has-text("Last 7 days")').click();
    await page.waitForURL("**/reports?*period=7*");
    await board.locator('[data-genius-duration] a[aria-current]:has-text("Last 7 days")').waitFor();
    await page.waitForTimeout(250);
    stays.push(`${(await page.evaluate(() => window.scrollY)) > 100}`);
    say("board: a click on the chart's filters leaves the screen where it is (it does not go back up)", stays.join(" ") === "true:true true:true true:true true", stays.join(" "));
    say("board: the chart's duration changes the whole board, and keeps how the chart is cut", durations.join(",") === "Last 7 days,Last 30 days,Last 90 days,All time" && page.url().includes("by=month") && (await flat(board.locator("[data-genius-period]"))) === "Last 7 days" && (await flat(board.locator("[data-genius-days-title]"))) === "Orders by Month", durations.join(",") + " " + page.url());
    await open("?period=all", "[data-bridge]");
  }

  // A tab keeps the period, a period keeps the tab.
  await main.locator('[data-report-tabs] a:has-text("Products")').click();
  await main.locator("[data-report-products]").waitFor();
  say("a tab keeps the period that was chosen", /period=all/.test(page.url()) && /tab=products/.test(page.url()), page.url());
  await main.locator('[data-report-period] a:has-text("Last 7 days")').click();
  await page.waitForURL("**/reports?*period=7*");
  await main.locator("[data-report-products]").waitFor();
  say("a period keeps the tab that was open", /tab=products/.test(page.url()) && (await main.locator('[data-report-tabs] a[aria-current="page"]').innerText()).trim() === "Products", page.url());

  /* ---------- Orders ---------- */
  await open("?period=all&tab=orders", "[data-report-orders]");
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
  const swaps = n("select count(*) from orders where exchange_of_id is not null and status <> 'cancelled'");
  say("orders: exchanges are counted apart", (await tile("orders", "exchanges")) === swaps, swaps);
  say("orders: sales that stand match the overview", near(await tile("orders", "sales"), overview.sales), `${await tile("orders", "sales")} / ${overview.sales}`);
  // The same returns as on the board: the orders sent back, or whose exchange was.
  const rate = await flat(main.locator('[data-rate="return"]'));
  say("orders: the orders returned after delivery are the board's returns", Number((/ (\d+) of \d+ delivered$/.exec(rate) || [0, NaN])[1]) === returnsOnBoard, `${rate} / ${returnsOnBoard}`);
  const cityFoot = await foot("cities");
  const cityRows = (await main.locator('[data-report-table="cities"] tbody tr [data-label="Orders"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("orders: the cities add up to the orders taken", cityRows === received, `${cityRows} / ${received} ${cityFoot.join("|")}`);
  const days = (await main.locator("[data-weekdays] [data-share] b").allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("orders: the days of the week add up to the orders taken", days === received, `${days} / ${received}`);

  /* ---------- Products ---------- */
  await open("?period=all&tab=products", "[data-report-products]");
  const sold = await tile("products", "units");
  const brought = await tile("products", "revenue");
  say("products: pieces sold and what they brought in match the overview", sold === overview.units && near(brought, overview.sales), `${sold} / ${overview.units}, ${brought} / ${overview.sales}`);
  const cost = await tile("products", "cost");
  const gain = await tile("products", "profit");
  say("products: profit is what they brought in less what they cost", near(brought - cost, gain), `${brought} - ${cost} / ${gain}`);
  const rows = main.locator('[data-report-table="products"] tbody tr[data-row]');
  const column = async (name) => (await rows.locator(`[data-label="${name}"]`).allInnerTexts()).map((text) => num(text) || 0);
  const soldRows = (await column("Sold")).reduce((sum, value) => sum + value, 0);
  const inStock = (await column("In stock now")).reduce((sum, value) => sum + value, 0);
  say("products: the rows add up to the tile", soldRows === sold, `${soldRows} / ${sold}`);
  const onOrders = Number((/on (\d+) orders?$/.exec(await flat(main.locator('[data-tile="units"]'))) || [0, NaN])[1]);
  say("products: the pieces were sold on the orders that stand", onOrders === overview.saleOrders && num((await foot("products"))[1]) === overview.saleOrders, `${onOrders} / ${overview.saleOrders} ${(await foot("products"))[1]}`);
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
  await open("?period=all&tab=returns", "[data-report-returns]");
  const back = {
    returned: n("select count(*) from orders where status = 'returned'"),
    refused: n("select count(*) from orders where status = 'cancelled' and dispatched_at is not null"),
    cancelled: n("select count(*) from orders where status = 'cancelled' and dispatched_at is null"),
    exchanges: n("select count(*) from orders where exchange_of_id is not null and status <> 'cancelled'"),
  };
  const backShown = { returned: await tile("returns", "returned"), refused: await tile("returns", "refused"), cancelled: await tile("returns", "cancelled"), exchanges: await tile("returns", "exchanges") };
  say("returns: returned, refused, cancelled and exchanged are counted right", JSON.stringify(back) === JSON.stringify(backShown), JSON.stringify(backShown) + " / " + JSON.stringify(back));
  // On their way back: what Delivery Status has as not returned yet.
  const pending = n(`select coalesce(sum(i.quantity), 0) from order_items i join orders o on o.id = i.order_id left join orders f on f.id = i.back_for
    where i.back_state is null and case when i.back_for is not null then (case when i.back_return then f.returned_at else f.delivered_at end)
      when o.status = 'returned' then o.returned_at when o.status = 'cancelled' and o.dispatched_at is not null then o.cancelled_at end is not null`);
  const awaited = num(await main.locator('[data-back-piece="awaited"] dd').first().innerText());
  say("returns: the pieces on their way back", awaited === pending, `${awaited} / ${pending}`);
  say("returns: refunds are the refunds of the overview", near(await tile("returns", "refunds"), -bridge.refunds), `${await tile("returns", "refunds")} / ${bridge.refunds}`);
  if (await main.locator("[data-back-cost]").count()) {
    const parts = {};
    for (const name of ["return-charges", "covered", "first-trips", "fees", "discarded", "total"]) parts[name] = await sumLine(name);
    say("returns: what it cost adds up", near(parts["return-charges"] + parts.covered + parts["first-trips"] + parts.fees + parts.discarded, parts.total) && near(parts.total, await tile("returns", "cost")), JSON.stringify(parts));
    const charges = n("select coalesce(sum(return_charge), 0) from orders where status = 'returned'");
    const fees = n("select coalesce(sum(coalesce(cancel_fee, 0) + coalesce(rider_cancel_pay, 0)), 0) from orders where status = 'cancelled'");
    say("returns: return charges and refused-parcel charges are what the database holds", near(parts["return-charges"], charges) && near(parts.fees, fees), `${parts["return-charges"]} / ${charges}, ${parts.fees} / ${fees}`);
  }

  /* ---------- Delivery ---------- */
  await open("?period=all&tab=delivery", "[data-report-delivery]");
  const went = "(status in ('shipped', 'delivered', 'returned') or (status = 'cancelled' and (dispatched_at is not null or courier_kind in ('opened', 'returned') or coalesce(cancel_fee, 0) > 0)))";
  const handed = n(`select count(*) from orders where ${went}`);
  say("delivery: parcels sent out is every order that left", (await tile("delivery", "handed")) === handed, `${await tile("delivery", "handed")} / ${handed}`);
  const out = n("select count(*) from orders where status = 'shipped'");
  say("delivery: still on the way is every parcel dispatched and not finished", (await tile("delivery", "out")) === out, out);
  const long = n("select count(*) from orders where status = 'shipped' and dispatched_at < now() - interval '7 days'");
  const saidOut = await flat(main.locator('[data-tiles="delivery"] [data-tile="out"]'));
  const listed = await main.locator("[data-stuck] tbody tr").count();
  say("delivery: every parcel out for over a week is counted, and the oldest 30 are listed", saidOut.includes(`${long} ${long === 1 ? "has" : "have"} been out over 7 days`) && listed === Math.min(long, 30), `${saidOut} / ${long}, ${listed} listed`);
  const collected = n("select coalesce(sum(cod_amount), 0) from orders where delivered_at is not null and status in ('delivered', 'returned')") - uncollected;
  const companyRows = main.locator('[data-report-table="companies"] tbody tr[data-row]');
  const collectedShown = (await companyRows.locator('[data-label="Collected"]').allInnerTexts()).reduce((sum, text) => sum + num(text), 0);
  say("delivery: what the companies collected is the COD of what they delivered", near(collectedShown, collected), `${collectedShown} / ${collected}`);
  const keptShown = (await companyRows.locator('[data-label="They kept"]').allInnerTexts()).reduce((sum, text) => sum + Math.abs(num(text)), 0);
  say("delivery: what they kept is the charges of the overview", near(keptShown, -bridge.charges), `${keptShown} / ${bridge.charges}`);
  // Each one's own line: what reached the customer, was refused, is on the way, and the share of it that worked.
  {
    const holder = "coalesce(c.name, case when o.rider_id is not null or o.rider_name is not null then 'Our own riders' else 'No company chosen' end)";
    const left = went.replace(/\b(status|dispatched_at|courier_kind|cancel_fee)\b/g, "o.$1");
    const real = JSON.parse(sql(`select coalesce(json_agg(t), '[]') from (select ${holder} as who, count(*)::int as sent, (count(*) filter (where o.status in ('delivered', 'returned')))::int as reached, (count(*) filter (where o.status = 'cancelled'))::int as refused, (count(*) filter (where o.status = 'shipped'))::int as out from orders o left join delivery_companies c on c.id = o.delivery_company_id where ${left} group by 1) t`));
    const cell = async (row, name) => (await row.locator(`[data-label="${name}"]`).innerText()).trim();
    const off = [];
    for (const one of real) {
      const row = main.locator(`[data-report-table="companies"] tbody tr[data-row="${one.who}"]`);
      const done = one.reached + one.refused;
      const want = [one.sent, one.reached, one.refused, one.out].join("|") + "|" + (done ? `${Math.round((one.reached * 100) / done)}%` : "—");
      const got = [await cell(row, "Sent out"), await cell(row, "Reached"), await cell(row, "Refused"), await cell(row, "On the way"), await cell(row, "Success")].join("|");
      if (got !== want) off.push(`${one.who}: ${got} / ${want}`);
    }
    say("delivery: each company's line is what the database holds of it", real.length > 0 && off.length === 0, off.join(", "));
    // A company owes what no accepted statement covers, and the accepted statements it has not paid; our riders the cash they hold.
    const open = n(`select coalesce(sum(t.due), 0) from (
      select (case when o.status in ('delivered', 'returned') and o.delivered_at is not null then o.cod_amount - coalesce(o.delivery_charge, 0) else 0 end)
        - (case when o.status = 'returned' then coalesce(o.return_charge, 0) else 0 end) - (case when o.status = 'cancelled' then coalesce(o.cancel_fee, 0) else 0 end)
        - coalesce((select sum(l.to_settle + case when l.sorted_at is not null then coalesce(l.claim, 0) else 0 end) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where l.order_id = o.id and r.accepted_at is not null), 0) as due
      from orders o where o.delivery_company_id is not null and ((o.status in ('delivered', 'returned') and o.delivered_at is not null) or (o.status = 'cancelled' and coalesce(o.cancel_fee, 0) <> 0))) t`);
    const cash = n("select coalesce(sum(coalesce((select sum(o.rider_cash) from orders o where o.rider_id = u.id), 0) - coalesce((select sum(h.amount + coalesce(h.commission, 0)) from rider_handovers h where h.rider_id = u.id), 0)), 0) from users u where u.role = 'rider'");
    const owes = {};
    for (const row of await companyRows.all()) owes[await row.getAttribute("data-row")] = num(await cell(row, "Owes now"));
    const theirs = Object.entries(owes).reduce((total, [name, sum]) => total + (name === "Our own riders" ? 0 : sum), 0);
    say("delivery: a company owes what is on no accepted statement, and the accepted ones not paid", near(theirs, open + unpaid) && near(await tile("delivery", "owed"), open + unpaid), `${JSON.stringify(owes)} / ${open} + ${unpaid} / ${await tile("delivery", "owed")}`);
    say("delivery: our own riders owe the cash they hold", near(owes["Our own riders"] ?? 0, cash), `${owes["Our own riders"]} / ${cash}`);
    // The same count as on the Delivery Status page.
    const kept = n("select count(*) from orders where status = 'delivered'");
    const later = n("select count(*) from orders where status = 'returned'");
    const said = kept + later ? await flat(main.locator("[data-report-parcels]")) : "";
    say("delivery: what reached the customer is what Delivery Status shows, and what was sent back later", kept + later === 0 || (said.startsWith(`${kept + later} reached = ${kept} delivered, as on Delivery Status`) && (later === 0 || said.includes(`+ ${later} delivered and sent back later`))), said);
  }
  say("delivery: a company with nothing to show is left out", (await companyRows.evaluateAll((list) => list.filter((row) => [...row.querySelectorAll("td")].slice(1).every((cell) => /^(0|—|AED 0\.00)?$/.test(cell.innerText.trim()))).length)) === 0);

  /* ---------- People ---------- */
  await open("?period=all&tab=people", "[data-report-people]");
  const buyers = n("select count(distinct customer_id) from orders where exchange_of_id is null");
  const twice = n("select count(*) from (select customer_id from orders where exchange_of_id is null group by 1 having count(*) > 1) t");
  say("people: customers who ordered, and those who ordered more than once", (await tile("people", "buyers")) === buyers && (await tile("people", "twice")) === twice && (await tile("people", "ever")) === buyers, `${await tile("people", "buyers")} / ${buyers}, ${await tile("people", "twice")} / ${twice}`);
  const staffOrders = (await main.locator('[data-report-table="staff"] tbody tr[data-row] [data-label="Orders"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
  say("people: the orders of the staff add up to the orders taken", staffOrders === taken, `${staffOrders} / ${taken}`);
  // Repeat customers, and the orders of the best ones, are those of the Customers page.
  {
    const again = await flat(main.locator('[data-tile="repeat"]'));
    const swapsBy = (await main.locator('[data-report-table="staff"] tbody tr[data-row] [data-label="Exchanges"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
    const returnedBy = (await main.locator('[data-report-table="staff"] tbody tr[data-row] [data-label="Returned"]').allInnerTexts()).reduce((sum, text) => sum + Number(text.trim()), 0);
    say("people: the staff's exchanges and returns are those of the Orders tab", swapsBy === swaps && returnedBy === returnsOnBoard, `${swapsBy} / ${swaps}, ${returnedBy} / ${returnsOnBoard}`);
    await page.goto(BASE + "/customers");
    await main.locator("h1").waitFor();
    const there = await flat(main);
    const found = /Repeat customers (\d+) (\d+)% of those who bought/i.exec(there);
    say("people: repeat customers are those of the Customers page", !found || (again.includes(`${found[1]} of the `) && again.includes(` ${found[2]}% `)), `${again} / ${found && found[0]}`);
  }
  // Over a week, new customers and returning ones make up everyone who ordered.
  await open("?period=7&tab=people", "[data-report-people]");
  const week = { buyers: await tile("people", "buyers"), fresh: await tile("people", "fresh"), again: await tile("people", "again") };
  const zone = sql("select timezone from settings limit 1");
  const weekStart = `((date_trunc('day', now() at time zone '${zone}') - interval '6 days') at time zone '${zone}')`;
  const weekBuyers = n(`select count(distinct customer_id) from orders where exchange_of_id is null and created_at >= ${weekStart}`);
  const weekAgain = n(`select count(distinct o.customer_id) from orders o where o.exchange_of_id is null and o.created_at >= ${weekStart} and exists (select 1 from orders e where e.customer_id = o.customer_id and e.exchange_of_id is null and e.created_at < ${weekStart})`);
  say("people: new and returning customers of the week", week.buyers === weekBuyers && week.again === weekAgain && week.fresh + week.again === week.buyers, JSON.stringify(week) + ` / ${weekBuyers}, ${weekAgain}`);

  /* ---------- Stock ---------- */
  await open("?period=all&tab=stock", "[data-report-stock]");
  const worth = n("select coalesce(sum(greatest(v.stock, 0) * v.cost), 0) from variants v join products p on p.id = v.product_id where p.archived = false");
  say("stock: pieces on the shelf and what they are worth", (await tile("stock", "units")) === shelf && near(await tile("stock", "cost"), worth) && shelf === overview.stock, `${await tile("stock", "units")} / ${shelf}, ${await tile("stock", "cost")} / ${worth}, overview ${overview.stock}`);
  const lowOut = n("select count(*) from variants v join products p on p.id = v.product_id where p.archived = false and v.stock <= v.low_stock_at");
  say("stock: sizes and colors low or out", (await tile("stock", "low")) === lowOut, `${await tile("stock", "low")} / ${lowOut}`);
  const bought = n("select coalesce(sum(total_cost), 0) from stock_purchases");
  const stillToPay = n("select coalesce(sum(greatest(p.total_cost - coalesce((select sum(t.amount) from transactions t where t.stock_purchase_id = p.id), 0), 0)), 0) from stock_purchases p");
  say("stock: what is still to pay of it", near(await sumLine("left"), stillToPay), `${await sumLine("left")} / ${stillToPay}`);
  say("stock: what was bought is every batch", near(await sumLine("bought"), bought), `${await sumLine("bought")} / ${bought}`);

  /* ---------- a day, a range, and nonsense ---------- */
  const today = sql(`select (now() at time zone '${zone}')::date::text`);
  const todayOrders = n(`select count(*) from orders where exchange_of_id is null and (created_at at time zone '${zone}')::date = '${today}'`);
  await open(`?from=${today}&to=${today}&tab=orders`, "[data-report-picked]");
  say("a single day shows only that day's orders", (await tile("orders", "received")) === todayOrders, `${await tile("orders", "received")} / ${todayOrders}`);
  await open("?from=2020-01-01&to=2020-01-03&tab=orders", "[data-report-picked]");
  say("a stretch with no orders shows none", (await tile("orders", "received")) === 0 && /1.*3 Jan 2020|Jan 2020/.test(await flat(main.locator("[data-report-picked]"))), await flat(main.locator("[data-report-picked]")));
  await main.locator("[data-report-clear]").click();
  await page.waitForURL((url) => !/from=/.test(String(url)));
  await main.locator("[data-report-orders]").waitFor();
  say("the cross takes the days off and keeps the tab", (await main.locator("[data-report-picked]").count()) === 0 && /tab=orders/.test(page.url()), page.url());
  // The calendar: a click on a day shows that day.
  await main.locator("[data-custom-period]").click();
  const calendar = main.locator("[data-period-form]");
  await calendar.waitFor();
  await calendar.locator(`[data-day="${today}"]`).click();
  await page.waitForURL(`**/reports?*from=${today}*`);
  await main.locator("[data-report-picked]").waitFor();
  say("a day clicked on the calendar is the day shown", /tab=orders/.test(page.url()) && new RegExp(`to=${today}`).test(page.url()) && (await tile("orders", "received")) === todayOrders, page.url());
  // Every tab opens for every stretch, with no broken figure in it.
  const broken = [];
  for (const tab of ["overview", "orders", "products", "returns", "delivery", "people", "stock"]) {
    for (const query of ["period=7", "period=30", "period=90", "period=all", `from=${today}&to=${today}`, "from=2020-01-01&to=2020-01-03", "from=junk&to=also", "period=never"]) {
      const answer = await page.goto(`${BASE}/reports?${query}&tab=${tab}`);
      await main.locator("[data-report-tabs]").waitFor();
      const text = await main.innerText();
      if (answer.status() !== 200 || /NaN|undefined|Infinity|-0\.00|went wrong|couldn't be loaded/i.test(text)) broken.push(`${tab} ${query}`);
    }
  }
  say("every tab opens for every stretch of time, with no broken figure", broken.length === 0, broken.join(", "));
};
