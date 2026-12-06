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
  check("timetable: it is in the menu, and says what to do while nobody is on Customer Support", bossMenu === "Dashboard|Orders|Products|Accounts|Customers|Timetable|Reports|Staff|Activity Log|Settings" && (await flat(boss.locator("main:visible"))).includes("choose the role Customer Support") && (await boss.locator('[data-sidebar] nav a[aria-current="page"]').innerText()).trim() === "Timetable", bossMenu);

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
  check("support: she signs in and is called Customer Support; her menu and what is refused to her are exactly Staff's", herRole === "Customer Support" && staffRole === "Staff" && herMenu === staffMenu && herMenu === "Dashboard|Orders|Products|Customers|Timetable|Settings" && herRefused === staffRefused && herRefused.startsWith("403,403,"), [herRole, herMenu, herRefused, staffRefused].join(" | "));
  // A product: she sees it as Staff do (no cost, no Add batch).
  const product = sql("select id from products order by created_at limit 1");
  await her.goto(BASE + "/inventory/" + product);
  await her.locator("main:visible #variants").waitFor();
  await staff.goto(BASE + "/inventory/" + product);
  await staff.locator("main:visible #variants").waitFor();
  check("support: a product page shows her what it shows Staff (no purchase batches, no Damaged / lost)", (await her.locator('main:visible button:has-text("Add batch")').count()) === 0 && (await her.locator('main:visible button:has-text("Damaged / lost")').count()) === 0 && (await her.locator('main:visible button:has-text("Fresh count")').count()) === (await staff.locator('main:visible button:has-text("Fresh count")').count()));

  /* ---------- Shifts ---------- */
  await boss.goto(BASE + "/timetable");
  const week = boss.locator("main:visible [data-timetable-week]");
  await week.waitFor();
  const form = boss.locator("[data-shift-form]");
  const day = (name) => week.locator(`[data-day="${name}"]`);
  // A tap on the form's clock at a time of the day (minutes), on its ring.
  const tap = async (minute) => {
    await form.locator("[data-shift-dial]").scrollIntoViewIfNeeded();
    const box = await form.locator("[data-shift-dial]").boundingBox();
    const turn = (minute / 1440) * 2 * Math.PI;
    const reach = (108 / 340) * box.width;
    await boss.mouse.click(box.x + box.width / 2 + reach * Math.sin(turn), box.y + box.height / 2 - reach * Math.cos(turn));
  };
  // The hours of the shift: Starts is chosen, then the clock is tapped twice.
  const hours = async (from, to) => {
    await form.locator('[data-hand="start"]').click();
    await tap(from);
    await tap(to);
  };
  const hand = (which) => flat(form.locator(`[data-hand="${which}"] [data-hand-time]`));
  const shiftsOf = (id) => sql(`select coalesce(string_agg(weekday || ':' || start_min || '-' || end_min || ':' || coalesce(break_start_min::text, '') || '-' || coalesce(break_end_min::text, ''), ' ' order by weekday, start_min), 'none') from support_shifts where user_id = '${id}'`);
  const emptyFirst = (await week.locator("[data-day]").count()) === 7 && (await week.locator("[data-day-empty]").count()) === 7 && (await flat(boss.locator("main:visible [data-now-list]"))).includes("Sana Support No shifts yet");
  // Monday to Friday, 09:00 to 17:00, with a break.
  await day("Monday").locator("[data-add-shift]").click();
  await form.waitFor();
  // The times are set on the clock; the arrow keys move one by a quarter of an hour.
  const first = (await hand("start")) + "-" + (await hand("end")) + " " + (await form.locator("select:visible").count()) + " " + (await form.locator('[data-hand="break"]').count());
  await form.locator('[data-hand="start"]').focus();
  await boss.keyboard.press("ArrowRight");
  const nudged = await hand("start");
  await boss.keyboard.press("ArrowLeft");
  await hours(8 * 60, 16 * 60);
  const tapped = (await hand("start")) + "-" + (await hand("end")) + " " + (await flat(form.locator("[data-dial-time]")));
  await hours(9 * 60, 17 * 60);
  await form.locator('button:has-text("Monday to Friday")').click();
  // The break: how long, then when (it starts in the middle, and is moved on the clock).
  const lengths = (await form.locator("[data-break-length]").allInnerTexts()).join(",");
  await form.locator('[data-break-length="60"]').click();
  const middle = await flat(form.locator("[data-break-when]"));
  await tap(13 * 60);
  const moved = (await hand("break")) + " " + (await flat(form.locator("[data-break-when]")));
  const times = [first, nudged, tapped, lengths, middle, moved].join(" | ");
  const length = await flat(form.locator("[data-shift-length]"));
  await form.locator("button[type=submit]").click();
  await form.waitFor({ state: "detached" });
  await day("Friday").locator("[data-shift-row]").first().waitFor();
  const monday = await flat(day("Monday"));
  check("timetable: a shift is added on several days at once, its times tapped on the 24-hour clock, with a break given as how long and when", emptyFirst && first === "09:00-17:00 1 0" && nudged === "09:15" && tapped === "08:00-16:00 16:00" && lengths === "No break,15 min,30 min,45 min,1 h,1 h 30 min,2 h" && middle.startsWith("Break from 12:30 to 13:30.") && moved.startsWith("13:00 Break from 13:00 to 14:00.") && length === "8 h. 7 h of work." && shiftsOf(sana) === "0:540-1020:780-840 1:540-1020:780-840 2:540-1020:780-840 3:540-1020:780-840 4:540-1020:780-840" && monday.includes("Sana Support 09:00 – 17:00 Break 13:00 – 14:00 · 7 h") && (await day("Saturday").locator("[data-day-empty]").count()) === 1 && sql("select summary from audit_log where action = 'timetable.added' order by at desc limit 1") === "Added to the timetable: Sana Support, Monday, Tuesday, Wednesday, Thursday and Friday, 09:00 to 17:00, break 13:00 to 14:00", times + " | " + shiftsOf(sana) + " | " + monday);

  // The same person can't be on twice at once; a break has to be inside the shift.
  await day("Tuesday").locator("[data-add-shift]").click();
  await form.waitFor();
  await hours(16 * 60, 20 * 60);
  await form.locator("button[type=submit]").click();
  await form.locator("[data-shift-error]").waitFor();
  const clash = await flat(form.locator("[data-shift-error]"));
  // A break moves with its shift: it can't be left outside it.
  await hours(18 * 60, 22 * 60);
  await form.locator('[data-break-length="60"]').click();
  const inEvening = await flat(form.locator("[data-break-when]"));
  await hours(10 * 60, 14 * 60);
  const followed = await flat(form.locator("[data-break-when]"));
  await hours(10 * 60, 10 * 60 + 30);
  const tooShort = (await form.locator('[data-break-length="60"]').isDisabled()) + " " + (await form.locator('[data-hand="break"]').count()) + " " + (await form.locator('[data-break-length="0"]').getAttribute("aria-pressed"));
  check("timetable: a shift that runs into another of the same person is refused; a break follows its shift and can't be left outside it", clash === "Sana Support already has a shift then: Tuesday 09:00 to 17:00. Change that one, or choose other hours." && inEvening.startsWith("Break from 19:30 to 20:30.") && followed.startsWith("Break from 12:45 to 13:45.") && tooShort === "true 0 true" && sql(`select count(*) from support_shifts where user_id = '${sana}'`) === "5", [clash, inEvening, followed, tooShort].join(" | "));
  await boss.keyboard.press("Escape");
  await form.waitFor({ state: "detached" });

  // A second person, on nights: a shift over midnight shows on both days.
  const omar = sql(`insert into users (name, email, password_hash, role, support) select 'Omar Support', 'omar.support@example.com', password_hash, 'staff', true from users where id = '${sana}' returning id`).split("\n")[0];
  await boss.goto(BASE + "/timetable");
  await week.waitFor();
  await day("Saturday").locator("[data-add-shift]").click();
  await form.waitFor();
  await form.locator('select[aria-label="Who"]').selectOption({ label: "Omar Support" });
  await hours(22 * 60, 6 * 60);
  const night = await flat(form.locator("[data-shift-length]"));
  await form.locator("button[type=submit]").click();
  await form.waitFor({ state: "detached" });
  await day("Sunday").locator("[data-shift-row]").first().waitFor();
  const saturday = await flat(day("Saturday"));
  const sunday = await flat(day("Sunday"));
  check("timetable: a shift over midnight is on its day, and on the next one until it ends", night === "8 h, over midnight into the next day." && shiftsOf(omar) === "5:1320-360:-" && saturday.includes("Omar Support 22:00 – 06:00 next day 8 h") && sunday.includes("Omar Support from Saturday night · until 06:00") && (await day("Sunday").locator("[data-shift-row]").count()) === 1 && (await day("Sunday").locator("[data-shift-own]").count()) === 0, saturday + " | " + sunday);

  // A shift is changed, and removed.
  await day("Saturday").locator("[data-shift-row] button").click();
  await form.waitFor();
  await form.locator('[data-hand="end"]').click();
  await tap(0);
  const midnight = await hand("end");
  await form.locator("button[type=submit]").click();
  await form.waitFor({ state: "detached" });
  await day("Sunday").locator("[data-day-empty]").waitFor();
  const changed = shiftsOf(omar) + " | " + (await flat(day("Saturday")));
  await day("Saturday").locator("[data-shift-row] button").click();
  await form.waitFor();
  await form.locator("[data-shift-remove]").click();
  const asks = await flat(boss.locator("[role=alertdialog]"));
  await boss.locator("[data-ask-yes]").click();
  await form.waitFor({ state: "detached" });
  await day("Saturday").locator("[data-day-empty]").waitFor();
  check("timetable: a shift is changed (to midnight: 24:00) and removed, after a question", midnight === "24:00" && changed.startsWith("5:1320-0:- | ") && changed.includes("Omar Support 22:00 – 24:00 2 h") && asks.includes("Remove this shift of Omar Support (Saturday, 22:00 to 24:00)?") && shiftsOf(omar) === "none" && sql("select summary from audit_log where action = 'timetable.removed' order by at desc limit 1") === "Removed from the timetable: Omar Support, Saturday, 22:00 to 24:00", changed + " | " + asks);

  /* ---------- The clock: UAE time, and who is on now ---------- */
  // Shifts that hold this very minute: Sana working, Omar on his break.
  const [dow, minute, hhmm] = sql("select (extract(isodow from now() at time zone 'Asia/Dubai')::int - 1) || '|' || (extract(hour from now() at time zone 'Asia/Dubai') * 60 + extract(minute from now() at time zone 'Asia/Dubai'))::int || '|' || to_char(now() at time zone 'Asia/Dubai', 'HH24:MI')").split("|");
  const startedAt = Math.floor(Number(minute) / 15) * 15 - 60;
  const start = (startedAt + 1440) % 1440;
  const weekday = startedAt < 0 ? (Number(dow) + 6) % 7 : Number(dow);
  sql(`delete from support_shifts`);
  sql(`insert into support_shifts (user_id, weekday, start_min, end_min) values ('${sana}', ${weekday}, ${start}, ${(start + 180) % 1440})`);
  sql(`insert into support_shifts (user_id, weekday, start_min, end_min, break_start_min, break_end_min) values ('${omar}', ${weekday}, ${start}, ${(start + 180) % 1440}, ${(start + 45) % 1440}, ${(start + 105) % 1440})`);
  await boss.goto(BASE + "/timetable");
  await boss.locator('main:visible [data-now-person="Sana Support"][data-now-state="work"]').waitFor();
  const shown = await boss.locator("main:visible [data-clock-time]").textContent();
  const apart = Math.abs((Number(shown.slice(0, 2)) * 60 + Number(shown.slice(3)) - Number(minute) + 1440) % 1440);
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const sanaNow = await flat(boss.locator('main:visible [data-now-person="Sana Support"]'));
  const omarNow = await flat(boss.locator('main:visible [data-now-person="Omar Support"]'));
  check("timetable: the clock shows UAE time in 24 hours, today's shifts as rings, and who is on or on a break now", /^\d\d:\d\d$/.test(shown) && (apart <= 2 || apart >= 1438) && (await boss.locator("main:visible [data-clock-day]").textContent()) === names[Number(dow)] && (await flat(day(names[Number(dow)]).locator("[data-today]"))) === "Today" && (await week.locator("[data-today]").count()) === 1 && (await boss.locator("main:visible [data-clock-ring]").count()) === 2 && (await boss.locator('main:visible [data-clock-ring="Omar Support"] [data-clock-piece="break"]').count()) === 1 && (await boss.locator("main:visible [data-clock-hand]").count()) === 1 && (await flat(boss.locator("main:visible [data-on-now]"))) === "1 on" && /^Sana Support On · until \d\d:\d\d$/.test(sanaNow) && /^Omar Support Break · back \d\d:\d\d$/.test(omarNow) && (await boss.locator("main:visible [data-now-list] li").first().getAttribute("data-now-person")) === "Sana Support", [shown, hhmm, sanaNow, omarNow].join(" | "));

  // Staff and Customer Support read it; they can't change it.
  await her.goto(BASE + "/timetable");
  await her.locator('main:visible [data-now-person="Sana Support"]').waitFor();
  check("timetable: Customer Support and Staff see it, with themselves marked, and can't change it", (await flat(her.locator('main:visible [data-now-person="Sana Support"]'))).includes("(you)") && (await her.locator("main:visible [data-add-shift]").count()) === 0 && (await her.locator("main:visible [data-shift-row] button").count()) === 0 && (await her.locator("main:visible [data-shift-row]").count()) >= 2);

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
  await boss.locator('main:visible [data-now-person="Omar Support"]').waitFor();
  await her.goto(BASE + "/");
  await her.locator("[data-role]").waitFor();
  check("support: changed back to Staff she is called Staff again and is off the timetable; nothing else of her account changes", chosen === "support" && badge === "Customer Support" && sql(`select role || '|' || support || '|' || active from users where id = '${sana}'`) === "staff|false|true" && (await boss.locator('main:visible [data-now-person="Sana Support"]').count()) === 0 && (await boss.locator("main:visible [data-clock-ring]").count()) === 1 && (await flat(her.locator("[data-role]"))) === "Staff" && (await menuOf(her)) === staffMenu);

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
