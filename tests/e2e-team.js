// Customer Support (Staff by another name) and the Timetable: run after the
// other suites, on the data they leave behind (server on port 3000).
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
const flat = async (locator) => ((await locator.evaluate((el) => (el instanceof HTMLElement ? el.innerText : el.textContent))) ?? "").replace(/\s+/g, " ").trim();

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return page;
  };
  // Signed in as the first account of a role, or as the account with an email.
  const signedIn = async (who) => {
    const token = `team-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const pick = who.includes("@") ? `email = '${who}'` : `role = '${who}' and not support`;
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where ${pick} and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };
  const menuOf = async (page) => {
    await page.locator("[data-sidebar] nav a").first().waitFor();
    return (await page.locator("[data-sidebar] nav a").allInnerTexts()).map((x) => x.trim()).join("|");
  };
  const boss = await signedIn("admin");
  const staff = await signedIn("staff");

  /* ---------- The Timetable, before anyone is on Customer Support ---------- */
  await boss.goto(BASE + "/timetable");
  await boss.locator('main:visible :text("Nobody is on Customer Support yet")').waitFor();
  const bossMenu = await menuOf(boss);
  check("timetable: it is in the menu, and says what to do while nobody is on Customer Support", bossMenu === "Dashboard|Orders|Order Board|Delivery Status|Riders|Tickets|Products|Accounts|Transactions|Payouts|Delivery Receipts|Marketing Spend|Customers|Timetable|Reports|Staff|Activity Log|Settings" && (await flat(boss.locator("main:visible"))).includes("choose the role Customer Support") && (await boss.locator('[data-sidebar] nav a[aria-current="page"]').innerText()).trim() === "Timetable", bossMenu);

  /* ---------- Customer Support: Staff by another name ---------- */
  await boss.goto(BASE + "/staff/new");
  await boss.locator("main:visible [name=name]").fill("Sana Support");
  await boss.locator("main:visible [name=email]").fill("sana.support@example.com");
  const offered = (await boss.locator("main:visible select[name=role] option").allInnerTexts()).join("|");
  await boss.locator("main:visible select[name=role]").selectOption("support");
  const hint = await flat(boss.locator("main:visible [data-role-hint]"));
  const dutiesShown = await boss.locator("main:visible [data-duties]").isVisible();
  await boss.locator("main:visible [name=password]").fill("support-pass-123");
  await boss.locator('main:visible button[type=submit]:has-text("Add")').first().click();
  await boss.waitForURL(BASE + "/staff");
  const sana = sql("select id from users where email = 'sana.support@example.com'");
  const saved = sql(`select role || '|' || support || '|' || active from users where id = '${sana}'`);
  const listed = await flat(boss.locator('main:visible [data-staff-row="Sana Support"]'));
  check("support: 'Customer Support' is offered under Role, right after Staff, and is saved as Staff with that name", offered.startsWith("Staff|Customer Support|") && hint.includes("The same access as Staff") && dutiesShown && saved === "staff|true|true" && listed.includes("Customer Support") && sql("select summary from audit_log where action = 'staff.created' order by at desc limit 1") === "Added the account sana.support@example.com as Customer Support", offered + " | " + saved + " | " + listed);

  // She signs in, and gets exactly what Staff get.
  const her = watch(await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage());
  await her.goto(BASE + "/login");
  await her.fill("[name=email]", "sana.support@example.com");
  await her.fill("[name=password]", "support-pass-123");
  await her.click("button[type=submit]");
  await her.waitForURL(BASE + "/");
  await staff.goto(BASE + "/");
  const staffMenu = await menuOf(staff);
  const herMenu = await menuOf(her);
  const herRole = await flat(her.locator("[data-role]"));
  const staffRole = await flat(staff.locator("[data-role]"));
  // What is for Owners only is refused to both in the same way.
  const refused = async (page) => {
    const codes = [];
    for (const path of ["/api/backup", "/api/backup/latest"]) codes.push((await page.request.post(BASE + path)).status());
    for (const path of ["/staff", "/reports", "/activity"]) {
      await page.goto(BASE + path);
      // (Sent back to the dashboard: given a moment to get there.)
      await page.waitForURL((url) => url.pathname === "/", { timeout: 8000 }).catch(() => {});
      await page.locator("main:visible").first().waitFor();
      codes.push(new URL(page.url()).pathname);
    }
    return codes.join(",");
  };
  const herRefused = await refused(her);
  const staffRefused = await refused(staff);
  check("support: she signs in and is called Customer Support; her menu and what is refused to her are exactly Staff's", herRole === "Customer Support" && staffRole === "Staff" && herMenu === staffMenu && herMenu === "Dashboard|Orders|Order Board|Delivery Status|Riders|Tickets|Products|Customers|Timetable|Settings" && herRefused === staffRefused && herRefused.startsWith("403,403,"), [herRole, herMenu, herRefused, staffRefused].join(" | "));
  // A product: she sees it as Staff do (no cost, no Add batch).
  const product = sql("select id from products order by created_at limit 1");
  await her.goto(BASE + "/inventory/" + product);
  await her.locator("main:visible #variants").waitFor();
  await staff.goto(BASE + "/inventory/" + product);
  await staff.locator("main:visible #variants").waitFor();
  check("support: a product page shows her what it shows Staff (no purchase batches, no Damaged / lost)", (await her.locator('main:visible button:has-text("Add batch")').count()) === 0 && (await her.locator('main:visible button:has-text("Damaged / lost")').count()) === 0 && (await her.locator('main:visible button:has-text("Fresh count")').count()) === (await staff.locator('main:visible button:has-text("Fresh count")').count()));

  /* ---------- The week ---------- */
  await boss.goto(BASE + "/timetable");
  const shown = boss.locator("main:visible");
  const week = shown.locator("[data-timetable-week]");
  await week.waitFor();
  const form = boss.locator("[data-shift-form]");
  const column = (name) => week.locator(`[data-day-column="${name}"]`);
  const blocks = (name) => column(name).locator("[data-shift-block]");
  const tile = async (name) => flat(shown.locator(`[data-tile="${name}"]`));
  // Where a block stands, with the spaces of its style taken out ("top:235px;height:206px;left:…;width:…").
  const placeOf = async (block) => ((await block.getAttribute("style")) ?? "").replace(/\s+/g, "").replace(/;$/, "");
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const shiftsOf = (id) => sql(`select coalesce(string_agg(weekday || ':' || start_min || '-' || end_min || ':' || coalesce(break_start_min::text, '') || '-' || coalesce(break_end_min::text, ''), ' ' order by weekday, start_min), 'none') from support_shifts where user_id = '${id}'`);
  // The days ticked in the form, set to exactly these.
  const setDays = async (wanted) => {
    for (const name of names) {
      const button = form.locator(`[data-shift-days] button[aria-label="${name}"]`);
      if (((await button.getAttribute("aria-pressed")) === "true") !== wanted.includes(name)) await button.click();
    }
  };
  const hours = async (from, to) => {
    await form.locator("[data-shift-start]").selectOption(String(from));
    await form.locator("[data-shift-end]").selectOption(String(to));
  };
  const dow = Number(sql("select extract(isodow from now() at time zone 'Asia/Dubai')::int - 1"));
  await week.locator("[data-today]").waitFor();
  const days = (await week.locator("[data-day] p:first-child").allInnerTexts()).join("|");
  const dates = await week.locator("[data-day-date]").allInnerTexts();
  const hourLabels = await week.locator("[data-hours] span").allInnerTexts();
  const label = shown.locator("[data-week-label]");
  const thisWeek = await flat(label);
  await shown.locator("[data-week-next]").click();
  const nextWeek = `${await flat(label)}|${await week.locator("[data-today]").count()}|${await label.getAttribute("data-this-week")}`;
  const nextDates = await week.locator("[data-day-date]").allInnerTexts();
  await label.click();
  await week.locator("[data-today]").waitFor();
  const look = [await flat(shown.locator("h1")), days, hourLabels.length, hourLabels[0], hourLabels[23], await week.locator("[data-today]").getAttribute("data-day"), await tile("staff"), await shown.locator('[data-tile="open"]').count(), await tile("leave"), await flat(shown.locator("[data-goal]")), await shown.locator("[data-clock], [data-clock-ring], [data-now-list]").count()].join(" | ");
  const legend = await flat(shown.locator("[data-legend]"));
  check("timetable: the week is a grid from Sunday to Saturday with its dates and the hours down the side; on top how many are scheduled and who is off, under it whose color is whose",
    look === `Support Team Schedule | Sun|Mon|Tue|Wed|Thu|Fri|Sat | 24 | 12:00 AM | 11:00 PM | ${names[dow]} | Scheduled Staff 0 of 1 on Customer Support | 0 | Staff On Leave 0 Everyone is in this week | Goal: cover customer chats 24/7 | 0` && dates.every((date) => /^\w{3} \d+, \d{4}$/.test(date)) && legend.startsWith("Team Sana Support 0 min a week Off (vacation, day off) Uncovered (No Support)"),
    look + " | " + dates.join(";") + " | " + legend);
  const weekLater = new Date(new Date(dates[0] + " UTC").getTime() + 7 * 86400000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  check("timetable: the arrows move the week shown, and its name brings this week back",
    /^Week: \w{3} \d+ – \w{3} \d+, \d{4}$/.test(thisWeek) && nextWeek.endsWith("|0|false") && !nextWeek.startsWith(thisWeek) && nextDates[0] === weekLater && (await flat(label)) === thisWeek && (await label.getAttribute("data-this-week")) === "true",
    thisWeek + " | " + nextWeek + " | " + nextDates[0] + " | " + weekLater);

  /* ---------- Shifts ---------- */
  // Monday to Friday, 9:00 AM to 5:00 PM, with a break.
  await shown.locator("[data-add-shift]").click();
  await form.waitFor();
  const preset = `${(await form.locator('[data-shift-days] button[aria-pressed="true"]').getAttribute("aria-label"))}|${await form.locator("[data-shift-who] option").allInnerTexts()}`;
  await form.locator('[data-shift-preset="evening"]').click();
  const usual = `${await form.locator("[data-shift-start]").inputValue()}-${await form.locator("[data-shift-end]").inputValue()} ${await flat(form.locator("[data-shift-length]"))}`;
  const usualHours = await flat(form.locator("[data-shift-usual]"));
  await hours(540, 1020);
  await setDays(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
  const lengths = (await form.locator("[data-break-length] option").allInnerTexts()).join(",");
  await form.locator("[data-break-length]").selectOption("60");
  const middle = await flat(form.locator("[data-shift-break]"));
  await form.locator("[data-break-when]").selectOption("780");
  const moved = `${await flat(form.locator("[data-shift-break]"))} ${await flat(form.locator("[data-shift-length]"))}`;
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await blocks("Friday").first().waitFor();
  const monday = `${await blocks("Monday").count()}|${await flat(blocks("Monday").first())}|${await blocks("Monday").first().getAttribute("data-kind")}|${await placeOf(blocks("Monday").first())}|${await blocks("Monday").first().locator("[data-shift-break]").count()}|${await blocks("Saturday").count()}`;
  const tilesAfter = `${await tile("staff")} | ${await flat(shown.locator('[data-legend-person="Sana Support"]'))}`;
  check("timetable: a shift is added on several days at once, with one of the usual hours or its own, and a break given as how long and when",
    preset === `${names[dow]}|Sana Support` && usual === "960-0 8 h, over midnight into the next day." && lengths === "No break,15 min,30 min,45 min,1 h,1 h 30 min,2 h" && middle === "Break 12:30 PM – 1:30 PM." && moved === "Break 1:00 PM – 2:00 PM. 7 h of work (8 h with the break)." && shiftsOf(sana) === "0:540-1020:780-840 1:540-1020:780-840 2:540-1020:780-840 3:540-1020:780-840 4:540-1020:780-840" && /^1\|Sana Support 9:00 AM – 5:00 PM \(Day Support\)\|day\|top:235px;height:206px;left:calc\(0%\+2px\);width:calc\(100%-4px\);background-color:[^|]+\|1\|0$/.test(monday) && tilesAfter === "Scheduled Staff 1 of 1 on Customer Support | Sana Support 35 h a week" && usualHours === "Day Support 8:00 AM – 4:00 PM Evening Support 4:00 PM – 12:00 AM Night Support 12:00 AM – 8:00 AM Late-Night Support 10:00 PM – 6:00 AM" && sql("select summary from audit_log where action = 'timetable.added' order by at desc limit 1") === "Added to the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday and Friday, 9:00 AM – 5:00 PM, break 1:00 PM – 2:00 PM",
    [preset, usual, usualHours, lengths, middle, moved, shiftsOf(sana), monday, tilesAfter].join(" | "));

  // An empty stretch is clicked to add a shift there. The same person can't be on twice at once; a break has to be inside the shift.
  await column("Tuesday").locator("[data-gap]").first().click();
  await form.waitFor();
  const fromGap = `${await form.locator('[data-shift-days] button[aria-pressed="true"]').getAttribute("aria-label")}|${await form.locator("[data-shift-start]").inputValue()}-${await form.locator("[data-shift-end]").inputValue()}`;
  await hours(960, 1200);
  await form.locator("[data-shift-save]").click();
  await form.locator("[data-shift-error]").waitFor();
  const clash = await flat(form.locator("[data-shift-error]"));
  // A break moves with its shift: it can't be left outside it.
  await hours(1080, 1320);
  await form.locator("[data-break-length]").selectOption("60");
  const inEvening = await flat(form.locator("[data-shift-break]"));
  await hours(600, 840);
  const followed = await flat(form.locator("[data-shift-break]"));
  await form.locator("[data-shift-end]").selectOption("630");
  const tooShort = `${(await form.locator("[data-break-length] option").allInnerTexts()).join(",")}|${await form.locator("[data-break-length]").inputValue()}|${await form.locator("[data-break-when]").count()}`;
  check("timetable: a click on an empty stretch adds a shift there; one that runs into another of the same person is refused; a break follows its shift and can't be left outside it",
    fromGap === "Tuesday|0-540" && clash === "Sana Support already has a shift then: Tuesday 9:00 AM – 5:00 PM. Change that one, or choose other hours." && inEvening === "Break 7:30 PM – 8:30 PM." && followed === "Break 12:45 PM – 1:45 PM." && tooShort === "No break|0|0" && sql(`select count(*) from support_shifts where user_id = '${sana}'`) === "5",
    [fromGap, clash, inEvening, followed, tooShort].join(" | "));
  await boss.keyboard.press("Escape");
  await form.waitFor({ state: "detached" });

  // A second person, on nights: a shift over midnight shows on both days.
  const omar = sql(`insert into users (name, email, password_hash, role, support) select 'Omar Support', 'omar.support@example.com', password_hash, 'staff', true from users where id = '${sana}' returning id`).split("\n")[0];
  await boss.goto(BASE + "/timetable");
  await week.waitFor();
  await shown.locator("[data-add-shift]").click();
  await form.waitFor();
  await form.locator("[data-shift-who]").selectOption({ label: "Omar Support" });
  await setDays(["Saturday"]);
  await form.locator('[data-shift-preset="late"]').click();
  const night = `${await flat(form.locator("[data-shift-length]"))}|${await flat(form.locator('[data-shift-end] option[value="360"]'))}`;
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await blocks("Sunday").first().waitFor();
  const saturday = `${await flat(blocks("Saturday").first())}|${await blocks("Saturday").first().getAttribute("data-kind")}|${await blocks("Saturday").first().getAttribute("data-carried")}`;
  const sunday = `${await blocks("Sunday").count()}|${await flat(blocks("Sunday").first())}|${await blocks("Sunday").first().getAttribute("data-carried")}|${await blocks("Sunday").first().getAttribute("data-own")}`;
  check("timetable: a shift over midnight is on its day, and on the next one until it ends",
    night === "8 h, over midnight into the next day.|6:00 AM (next day)" && shiftsOf(omar) === "5:1320-360:-" && saturday === "Omar Support 10:00 PM – 6:00 AM (Late-Night Support)|late|null" && sunday === "1|Omar Support until 6:00 AM (Late-Night Support)|true|null",
    night + " | " + saturday + " | " + sunday);

  // A click on a shift opens it as it repeats every week (what is saved there
  // is for all its days); "Only <that day>" changes that one date, and "Every
  // week" goes back.
  const dayBox = boss.locator("[data-day-form]");
  await blocks("Saturday").first().click();
  await form.waitFor();
  const satSaid = (await week.locator('[data-day="Saturday"] [data-day-date]').innerText()).replace(/, \d{4}$/, "");
  const everyWeek = `${await boss.locator("[role=dialog]").getAttribute("aria-label")}|${await form.locator("[data-scope]").getAttribute("data-scope")}|${await flat(form.locator("[data-shift-every]"))}|${(await form.locator('[data-shift-days] button[aria-pressed="true"]').allInnerTexts()).join(",")}|${await flat(form.locator("[data-scope-day]"))}|${await dayBox.count()}`;
  await form.locator("[data-scope-day]").click();
  await dayBox.waitFor();
  const oneDay = `${await boss.locator("[role=dialog]").getAttribute("aria-label")}|${await dayBox.locator("[data-scope]").getAttribute("data-scope")}|${await flat(dayBox.locator("[data-day-only]"))}|${await dayBox.locator("[data-day-start]").inputValue()}-${await dayBox.locator("[data-day-end]").inputValue()}|${await dayBox.locator("[data-day-save]").isDisabled()}|${await form.count()}`;
  await dayBox.locator("[data-scope-week]").click();
  await form.waitFor();
  const changing = `${await boss.locator("[role=dialog]").getAttribute("aria-label")}|${await dayBox.count()}`;
  await form.locator("[data-shift-end]").selectOption("0");
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await blocks("Sunday").first().waitFor({ state: "detached" });
  const changed = shiftsOf(omar) + " | " + (await blocks("Saturday").first().getAttribute("title"));
  check("timetable: a click on a shift opens it for every week (all its days), not one day; 'Only that day' is one click away, and back; saved, the shift changes (to midnight)",
    everyWeek === `Change shift|week|Changing this shift for every week, on all its days (Sat).|Sat|Only Sat, ${satSaid}|0` && oneDay === `Change one day|day|Only Saturday, ${satSaid} is changed. Every other day stays as it is.|1320-360|true|0` && changing === "Change shift|0" && changed === "5:1320-0:- | Omar Support: Saturday 10:00 PM – 12:00 AM (Late-Night Support)",
    everyWeek + " | " + oneDay + " | " + changing + " | " + changed);

  // The hours changed from the click on one of its days are changed on all
  // its days, every week: nothing has to be removed and added again.
  const sanaOn = (name) => column(name).locator('[data-shift-block="Sana Support"]');
  await sanaOn("Wednesday").click();
  await form.waitFor();
  await form.locator("[data-shift-start]").selectOption("600");
  await form.locator("[data-shift-end]").selectOption("1080");
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await column("Friday").locator('[data-shift-block="Sana Support"][title*="10:00 AM – 6:00 PM"]').waitFor();
  const allDays = `${shiftsOf(sana)}|${await week.locator('[data-shift-block="Sana Support"][title*="10:00 AM – 6:00 PM"]').count()}|${sql("select summary from audit_log where action = 'timetable.changed' order by at desc limit 1")}`;
  await sanaOn("Friday").click();
  await form.waitFor();
  await form.locator("[data-shift-start]").selectOption("540");
  await form.locator("[data-shift-end]").selectOption("1020");
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await column("Monday").locator('[data-shift-block="Sana Support"][title*="9:00 AM – 5:00 PM"]').waitFor();
  check("timetable: hours changed from a click on one day are changed on all the days of the shift, every week (and back)",
    allDays === "0:600-1080:780-840 1:600-1080:780-840 2:600-1080:780-840 3:600-1080:780-840 4:600-1080:780-840|5|Changed a shift on the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday and Friday, 10:00 AM – 6:00 PM, break 1:00 PM – 2:00 PM" && shiftsOf(sana) === "0:540-1020:780-840 1:540-1020:780-840 2:540-1020:780-840 3:540-1020:780-840 4:540-1020:780-840" && sql("select count(*) from support_shift_days") === "0",
    allDays + " | " + shiftsOf(sana));

  // One day gets other hours: that date alone, the other weeks and days stay.
  const mondayDate = sql("select ((now() at time zone 'Asia/Dubai')::date - (extract(isodow from now() at time zone 'Asia/Dubai')::int % 7) + 1)::text");
  const mondaySaid = await week.locator('[data-day="Monday"] [data-day-date]').innerText();
  const dayRows = () => sql("select coalesce(string_agg(day || ':' || start_min || '-' || end_min || ':' || coalesce(break_start_min::text, '') || '-' || coalesce(break_end_min::text, ''), ' '), 'none') from support_shift_days");
  await sanaOn("Monday").click();
  await form.locator("[data-scope-day]").click();
  await dayBox.waitFor();
  await dayBox.locator("[data-day-start]").selectOption("600");
  const dayLength = await flat(dayBox.locator("[data-day-length]"));
  await dayBox.locator("[data-day-save]").click();
  await dayBox.waitFor({ state: "detached" });
  await column("Monday").locator('[data-shift-block="Sana Support"][data-changed]').waitFor();
  const dayChanged = `${dayRows()}|${await sanaOn("Monday").getAttribute("title")}|${await flat(sanaOn("Monday").locator("[data-shift-changed]"))}|${await week.locator("[data-shift-block][data-changed]").count()}|${await sanaOn("Monday").locator("[data-shift-resize]").count()}|${shiftsOf(sana)}`;
  await shown.locator("[data-week-next]").click();
  await week.locator("[data-today]").waitFor({ state: "detached" });
  const weekAfter = `${await week.locator("[data-shift-block][data-changed]").count()}|${await sanaOn("Monday").getAttribute("title")}`;
  await shown.locator("[data-week-label]").click();
  await week.locator("[data-today]").waitFor();
  // (A day that has its own hours, or is off, opens as that one day.)
  // Hours that run into another of her shifts are refused; a break that does not fit is left out that day.
  await sanaOn("Monday").click();
  await dayBox.waitFor();
  const reopened = `${await dayBox.locator("[data-day-start]").inputValue()}-${await dayBox.locator("[data-day-end]").inputValue()}|${await dayBox.locator("[data-day-usual]").count()}`;
  // (From 10:00 AM until 9:45 AM the next day: into her Tuesday.)
  await dayBox.locator("[data-day-end]").selectOption("585");
  await dayBox.locator("[data-day-save]").click();
  await dayBox.locator("[data-day-error]").waitFor();
  const dayClash = await flat(dayBox.locator("[data-day-error]"));
  await dayBox.locator("[data-day-start]").selectOption("840");
  await dayBox.locator("[data-day-end]").selectOption("1020");
  const noBreak = await flat(dayBox.locator("[data-day-length]"));
  await dayBox.locator("[data-day-save]").click();
  await dayBox.waitFor({ state: "detached" });
  for (let i = 0; i < 40 && dayRows() !== `${mondayDate}:840-1020:-`; i++) await boss.waitForTimeout(150);
  const dayAgain = dayRows();
  check("timetable: one day of a shift gets other hours (only that date; the other weeks keep the usual ones), marked on the shift; hours that run into another shift are refused, and a break that does not fit is left out",
    dayLength === "6 h of work (break 1:00 PM – 2:00 PM). Usually 9:00 AM – 5:00 PM." && dayChanged === `${mondayDate}:600-1020:780-840|Sana Support: Monday 10:00 AM – 5:00 PM (Day Support), break 1:00 PM – 2:00 PM. Changed for this day only.|This day only|1|0|0:540-1020:780-840 1:540-1020:780-840 2:540-1020:780-840 3:540-1020:780-840 4:540-1020:780-840` && weekAfter === "0|Sana Support: Monday 9:00 AM – 5:00 PM (Day Support), break 1:00 PM – 2:00 PM" && reopened === "600-1020|1" && dayClash === "Sana Support already has a shift then: Tuesday 9:00 AM – 5:00 PM. Choose other hours." && noBreak === "3 h. The break does not fit these hours: no break this day. Usually 9:00 AM – 5:00 PM." && dayAgain === `${mondayDate}:840-1020:-` && sql("select summary from audit_log where action = 'timetable.day_changed' order by at desc limit 1") === `Changed one day on the timetable: Sana Support, Monday ${mondaySaid}, 2:00 PM – 5:00 PM (usually 9:00 AM – 5:00 PM)`,
    [dayLength, dayChanged, weekAfter, reopened, dayClash, noBreak, dayAgain].join(" | "));

  // Off for that one day, back on, and back to the usual hours.
  await sanaOn("Monday").click();
  await dayBox.waitFor();
  await dayBox.locator("[data-day-take-off]").click();
  await dayBox.waitFor({ state: "detached" });
  await column("Monday").locator('[data-shift-block="Sana Support"][data-off]').waitFor();
  const dayOff = `${sql(`select from_day || '|' || to_day || '|' || note from support_time_off where user_id = '${sana}'`)}|${await week.locator("[data-shift-block][data-off]").count()}`;
  await sanaOn("Monday").click();
  await dayBox.waitFor();
  const offSaid = `${await flat(dayBox.locator("[data-day-off]"))}|${await dayBox.locator("[data-day-take-off]").count()}`;
  await dayBox.locator("[data-day-back-on]").click();
  await dayBox.waitFor({ state: "detached" });
  await column("Monday").locator('[data-shift-block="Sana Support"][data-off]').waitFor({ state: "detached" });
  const backOn = sql("select count(*) from support_time_off");
  await sanaOn("Monday").click();
  await dayBox.waitFor();
  await dayBox.locator("[data-day-usual]").click();
  await dayBox.waitFor({ state: "detached" });
  await column("Monday").locator('[data-shift-block="Sana Support"][data-changed]').waitFor({ state: "detached" });
  check("timetable: someone is off for that one day and back on with one click each; 'Back to usual hours' makes the day as usual again",
    dayOff === `${mondayDate}|${mondayDate}|Day off|1` && offSaid === "Off this day: Day off. Back on this day|0" && backOn === "0" && dayRows() === "none" && (await sanaOn("Monday").getAttribute("title")) === "Sana Support: Monday 9:00 AM – 5:00 PM (Day Support), break 1:00 PM – 2:00 PM" && sql("select summary from audit_log where action = 'timetable.day_usual' order by at desc limit 1") === `Back to the usual hours on the timetable: Sana Support, Monday ${mondaySaid}, 9:00 AM – 5:00 PM`,
    [dayOff, offSaid, backOn, dayRows()].join(" | "));

  // The main shift: a day is taken off it and another put on; then all of it
  // is removed from the whole timetable at once, after a question.
  await sanaOn("Wednesday").click();
  await form.waitFor();
  const mainSaid = await flat(form.locator("[data-shift-every]"));
  const mainDays = (await form.locator('[data-shift-days] button[aria-pressed="true"]').allInnerTexts()).join(",");
  await setDays(["Monday", "Tuesday", "Wednesday", "Thursday", "Sunday"]);
  await form.locator("[data-shift-save]").click();
  await form.waitFor({ state: "detached" });
  await sanaOn("Sunday").waitFor();
  const mainMoved = `${shiftsOf(sana)}|${await sanaOn("Friday").count()}|${sql("select summary from audit_log where action = 'timetable.changed' order by at desc limit 1")}`;
  await sanaOn("Thursday").click();
  await form.waitFor();
  const mainNow = await flat(form.locator("[data-shift-every]"));
  await form.locator("[data-shift-remove]").click();
  await boss.locator("[role=alertdialog]").waitFor();
  const asksAll = await flat(boss.locator("[role=alertdialog]"));
  await boss.locator("[data-ask-no]").click();
  const keptAll = `${await form.count()}|${sql(`select count(*) from support_shifts where user_id = '${sana}'`)}`;
  await form.locator("[data-shift-remove]").click();
  await boss.locator("[data-ask-yes]").click();
  await form.waitFor({ state: "detached" });
  await week.locator('[data-shift-block="Sana Support"]').first().waitFor({ state: "detached" });
  const goneAll = `${shiftsOf(sana)}|${sql("select summary from audit_log where action = 'timetable.removed' order by at desc limit 1")}`;
  // (The same for a shift of one day.)
  await blocks("Saturday").first().click();
  await form.waitFor();
  await form.locator("[data-shift-remove]").click();
  const asks = await flat(boss.locator("[role=alertdialog]"));
  await boss.locator("[data-ask-yes]").click();
  await form.waitFor({ state: "detached" });
  await blocks("Saturday").first().waitFor({ state: "detached" });
  check("timetable: a shift is put on other days in one go, and removed from the whole timetable at once, after a question",
    mainSaid === "Changing this shift for every week, on all its days (Mon, Tue, Wed, Thu, Fri)." && mainDays === "Mon,Tue,Wed,Thu,Fri" && mainMoved === "0:540-1020:780-840 1:540-1020:780-840 2:540-1020:780-840 3:540-1020:780-840 6:540-1020:780-840|0|Changed a shift on the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday and Sunday, 9:00 AM – 5:00 PM, break 1:00 PM – 2:00 PM" && mainNow === "Changing this shift for every week, on all its days (Sun, Mon, Tue, Wed, Thu)." && asksAll.includes("Remove this shift of Sana Support from the whole timetable (Sun, Mon, Tue, Wed, Thu, 9:00 AM – 5:00 PM, every week)?") && keptAll === "1|5" && goneAll === "none|Removed from the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday and Sunday, 9:00 AM – 5:00 PM" && asks.includes("Remove this shift of Omar Support from the whole timetable (Sat, 10:00 PM – 12:00 AM, every week)?") && shiftsOf(omar) === "none" && sql("select summary from audit_log where action = 'timetable.removed' order by at desc limit 1") === "Removed from the timetable: Omar Support, Saturday, 10:00 PM – 12:00 AM" && sql("select count(*) from support_shift_days") === "0",
    [mainSaid, mainDays, mainMoved, mainNow, asksAll, keptAll, goneAll, asks].join(" | "));

  /* ---------- Cover, leave, and shifts side by side ---------- */
  // Sana every day until noon and Omar from noon: someone is on at every hour.
  sql(`delete from support_shifts`);
  sql(`insert into support_shifts (user_id, weekday, start_min, end_min) select '${sana}', d, 0, 720 from generate_series(0, 6) d`);
  sql(`insert into support_shifts (user_id, weekday, start_min, end_min) select '${omar}', d, 720, 0 from generate_series(0, 6) d`);
  await boss.goto(BASE + "/timetable");
  await week.locator("[data-now-line]").waitFor();
  const minute = Number(sql("select (extract(hour from now() at time zone 'Asia/Dubai') * 60 + extract(minute from now() at time zone 'Asia/Dubai'))::int"));
  const lineAt = Number(/top: ([\d.]+)px/.exec(await week.locator("[data-now-line]").getAttribute("style"))?.[1] ?? -99);
  const lineOff = Math.abs(lineAt - (minute / 60) * 26);
  const covered = `${await flat(shown.locator("[data-goal]"))} | ${await week.locator("[data-gap]").count()} | ${await column(names[dow]).locator("[data-now-line]").count()}/${await week.locator("[data-now-line]").count()}`;
  // Omar is marked on leave on his account: his hours are open again, and his shifts say so.
  sql(`update users set employment = 'on_leave' where id = '${omar}'`);
  await boss.goto(BASE + "/timetable");
  await week.locator("[data-shift-block][data-off]").first().waitFor();
  const onLeave = `${await tile("leave")} | ${await week.locator('[data-shift-block="Omar Support"][data-off="On leave"]').count()} | ${await flat(blocks("Monday").nth(1))} | ${await week.locator("[data-gap]").count()} | ${await flat(shown.locator("[data-goal]"))}`;
  sql(`update users set employment = 'active' where id = '${omar}'`);
  check("timetable: with someone on at every hour the goal is met and nothing is open; a line marks now; someone on leave leaves their hours open",
    covered === `Customer chats are covered 24/7 | 0 | 1/1` && (lineOff <= 1.5 || lineOff >= 622) && onLeave === "Staff On Leave 1 Omar Support · this week | 7 | Omar Support 12:00 PM – 12:00 AM (Evening Support) On leave | 7 | Goal: cover customer chats 24/7",
    covered + " | " + lineAt + " at " + minute + " | " + onLeave);

  /* ---------- Time off ---------- */
  // Omar has today off: his shift of today shows as off (blurred), this week only.
  await boss.goto(BASE + "/timetable");
  await week.locator("[data-now-line]").waitFor();
  const today = sql("select (now() at time zone 'Asia/Dubai')::date");
  const todaySaid = new Date(today + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const offForm = boss.locator("[data-off-form]");
  await shown.locator("[data-time-off]").click();
  await offForm.waitFor();
  const offFirst = `${await offForm.locator("[data-off-from]").inputValue()}|${await offForm.locator("[data-off-to]").inputValue()}|${await flat(offForm.locator("[data-off-days]"))}|${await flat(boss.locator("[data-off-list]"))}`;
  await offForm.locator("[data-off-who]").selectOption({ label: "Omar Support" });
  await offForm.locator('button:text-is("Day off")').click();
  await offForm.locator("[data-off-save]").click();
  await offForm.waitFor({ state: "detached" });
  const offBlock = column(names[dow]).locator('[data-shift-block="Omar Support"]');
  await column(names[dow]).locator("[data-shift-block][data-off]").waitFor();
  const offShown = `${await offBlock.getAttribute("data-off")}|${await flat(offBlock.locator("[data-shift-off]"))}|${(await offBlock.locator("[data-shift-text]").getAttribute("class")).includes("blur-")}|${await week.locator("[data-shift-block][data-off]").count()}|${await flat(week.locator(`[data-day="${names[dow]}"] [data-day-off]`))}|${await tile("leave")}|${await column(names[dow]).locator("[data-gap]").count()}|${await flat(shown.locator("[data-goal]"))}`;
  await shown.locator("[data-week-next]").click();
  const offNextWeek = `${await week.locator("[data-shift-block][data-off]").count()}|${await tile("leave")}|${await flat(shown.locator("[data-goal]"))}`;
  await shown.locator("[data-week-label]").click();
  check("time off: the button gives someone whole days off; their shifts of those days are blurred and marked, the day says who is off, and other weeks are as usual",
    offFirst === `${today}|${today}|1 day off|Time off now and to come Nobody has time off.` && offShown === "Day off|Day off|true|1|Off: Omar Support|Staff On Leave 1 Omar Support · this week|1|Goal: cover customer chats 24/7" && offNextWeek === "0|Staff On Leave 0 Everyone is in this week|Customer chats are covered 24/7" && sql(`select from_day || '|' || to_day || '|' || note from support_time_off where user_id = '${omar}'`) === `${today}|${today}|Day off` && sql("select summary from audit_log where action = 'timetable.off_added' order by at desc limit 1") === `Time off on the timetable: Omar Support, ${todaySaid} (Day off)`,
    offFirst + " | " + offShown + " | " + offNextWeek);
  // The same days twice are refused; time off is listed, and removed after a question.
  await shown.locator("[data-time-off]").click();
  await offForm.waitFor();
  await offForm.locator("[data-off-who]").selectOption({ label: "Omar Support" });
  await offForm.locator("[data-off-save]").click();
  await offForm.locator("[data-off-error]").waitFor();
  const offTwice = await flat(offForm.locator("[data-off-error]"));
  const offRow = boss.locator('[data-off-row="Omar Support"]');
  const offListed = await flat(offRow);
  await offRow.locator("[data-off-remove]").click();
  const offAsks = await flat(boss.locator("[role=alertdialog]"));
  await boss.locator("[data-ask-yes]").click();
  await offRow.waitFor({ state: "detached" });
  await boss.keyboard.press("Escape");
  await offForm.waitFor({ state: "detached" });
  check("time off: days that run into time off the person already has are refused; it is listed, and removed after a question",
    offTwice === `Omar Support is already off then: ${todaySaid}. Remove that one first, or choose other days.` && offListed === `Omar Support · ${todaySaid} 1 day · Day off · off now Remove` && offAsks.includes(`Remove the time off of Omar Support (${todaySaid})?`) && sql("select count(*) from support_time_off") === "0" && (await week.locator("[data-shift-block][data-off]").count()) === 0 && sql("select summary from audit_log where action = 'timetable.off_removed' order by at desc limit 1") === `Removed time off from the timetable: Omar Support, ${todaySaid}`,
    offTwice + " | " + offListed + " | " + offAsks);

  /* ---------- Dragging a shift ---------- */
  // Sana's shift (every day, 12:00 AM – 12:00 PM) is dragged two hours down by its Tuesday: all its days move. Then onto Wednesday (a day it is on already), then its end is pulled up.
  const hersAll = () => sql(`select count(*) || 'x' || min(start_min) || '-' || max(end_min) from support_shifts where user_id = '${sana}' group by start_min, end_min`);
  const until = async (wanted) => {
    for (let i = 0; i < 40 && sql(`select start_min || '-' || end_min from support_shifts where user_id = '${sana}' and weekday = 1`) !== wanted; i++) await boss.waitForTimeout(150);
    return sql(`select start_min || '-' || end_min from support_shifts where user_id = '${sana}' and weekday = 1`);
  };
  const hers = column("Tuesday").locator('[data-shift-block="Sana Support"]');
  await hers.scrollIntoViewIfNeeded();
  let at = await hers.boundingBox();
  await boss.mouse.move(at.x + at.width / 2, at.y + 20);
  await boss.mouse.down();
  await boss.mouse.move(at.x + at.width / 2, at.y + 40, { steps: 3 });
  await boss.mouse.move(at.x + at.width / 2, at.y + 20 + 52, { steps: 5 });
  const ghost = `${await flat(week.locator("[data-shift-ghost]"))}|${await hers.getAttribute("data-moving")}`;
  await boss.mouse.up();
  const draggedDown = `${await until("120-840")}|${await boss.locator("[data-shift-form]").count()}|${hersAll()}`;
  await column("Friday").locator('[data-shift-block="Sana Support"][title*="2:00 AM – 2:00 PM"]').waitFor();
  await column("Tuesday").locator('[data-shift-block="Sana Support"][title*="2:00 AM – 2:00 PM"]').waitFor();
  await boss.waitForTimeout(300);
  at = await hers.boundingBox();
  const wednesday = await column("Wednesday").boundingBox();
  await boss.mouse.move(at.x + at.width / 2, at.y + 20);
  await boss.mouse.down();
  await boss.mouse.move(at.x + at.width / 2 + 30, at.y + 20, { steps: 3 });
  await boss.mouse.move(wednesday.x + wednesday.width / 2, at.y + 20, { steps: 5 });
  await boss.mouse.up();
  await shown.locator("[data-timetable-error]").waitFor();
  const sentBack = `${await flat(shown.locator("[data-timetable-error]"))}|${await until("120-840")}|${await column("Wednesday").locator('[data-shift-block="Sana Support"]').count()}`;
  await boss.waitForTimeout(300);
  at = await hers.boundingBox();
  const tuesday = await column("Tuesday").boundingBox();
  await boss.mouse.move(at.x + at.width / 2, at.y + at.height - 2);
  await boss.mouse.down();
  await boss.mouse.move(at.x + at.width / 2, at.y + at.height - 20, { steps: 3 });
  await boss.mouse.move(at.x + at.width / 2, tuesday.y + (600 / 60) * 26, { steps: 5 });
  await boss.mouse.up();
  const pulled = `${await until("120-600")}|${hersAll()}`;
  check("drag: a shift dragged to another time moves on all its days, every week, and keeps its length; onto a day it is on already it goes back; its lower edge is pulled to end it earlier, on all its days",
    ghost === "Sana Support Tue 2:00 AM – 2:00 PM|true" && draggedDown === "120-840|0|7x120-840" && sentBack === "Sana Support already has this shift on Wednesday. The shift is back where it was.|120-840|1" && pulled === "120-600|7x120-600" && sql("select summary from audit_log where action = 'timetable.changed' order by at desc limit 1") === "Changed a shift on the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday, 2:00 AM – 10:00 AM",
    ghost + " | " + draggedDown + " | " + sentBack + " | " + pulled);
  // A shift of one day (other hours than her other days) is dragged onto a
  // free day: it moves there. Onto a day with another shift of hers it is
  // refused and goes back.
  sql(`update support_shifts set start_min = 0, end_min = 720 where user_id = '${sana}'`);
  sql(`delete from support_shifts where user_id = '${sana}' and weekday = 2`);
  sql(`update support_shifts set start_min = 60 where user_id = '${sana}' and weekday = 1`);
  await boss.goto(BASE + "/timetable");
  await hers.waitFor();
  const across = async (from, to) => {
    const box = await column(from).locator('[data-shift-block="Sana Support"]').boundingBox();
    const there = await column(to).boundingBox();
    await boss.mouse.move(box.x + box.width / 2, box.y + 20);
    await boss.mouse.down();
    await boss.mouse.move(box.x + box.width / 2 + 30, box.y + 20, { steps: 3 });
    await boss.mouse.move(there.x + there.width / 2, box.y + 20, { steps: 5 });
    await boss.mouse.up();
  };
  const oneOf = () => sql(`select coalesce(string_agg(weekday::text, ','), 'none') from support_shifts where user_id = '${sana}' and start_min = 60`);
  await across("Tuesday", "Wednesday");
  for (let i = 0; i < 40 && oneOf() !== "2"; i++) await boss.waitForTimeout(150);
  await column("Wednesday").locator('[data-shift-block="Sana Support"]').waitFor();
  const toFree = `${oneOf()}|${sql(`select count(*) from support_shifts where user_id = '${sana}' and start_min = 0`)}|${await column("Tuesday").locator('[data-shift-block="Sana Support"]').count()}`;
  await boss.waitForTimeout(300);
  await across("Wednesday", "Thursday");
  await shown.locator("[data-timetable-error]").waitFor();
  const notThere = `${await flat(shown.locator("[data-timetable-error]"))}|${oneOf()}`;
  check("drag: a shift of one day is dragged onto a free day and moves there; onto a day with another shift of that person it is refused and goes back",
    toFree === "2|5|0" && notThere === "Sana Support already has a shift then: Thursday 12:00 AM – 12:00 PM. Change that one, or choose other hours. The shift is back where it was.|2",
    toFree + " | " + notThere);
  sql(`delete from support_shifts where user_id = '${sana}'`);
  sql(`insert into support_shifts (user_id, weekday, start_min, end_min) select '${sana}', d, 0, 720 from generate_series(0, 6) d`);
  // Over midnight: the lower edge of a shift that ends at midnight is pulled below the last hour, or into the next day's column; and a shift dragged low in the day runs on into the next.
  await boss.setViewportSize({ width: 1280, height: 1500 });
  await boss.goto(BASE + "/timetable");
  await week.locator("[data-now-line]").waitFor();
  const grips = `${await week.locator("[data-shift-resize]").count()}/${await week.locator("[data-shift-block]").count()}`;
  const omarOn = (name, carried = false) => column(name).locator(`[data-shift-block="Omar Support"]${carried ? "[data-carried]" : ":not([data-carried])"}`);
  const omarHas = async (weekday, wanted) => {
    const now = () => sql(`select start_min || '-' || end_min from support_shifts where user_id = '${omar}' and weekday = ${weekday}`);
    for (let i = 0; i < 40 && now() !== wanted; i++) await boss.waitForTimeout(150);
    await boss.waitForTimeout(400);
    return now();
  };
  // Takes the lower edge of a block and pulls it to a point of the screen.
  const pull = async (block, x, y) => {
    const box = await block.boundingBox();
    await boss.mouse.move(box.x + box.width / 2, box.y + box.height - 2);
    await boss.mouse.down();
    await boss.mouse.move(box.x + box.width / 2, box.y + box.height - 14, { steps: 3 });
    await boss.mouse.move(x, y, { steps: 6 });
  };
  const thu = await column("Thursday").boundingBox();
  await pull(omarOn("Thursday"), thu.x + thu.width / 2, thu.y + 24 * 26 + 52);
  const underGhost = `${await flat(week.locator('[data-shift-ghost="first"]'))} / ${await flat(column("Friday").locator('[data-shift-ghost="next"]'))}`;
  await boss.mouse.up();
  const pulledUnder = await omarHas(3, "720-120");
  await pull(omarOn("Wednesday"), thu.x + thu.width / 2, thu.y + 26);
  await boss.mouse.up();
  const intoNext = await omarHas(2, "720-60");
  // The part that ran over is pulled back into its own day.
  await pull(omarOn("Friday", true), thu.x + thu.width / 2, thu.y + 23 * 26);
  await boss.mouse.up();
  const pulledBack = await omarHas(3, "720-1380");
  // A shift dragged three hours down runs on into Sunday.
  const sat = await omarOn("Saturday").boundingBox();
  await boss.mouse.move(sat.x + sat.width / 2, sat.y + 20);
  await boss.mouse.down();
  await boss.mouse.move(sat.x + sat.width / 2, sat.y + 40, { steps: 3 });
  await boss.mouse.move(sat.x + sat.width / 2, sat.y + 20 + 78, { steps: 6 });
  const overGhost = `${await flat(column("Saturday").locator('[data-shift-ghost="first"]'))} / ${await flat(column("Sunday").locator('[data-shift-ghost="next"]'))}`;
  await boss.mouse.up();
  // (Every pull and drag was for all his days: by now they end at 11:00 PM, so the shift is 11 hours long.)
  const movedOver = `${await omarHas(5, "900-120")}|${await flat(omarOn("Sunday", true))}|${sql(`select count(*) || 'x' || min(start_min) || '-' || max(end_min) from support_shifts where user_id = '${omar}' group by start_min, end_min`)}|${await shown.locator("[data-timetable-error]").count()}`;
  check("drag: every shift has a lower edge to pull; pulled below the last hour or into the next day it runs over midnight (on all its days), and can be pulled back; a shift dragged low in the day runs on into the next",
    grips === "14/14" && underGhost === "Omar Support Thu 12:00 PM – 2:00 AM / Omar Support until 2:00 AM" && pulledUnder === "720-120" && intoNext === "720-60" && pulledBack === "720-1380" && overGhost === "Omar Support Sat 3:00 PM – 2:00 AM / Omar Support until 2:00 AM" && movedOver === "900-120|Omar Support until 2:00 AM (Evening Support)|7x900-120|0",
    [grips, underGhost, pulledUnder, intoNext, pulledBack, overGhost, movedOver].join(" | "));
  sql(`update support_shifts set start_min = 720, end_min = 0 where user_id = '${omar}'`);
  await boss.setViewportSize({ width: 1280, height: 900 });

  // Two people on at once stand side by side; the list narrows to one person.
  sql(`update support_shifts set start_min = 600 where user_id = '${omar}' and weekday = 0`);
  await boss.goto(BASE + "/timetable");
  await blocks("Monday").nth(1).waitFor();
  const sideOf = async (block) => /left:[^;]+;width:[^;]+/.exec(await placeOf(block))?.[0];
  const beside = `${await blocks("Monday").nth(0).getAttribute("data-shift-block")} ${await sideOf(blocks("Monday").nth(0))} | ${await blocks("Monday").nth(1).getAttribute("data-shift-block")} ${await sideOf(blocks("Monday").nth(1))} | ${await sideOf(blocks("Tuesday").nth(0))}`;
  const colorNow = async (block) => `${await block.getAttribute("data-color")}:${await block.evaluate((el) => getComputedStyle(el).backgroundColor)}`;
  const colors = `${await colorNow(blocks("Monday").nth(0))} ${await colorNow(blocks("Friday").nth(0))} | ${await colorNow(blocks("Monday").nth(1))} ${await colorNow(blocks("Friday").nth(1))}`;
  await shown.locator("[data-staff-filter]").selectOption({ label: "Omar Support" });
  const narrowed = `${await week.locator("[data-shift-block]").count()}|${await week.locator('[data-shift-block="Sana Support"]').count()}|${await sideOf(blocks("Monday").first())}|${await tile("staff")}`;
  await shown.locator("[data-staff-filter]").selectOption("");
  const everyone = await week.locator("[data-shift-block]").count();
  check("timetable: everyone has their own color; shifts at the same time stand side by side, and the list can show one person's shifts alone",
    /^0:(rgb\([^)]+\)) 0:\1 \| 1:(rgb\([^)]+\)) 1:\2$/.test(colors) && colors.split(" | ")[0].slice(2, 20) !== colors.split(" | ")[1].slice(2, 20) && beside === "Sana Support left:calc(0%+2px);width:calc(50%-4px) | Omar Support left:calc(50%+2px);width:calc(50%-4px) | left:calc(0%+2px);width:calc(100%-4px)" && narrowed === "7|0|left:calc(0%+2px);width:calc(100%-4px)|Scheduled Staff 2 of 2 on Customer Support" && everyone === 14,
    colors + " | " + beside + " | " + narrowed + " | " + everyone);
  await boss.setViewportSize({ width: 390, height: 844 });
  await boss.goto(BASE + "/timetable");
  await week.waitFor();
  check("timetable: on a phone the page fits the screen, and the week scrolls sideways inside it", (await boss.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)) && (await week.evaluate((el) => el.scrollWidth > el.clientWidth)));
  await boss.setViewportSize({ width: 1280, height: 900 });

  // Staff and Customer Support read it; they can't change it.
  await her.goto(BASE + "/timetable");
  await her.locator('main:visible [data-shift-block="Sana Support"]').first().waitFor();
  check("timetable: Customer Support and Staff see it, with themselves marked, and can't change it", (await flat(her.locator('main:visible [data-shift-block="Sana Support"]').first())).includes("Sana Support (you)") && (await her.locator("main:visible [data-shift-block][data-own]").count()) === 7 && (await her.locator("main:visible [data-add-shift]").count()) === 0 && (await her.locator("main:visible [data-time-off]").count()) === 0 && (await her.locator("main:visible [data-shift-resize]").count()) === 0 && (await her.locator("main:visible [data-gap]").count()) === 0 && (await her.locator("main:visible button[data-shift-block]").count()) === 0 && (await her.locator("main:visible [data-shift-block]").count()) === 14);

  // The Logistics Manager and a rider have no timetable.
  for (const [role, home] of [["logistics", "/orders"], ["rider", "/rider"]]) {
    if (sql(`select count(*) from users where role = '${role}' and active`) === "0") continue;
    const other = await signedIn(role);
    await other.goto(BASE + "/timetable");
    await other.waitForURL((url) => url.pathname === home);
    check(`timetable: it is not for the ${role === "rider" ? "rider" : "Logistics Manager"}`, new URL(other.url()).pathname === home, other.url());
    await other.context().close();
  }

  /* ---------- Called Staff again ---------- */
  await boss.goto(BASE + "/staff/" + sana);
  await boss.locator("main:visible select[name=role]").waitFor();
  const chosen = await boss.locator("main:visible select[name=role]").inputValue();
  const badge = await flat(boss.locator("main:visible [data-staff-role-badge]"));
  await boss.locator("main:visible select[name=role]").selectOption("staff");
  await boss.locator('main:visible button[type=submit]:has-text("Save")').first().click();
  await boss.locator('main:visible [data-staff-role-badge]:text-is("Staff")').waitFor();
  await boss.goto(BASE + "/timetable");
  await boss.locator('main:visible [data-shift-block="Omar Support"]').first().waitFor();
  await her.goto(BASE + "/");
  await her.locator("[data-role]").waitFor();
  check("support: changed back to Staff she is called Staff again and is off the timetable; nothing else of her account changes", chosen === "support" && badge === "Customer Support" && sql(`select role || '|' || support || '|' || active from users where id = '${sana}'`) === "staff|false|true" && (await boss.locator('main:visible [data-shift-block="Sana Support"]').count()) === 0 && (await flat(boss.locator('main:visible [data-tile="staff"]'))) === "Scheduled Staff 1 of 1 on Customer Support" && (await flat(her.locator("[data-role]"))) === "Staff" && (await menuOf(her)) === staffMenu);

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
