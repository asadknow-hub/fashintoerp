// RideNow's own files: its settlement statement (an Excel sheet) on Delivery
// Receipts, and its export of every shipment (a CSV file) for "Update from
// File". Run after the other suites, on the data they
// leave behind (server on port 3000). Everything in the sample files is
// made up (see make-ridenow-samples.py).
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const BASE = process.env.BASE ?? "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
// (The query goes inside double quotes: never a double quote or a dollar sign in one.)
const sql = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
const flat = async (locator) => ((await locator.evaluate((el) => (el instanceof HTMLElement ? el.innerText : el.textContent))) ?? "").replace(/\s+/g, " ").trim();
const sample = (name) => __dirname + "/" + name;

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const token = `ridenow-${crypto.randomBytes(24).toString("hex")}`;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = 'admin' and active order by created_at limit 1`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
  const boss = await context.newPage();
  boss.on("pageerror", (e) => errors.push(String(e)));
  // (A refused upload answers "400", or "409" for a statement already there, which the browser notes in its log: that is the refusal being tested.)
  boss.on("console", (m) => m.type() === "error" && !/status of 40[09]/.test(m.text()) && errors.push(m.text()));

  // What this file makes up goes, before (left by a run that stopped halfway) and after.
  const ours = "tracking_number ~ '^FO981[0-9][0-9]$'";
  const tidy = () => {
    sql("delete from delivery_receipts where invoice_no like 'MPO-SAMPLE%'");
    sql(`delete from audit_log where order_id in (select id from orders where ${ours})`);
    sql(`delete from stock_movements where order_id in (select id from orders where ${ours})`);
    sql(`delete from order_items where order_id in (select id from orders where ${ours})`);
    sql(`delete from orders where ${ours}`);
    sql("delete from customers where name like 'RideNow Tester %'");
    sql("delete from delivery_status_ignored where company_id in (select id from delivery_companies where name = 'RideNow')");
    sql("delete from delivery_status_uploads where company_name = 'RideNow'");
    sql("delete from delivery_companies where name = 'RideNow'");
  };
  tidy();
  const other = sql("select id || '|' || name from delivery_companies where active order by created_at, name limit 1").split("|");
  const rideNow = sql("insert into delivery_companies (name, rate) values ('RideNow', 15) returning id").split("\n")[0];
  const piece = sql("select id from variants order by sku limit 1");
  // An order with RideNow, taken on Dec 8: (FO number, COD, where it is).
  const steps = {
    new: ["", ""],
    confirmed: [", portal_at", ", '2026-12-08 10:00+04'"],
    shipped: [", portal_at, dispatched_at", ", '2026-12-08 10:00+04', '2026-12-08 12:00+04'"],
    delivered: [", portal_at, dispatched_at, delivered_at, delivery_charge", ", '2026-12-08 10:00+04', '2026-12-08 12:00+04', '2026-12-09 12:00+04', 15"],
  };
  const made = (ref, cod, status) => {
    const who = sql(`insert into customers (name, phone) values ('RideNow Tester ${ref}', '05011${ref.slice(-5)}') returning id`).split("\n")[0];
    const [columns, values] = steps[status];
    const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street, status, delivery_company_id, created_at${columns}) values ('${who}', 'cod', ${cod}, ${cod}, '${ref}', 'United Arab Emirates', 'Abu Dhabi', 'Khalifa City', 'Villa 1', '${status}', '${rideNow}', '2026-12-08 09:00+04'${values}) returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${piece}', 1, ${cod})`);
    return id;
  };
  const order = (ref, what) => sql(`select ${what} from orders where tracking_number = '${ref}'`);

  /* ---------- The settlement statement (Excel) on Delivery Receipts ---------- */
  made("FO98101", 169, "shipped");
  made("FO98102", 99, "delivered");
  made("FO98103", 99, "shipped");
  made("FO98104", 99, "shipped");
  await boss.goto(BASE + "/accounts/receipts");
  const upload = boss.locator("main:visible [data-upload-statement]");
  await upload.waitFor();
  const from = upload.locator('select[name="companyId"]');
  const send = () => upload.locator('button:has-text("Upload Statement")').click();
  const refusedWith = async () => {
    await upload.locator("[role=alert]").waitFor();
    const said = await flat(upload.locator("[role=alert]"));
    return said;
  };
  // Choosing the Excel sheet chooses RideNow with it; a PDF goes back to the usual company.
  const before = await from.inputValue();
  await upload.locator("input[type=file]").setInputFiles(sample("sample-ridenow-statement.xlsx"));
  const withSheet = await from.inputValue();
  await upload.locator("input[type=file]").setInputFiles(sample("sample-statement.pdf"));
  const withPdf = await from.inputValue();
  // Their sheet under another company's name, or a PDF under theirs, is refused.
  await from.selectOption(rideNow);
  await send();
  const pdfAsTheirs = await refusedWith();
  await upload.locator("input[type=file]").setInputFiles(sample("sample-ridenow-statement.xlsx"));
  await from.selectOption(other[0]);
  await send();
  await upload.locator('[role=alert]:has-text("Excel sheet, as RideNow sends it")').waitFor();
  const sheetAsOthers = await refusedWith();
  // A sheet that says more is paid than its lines add up to is refused whole.
  await upload.locator("input[type=file]").setInputFiles(sample("sample-ridenow-statement-bad.xlsx"));
  await send();
  await upload.locator('[role=alert]:has-text("add up to")').waitFor();
  const wrongSum = await refusedWith();
  check("ridenow statement: choosing their Excel sheet chooses RideNow; their sheet under another company, a PDF under theirs, or a sheet that does not add up is refused, and nothing is saved",
    before !== rideNow && withSheet === rideNow && withPdf === before && pdfAsTheirs.startsWith("RideNow's statement is an Excel sheet (.xlsx).") && sheetAsOthers === `This is an Excel sheet, as RideNow sends it, but "${other[1]}" is chosen. Choose RideNow under "From".` && wrongSum === "The lines of the statement add up to 332.00, but it says 400.00 is paid. Nothing was saved; send this file to be looked at." && sql("select count(*) from delivery_receipts where invoice_no like 'MPO-SAMPLE%'") === "0",
    [before !== rideNow, withSheet === rideNow, withPdf === before, pdfAsTheirs, sheetAsOthers, wrongSum].join(" // "));

  // The statement itself: read, and set against the orders line by line.
  await upload.locator("input[type=file]").setInputFiles(sample("sample-ridenow-statement.xlsx"));
  await send();
  await boss.waitForURL(/\/accounts\/receipts\/[0-9a-f-]{36}$/);
  const sheet = boss.locator("main:visible [data-receipt]");
  await sheet.locator("[data-settle]").waitFor();
  const facts = await flat(sheet.locator("[data-receipt-facts]"));
  const totals = await flat(sheet.locator("[data-settle-totals]"));
  const row = (ref) => sheet.locator(`tr[data-row="${ref}"]`);
  const lines = {};
  for (const ref of ["FO98101", "FO98102", "FO98103", "FO98104", "FO98199"]) lines[ref] = `${await row(ref).getAttribute("data-tone")}: ${await flat(row(ref))}`;
  check("ridenow statement: it is read: its number, the period, the shipments and what they pay",
    (await flat(sheet.locator("h1"))) === "Statement MPO-SAMPLE01" && facts.includes("Settlement period Dec 9, 2026 – Dec 9, 2026") && facts.includes("Shipments 5") && facts.includes("Net total they pay AED 332.00") && totals === "Total shipments 5 Amount total (COD) AED 407.00 Charges − AED 75.00 Net total AED 332.00" && sql("select c.name from delivery_receipts r join delivery_companies c on c.id = r.company_id where r.invoice_no = 'MPO-SAMPLE01'") === "RideNow",
    facts + " // " + totals);
  check("ridenow statement: a line with COD is a delivery (marked, matched, or stopped when the COD is short); a line with none is left for a person; a number that is no order is said",
    lines.FO98101.startsWith("blue:") && lines.FO98101.includes("You have it as Dispatched. It is marked Delivered, delivery charge AED 15.00.") && lines.FO98101.includes("Delivered AED 169.00 AED 15.00 AED 154.00") && lines.FO98102.startsWith("green:") && lines.FO98102.includes("Matches") && lines.FO98103.startsWith("red:") && lines.FO98103.includes("COD: the order says AED 99.00, they report AED 89.00: AED 10.00 less.") && lines.FO98104.includes("Their status “No COD collected” is not one the system knows. Look at this order yourself.") && lines.FO98104.includes("− AED 15.00") && lines.FO98199.includes("FO98199 is not an order in the system."),
    Object.values(lines).join(" // "));

  // Accepted: the delivery is marked on the day of the statement, with their charge.
  await sheet.locator('button:has-text("Accept")').click();
  await boss.locator("[data-ask-yes]").click();
  await sheet.locator('button:has-text("Money received")').waitFor();
  const marked = order("FO98101", "status || '|' || delivery_charge || '|' || (delivered_at at time zone 'Asia/Dubai')::date");
  const kept = `${order("FO98102", "status")}|${order("FO98104", "status")}`;
  // The same statement again is not taken twice.
  await boss.goto(BASE + "/accounts/receipts");
  await upload.locator("input[type=file]").setInputFiles(sample("sample-ridenow-statement.xlsx"));
  await send();
  const again = await refusedWith();
  check("ridenow statement: accepting it marks the delivery (their charge, the day of the statement) and leaves what needs a person; the same statement is not taken twice",
    marked === "delivered|15.00|2026-12-09" && kept === "delivered|shipped" && again.startsWith("Statement MPO-SAMPLE01 was already uploaded."),
    [marked, kept, again].join(" // "));

  /* ---------- Their export of every shipment (CSV): Delivery Status ---------- */
  made("FO98111", 99, "new");
  made("FO98112", 139, "confirmed");
  made("FO98113", 159, "shipped");
  made("FO98114", 99, "shipped");
  made("FO98115", 99, "shipped");
  made("FO98116", 69, "shipped");
  const csv = { name: "shipments-2026-12-14.csv", mimeType: "text/csv", buffer: fs.readFileSync(sample("sample-ridenow-shipments.csv")) };
  // (No company is named: the file's own tracking numbers, "RN…", say whose it is.)
  const looked = await (await boss.request.post(BASE + "/api/delivery-status", { multipart: { file: csv } })).json();
  const groups = (plan, part) => (plan[part] ?? []).map((group) => `${group.key}=${group.lines.map((line) => line.order).join("+")}`).join(" | ");
  const wouldDo = `${looked.company} ${looked.shipments} ${looked.matched} / ${groups(looked, "moves")} / ${groups(looked, "notes")} / ${looked.applied}`;
  const twice = looked.notes?.find((group) => group.key === "twice")?.lines[0];
  const unchanged = `${order("FO98111", "status")}|${order("FO98113", "status")}`;
  check("ridenow export: their CSV is read (the summary under it is no shipment) and known as RideNow's by its tracking numbers; each order is under what it will become, and nothing changes yet",
    wouldDo === "RideNow 8 6 / portal=FO98111 | dispatched=FO98112 | delivered=FO98113 | cancelled=FO98116 / twice=FO98112 | notInFile=FO98104 | notOurs=FO98198 / false" && unchanged === "new|shipped",
    wouldDo + " // " + unchanged);
  check("ridenow export: an order booked twice is said (to have the extra one removed), but the booking nobody collected does not hold the order back",
    !!twice && twice.note === "FO98112 is in their file 2 times (RN90000002-1002, RN90000003-1003). Ask them to remove the extra one, so it is not delivered or charged twice." && twice.their === "Out for delivery",
    JSON.stringify(twice));

  const done = await (await boss.request.post(BASE + "/api/delivery-status", { multipart: { file: csv, apply: "1", stamp: looked.stamp } })).json();
  const after = ["FO98111", "FO98112", "FO98113", "FO98114", "FO98115", "FO98116"].map((ref) => `${ref}:${order(ref, "status || '/' || coalesce(courier_status, '-') || '/' || coalesce(courier_day::text, '-')")}`).join(" ");
  const delivered = order("FO98113", "delivery_charge || '|' || (delivered_at at time zone 'Asia/Dubai')::date");
  check("ridenow export: applied, the orders are where their file has them: booked, out, delivered on the day they give (with their fee), cancelled; each keeps what they said, with why an attempt failed",
    done.applied === true && done.changed === 4 && after === "FO98111:confirmed/Created/2026-12-13 FO98112:shipped/Out for delivery/2026-12-13 FO98113:delivered/Delivered/2026-12-12 FO98114:shipped/Failed: No answer/2026-12-13 FO98115:shipped/Received: Customer cancelled the order/2026-12-13 FO98116:cancelled/Cancelled/-" && delivered === "15.00|2026-12-12",
    `${done.applied} ${done.changed} // ${after} // ${delivered}`);
  check("ridenow export: 'Customer cancelled the order' as the reason of a failed attempt cancels nothing: they still hold the parcel",
    order("FO98115", "status || '|' || coalesce(courier_kind, '-')") === "shipped|out", order("FO98115", "status || '|' || coalesce(courier_kind, '-')"));

  /* ---------- What would put RideNow in the wrong place in the reports ---------- */
  // Their file with other shipments in it: [FO number, status, COD, booked, delivered, fee, the driver collects the fee].
  const heads = ["Date", "Tracking", "Seller ref", "Recipient", "COD", "Shipping fee", "Driver collects shipping", "Delivered date", "Returned date", "Status", "Failure reason", "Warehouse"];
  const theirs = (rows) => ({
    name: "shipments-2026-12-15.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([heads, ...rows.map(([ref, status, cod, booked, got, fee, atDoor], i) => [booked, `RN9100000${i}-20${i}`, ref, "Sample", cod.toFixed(2), (fee ?? 15).toFixed(2), atDoor ? "Yes" : "No", got ?? "", "", status, "", got ? "AUH-Sample" : ""])].map((row) => row.map((cell) => `"${cell}"`).join(",")).join("\n") + "\n"),
  });
  const post = async (file, more = {}) => (await boss.request.post(BASE + "/api/delivery-status", { multipart: { file, companyId: rideNow, ...more } })).json();
  made("FO98121", 99, "delivered"); // marked for the 9th, really the 10th
  made("FO98122", 109, "delivered"); // under no company, and with no charge
  sql(`update orders set delivery_company_id = null, delivery_charge = null, delivered_at = '2026-12-10 18:00+04' where ${ours} and tracking_number = 'FO98122'`);
  made("FO98123", 119, "delivered"); // under the other company
  sql(`update orders set delivery_company_id = '${other[0]}', delivered_at = '2026-12-10 18:00+04' where tracking_number = 'FO98123'`);
  made("FO98124", 129, "confirmed"); // delivered before it was ever marked dispatched
  made("FO98125", 18, "shipped"); // the driver collected their fee from the customer
  made("FO98126", 139, "confirmed"); // cancelled, no day given
  made("FO98127", 18, "confirmed"); // the driver will take the fee on top of the COD
  made("FO98129", 99, "delivered"); // right in every way: left alone
  const late = theirs([
    ["FO98121", "DELIVERED", 99, "09/12/2026", "10/12/2026, 15:23:04"],
    ["FO98122", "DELIVERED", 109, "09/12/2026", "10/12/2026, 21:44:52", 25],
    ["FO98123", "DELIVERED", 119, "09/12/2026", "10/12/2026, 12:39:18"],
    ["FO98124", "DELIVERED", 129, "09/12/2026", "12/12/2026, 10:00:00"],
    ["FO98125", "DELIVERED", 18, "09/12/2026", "11/12/2026, 10:00:00", 15, true],
    ["FO98126", "CANCELLED", 139, "09/12/2026"],
    ["FO98127", "CREATED", 18, "09/12/2026", "", 15, true],
    ["FO98129", "DELIVERED", 99, "08/12/2026", "09/12/2026, 10:00:00"],
  ]);
  const plan = await post(late);
  const put = Object.fromEntries((plan.moves?.find((group) => group.key === "details")?.lines ?? []).map((line) => [line.order, line.note]));
  const wrongCompany = plan.notes?.find((group) => group.key === "conflict")?.lines[0];
  const doorNote = plan.notes?.find((group) => group.key === "cod")?.lines[0];
  check("ridenow figures: the upload says which delivered orders have the wrong day, no company or no charge, before anything changes; one that is right is left alone",
    Object.keys(put).sort().join(" ") === "FO98121 FO98122" && put.FO98121 === "Delivered on 2026-12-10, not 2026-12-09." && put.FO98122 === "It has no delivery company: it is put under RideNow. It has no delivery charge: AED 25.00 is recorded." && order("FO98121", "(delivered_at at time zone 'Asia/Dubai')::date") === "2026-12-09",
    JSON.stringify(put));
  check("ridenow figures: a delivered order under another company is not moved by itself: it is listed, with a button",
    !!wrongCompany && wrongCompany.order === "FO98123" && wrongCompany.fix === "details" && wrongCompany.note.startsWith(`FO98123 is under ${other[1]} in your system, but RideNow says they delivered it.`), JSON.stringify(wrongCompany));
  check("ridenow figures: a driver who takes their fee on top of the COD is pointed out", !!doorNote && doorNote.order === "FO98127" && doorNote.note.includes("you have AED 18.00, they have AED 33.00 (their driver also collects"), JSON.stringify(doorNote));

  // The same in the pop-up: the list is there, and the button asks first.
  await boss.goto(BASE + "/delivery-status");
  await boss.locator("main:visible [data-upload-status]").click();
  await boss.locator("[data-status-upload] input[type=file]").setInputFiles(late);
  const box = boss.locator("[data-status-upload]");
  await box.locator('[data-upload-group="details"]').waitFor();
  const listed = await flat(box.locator('[data-upload-group="details"] header'));
  await box.locator('[data-upload-fix="details"]').click();
  await boss.locator("[data-ask-yes]").click();
  await box.locator("[data-upload-said]").waitFor();
  const nowUnder = await flat(box.locator("[data-upload-said]"));
  check("ridenow figures: 'Put under RideNow' moves that one order to RideNow",
    listed.startsWith("Details to put right (2)") && nowUnder === "FO98123 is now under RideNow." && order("FO98123", "delivery_company_id") === rideNow, listed + " // " + nowUnder);
  await box.locator("xpath=ancestor::*[@role='dialog']").locator("[data-upload-apply]").click();
  await box.locator('[data-upload-summary]:has-text("Done.")').waitFor();
  const facts2 = (ref) => order(ref, "status || '|' || (delivery_company_id = '" + rideNow + "') || '|' || coalesce((dispatched_at at time zone 'Asia/Dubai')::date::text, '-') || '|' || coalesce((delivered_at at time zone 'Asia/Dubai')::date::text, '-') || '|' || coalesce(delivery_charge::text, '-')");
  const right = ["FO98121", "FO98122", "FO98123", "FO98124", "FO98125", "FO98129"].map((ref) => `${ref}:${facts2(ref)}`).join(" ");
  const cancelledDay = order("FO98126", "status || '|' || ((cancelled_at at time zone 'Asia/Dubai')::date = (now() at time zone 'Asia/Dubai')::date)");
  check("ridenow figures: updated, each order has their day, company and charge: a parcel never marked dispatched is dated by its booking, a fee taken at the door is not charged to us, a cancellation with no day is dated today and not by its booking",
    right === "FO98121:delivered|true|2026-12-08|2026-12-10|15.00 FO98122:delivered|true|2026-12-08|2026-12-10|25.00 FO98123:delivered|true|2026-12-08|2026-12-10|15.00 FO98124:delivered|true|2026-12-09|2026-12-12|15.00 FO98125:delivered|true|2026-12-08|2026-12-11|0.00 FO98129:delivered|true|2026-12-08|2026-12-09|15.00" && cancelledDay === "cancelled|true", right + " // " + cancelledDay);
  const settledNow = await post(late);
  check("ridenow figures: the same file again finds nothing left to put right", settledNow.changed === 0 && !settledNow.notes.some((group) => group.key === "conflict"), JSON.stringify([settledNow.moves, settledNow.notes?.map((group) => group.key)]));
  check("ridenow figures: the order's history says what was put right", sql(`select summary from audit_log where order_id = (select id from orders where tracking_number = 'FO98121') order by at desc limit 1`).startsWith("Put right: delivered on 2026-12-10 instead of 2026-12-09, from RideNow's file"), sql(`select summary from audit_log where order_id = (select id from orders where tracking_number = 'FO98121') order by at desc limit 1`));

  // A statement of theirs for an order that is under another company.
  made("FO98128", 99, "delivered");
  sql(`update orders set delivery_company_id = '${other[0]}' where tracking_number = 'FO98128'`);
  const paper = sql(`insert into delivery_receipts (company_id, invoice_no, stated_total, uploaded_by_name) values ('${rideNow}', 'MPO-SAMPLE09', 84, 'Tester') returning id`).split("\n")[0];
  sql(`insert into delivery_receipt_lines (receipt_id, sr, ref, tracking, day, status, cod, prepaid, charges, to_settle, order_id) select '${paper}', 1, 'FO98128', 'RN-SAMPLE09', '2026-12-09', 'Delivered', 99, 0, 15, 84, id from orders where tracking_number = 'FO98128'`);
  await boss.goto(BASE + "/accounts/receipts/" + paper);
  await sheet.locator('tr[data-row="FO98128"]').waitFor();
  const under = await flat(row("FO98128"));
  await sheet.locator('button:has-text("Accept")').click();
  await boss.locator("[data-ask-yes]").click();
  await sheet.locator('button:has-text("Money received")').waitFor();
  check("ridenow figures: their statement puts an order that was under another company under RideNow, and says so first",
    under.includes(`Delivery company: you have ${other[1]}. It is put under RideNow, whose statement this is.`) && order("FO98128", "delivery_company_id") === rideNow, under);

  // The Delivery report's row for RideNow, against the orders themselves.
  await boss.goto(BASE + "/reports?period=all");
  const report = boss.locator('main:visible [data-part="who"]');
  await report.waitFor();
  const cells = (await report.locator('[data-who="RideNow"] td').allInnerTexts()).map((text) => text.trim().replace(/−\s*/, "-").replace(/AED\s*|,/g, ""));
  const mine = `from orders where delivery_company_id = '${rideNow}'`;
  const count = (where) => sql(`select count(*) ${mine} and ${where}`);
  const want = [
    "RideNow", count("status = 'shipped'"), count("status = 'delivered'"), count("status in ('cancelled', 'returned')"),
    sql(`select round(100.0 * count(*) filter (where status in ('delivered', 'returned')) / count(*)) || '%' ${mine} and (status in ('delivered', 'returned') or (status = 'cancelled' and (dispatched_at is not null or courier_kind in ('opened', 'returned') or coalesce(cancel_fee, 0) > 0)))`),
    sql(`select round((avg(extract(epoch from delivered_at - dispatched_at)) / 86400)::numeric, 1) ${mine} and delivered_at > dispatched_at`),
    sql(`select count(distinct o.id) from orders o join order_items i on i.order_id = o.id where o.delivery_company_id = '${rideNow}' and o.status = 'cancelled' and o.dispatched_at is not null and i.back_state is null`),
    sql(`select sum(cod_amount)::numeric(12,2) ${mine} and status = 'delivered'`),
    sql(`select sum(delivery_charge)::numeric(12,2) ${mine} and status = 'delivered'`),
    sql(`select (coalesce((select sum(cod_amount - delivery_charge) ${mine} and status = 'delivered'), 0) - coalesce((select sum(l.to_settle) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id join orders o on o.id = l.order_id where r.accepted_at is not null and o.status = 'delivered' and o.delivery_company_id = '${rideNow}'), 0) + coalesce((select sum(stated_total) from delivery_receipts where company_id = '${rideNow}' and accepted_at is not null and received_at is null), 0))::numeric(12,2)`),
  ];
  const freshSaid = await flat(report.locator("[data-report-fresh]"));
  check("ridenow figures: every figure of RideNow in the report is what its orders and statements add up to", cells.join("|") === want.join("|"), cells.join("|") + " // " + want.join("|"));
  check("delivery report: it says when each company's last file was uploaded", /RideNow: [A-Z][a-z]{2} \d/.test(freshSaid) && freshSaid.includes(`${other[1]}: `), freshSaid);

  /* ---------- The one upload, wherever it is opened ---------- */
  // The boxes that take the file let a CSV be chosen.
  await boss.goto(BASE + "/delivery-status");
  await boss.locator("main:visible [data-upload-status]").click();
  const takes = await boss.locator("[data-status-upload] input[type=file]").getAttribute("accept");
  check("ridenow export: the upload box takes a CSV file as well as Excel", takes.includes(".csv") && takes.includes(".xlsx"), takes);
  // Dropped in with no company chosen, the file says itself that it is RideNow's.
  await boss.locator("[data-status-upload] input[type=file]").setInputFiles(csv);
  await boss.locator("[data-status-upload] [data-upload-summary]").waitFor();
  const whose = await flat(boss.locator("[data-status-upload] [data-upload-company]"));
  check("ridenow export: put into the upload with no company chosen, the file is known as RideNow's", whose === "RideNow" && (await flat(boss.locator("[data-status-upload] [data-upload-file]"))).includes("8 shipments"), whose);
  await boss.locator('[role=dialog]:visible button:has-text("Cancel")').last().click();

  tidy();
  sql(`delete from sessions where token_hash = '${hash}'`);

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
