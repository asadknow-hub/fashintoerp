// Tickets (stock problems, complaints, requests, queries): run after the
// other suites, on the data they leave behind (server on port 3000).
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const BASE = process.env.BASE ?? "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
// (The query goes inside double quotes: never a double quote or a dollar sign in one.)
const sql = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
const flat = async (locator) => ((await locator.evaluate((el) => (el instanceof HTMLElement ? el.innerText : el.textContent))) ?? "").replace(/\s+/g, " ").trim();
// A very small picture, and something that is not one.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return page;
  };
  // Signed in as the first account of a role.
  const signedIn = async (role) => {
    const token = `tickets-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = '${role}' and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };
  const boss = await signedIn("admin");
  const staff = await signedIn("staff");
  const staffName = sql("select name from users where role = 'staff' and active order by created_at limit 1");
  const staffId = sql("select id from users where role = 'staff' and active order by created_at limit 1");
  const bossName = sql("select name from users where role = 'admin' and active order by created_at limit 1");
  const bossId = sql("select id from users where role = 'admin' and active order by created_at limit 1");

  // What this file makes up goes, before (left by a run that stopped halfway) and after.
  const tidy = () => {
    sql("delete from audit_log where action like 'ticket.%' or order_id in (select id from orders where tracking_number in ('FOTK1', 'FOTK2'))");
    sql("delete from tickets");
    sql("delete from order_items where order_id in (select id from orders where tracking_number in ('FOTK1', 'FOTK2'))");
    sql("delete from orders where tracking_number in ('FOTK1', 'FOTK2')");
    sql("delete from customers where name in ('Ticket Tester', 'Ticket Arrived')");
  };
  tidy();
  // Two made-up orders: one on hold for packing, one delivered.
  const piece = sql("select id from variants order by sku limit 1");
  const made = (name, customer, phone, extra = "", values = "") => {
    const who = sql(`insert into customers (name, phone) values ('${customer}', '${phone}') returning id`).split("\n")[0];
    const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street${extra}) values ('${who}', 'cod', 99, 99, '${name}', 'United Arab Emirates', 'Dubai', 'Dubai Marina', 'Tower 1'${values}) returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${piece}', 1, 99)`);
    return id;
  };
  const held = made("FOTK1", "Ticket Tester", "0501119801", ", pack_hold_at, pack_hold_by_name", ", now(), 'Someone'");
  const arrived = made("FOTK2", "Ticket Arrived", "0501119802", ", status, portal_at, dispatched_at, delivered_at", ", 'delivered', now(), now(), now()");
  const ticket = (number, what) => sql(`select ${what} from tickets where number = ${number}`);
  const numberOf = (problem) => Number(sql(`select number from tickets where problem = '${problem}'`));

  const shown = (page) => page.locator("main:visible [data-tickets]");
  const list = (page, status) => shown(page).locator(`[data-ticket-list="${status}"]`);
  const namesIn = async (page, status) => (await list(page, status).locator("[data-ticket] [data-ticket-number]").allInnerTexts()).map((x) => x.trim()).join();
  const form = (page) => page.locator("[data-ticket-form]");
  const box = (page) => page.locator("[data-ticket-box]");
  // (What the box shows once it has caught up with what was done.)
  const lines = async (page) => (await box(page).locator("[data-ticket-line]").evaluateAll((all) => all.map((one) => `${one.dataset.ticketLine}:${one.innerText.replace(/\s+/g, " ").trim()}`))).map((line) => line.replace(/ · [A-Z][a-z]{2} \d+, .*$/, "")).join(" | ");

  /* ---------- The board, and a ticket about an order ---------- */
  await boss.goto(BASE + "/tickets");
  await shown(boss).waitFor();
  const menu = (await boss.locator('[data-nav-group="Orders"] a').allInnerTexts()).map((x) => x.trim()).join("|");
  const empty = `${(await shown(boss).locator("[data-ticket-list] h2").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join("|")} / ${await flat(shown(boss).locator("[data-ticket-filters]"))} / ${await shown(boss).locator("[data-ticket]").count()}`;
  check("tickets: the board is in the menu under Orders, with the lists Open, Waiting and Done, and the kinds to narrow it by",
    menu.endsWith("|Riders|Tickets") && empty === "Open|Waiting|Done last 14 days / All · 0 Stock problem · 0 Complaint · 0 Request · 0 Query · 0 See all Show mine · 0 / 0",
    menu + " // " + empty);

  // A stock problem needs its order; the order is found by its number, its customer or the mobile.
  await shown(boss).locator("[data-ticket-new]").click();
  await form(boss).waitFor();
  const kinds = `${(await form(boss).locator("[data-ticket-kind-choice]").allInnerTexts()).map((x) => x.trim()).join("|")} / ${await form(boss).locator('[data-ticket-kind-choice][aria-pressed="true"]').getAttribute("data-ticket-kind-choice")}`;
  await form(boss).locator("[data-ticket-problem]").fill("Black M is out of stock, ask for another size or color");
  await form(boss).locator("[data-ticket-save]").click();
  await form(boss).locator("[data-ticket-error]").waitFor();
  const noOrder = await flat(form(boss).locator("[data-ticket-error]"));
  await form(boss).locator("[data-ticket-order-search]").fill("0501119801");
  await form(boss).locator('[data-ticket-order-pick="FOTK1"]').waitFor();
  const byMobile = (await form(boss).locator("[data-ticket-order-pick]").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join("|");
  await form(boss).locator("[data-ticket-order-search]").fill("FOTK");
  await form(boss).locator('[data-ticket-order-pick="FOTK2"]').waitFor();
  const byName = await form(boss).locator("[data-ticket-order-pick]").count();
  await form(boss).locator('[data-ticket-order-pick="FOTK1"]').click();
  const picked = `${await flat(form(boss).locator("[data-ticket-order]"))} / ${await form(boss).locator("[data-ticket-duplicate]").count()}`;
  await form(boss).locator("[data-ticket-person]").selectOption({ value: staffId });
  await form(boss).locator("[data-ticket-save]").click();
  await form(boss).waitFor({ state: "detached" });
  await list(boss, "open").locator("[data-ticket]").waitFor();
  const first = numberOf("Black M is out of stock, ask for another size or color");
  const T1 = `T-${first}`;
  const card = await flat(list(boss, "open").locator(`[data-ticket="${T1}"]`));
  check("tickets: a stock problem needs its order, found by number, name or mobile; made, it is in Open with its order, its customer and who does it (who has not accepted it yet)",
    kinds === "Stock problem|Complaint|Request|Query / stock" && noOrder === "Choose the order the ticket is about." && byMobile === "FOTK1 Ticket Tester · New" && byName === 2 && /^FOTK1 New On hold for packing Ticket Tester · \+?\d+ · Dubai Marina, Dubai 1 × .+ \/ 0$/.test(picked) && card === `${T1} Stock problem Ticket Tester FOTK1 Black M is out of stock, ask for another size or color Made by ${bossName} ${staffName} Not accepted` && ticket(first, "kind || '|' || status || '|' || created_by_name || '|' || assigned_to_name") === `stock|open|${bossName}|${staffName}` && sql(`select summary from audit_log where action = 'ticket.created' and order_id = '${held}'`) === `Ticket ${T1} made (Stock problem, for ${staffName}, seeking resolution in 3 days): Black M is out of stock, ask for another size or color`,
    [kinds, noOrder, byMobile, byName, picked, card].join(" // "));

  // The same order again: it says this might be a duplicate, and opens the ticket there is.
  await shown(boss).locator("[data-ticket-new]").click();
  await form(boss).locator('[data-ticket-kind-choice="complaint"]').click();
  await form(boss).locator("[data-ticket-order-search]").fill("Ticket Tester");
  await form(boss).locator('[data-ticket-order-pick="FOTK1"]').waitFor();
  const marked = await flat(form(boss).locator('[data-ticket-order-pick="FOTK1"]'));
  await form(boss).locator('[data-ticket-order-pick="FOTK1"]').click();
  await form(boss).locator("[data-ticket-duplicate]").waitFor();
  const warned = await flat(form(boss).locator("[data-ticket-duplicate]"));
  await form(boss).locator(`[data-ticket-duplicate-open="${T1}"]`).click();
  await box(boss).waitFor();
  const openedIt = `${await box(boss).getAttribute("data-ticket-box")}|${await form(boss).count()}|${await boss.locator("[data-modal] [role=dialog]").getAttribute("aria-label")}`;
  check("tickets: an order that already has a ticket not done says 'This might be a duplicate' with that ticket, which opens from there",
    marked === "FOTK1 Ticket Tester · New Has a ticket" && warned === `This might be a duplicate. FOTK1 already has a ticket that is not done: ${T1} · Stock problem · Open` && openedIt === `${T1}|0|Ticket ${T1}`,
    [marked, warned, openedIt].join(" // "));

  /* ---------- Accepting a ticket ---------- */
  // Given to someone, it waits: nobody moves it on until that person accepts it. A note can be written meanwhile.
  const said = `${await flat(box(boss).locator("[data-ticket-problem-said]"))} / ${await flat(box(boss).locator("[data-ticket-order]"))} / ${await box(boss).locator("[data-ticket-assign]").inputValue() === staffId}`;
  const waitsFor = `${await flat(box(boss).locator("[data-ticket-waits]"))} / ${await flat(box(boss).locator("[data-ticket-accepted]"))} / ${await box(boss).locator("[data-ticket-move], [data-ticket-close], [data-ticket-accept]").count()}`;
  await box(boss).locator("[data-ticket-note]").fill("Called, no answer. Sent a WhatsApp.");
  await box(boss).locator("[data-ticket-note-add]").click();
  await box(boss).locator('[data-ticket-line="note"]').waitFor();
  await boss.keyboard.press("Escape");
  await box(boss).waitFor({ state: "detached" });
  // She accepts it: the buttons that move it on are there from then.
  await staff.goto(BASE + "/tickets");
  await list(staff, "open").locator(`[data-ticket="${T1}"]`).click();
  await box(staff).locator("[data-ticket-accept]").waitFor();
  const hers1 = `${await flat(box(staff).locator("[data-ticket-waits]"))} / ${await box(staff).locator("[data-ticket-move], [data-ticket-close]").count()}`;
  await box(staff).locator("[data-ticket-accept]").click();
  await box(staff).locator('[data-ticket-accepted="yes"]').waitFor();
  const accepted = `${await box(staff).locator("[data-ticket-waits]").count()}|${await box(staff).locator("[data-ticket-move]").count()}|${await box(staff).locator("[data-ticket-close]").count()}|${ticket(first, "accepted_at is not null")}|${(await flat(box(staff).locator("[data-ticket-accepted]"))).startsWith("Accepted ")}|${sql(`select summary from audit_log where action = 'ticket.accepted' and order_id = '${held}'`)}`;
  await staff.keyboard.press("Escape");
  await staff.goto(BASE + "/tickets");
  await list(staff, "open").locator(`[data-ticket="${T1}"]`).waitFor();
  const rowAfter = await list(staff, "open").locator(`[data-ticket="${T1}"] [data-ticket-unaccepted]`).count();
  check("tickets: a ticket given to someone waits until that person accepts it: nobody else has the buttons that move it on, she has 'Accept', and from then it can be worked on",
    said.startsWith("Black M is out of stock, ask for another size or color / FOTK1 New On hold for packing Open the order Ticket Tester") && said.endsWith("/ true") && waitsFor === `Waiting for ${staffName} to accept it. Until then it can't be moved on. / Not accepted yet / 0` && hers1 === "This ticket is given to you. Accept it to start working on it. Accept / 0" && accepted === `0|1|1|t|true|Ticket ${T1} accepted by ${staffName}` && rowAfter === 0,
    [said, waitsFor, hers1, accepted, rowAfter].join(" // "));

  /* ---------- Working on a ticket ---------- */
  // Waiting for the answer; given to someone else; back to Open.
  await boss.goto(BASE + "/tickets");
  await list(boss, "open").locator(`[data-ticket="${T1}"]`).click();
  await box(boss).locator('[data-ticket-move="waiting"]').click();
  await boss.locator('[data-ticket-box][data-ticket-status="waiting"]').waitFor();
  const waiting = `${await namesIn(boss, "open")}|${await namesIn(boss, "waiting")}|${ticket(first, "status")}`;
  // (Given on to someone meanwhile, on another screen: the server says no until that one accepts.)
  sql(`update tickets set accepted_at = null where number = ${first}`);
  await box(boss).locator('[data-ticket-move="open"]').click();
  await box(boss).locator("[data-ticket-error]").waitFor();
  const refused = `${await flat(box(boss).locator("[data-ticket-error]"))}|${ticket(first, "status")}`;
  // Who takes a ticket themselves has accepted it by that.
  await box(boss).locator("[data-ticket-assign]").selectOption({ value: bossId });
  await box(boss).locator('[data-ticket-accepted="yes"]').waitFor();
  const tookIt = ticket(first, "assigned_to_name || '|' || (accepted_at is not null)");
  await box(boss).locator('[data-ticket-move="open"]').click();
  await boss.locator('[data-ticket-box][data-ticket-status="open"]').waitFor();
  await box(boss).locator("[data-ticket-assign]").selectOption("");
  await box(boss).locator('[data-ticket-line="step"]:has-text("No longer given to anyone")').waitFor();
  const story = await lines(boss);
  check("tickets: in a ticket a note is written after every call; it moves to Waiting and back, is given to someone or to nobody (who takes it themselves has accepted it), and every step is written down with who did it",
    waiting === `|${T1}|waiting` && refused === `${staffName} has to accept this ticket first.|waiting` && tookIt === `${bossName}|true` && story === `note:Called, no answer. Sent a WhatsApp. ${bossName} | step:Accepted · ${staffName} | step:Moved to Waiting · ${bossName} | step:Given to ${bossName} · ${bossName} | step:Moved to Open · ${bossName} | step:No longer given to anyone · ${bossName}` && ticket(first, "status || '|' || coalesce(assigned_to_name, 'nobody') || '|' || (accepted_at is null)") === "open|nobody|true" && (await flat(list(boss, "open").locator(`[data-ticket="${T1}"] [data-ticket-person-said]`))) === "Nobody yet",
    [waiting, refused, tookIt, story].join(" // "));

  // Photos: anyone of the office adds them to a ticket (Staff too); only pictures; one is removed after a question.
  await boss.keyboard.press("Escape");
  await box(boss).waitFor({ state: "detached" });
  await staff.goto(BASE + "/tickets");
  await list(staff, "open").locator(`[data-ticket="${T1}"]`).click();
  await box(staff).waitFor();
  await box(staff).locator("[data-ticket-photo-input]").setInputFiles({ name: "torn.png", mimeType: "image/png", buffer: PNG });
  await box(staff).locator("[data-ticket-photo]").waitFor();
  const photoRow = sql(`select count(*) || '|' || min(user_name) from ticket_photos p join tickets t on t.id = p.ticket_id where t.number = ${first}`);
  const photoSrc = await box(staff).locator("[data-ticket-photo] img").getAttribute("src");
  const photoLoads = (await staff.request.get(BASE + photoSrc)).status();
  await box(staff).locator("[data-ticket-photo-input]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await box(staff).locator("[data-ticket-error]").waitFor();
  const notPhoto = await flat(box(staff).locator("[data-ticket-error]"));
  // (Photos of products are still not for Staff to add; a ticket's folder takes pictures only.)
  const asProduct = (await staff.request.post(BASE + "/api/media/local", { multipart: { file: { name: "a.png", mimeType: "image/png", buffer: PNG } } })).status();
  const video = (await staff.request.post(BASE + "/api/media/local?folder=tickets", { multipart: { file: { name: "a.mp4", mimeType: "video/mp4", buffer: Buffer.from("0000") } } })).status();
  const stranger = await (await browser.newContext()).request.post(BASE + "/api/media/local?folder=tickets", { multipart: { file: { name: "a.png", mimeType: "image/png", buffer: PNG } } });
  await box(staff).locator("[data-ticket-photo-remove]").click();
  await staff.locator("[data-ask-yes]").click();
  await box(staff).locator("[data-ticket-photo]").waitFor({ state: "detached" });
  check("tickets: Staff add photos to a ticket (pictures only), and remove one after a question; photos of products stay with Owners",
    photoRow === `1|${staffName}` && photoLoads === 200 && notPhoto === "notes.txt: only photos (JPG, PNG, WebP) work here." && asProduct === 403 && video === 400 && stranger.status() === 401 && sql("select count(*) from ticket_photos") === "0",
    [photoRow, photoLoads, notPhoto, asProduct, video, stranger.status()].join(" // "));

  // Done: how it was solved has to be written; the order comes off hold for packing in the same go.
  await box(staff).locator("[data-ticket-close]").click();
  await box(staff).locator("[data-ticket-done-form]").waitFor();
  const offersRelease = `${await box(staff).locator("[data-ticket-offhold]").isChecked()}|${await flat(box(staff).locator("[data-ticket-done-form] label:has([data-ticket-offhold])"))}`;
  await box(staff).locator("[data-ticket-done]").click();
  await box(staff).locator("[data-ticket-error]").waitFor();
  const mustSay = await flat(box(staff).locator("[data-ticket-error]"));
  await box(staff).locator("[data-ticket-outcome]").fill("Customer chose Grey M");
  await box(staff).locator("[data-ticket-done]").click();
  await staff.locator('[data-ticket-box][data-ticket-status="solved"]').waitFor();
  const solved = `${ticket(first, "status || '|' || outcome || '|' || solved_by_name || '|' || (solved_at is not null)")} / ${sql(`select (pack_hold_at is null) || '|' || status from orders where id = '${held}'`)} / ${await flat(box(staff).locator("[data-ticket-outcome-said]"))}`;
  const doneCard = await flat(list(staff, "solved").locator(`[data-ticket="${T1}"]`));
  const logged = sql(`select string_agg(summary, ' | ' order by at, action desc) from audit_log where order_id = '${held}' and action in ('ticket.solved', 'order.pack_hold')`);
  // On the order's page: its ticket, and what happened in its timeline.
  await staff.keyboard.press("Escape");
  await staff.goto(BASE + "/orders/" + held);
  await staff.locator("main:visible [data-order-tickets]").waitFor();
  const onOrder = `${await flat(staff.locator("main:visible [data-order-tickets]"))} / ${(await flat(staff.locator("main:visible [data-order-timeline]"))).includes(`Ticket ${T1} done: Customer chose Grey M`)}`;
  check("tickets: marking a stock problem as done asks how it was solved and takes the order off hold for packing; it is in Done with that, and on the order's page and timeline",
    offersRelease === "true|Take FOTK1 off hold for packing, so it can be packed" && mustSay === "Write how it was solved." && /^solved\|Customer chose Grey M\|.+\|true \/ true\|new \/ Done .+: Customer chose Grey M$/.test(solved) && solved.includes(`|${staffName}|`) && doneCard === `${T1} Stock problem Ticket Tester FOTK1 Black M is out of stock, ask for another size or color Customer chose Grey M Made by ${bossName} Nobody yet 1` && logged === `Ticket ${T1} done: Customer chose Grey M | Taken off hold for packing (ticket ${T1} done)` && onOrder === `Tickets ${T1} · Stock problem · Done / true`,
    [offersRelease, mustSay, solved, doneCard, logged, onOrder].join(" // "));

  /* ---------- From an order; a complaint ---------- */
  // "Make a ticket" on a delivered order's page starts a complaint about it.
  await staff.goto(BASE + "/orders/" + arrived);
  await staff.locator("main:visible [data-order-ticket-new]").click();
  await form(staff).waitFor();
  const fromOrder = `${await form(staff).locator('[data-ticket-kind-choice][aria-pressed="true"]').getAttribute("data-ticket-kind-choice")}|${await form(staff).locator("[data-ticket-order]").getAttribute("data-ticket-order")}|${await form(staff).locator("[data-ticket-order-search]").count()}`;
  await form(staff).locator("[data-ticket-problem]").fill("Arrived torn at the sleeve");
  // A complaint says what it is and how it started: both are asked for.
  const choices = `${(await form(staff).locator("[data-ticket-reason]").allInnerTexts()).map((x) => x.trim()).join("|")} / ${await flat(form(staff).locator("[data-ticket-ways] .label"))} ${(await form(staff).locator("[data-ticket-way]").allInnerTexts()).map((x) => x.trim()).join("|")}`;
  await form(staff).locator("[data-ticket-save]").click();
  await form(staff).locator("[data-ticket-error]").waitFor();
  const noReason = await flat(form(staff).locator("[data-ticket-error]"));
  await form(staff).locator('[data-ticket-reason="defective"]').click();
  await form(staff).locator("[data-ticket-save]").click();
  await form(staff).locator("[data-ticket-error]").waitFor();
  const noWay = await flat(form(staff).locator("[data-ticket-error]"));
  await form(staff).locator('[data-ticket-way="whatsapp"]').click();
  await form(staff).locator("[data-ticket-photo-input]").setInputFiles({ name: "sleeve.png", mimeType: "image/png", buffer: PNG });
  await form(staff).locator("[data-ticket-photo]").waitFor();
  await form(staff).locator("[data-ticket-save]").click();
  await form(staff).waitFor({ state: "detached" });
  await list(staff, "open").locator("[data-ticket]").waitFor();
  const second = numberOf("Arrived torn at the sleeve");
  const T2 = `T-${second}`;
  const complaint = `${await flat(list(staff, "open").locator(`[data-ticket="${T2}"]`))} / ${new URL(staff.url()).search} / ${ticket(second, "kind || '|' || created_by_name || '|' || (select count(*) from ticket_photos p where p.ticket_id = tickets.id)")}`;
  const complaintIs = `${ticket(second, "reason || '|' || started_via")} / ${sql(`select summary from audit_log where action = 'ticket.created' and order_id = '${arrived}'`)}`;
  await list(staff, "open").locator(`[data-ticket="${T2}"]`).click();
  await box(staff).waitFor();
  const complaintBox = `${await flat(box(staff).locator("[data-ticket-kind]"))} / ${await flat(box(staff).locator("[data-ticket-way-said]"))}`;
  await staff.keyboard.press("Escape");
  await box(staff).waitFor({ state: "detached" });
  check("tickets: a complaint says what it is (defective item, wrong item sent, size or color change) and how it started (WhatsApp, SMS, call, in person): both are asked for, kept, and shown on the ticket",
    choices === "Defective item|Wrong item sent|Size change request|Color change request / How did it start? WhatsApp|SMS|Call|In person" && noReason === "Choose what the complaint is." && noWay === "Choose how it started." && complaintIs === `defective|whatsapp / Ticket ${T2} made (Complaint: Defective item, by WhatsApp, seeking resolution in 3 days): Arrived torn at the sleeve` && complaintBox === "Complaint · Defective item / Started by WhatsApp",
    [choices, noReason, noWay, complaintIs, complaintBox].join(" // "));
  // The Order Board: the order's row has the ticket's mark, and its pop-up the ticket and "Make a ticket".
  await boss.goto(BASE + "/orders?view=board&q=FOTK");
  await boss.locator(`[data-board]:visible [data-card]:has-text("FOTK2") [data-card-ticket="${T2}"]`).waitFor();
  const marks = `${await boss.locator("[data-board]:visible [data-card-ticket]").count()}|${await boss.locator(`[data-board]:visible [data-card]:has-text("FOTK2") [data-card-ticket]`).getAttribute("title")}`;
  await boss.locator('[data-board]:visible [data-card]:has-text("FOTK1") button[aria-label^="Open order"]').click();
  const pop = boss.locator("[data-modal] [role=dialog]:visible");
  await pop.locator("[data-order-ticket-new]").waitFor();
  const inPop = `${await pop.locator("[data-order-ticket]").count()}|${await pop.locator("[data-order-ticket-new]").getAttribute("href")}`;
  await pop.locator("[data-order-ticket-new]").click();
  await form(boss).waitFor();
  const fromBoard = `${await form(boss).locator('[data-ticket-kind-choice][aria-pressed="true"]').getAttribute("data-ticket-kind-choice")}|${await form(boss).locator("[data-ticket-order]").getAttribute("data-ticket-order")}|${await form(boss).locator("[data-ticket-duplicate]").count()}`;
  await boss.keyboard.press("Escape");
  check("tickets: 'Make a ticket' on an order's page or its pop-up on the board starts one about that order (a complaint once it is delivered); the order's row on the board has the mark of its ticket that is not done",
    fromOrder === "complaint|FOTK2|0" && complaint === `${T2} Complaint · Defective item Ticket Arrived FOTK2 Arrived torn at the sleeve Made by ${staffName} Nobody yet 1 /  / complaint|${staffName}|1` && marks === `1|Ticket ${T2}: Complaint, Open` && inPop === `0|/tickets?new=${held}&kind=stock` && fromBoard === "stock|FOTK1|0",
    [fromOrder, complaint, marks, inPop, fromBoard].join(" // "));

  /* ---------- Requests and queries: no order needed ---------- */
  await boss.goto(BASE + "/tickets");
  await shown(boss).locator("[data-ticket-new]").click();
  await form(boss).locator('[data-ticket-kind-choice="request"]').click();
  const asksFor = `${await flat(form(boss).locator("[data-ticket-kind-hint]"))} / ${await flat(form(boss).locator("label:has([data-ticket-problem]) .label"))} / ${await form(boss).locator("[data-ticket-contact-name]").count()} / ${await form(boss).locator("[data-ticket-reason], [data-ticket-way]").count()}`;
  await form(boss).locator("[data-ticket-problem]").fill("Size chart for the Sample Hoodie");
  await form(boss).locator("[data-ticket-person]").selectOption({ value: staffId });
  await form(boss).locator("[data-ticket-save]").click();
  await form(boss).waitFor({ state: "detached" });
  await shown(boss).locator("[data-ticket-new]").click();
  await form(boss).locator('[data-ticket-kind-choice="query"]').click();
  await form(boss).locator("[data-ticket-contact-name]").fill("Wholesale Buyer");
  await form(boss).locator("[data-ticket-contact-phone]").fill("0501119899");
  await form(boss).locator("[data-ticket-problem]").fill("Asks the price for 200 hoodies");
  const queryAsks = `${await form(boss).locator("[data-ticket-reason]").count()}|${await form(boss).locator("[data-ticket-way]").count()}`;
  await form(boss).locator('[data-ticket-way="call"]').click();
  await form(boss).locator("[data-ticket-save]").click();
  await form(boss).waitFor({ state: "detached" });
  const third = numberOf("Size chart for the Sample Hoodie");
  const fourth = numberOf("Asks the price for 200 hoodies");
  await list(boss, "open").locator(`[data-ticket="T-${fourth}"]`).waitFor();
  const cards = `${await flat(list(boss, "open").locator(`[data-ticket="T-${third}"]`))} / ${await flat(list(boss, "open").locator(`[data-ticket="T-${fourth}"]`))}`;
  const rows = `${ticket(third, "kind || '|' || (order_id is null) || '|' || assigned_to_name")} / ${ticket(fourth, "kind || '|' || (order_id is null) || '|' || contact_name || '|' || contact_phone || '|' || started_via")}`;
  // Narrowed by kind, and to what is mine.
  const counts = await flat(shown(boss).locator("[data-ticket-filters]"));
  await shown(boss).locator('[data-ticket-filter="request"]').click();
  const onlyRequests = `${await namesIn(boss, "open")}|${await namesIn(boss, "solved")}`;
  await shown(boss).locator('[data-ticket-filter="all"]').click();
  await staff.goto(BASE + "/tickets");
  await shown(staff).locator("[data-ticket-mine]").click();
  const hers = `${await flat(shown(staff).locator("[data-ticket-mine]"))}|${await namesIn(staff, "open")}`;
  // She does it: a request is done with nothing to write.
  await list(staff, "open").locator(`[data-ticket="T-${third}"]`).click();
  await box(staff).locator("[data-ticket-accept]").click();
  await box(staff).locator("[data-ticket-close]").click();
  const noRelease = await box(staff).locator("[data-ticket-offhold]").count();
  await box(staff).locator("[data-ticket-done]").click();
  await staff.locator('[data-ticket-box][data-ticket-status="solved"]').waitFor();
  const requestDone = `${ticket(third, "status || '|' || coalesce(outcome, 'nothing')")}|${sql(`select subject || ': ' || summary from audit_log where action = 'ticket.solved' and summary like 'Ticket T-${third} %'`)}`;
  // Opened again, it is back in Open.
  await box(staff).locator("[data-ticket-reopen]").click();
  await staff.locator('[data-ticket-box][data-ticket-status="open"]').waitFor();
  const again = ticket(third, "status || '|' || (solved_at is null) || '|' || (accepted_at is not null)");
  await staff.keyboard.press("Escape");
  // The query shows who asks.
  await list(boss, "open").locator(`[data-ticket="T-${fourth}"]`).click();
  await box(boss).waitFor();
  const asker = `${await flat(box(boss).locator("[data-ticket-contact]"))}|${await box(boss).locator("[data-ticket-order]").count()}|${await flat(box(boss).locator("[data-ticket-way-said]"))}`;
  await boss.keyboard.press("Escape");
  check("tickets: a request to one of us and a query (who asks, their number, how it started) need no order; the board narrows by kind and to 'Mine'; a request is done with nothing to write, and can be opened again",
    asksFor === "Something one of us has to do: a size chart, a video of a product. / What has to be done? / 0 / 0" && queryAsks === "0|4" && cards === `T-${third} Request Size chart for the Sample Hoodie Made by ${bossName} ${staffName} Not accepted / T-${fourth} Query Wholesale Buyer Asks the price for 200 hoodies Made by ${bossName} Nobody yet` && rows === `request|true|${staffName} / query|true|Wholesale Buyer|0501119899|call` && counts === "All · 3 Stock problem · 0 Complaint · 1 Request · 1 Query · 1 See all Show mine · 0" && onlyRequests === `T-${third}|` && hers === `Show mine · 1|T-${third}` && noRelease === 0 && requestDone === `solved|nothing|Ticket T-${third}: Ticket T-${third} done` && again === "open|true|true" && asker === "Wholesale Buyer · 0501119899|0|Started by Call",
    [asksFor, queryAsks, cards, rows, counts, onlyRequests, hers, noRelease, requestDone, again, asker].join(" // "));

  /* ---------- Resolution days, My Actions, daily reports, private notes ---------- */
  // A ticket says in how many days it should be solved (3 unless chosen).
  const defaultDays = ticket(second, "round(extract(epoch from due_at - created_at) / 86400)");
  await shown(boss).locator("[data-ticket-new]").click();
  await form(boss).locator('[data-ticket-kind-choice="request"]').click();
  const resolveOffer = `${(await form(boss).locator("[data-ticket-resolve] option").allInnerTexts()).length}|${await form(boss).locator("[data-ticket-resolve]").inputValue()}|${await flat(form(boss).locator("[data-ticket-resolve] option:checked"))}`;
  await form(boss).locator("[data-ticket-problem]").fill("Count the black tees on the shelf");
  await form(boss).locator("[data-ticket-person]").selectOption({ value: staffId });
  await form(boss).locator("[data-ticket-resolve]").selectOption("7");
  await form(boss).locator("[data-ticket-save]").click();
  await form(boss).waitFor({ state: "detached" });
  const fifth = numberOf("Count the black tees on the shelf");
  const T5 = `T-${fifth}`;
  const sevenDays = `${ticket(fifth, "round(extract(epoch from due_at - created_at) / 86400)")}|${sql(`select summary from audit_log where action = 'ticket.created' and summary like 'Ticket ${T5} %'`)}`;
  await list(boss, "open").locator(`[data-ticket="${T5}"]`).waitFor();
  const dueChip = await list(boss, "open").locator(`[data-ticket="${T5}"] [data-ticket-due]`).getAttribute("data-ticket-due");
  // She sees it in "My Actions" and accepts it from there.
  await staff.goto(BASE + "/tickets");
  await shown(staff).waitFor();
  const actions = staff.locator("[data-my-actions]");
  await actions.locator("[data-my-actions-button]").click();
  await actions.locator(`[data-my-action-accept="${T5}"]`).waitFor();
  const toAccept = await flat(actions.locator('[data-my-action="accept"]').filter({ hasText: T5 }));
  await actions.locator(`[data-my-action-accept="${T5}"]`).click();
  await actions.locator(`[data-my-action-accept="${T5}"]`).waitFor({ state: "detached" });
  const acceptedThere = ticket(fifth, "(accepted_at is not null)");
  await staff.keyboard.press("Escape");
  // The next day her report is due: it is in "My Actions" and on the row, and is written in a pop-up opened from there.
  sql(`update tickets set accepted_at = now() - interval '1 day', created_at = now() - interval '1 day' where number = ${fifth}`);
  await staff.reload();
  await shown(staff).waitFor();
  const dueMark = await list(staff, "open").locator(`[data-ticket="${T5}"] [data-ticket-report-due-chip]`).count();
  await actions.locator("[data-my-actions-button]").click();
  await actions.locator(`[data-my-action-report="${T5}"]`).click();
  const report = staff.locator("[data-report-box]");
  await report.waitFor();
  // (shown over the whole screen, not held inside the header's strip)
  const onScreen = await report.evaluate((box) => !box.closest("header") && box.getBoundingClientRect().top >= 0 && box.getBoundingClientRect().height > 200);
  const emptyOff = await report.locator("[data-report-save]").isDisabled();
  const picks = (await report.locator("[data-report-pick]").allInnerTexts()).map((x) => x.trim()).join("|");
  await report.locator('[data-report-pick="Still no answer"]').click();
  await report.locator('[data-report-pick="Stock issue"]').click();
  await report.locator('[data-report-pick="Stock issue"]').click();
  await report.locator("[data-report-text]").fill("Called at noon, will try again later");
  await report.locator("[data-report-save]").click();
  await report.waitFor({ state: "detached" });
  const reported = `${sql(`select replace(n.body, chr(10), ' / ') || '|' || n.user_name from ticket_notes n join tickets t on t.id = n.ticket_id where t.number = ${fifth} and n.kind = 'report'`)}|${sql(`select summary from audit_log where action = 'ticket.report' and summary like '%${T5}%'`)}`;
  await actions.locator("[data-my-actions-button]").click();
  await actions.locator("[data-my-actions-panel]").waitFor();
  await staff.waitForTimeout(300);
  const reportGone = await actions.locator(`[data-my-action-report="${T5}"]`).count();
  await staff.keyboard.press("Escape");
  // In the ticket: the report, and a note only she can see.
  await list(staff, "open").locator(`[data-ticket="${T5}"]`).click();
  await box(staff).waitFor();
  const reportShown = (await flat(box(staff).locator('[data-ticket-line="report"]'))).replace(/ · [A-Z][a-z]{2} \d+, .*$/, "");
  await box(staff).locator("[data-ticket-secret-text]").fill("Ask Bilal, he packed the last batch");
  await box(staff).locator("[data-ticket-secret-save]").click();
  await box(staff).locator("[data-ticket-secret-note]").waitFor();
  const secretSaid = `${await flat(box(staff).locator("[data-ticket-secret]"))}`.replace(/ [A-Z][a-z]{2} \d+, .*$/, "");
  // The report pop-up over the ticket closes alone with Escape.
  await box(staff).locator("[data-ticket-report-open]").click();
  await report.waitFor();
  await staff.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });
  const boxStays = await box(staff).count();
  await staff.keyboard.press("Escape");
  await box(staff).waitFor({ state: "detached" });
  await list(boss, "open").locator(`[data-ticket="${T5}"]`).click();
  await box(boss).waitFor();
  await box(boss).locator('[data-ticket-line="report"]').waitFor();
  const hidden = `${await box(boss).locator("[data-ticket-secret-note]").count()}|${(await box(boss).innerText()).includes("Ask Bilal")}|${sql("select count(*) from audit_log where summary like '%Ask Bilal%'")}`;
  await boss.keyboard.press("Escape");
  // Its time is over: done, or more time with a reason.
  sql(`update tickets set due_at = now() - interval '2 hours' where number = ${fifth}`);
  await staff.reload();
  await shown(staff).waitFor();
  await actions.locator("[data-my-actions-button]").click();
  const lateSaid = await flat(actions.locator(`[data-my-action-late="${T5}"]`));
  await actions.locator(`[data-my-action-late="${T5}"]`).click();
  await box(staff).waitFor();
  const lateBox = await flat(box(staff).locator("[data-ticket-late]"));
  await box(staff).locator("[data-ticket-more-time]").click();
  await box(staff).locator("[data-ticket-time-days]").selectOption("2");
  await box(staff).locator("[data-ticket-time-save]").click();
  await box(staff).locator("[data-ticket-error]").waitFor();
  const needsWhy = `${await flat(box(staff).locator("[data-ticket-error]"))}|${ticket(fifth, "(due_at < now())")}`;
  await box(staff).locator("[data-ticket-time-why]").fill("The shelf is being moved today");
  await box(staff).locator("[data-ticket-time-save]").click();
  await box(staff).locator("[data-ticket-time-form]").waitFor({ state: "detached" });
  await box(staff).locator('[data-ticket-line="step"]:has-text("More time")').waitFor();
  const moreTime = `${ticket(fifth, "round(extract(epoch from due_at - now()) / 3600)")}|${await box(staff).locator("[data-ticket-late]").count()}|${await flat(box(staff).locator('[data-ticket-line="step"]:has-text("More time")'))}`.replace(/ · [A-Z][a-z]{2} \d+, .*$/, "");
  const timeLogged = sql(`select summary from audit_log where action = 'ticket.time' and summary like '%${T5}%'`);
  await staff.keyboard.press("Escape");
  check("tickets: 'Seeking resolution in N days' (3 unless chosen); the person it is given to accepts it from 'My Actions'; their daily report is due there and on the row, written in a pop-up with quick buttons; private notes are theirs alone; when its time is over it is done or given more time with a reason",
    defaultDays === "3" && resolveOffer === "10|3|Seeking resolution in 3 days" && sevenDays === `7|Ticket ${T5} made (Request, for ${staffName}, seeking resolution in 7 days): Count the black tees on the shelf` && dueChip === "Due in 7 d"
      && toAccept === `Accept ${T5} Count the black tees on the shelf Accept` && acceptedThere === "t"
      && dueMark === 1 && onScreen && emptyOff === true && picks === "Still no answer|No address|Stock issue|Customer will reply later|Waiting for the courier"
      && reported === `Still no answer / Called at noon, will try again later|${staffName}|Daily report on ticket ${T5}: Still no answer · Called at noon, will try again later` && reportGone === 0
      && reportShown === `Still no answer Called at noon, will try again later ${staffName}` && secretSaid === "My private notes Cannot be seen by anyone else. Ask Bilal, he packed the last batch" && boxStays === 1 && hidden === "0|false|0"
      && lateSaid === `${T5}: its time is over Mark it as done, or ask for more time. Count the black tees on the shelf` && lateBox === "Its time is over. Mark it as done, or ask for more time and say why."
      && needsWhy === "Its time is over: write why it needs more time.|t" && moreTime === `48|0|More time: seeking resolution in 2 days (The shelf is being moved today) · ${staffName}`
      && timeLogged === `Ticket ${T5}: More time: seeking resolution in 2 days (The shelf is being moved today)`,
    [defaultDays, resolveOffer, sevenDays, dueChip, toAccept, acceptedThere, dueMark, emptyOff, picks, reported, reportGone, reportShown, secretSaid, boxStays, hidden, lateSaid, lateBox, needsWhy, moreTime, timeLogged].join(" // "));

  /* ---------- Who can ---------- */
  // The Logistics Manager works with tickets too (and has no link to the order's page); a rider has no tickets.
  if (sql("select count(*) from users where role = 'logistics' and active") !== "0") {
    const kamran = await signedIn("logistics");
    await kamran.goto(BASE + "/tickets");
    await shown(kamran).waitFor();
    const hisMenu = (await kamran.locator('[data-nav-group="Orders"] a').allInnerTexts()).map((x) => x.trim()).join("|");
    await list(kamran, "open").locator(`[data-ticket="${T2}"]`).click();
    await box(kamran).waitFor();
    const noLink = await box(kamran).locator("[data-ticket-order-link]").count();
    await box(kamran).locator("[data-ticket-note]").fill("The piece is on the returns shelf");
    await box(kamran).locator("[data-ticket-note-add]").click();
    await box(kamran).locator('[data-ticket-line="note"]').waitFor();
    const hisNote = sql(`select n.user_name from ticket_notes n join tickets t on t.id = n.ticket_id where t.number = ${second} and n.kind = 'note'`);
    await kamran.keyboard.press("Escape");
    let riderAt = "no rider";
    if (sql("select count(*) from users where role = 'rider' and active") !== "0") {
      const rider = await signedIn("rider");
      await rider.goto(BASE + "/tickets");
      await rider.waitForURL((url) => url.pathname !== "/tickets", { timeout: 8000 }).catch(() => {});
      riderAt = new URL(rider.url()).pathname;
    }
    check("tickets: the Logistics Manager has the board in his menu and works on tickets (without the link to the order's page); a rider is sent to his own screen",
      hisMenu.endsWith("|Tickets") && noLink === 0 && hisNote !== "" && ["/rider", "no rider"].includes(riderAt),
      [hisMenu, noLink, hisNote, riderAt].join(" // "));
  }

  tidy();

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
