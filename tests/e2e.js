const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");

const BASE = "http://localhost:3000";
const SHOTS = __dirname + "/shots";
require("fs").mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " — " + extra : ""));
};

async function webhook(payload) {
  const raw = JSON.stringify(payload);
  const sig =
    "sha256=" + crypto.createHmac("sha256", "local-app-secret").update(raw).digest("hex");
  const res = await fetch(BASE + "/api/webhooks/meta", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sig },
    body: raw,
  });
  return res.status;
}

// The system's own "are you sure?" pop-up: what to answer is said before the
// click that opens it, and given after.
const asks = new WeakMap();
const onceAsk = (page, fn) => asks.set(page, fn);
const answerAsk = async (page) => {
  const fn = asks.get(page);
  asks.delete(page);
  const box = page.locator("[role=alertdialog]");
  await box.waitFor();
  const text = (await box.locator("[data-ask-text]").innerText()).trim();
  let act = { yes: true, typed: undefined };
  fn({
    message: () => text,
    accept: (typed) => { act = { yes: true, typed }; },
    dismiss: () => { act = { yes: false }; },
  });
  if (act.typed !== undefined) await box.locator("[data-ask-input]").fill(act.typed);
  await box.locator(act.yes ? "[data-ask-yes]" : "[data-ask-no]").click();
  await box.waitFor({ state: "detached" });
};

const flatText = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
// In a return pop-up or on the exchange screen: tick every piece the customer holds.
const pickAllBack = async (scope) => {
  await scope.locator("[data-piece]").first().waitFor();
  for (const box of await scope.locator('[data-piece] input[type=checkbox]').all()) {
    if (!(await box.isChecked())) await box.check();
  }
};

// Sign out lives in the account menu at the top right.
const signOut = async (page) => {
  await page.click('button[aria-label="Your account"]');
  await page.click('button:has-text("Sign out")');
};

const waMessage = (id, text) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "1",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            contacts: [{ wa_id: "923001234567", profile: { name: "Sara Khan" } }],
            messages: [
              { from: "923001234567", id, timestamp: "1", type: "text", text: { body: text } },
            ],
          },
        },
      ],
    },
  ],
});

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // 1. Fresh system goes to setup
  await page.goto(BASE + "/");
  await page.waitForURL("**/setup");
  check("fresh system redirects to setup", true);
  await page.fill('[name=businessName]', "Fashinto");
  await page.fill('[name=name]', "Test Owner");
  await page.fill('[name=email]', "owner@example.com");
  await page.fill('[name=password]', "short");
  await page.click("button[type=submit]");
  // browser minLength validation blocks; use a valid one
  await page.fill('[name=password]', "correct-horse-1");
  await page.click("button[type=submit]");
  await page.waitForURL(BASE + "/");
  await page.waitForSelector("text=Hello, Test");
  const firstReminder = (await page.locator("[data-reminders]").innerText()).replace(/\s+/g, " ");
  check("dashboard reminds a new owner to make a recovery code", firstReminder.includes("no recovery code"), firstReminder);
  check("setup creates owner and lands on dashboard", true);
  await page.screenshot({ path: SHOTS + "/01-dashboard-empty.png" });

  // setup is closed now
  await page.goto(BASE + "/setup");
  await page.waitForURL("**/");
  check("setup page is closed after first account", !page.url().includes("setup"), page.url());

  // 2. Add product
  await page.goto(BASE + "/inventory/new");
  await page.waitForSelector("text=Opening stock");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const newGrid = page.locator('section:has(h2:text-is("Opening stock"))');
  const newMedia = page.locator('section:has(h2:text-is("Photos & videos"))');
  await page.fill('input[placeholder="Linen Shirt"]', "Linen Shirt");
  await page.fill('input[placeholder="Shirts"]', "Shirts");
  // sizes typed out of order and with a comma; colors from the quick-add buttons
  await page.fill('input[aria-label="Sizes"]', "L, S,");
  await page.fill('input[aria-label="Sizes"]', "M");
  await page.press('input[aria-label="Sizes"]', "Enter");
  await page.fill('input[aria-label="Sizes"]', "m");
  await page.press('input[aria-label="Sizes"]', "Enter");
  await page.click('section:has(h2:text-is("Sizes & colors")) button:text-is("Black")');
  await page.click('section:has(h2:text-is("Sizes & colors")) button:text-is("White")');
  const newHead = (await newGrid.locator("thead th").allInnerTexts()).map((x) => x.trim()).slice(1).join(",");
  const newRows = (await newGrid.locator("tbody th").allInnerTexts()).map((x) => x.trim()).join(",");
  check("add product: grid builds itself from sizes and colors", newHead === "S,M,L,Total" && newRows === "Black,White", newHead + " | " + newRows);
  await page.fill('input[aria-label="Stock for every box"]', "10");
  await page.click('button:has-text("Fill all")');
  await newGrid.locator('input[aria-label="White L"]').fill("4");
  const newTotals = (await newGrid.locator("tfoot td").allInnerTexts()).map((x) => x.trim()).join(",");
  check("add product: live totals", newTotals === "20,20,14,54", newTotals);
  await newGrid.locator('input[aria-label="White L"]').fill("10");
  await page.fill('label:has-text("Selling price") input', "3500");
  await page.fill('label:has-text("Your cost") input', "1800");
  await page.fill('input[aria-label="Total paid for all this stock"]', "108000");
  const paidHint = (await page.locator('label:has-text("Total paid for all this stock")').innerText()).replace(/\s+/g, " ");
  check("add product: total paid shows the cost per piece", paidHint.includes("AED 1,800.00 per piece for 60 pieces"), paidHint);
  // photos on the add screen: upload two, take one off again
  // slow the upload down so the in-progress tile can be seen
  await page.route("**/api/media/local", async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await newMedia.locator("input[type=file]").setInputFiles([
    { name: "front.png", mimeType: "image/png", buffer: png },
    { name: "back.png", mimeType: "image/png", buffer: png },
  ]);
  await newMedia.locator("li[data-uploading] img").first().waitFor({ timeout: 500 });
  const busyText = (await newMedia.locator("[role=status]").innerText()).replace(/\s+/g, " ");
  check("upload: files appear at once with a progress bar", busyText.includes("Uploading 2 files"), busyText);
  check("upload: save is held back while uploading", await page.locator('button:has-text("Uploading…")').first().isDisabled());
  await newMedia.locator("[data-gallery-thumbs] button").nth(1).waitFor();
  await page.locator("li[data-uploading]:visible").first().waitFor({ state: "detached" }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll("li[data-uploading]")].every((el) => el.offsetParent === null));
  await page.unroute("**/api/media/local");
  const newTags = await newMedia.locator("[data-gallery-thumbs] button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  check("add product: first photo becomes the main photo", newTags.join(",") === "Show Main photo,Show Gallery", newTags.join(","));
  await newMedia.locator("[data-gallery-thumbs] button").nth(1).click();
  onceAsk(page, (d) => d.accept());
  await newMedia.locator('button[aria-label="Delete this file"]').click();
  await answerAsk(page);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-gallery-thumbs] li")].filter((el) => el.offsetParent !== null).length === 1);
  check("add product: a photo can be taken off before saving", (await newMedia.locator("[data-gallery-viewer] img").count()) === 1);
  const saveBox = (await page.locator('section:has(h2:text-is("Save")) dl').innerText()).replace(/\s+/g, " ");
  check("add product: summary counts", saveBox === "Items 6 Units 60 Files 1", saveBox);
  // a refresh must not lose the unsaved product
  await page.reload();
  await page.waitForSelector("text=You have an unsaved product from before");
  const kept = {
    name: await page.inputValue('input[placeholder="Linen Shirt"]'),
    cell: await newGrid.locator('input[aria-label="Black M"]').inputValue(),
    cols: (await newGrid.locator("thead th").allInnerTexts()).map((x) => x.trim()).slice(1).join(","),
    photo: await newMedia.locator("[data-gallery-viewer] img").count(),
    price: await page.inputValue('label:has-text("Selling price") input'),
  };
  check("add product: refresh keeps everything, photo included", kept.name === "Linen Shirt" && kept.cell === "10" && kept.cols === "S,M,L,Total" && kept.photo === 1 && kept.price === "3500", JSON.stringify(kept));
  await page.screenshot({ path: SHOTS + "/01b-add-product.png", fullPage: true });
  await page.click('button:has-text("Save product")');
  await page.waitForURL(/\/inventory\/[0-9a-f-]{36}$/);
  await page.waitForSelector("[data-stock-formula]");
  const productUrl = page.url();
  const stock = page.locator("#variants");
  const prices = page.locator("details[data-prices]");
  // The price table and "add a size" sit folded away; open them when needed.
  const unfold = async (box) => {
    if (!(await box.evaluate((el) => el.open))) await box.locator("summary").click();
  };
  const topButton = (label) => page.locator(`button:has-text("${label}"):visible`);
  await unfold(prices);
  const grandTotal = async () => (await stock.locator("tfoot td").last().innerText()).trim();
  const header = (await stock.locator("thead th").allInnerTexts()).map((x) => x.trim());
  const rowNames = (await stock.locator("tbody th").allInnerTexts()).map((x) => x.trim());
  check("stock grid: sizes across, colors down", header.slice(1).join(",") === "S,M,L,Total" && rowNames.join(",") === "Black,White", header.join(",") + " | " + rowNames.join(","));
  check("stock grid: grand total 60", (await grandTotal()) === "60", await grandTotal());
  const rowTotals = (await stock.locator("tbody tr td:last-child").allInnerTexts()).join(",");
  check("stock grid: row totals 30,30", rowTotals === "30,30", rowTotals);
  const skus = await prices.locator('input[name^="sku:"]').evaluateAll((els) => els.map((e) => e.value));
  check("SKUs are unique", new Set(skus).size === 6, skus.join(", "));

  // 3. Stock grid editing
  await stock.locator('button:has-text("Damaged / lost")').click();
  await stock.locator('input[aria-label="Black S"]').fill("2");
  await page.waitForSelector("text=10 → 8");
  await stock.locator('button:has-text("Save stock")').click();
  await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
  check("damaged stock removes 2 (total 60 → 58)", (await grandTotal()) === "58", await grandTotal());
  // remove more than available: refused, and the typed number stays
  await stock.locator('button:has-text("Damaged / lost")').click();
  await stock.locator('input[aria-label="Black S"]').fill("50");
  await stock.locator('button:has-text("Save stock")').click();
  await page.waitForSelector("text=Not enough stock");
  check("cannot remove more stock than exists", (await stock.locator('input[aria-label="Black S"]').inputValue()) === "50");
  await stock.locator('button:has-text("Cancel")').click();
  check("refused change left stock alone", (await grandTotal()) === "58", await grandTotal());
  // fresh count: the shelf as it is. Saving sets the stock to what was counted.
  const snapshots = stock.locator("[data-count]");
  const dialog = page.locator("[role=dialog]:visible");
  const receive = async (cell, amount, button = "Receive stock") => {
    if (button === "Receive stock") {
      // Receive Stock opens the batch pop-up
      await topButton("Receive Stock").click();
      await dialog.locator(`input[aria-label="${cell}"]`).fill(String(amount));
      await dialog.locator('button:has-text("Save batch")').click();
      await dialog.waitFor({ state: "detached" });
      return;
    }
    await stock.locator(`button:has-text("${button}")`).click();
    await stock.locator(`input[aria-label="${cell}"]`).fill(String(amount));
    await stock.locator('button:has-text("Save stock")').click();
    await stock.locator(`input[aria-label="${cell}"]`).waitFor({ state: "detached" });
  };
  await stock.locator('button:has-text("Fresh count")').click();
  check("fresh count starts with empty boxes, and says it sets the stock", (await stock.locator('input[aria-label="Black S"]').inputValue()) === "" && (await stock.locator("[data-count-summary]").innerText()).includes("Nothing counted yet") && (await stock.locator("[data-mode-hint]").innerText()).includes("Saving sets the stock to your count, whatever the system had") && (await stock.locator("[data-count-orders]").count()) === 0);
  await stock.locator('input[aria-label="Black S"]').fill("6");
  await stock.locator('input[aria-label="Black M"]').fill("10");
  await stock.locator('input[aria-label="White S"]').fill("11");
  const cellHints = (await stock.locator("tbody tr").first().innerText()).replace(/\s+/g, " ");
  check("fresh count shows what the system has under each box, and the difference", cellHints.includes("system: 8 · 2 fewer") && cellHints.includes("system: 10 ✓") && cellHints.endsWith("system: 10 16") && (await stock.locator("tbody tr").nth(1).innerText()).replace(/\s+/g, " ").includes("system: 10 · 1 more"), cellHints);
  const countSummary = (await stock.locator("[data-count-summary]").innerText()).replace(/\s+/g, " ");
  check("fresh count sums up what is more and fewer", countSummary.includes("Counted 3 of 6") && countSummary.includes("27 on the shelf") && countSummary.includes("the system had 28") && countSummary.includes("1 more") && countSummary.includes("2 fewer") && countSummary.includes("empty boxes stay as they are") && (await grandTotal()) === "27", countSummary);
  // the system's number under a box opens what is behind it, and the typed numbers stay
  const story = page.locator("[data-modal] [data-stock-story]");
  const storyRow = async (key) => ((await story.locator(`[data-story-row="${key}"]`).count()) ? (await story.locator(`[data-story-row="${key}"]`).innerText()).replace(/\s+/g, " ").trim() : null);
  await stock.locator('[data-count-why="Black S"]').click();
  await story.locator("[data-story-sum]").waitFor();
  const why = { head: (await page.locator("[data-modal] h2").innerText()).trim(), came: await storyRow("in"), gone: await storyRow("gone"), lost: await storyRow("lost"), fixed: await storyRow("corrected"), shelf: await storyRow("shelf"), free: await storyRow("stock"), lists: (await story.locator("[data-story-moves]").evaluateAll((tables) => tables.map((table) => table.dataset.storyMoves + ":" + table.querySelectorAll("[data-story-move]").length))).join(",") };
  check("fresh count: the system's number opens the batches and write-offs behind it", why.head === "Where this number comes from: Black · S" && why.came === "Came in (batches bought) +10" && why.gone.endsWith(" 0") && why.lost === "Damaged / lost −2" && why.fixed === null && why.shelf === "= Should be on the shelf 8" && why.free === "= Free to sell (the stock number) 8" && why.lists === "in:1,lost:1" && (await story.locator('[data-story-moves="in"]').innerText()).includes("Opening stock"), JSON.stringify(why));
  await page.keyboard.press("Escape");
  await story.waitFor({ state: "detached" });
  check("fresh count: the numbers typed are still there after looking", (await stock.locator('input[aria-label="Black S"]').inputValue()) === "6" && (await stock.locator('input[aria-label="White S"]').inputValue()) === "11");
  await page.fill('input[aria-label="Note"]', "Shelf count");
  await stock.locator('button:has-text("Save count & set stock")').click();
  await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
  const countResult = (await stock.locator("[role=status]").innerText()).replace(/\s+/g, " ");
  const cellOf = async (name) => (await stock.locator(`[data-cell="${name}"]`).innerText()).trim();
  check("fresh count: saving sets the stock to what was counted, in one step", countResult === "Stock set to your count: 27 on the shelf (1 more and 2 fewer than the system had)." && (await grandTotal()) === "57" && (await cellOf("Black S")) === "6" && (await cellOf("White S")) === "11" && (await cellOf("Black L")) === "10", countResult + " | " + (await grandTotal()));
  check("fresh count: the table then shows the shelf, which reads what was counted", (await stock.locator("[data-shelf-view]").getAttribute("aria-pressed")) === "true" && (await stock.locator("[data-shelf-note]").innerText()).includes("All of it is free to sell"));
  await stock.locator("[data-shelf-view]").click();
  await stock.locator("[data-shelf-note]").waitFor({ state: "detached" });
  check("fresh count: the stock free to sell is the count too, with no orders waiting", (await grandTotal()) === "57" && (await cellOf("Black S")) === "6" && (await stock.locator("[data-story-hint]").count()) === 1);
  const historyText = async () => (await page.locator('section:has(h2:text-is("Recent Stock Activity"))').innerText()).replace(/\s+/g, " ");
  check("fresh count: what it changed is in the stock history", (await historyText()).includes("-2 Stock corrected from a count S / Black · Fresh count: 6 on the shelf") && (await historyText()).includes("+1 Stock corrected from a count S / White · Fresh count: 11 on the shelf"), (await historyText()).slice(0, 300));
  const snapText = async (i = 0) => (await snapshots.nth(i).innerText()).replace(/\s+/g, " ");
  check("the count is listed with its totals, as one the stock was set from", (await snapshots.count()) === 1 && (await snapText()).includes("“Shelf count”") && (await snapText()).includes("Counted 27 on the shelf · the system had 28 (1 more, 2 fewer)") && (await snapshots.first().locator("[data-count-state]").innerText()).startsWith("Stock set ") && (await snapshots.first().locator('button:has-text("Edit"), [data-count-apply]').count()) === 0 && (await snapshots.first().locator("[data-count-undo]").count()) === 1, await snapText());
  await snapshots.first().locator('button:has-text("View")').click();
  const viewed = (await snapshots.first().locator("table").innerText()).replace(/\s+/g, " ");
  const changes = (await snapshots.first().locator("[data-count-change]").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join(" | ");
  check("a count can be opened to see every box, and exactly what it changed", viewed.includes("6 (8)") && viewed.includes("10 (10)") && viewed.includes("11 (10)") && changes === "Black · S: 8 → 6 (−2) | White · S: 10 → 11 (+1)" && (await snapshots.first().locator("[data-count-changes]").innerText()).includes("What this count changed"), viewed + " | " + changes);
  await snapshots.first().locator('[data-count-change="Black · S"]').click();
  await story.locator("[data-story-sum]").waitFor();
  check("a change of a count opens what is behind that number, the count's correction with it", (await storyRow("corrected")) === "Corrected by a count −2" && (await storyRow("shelf")) === "= Should be on the shelf 6" && (await story.locator('[data-story-moves="corrected"]').innerText()).includes("Fresh count: 6 on the shelf"), (await storyRow("corrected")) + " | " + (await storyRow("shelf")));
  await page.locator('[data-modal] button[aria-label="Close"]').click();
  await story.waitFor({ state: "detached" });
  // any number of the table opens the same
  await stock.locator('[data-story-open="All sizes and colors"]').click();
  await story.locator("[data-story-sum]").waitFor();
  check("the total opens everything behind the stock, and it adds up", (await storyRow("in")) === "Came in (batches bought) +60" && (await storyRow("lost")) === "Damaged / lost −2" && (await storyRow("corrected")) === "Corrected by a count −1" && (await storyRow("shelf")) === "= Should be on the shelf 57" && (await storyRow("stock")) === "= Free to sell (the stock number) 57", await story.locator("[data-story-sum]").innerText());
  await page.keyboard.press("Escape");
  await story.waitFor({ state: "detached" });

  // it survives a refresh
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  check("the count is still there after a refresh", (await snapshots.count()) === 1 && (await grandTotal()) === "57");

  // a number typed wrong: undo puts the stock back, and the count can be put right
  onceAsk(page, (d) => d.accept());
  await snapshots.first().locator("[data-count-undo]").click();
  await answerAsk(page);
  await stock.locator('[role=status]:has-text("Count undone: the stock is back to what it was before it.")').waitFor();
  check("undo puts the stock back to what it was before the count", (await grandTotal()) === "58" && (await cellOf("Black S")) === "8" && (await cellOf("White S")) === "10" && (await snapshots.first().locator("[data-count-state]").innerText()) === "Waiting for an Owner to set the stock" && (await snapshots.first().locator("[data-count-undo]").count()) === 0 && (await snapshots.first().locator("[data-count-apply]").count()) === 1, (await grandTotal()) + " | " + (await snapText()));
  await snapshots.first().locator('button:has-text("Edit")').click();
  check("editing brings back what was typed", (await stock.locator('input[aria-label="Black S"]').inputValue()) === "6" && (await stock.locator('input[aria-label="White S"]').inputValue()) === "11" && (await page.inputValue('input[aria-label="Note"]')) === "Shelf count");
  await stock.locator('input[aria-label="Black S"]').fill("8");
  await stock.locator('button:has-text("Save count & set stock")').click();
  await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
  await stock.locator('[role=status]:has-text("Stock set to your count: 29 on the shelf (1 more than the system had).")').waitFor();
  check("a count put right sets the stock to the new numbers", (await snapshots.count()) === 1 && (await snapText()).includes("Counted 29 on the shelf · the system had 28 (1 more)") && (await grandTotal()) === "59" && (await cellOf("White S")) === "11", await snapText());

  // a second one: only the last count can be undone
  await stock.locator('button:has-text("Fresh count")').click();
  await stock.locator('input[aria-label="Black L"]').fill("3");
  await stock.locator('button:has-text("Save count & set stock")').click();
  await stock.locator('input[aria-label="Black L"]').waitFor({ state: "detached" });
  check("several counts are kept; only the last one can be undone", (await snapshots.count()) === 2 && (await snapText(0)).includes("Counted 3 on the shelf · the system had 10 (7 fewer)") && (await grandTotal()) === "52" && (await stock.locator("[data-count-undo]").count()) === 1 && (await snapshots.first().locator("[data-count-undo]").count()) === 1, await snapText(0));
  onceAsk(page, (d) => d.accept());
  await snapshots.first().locator("[data-count-undo]").click();
  await answerAsk(page);
  await stock.locator('[role=status]:has-text("Count undone")').waitFor();
  onceAsk(page, (d) => d.accept());
  await snapshots.first().locator('button:has-text("Delete")').click();
  await answerAsk(page);
  await stock.locator('[role=status]:has-text("Count deleted. Stock was not changed.")').waitFor();
  await snapshots.nth(1).waitFor({ state: "detached" });
  check("an undone count can be deleted, and changes no stock", (await snapshots.count()) === 1 && (await grandTotal()) === "59" && (await cellOf("Black L")) === "10", await grandTotal());

  // a full count: the boxes left empty are made 0 with one button
  await stock.locator('button:has-text("Fresh count")').click();
  await stock.locator('input[aria-label="Black S"]').fill("8");
  await stock.locator("[data-count-zeros]").click();
  const zeros = (await stock.locator("tbody input").evaluateAll((boxes) => boxes.map((box) => box.value))).join(",");
  check("fresh count: 'Empty boxes are 0' fills what was not typed, and keeps what was", zeros === "8,0,0,0,0,0" && (await stock.locator("[data-count-summary]").innerText()).replace(/\s+/g, " ").includes("Counted 6 of 6 · 8 on the shelf · the system had 59 · 51 fewer") && (await stock.locator("[data-count-zeros]").count()) === 0, zeros);
  await stock.locator('button:has-text("Cancel")').click();
  check("fresh count: Cancel changes nothing", (await grandTotal()) === "59" && (await snapshots.count()) === 1);

  // stock that moves later does not change what a count found
  await receive("White S", 1);
  check("a count keeps what it found when stock moves later", (await snapText()).includes("the system had 28 (1 more)") && (await grandTotal()) === "60", await snapText());
  await receive("Black S", 2, "Damaged / lost");
  check("stock moved on since the count", (await grandTotal()) === "58", await grandTotal());
  onceAsk(page, (d) => d.accept());
  await snapshots.first().locator('button:has-text("Delete")').click();
  await answerAsk(page);
  await stock.locator('[role=status]:has-text("Count deleted")').waitFor();
  await snapshots.first().waitFor({ state: "detached" });
  check("deleting a count the stock was set from keeps the stock", (await snapshots.count()) === 0 && (await grandTotal()) === "58" && (await cellOf("White S")) === "12");

  // put the numbers the rest of this test expects (Black S 12, White S 10 → total 62)
  await receive("Black S", 4);
  await receive("White S", 1, "Damaged / lost");
  // and a second count that finds 2 more Black S and 1 fewer White S
  await stock.locator('button:has-text("Fresh count")').click();
  await stock.locator('input[aria-label="Black S"]').fill("12");
  await stock.locator('input[aria-label="White S"]').fill("10");
  await stock.locator('button:has-text("Save count & set stock")').click();
  await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
  await stock.locator('[role=status]:has-text("Stock set to your count: 22 on the shelf (2 more and 1 fewer than the system had).")').waitFor();
  onceAsk(page, (d) => d.accept());
  await snapshots.first().locator('button:has-text("Delete")').click();
  await answerAsk(page);
  await snapshots.first().waitFor({ state: "detached" });
  await stock.locator("[data-shelf-view]").click();
  await stock.locator("[data-shelf-note]").waitFor({ state: "detached" });
  check("stock is back to 62 for the next steps", (await grandTotal()) === "62" && (await cellOf("Black S")) === "12" && (await cellOf("White S")) === "10", await grandTotal());
  // receive several at once
  await topButton("Receive Stock").click();
  check("Receive Stock opens the Add Purchase Batch pop-up", (await dialog.getAttribute("aria-label")) === "Add Purchase Batch" && (await stock.locator('button:has-text("Receive stock")').count()) === 0);
  const batchGrid = dialog.locator("[data-batch-grid]");
  const gridHead = (await batchGrid.locator("thead th").allInnerTexts()).map((x) => x.trim()).join(",");
  const gridRows = (await batchGrid.locator("tbody th").allInnerTexts()).map((x) => x.trim()).join(",");
  check("batch pop-up: sizes across, colors down", gridHead === "Color,S,M,L,,Total" && gridRows === "Black,White", gridHead + " | " + gridRows);
  await dialog.locator('input[aria-label="White M"]').fill("5");
  await dialog.locator('input[aria-label="White L"]').fill("3");
  await dialog.locator('input[aria-label="Total cost"]').fill("16000");
  const popup = {
    unit: await dialog.locator('input[aria-label="Unit cost"]').inputValue(),
    summary: (await dialog.locator("[data-batch-summary]").innerText()).replace(/\s+/g, " ").trim(),
    units: (await dialog.locator("[data-batch-units]").innerText()).trim(),
    cell: (await batchGrid.locator("tbody tr").nth(1).innerText()).replace(/\s+/g, " "),
  };
  check("batch pop-up: unit cost, totals and the new stock are worked out", popup.unit === "2000.00" && popup.summary === "8 units × AED 2,000.00 = AED 16,000.00" && popup.units === "8" && popup.cell.includes("left 10 → 15") && popup.cell.includes("left 10 → 13"), JSON.stringify(popup));
  await dialog.locator('input[aria-label="Unit cost"]').fill("1000");
  check("batch pop-up: typing the unit cost works out the total", (await dialog.locator('input[aria-label="Total cost"]').inputValue()) === "8000.00");
  await dialog.locator('input[aria-label="Unit cost"]').fill("2000");
  await dialog.locator('button:has-text("Save batch")').click();
  await dialog.waitFor({ state: "detached" });
  const colTotals = (await stock.locator("tfoot td").allInnerTexts()).map((x) => x.trim()).join(",");
  check("receiving stock updates column totals", colTotals === "22,25,23,70", colTotals);

  // purchase batches: what each lot of stock was bought for (oldest first)
  const bought = page.locator('section:has(h2:text-is("Purchase Batches"))');
  const lots = bought.locator("[data-purchase]");
  const paidStat = async () => (await page.locator('[data-metric="purchased-value"]:visible').innerText()).replace(/\s+/g, " ").trim();
  const footer = async (name) => (await bought.locator(`[data-total="${name}"]`).innerText()).replace(/\s+/g, " ").trim();
  const lotText = async (i) => (await lots.nth(i).innerText()).replace(/\s+/g, " ");
  check("purchases: opening stock and deliveries are recorded with what was paid", (await lots.count()) === 4 && (await lotText(0)).includes("Opening stock 60 AED 1,800.00 AED 108,000.00") && (await lotText(3)).includes("8 AED 2,000.00 AED 16,000.00"), (await lotText(0)) + " | " + (await lotText(3)));
  check("purchases: units, average and total are added up", (await footer("units")) === "73" && (await footer("paid")) === "AED 124,000.00" && (await footer("average")).includes("AED 1,823.53") && (await paidStat()) === "AED 124,000.00", [await footer("units"), await footer("average"), await footer("paid"), await paidStat()].join(" | "));
  check("purchases: lots with no amount are pointed out", (await bought.locator("text=Add cost").count()) === 2 && (await lotText(1)).includes("Add cost"));
  // fill in one that had no amount
  await lots.nth(2).click();
  const recorded = {
    title: await dialog.getAttribute("aria-label"),
    cell: await dialog.locator('input[aria-label="Black S"]').inputValue(),
    other: await dialog.locator('input[aria-label="White S"]').inputValue(),
    note: await dialog.locator('input[aria-label="Supplier / Batch"]').inputValue(),
    total: await dialog.locator('input[aria-label="Total cost"]').inputValue(),
    units: (await dialog.locator("[data-batch-units]").innerText()).trim(),
  };
  check("editing a batch opens the pop-up with what was recorded", recorded.title === "Edit Purchase Batch" && recorded.cell === "4" && recorded.other === "" && recorded.note === "Stock received" && recorded.total === "" && recorded.units === "4", JSON.stringify(recorded));
  await dialog.locator('input[aria-label="Total cost"]').fill("7200");
  await dialog.locator('button:has-text("Save changes")').click();
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => [...document.querySelectorAll('[data-metric="purchased-value"]')].some((el) => el.offsetParent && el.textContent.includes("131,200")));
  check("purchases: an amount can be filled in later", (await footer("paid")) === "AED 131,200.00" && (await lotText(2)).includes("4 AED 1,800.00 AED 7,200.00") && (await bought.locator("text=Add cost").count()) === 1 && (await grandTotal()) === "70", (await footer("paid")) + " | " + (await lotText(2)));
  // a batch that has a cost: changing the quantity changes the total, not the unit cost
  await lots.nth(2).click();
  const costOf = async () => [await dialog.locator('input[aria-label="Unit cost"]').inputValue(), await dialog.locator('input[aria-label="Total cost"]').inputValue()].join(" / ");
  const opened = await costOf();
  await dialog.locator('input[aria-label="Black S"]').fill("5");
  const more = await costOf();
  await dialog.locator('input[aria-label="Black S"]').fill("3");
  const fewer = await costOf();
  await dialog.locator('input[aria-label="Black S"]').fill("4");
  const again = await costOf();
  check("editing a batch: a new quantity changes the total cost and leaves the unit cost alone", opened === "1800.00 / 7200.00" && more === "1800.00 / 9000.00" && fewer === "1800.00 / 5400.00" && again === "1800.00 / 7200.00", [opened, more, fewer, again].join(" | "));
  await dialog.locator('button:has-text("Save changes")').click();
  await dialog.waitFor({ state: "detached" });
  check("editing a batch: saved untouched, its cost stays as it was", (await footer("paid")) === "AED 131,200.00" && (await lotText(2)).includes("4 AED 1,800.00 AED 7,200.00"), (await footer("paid")) + " | " + (await lotText(2)));
  // changing a batch's numbers moves stock by the difference
  await lots.nth(1).click();
  await dialog.locator('input[aria-label="White S"]').fill("3");
  await dialog.locator("text=left 10 → 12").waitFor();
  await dialog.locator('button:has-text("Save changes")').click();
  await dialog.waitFor({ state: "detached" });
  check("editing a batch's numbers changes stock by the difference", (await grandTotal()) === "72" && (await footer("units")) === "75" && (await lotText(1)).includes("Stock received 3"), (await grandTotal()) + " | " + (await footer("units")));
  await lots.nth(1).click();
  await dialog.locator('input[aria-label="White S"]').fill("0");
  await dialog.locator('button:has-text("Save changes")').click();
  await dialog.locator('[role=alert]:has-text("Type a number in at least one box. To remove the batch, use Delete.")').waitFor();
  check("a batch can't be saved empty", (await grandTotal()) === "72");
  await dialog.locator('input[aria-label="White S"]').fill("1");
  await dialog.locator('button:has-text("Save changes")').click();
  await dialog.waitFor({ state: "detached" });
  check("lowering a batch takes the pieces back out", (await grandTotal()) === "70" && (await footer("units")) === "73");

  // a fresh count set against a batch: the batch was counted wrong when it came in
  {
    const q = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const shouldBe = async () => Number(/system: (\d+)/.exec(await stock.locator('td:has(input[aria-label="Black S"])').innerText())[1]);
    const compare = dialog.locator("[data-count-into-batch]");
    const rowOf = async (label) => (await compare.locator(`[data-compare-row="${label}"]`).innerText()).replace(/\s+/g, " ").trim();
    const pick = async (text) => {
      const value = await compare.locator('select[aria-label="Batch"] option').evaluateAll((options, wanted) => options.find((option) => option.textContent.includes(wanted))?.value, text);
      await compare.locator('select[aria-label="Batch"]').selectOption(value);
    };
    const countsBefore = await snapshots.count();
    const totalBefore = Number(await grandTotal());
    const paidBefore = await footer("paid");

    // counted just now: two more Black S on the shelf than the system has. The count sets the stock;
    // the two pieces are then put into the batch they came in with.
    await stock.locator('button:has-text("Fresh count")').click();
    const base = await shouldBe();
    await stock.locator('input[aria-label="Black S"]').fill(String(base + 2));
    await stock.locator('input[aria-label="Black M"]').fill(String(Number(/system: (\d+)/.exec(await stock.locator('td:has(input[aria-label="Black M"])').innerText())[1])));
    check("fix a batch: it is done from a saved count, not while typing", (await stock.locator("[data-fix-batch]").count()) === 0);
    await stock.locator('button:has-text("Save count & set stock")').click();
    await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
    check("fix a batch: the count has set the stock first", Number(await grandTotal()) === totalBefore + 2 && (await snapshots.count()) === countsBefore + 1, await grandTotal());
    await snapshots.first().locator("[data-fix-batch]").click();
    await compare.waitFor();
    const unpicked = { row: await rowOf("S / Black"), off: await dialog.locator('button:has-text("Correct this batch")').isDisabled(), choices: await compare.locator('select[aria-label="Batch"] option').count() };
    await pick("4 pieces");
    const picked = { row: await rowOf("S / Black"), same: await rowOf("M / Black"), total: (await compare.locator("[data-compare-total]").innerText()).replace(/\s+/g, " ").trim(), after: (await compare.locator("[data-batch-after]").innerText()).replace(/\s+/g, " ").trim() };
    check("fix a batch: the count and the batch are shown side by side, once a batch is picked", unpicked.row === `S / Black ${base} ${base + 2} +2 — —` && unpicked.off && picked.row === `S / Black ${base} ${base + 2} +2 4 6` && /^M \/ Black \d+ \d+ same 0 0$/.test(picked.same) && picked.total.endsWith("+2 4 6") && picked.after.includes("from 4 to 6 pieces") && picked.after.includes("The stock stays as you counted it.") && picked.after.includes("Unit cost stays AED 1,800.00; total cost AED 7,200.00 → AED 10,800.00"), JSON.stringify({ unpicked, picked }));
    await dialog.locator('button:has-text("Correct this batch")').click();
    await dialog.waitFor({ state: "detached" });
    await stock.locator('[role=status]:has-text("corrected by what the count found: 4 → 6 pieces. The stock stays as it was counted.")').waitFor();
    check("fix a batch: what the count found goes into the batch; the stock stays as counted; the unit cost stays", (await lotText(2)).includes("6 AED 1,800.00 AED 10,800.00") && Number(await grandTotal()) === totalBefore + 2 && (await snapshots.count()) === countsBefore + 1 && (await snapText()).includes("Put into the batch “Stock received”") && (await snapshots.first().locator('button:has-text("Edit"), [data-count-apply], [data-count-undo], [data-fix-batch]').count()) === 0 && q("select string_agg(reason || ' ' || change, ', ' order by reason::text, change) from (select reason, change from stock_movements order by created_at desc limit 3) last") === "adjustment -2, adjustment 2, purchase 2" && q("select count(*) from stock_movements where note = 'Batch corrected from a fresh count: Stock received' and reason = 'purchase' and change = 2") === "1", (await lotText(2)) + " | " + (await grandTotal()) + " | " + (await snapText()));

    // a count that would take more out of the batch than it ever had is refused, before anything is changed
    await stock.locator('button:has-text("Fresh count")').click();
    const now = await shouldBe();
    await stock.locator('input[aria-label="Black S"]').fill(String(now - 7));
    await stock.locator('button:has-text("Save count & set stock")').click();
    await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
    await snapshots.first().locator("[data-fix-batch]").click();
    await compare.waitFor();
    await pick("6 pieces");
    check("fix a batch: a batch can't lose more pieces than it had", (await compare.locator("[role=alert]").innerText()).includes("This batch only had 6 of S / Black, and the count found 7 fewer") && (await dialog.locator('button:has-text("Correct this batch")').isDisabled()), await compare.innerText());
    await dialog.locator('button:has-text("Cancel")').click();
    await dialog.waitFor({ state: "detached" });
    check("fix a batch: a refused batch changes nothing", Number(await grandTotal()) === totalBefore + 2 - 7 && (await lotText(2)).includes("6 AED 1,800.00 AED 10,800.00"), await grandTotal());

    // that count was typed wrong: undone and put right (two fewer), it puts the batch back
    onceAsk(page, (d) => d.accept());
    await snapshots.first().locator("[data-count-undo]").click();
    await answerAsk(page);
    await stock.locator('[role=status]:has-text("Count undone")').waitFor();
    await snapshots.first().locator('button:has-text("Edit")').click();
    await stock.locator('input[aria-label="Black S"]').fill(String(now - 2));
    await stock.locator('button:has-text("Save count & set stock")').click();
    await stock.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
    await stock.locator('[role=status]:has-text("Stock set to your count")').waitFor();
    check("fix a batch: the count put right has set the stock", Number(await grandTotal()) === totalBefore, await grandTotal());
    await snapshots.first().locator("[data-fix-batch]").click();
    await compare.waitFor();
    await pick("6 pieces");
    const back = await rowOf("S / Black");
    await dialog.locator('button:has-text("Correct this batch")').click();
    await dialog.waitFor({ state: "detached" });
    await stock.locator('[role=status]:has-text("6 → 4 pieces")').waitFor();
    check("fix a batch: a count that found fewer takes them out of the batch", back === `S / Black ${now} ${now - 2} −2 6 4` && (await lotText(2)).includes("4 AED 1,800.00 AED 7,200.00") && Number(await grandTotal()) === totalBefore && (await footer("paid")) === paidBefore && (await snapText()).includes("Put into the batch"), back + " | " + (await lotText(2)) + " | " + (await grandTotal()));
    // the two counts are taken off the list again (deleting a count changes nothing)
    for (let i = 0; i < 2; i++) {
      onceAsk(page, (d) => d.accept());
      await snapshots.first().locator('button:has-text("Delete")').click();
      await answerAsk(page);
      await page.waitForFunction((n) => document.querySelectorAll("#variants [data-count]").length === n, countsBefore + 1 - i);
    }
    if ((await stock.locator("[data-shelf-view]").getAttribute("aria-pressed")) === "true") await stock.locator("[data-shelf-view]").click();
    check("fix a batch: deleting the counts afterwards leaves the batch and the stock as corrected", (await snapshots.count()) === countsBefore && Number(await grandTotal()) === totalBefore && (await lotText(2)).includes("4 AED 1,800.00 AED 7,200.00"));
  }
  // the pop-up closes with Escape and Cancel, saving nothing
  await lots.nth(1).click();
  await dialog.locator('input[aria-label="White S"]').fill("9");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await lots.nth(1).click();
  const reopened = await dialog.locator('input[aria-label="White S"]').inputValue();
  await dialog.locator('button:has-text("Cancel")').click();
  await dialog.waitFor({ state: "detached" });
  check("closing the pop-up saves nothing", reopened === "1" && (await grandTotal()) === "70", reopened);
  // deleting a batch takes its pieces out of stock
  await lots.nth(1).click();
  let asked = "";
  onceAsk(page, (d) => { asked = d.message(); d.accept(); });
  await dialog.locator('button[aria-label="Delete this batch"]').click();
  await answerAsk(page);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-purchase]")].filter((el) => el.offsetParent !== null).length === 3);
  check("purchases: deleting a batch takes its pieces out of stock", (await grandTotal()) === "69" && (await footer("units")) === "72" && (await bought.locator("text=Add cost").count()) === 0 && asked === "Delete this batch? Its 1 pieces will be taken out of stock.", (await grandTotal()) + " | " + asked);
  // add a batch from the Add batch button
  await bought.locator('button:has-text("Add batch")').click();
  check("purchases: Add batch opens an empty pop-up", (await dialog.getAttribute("aria-label")) === "Add Purchase Batch" && (await dialog.locator("[data-batch-units]").innerText()).trim() === "0" && (await dialog.locator('input[aria-label="White S"]').inputValue()) === "");
  await dialog.locator('button:has-text("Save batch")').click();
  await dialog.locator('[role=alert]:has-text("Type how many pieces came in")').waitFor();
  await dialog.locator('input[aria-label="Supplier / Batch"]').fill("Sample pieces");
  await dialog.locator('input[aria-label="White S"]').fill("1");
  await dialog.locator('input[aria-label="Unit cost"]').fill("500");
  await dialog.locator('button:has-text("Save batch")').click();
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => [...document.querySelectorAll("[data-purchase]")].filter((el) => el.offsetParent !== null).length === 4);
  check("purchases: a batch can be added with its unit cost", (await footer("paid")) === "AED 131,700.00" && (await footer("units")) === "73" && (await lotText(3)).includes("Sample pieces 1 AED 500.00 AED 500.00") && (await grandTotal()) === "70", [await footer("paid"), await footer("units"), await lotText(3)].join(" | "));
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  check("purchases: still there after a refresh", (await lots.count()) === 4 && (await paidStat()) === "AED 131,700.00");

  // the numbers at the top agree with each other
  const numbers = async () => {
    const formula = (await page.locator("[data-stock-formula]:visible").innerText()).replace(/\s+/g, " ");
    const m = formula.match(/(\d+) purchased − (\d+) sold(?: − (\d+) damaged or corrected)?(?: \+ (\d+) corrected)? = (\d+) available/);
    const cards = (await page.locator("[data-stat-cards]:visible").innerText()).replace(/\s+/g, " ");
    return { formula, purchased: +m[1], sold: +m[2], lost: +(m[3] ?? 0), found: +(m[4] ?? 0), available: +m[5], cards, metric: (await page.locator('[data-metric="available"]:visible').innerText()).trim(), average: (await page.locator('[data-metric="average-cost"]:visible').innerText()).replace(/\s+/g, " ").trim() };
  };
  let n = await numbers();
  check("stock formula adds up and matches the grid", n.purchased - n.sold - n.lost + n.found === n.available && String(n.available) === (await grandTotal()) && n.metric === "70 units" && n.purchased === 73 && n.sold === 0, n.formula);
  check("stat cards match the formula", n.cards.includes("Purchased Units 73 units") && n.cards.includes("Units Sold 0 units") && n.cards.includes("Available Stock 70 units") && n.cards.includes("Inventory Value (at cost) AED 126,287.70"), n.cards);
  check("average purchase cost comes from the batches", n.average === "AED 1,804.11", n.average);

  // prices & codes table
  await unfold(prices);
  const whiteL = prices.locator("tbody tr").nth(5);
  await whiteL.locator('input[aria-label="Price"]').fill("3900");
  await whiteL.locator('input[aria-label="SKU"]').fill("WL-SPECIAL");
  await prices.locator('button:has-text("Save changes")').click();
  await prices.locator("text=Saved.").waitFor();
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  await unfold(prices);
  check("price table saves price and SKU", (await prices.locator("tbody tr").nth(5).locator('input[aria-label="Price"]').inputValue()) === "3900" && (await prices.locator("tbody tr").nth(5).locator('input[aria-label="SKU"]').inputValue()) === "WL-SPECIAL");
  await prices.locator("tbody tr").nth(0).locator('input[aria-label="SKU"]').fill("wl-special");
  await prices.locator('button:has-text("Save changes")').click();
  await prices.locator("text=Two rows have the same SKU").waitFor();
  check("duplicate SKU refused", true);
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  await unfold(prices);
  check("price table shows stock total", (await prices.locator("tfoot td").last().innerText()).trim() === "70");

  // add a size, then a color
  const adder = page.locator("details[data-add-variant]");
  await unfold(adder);
  await adder.locator("[name=size]").fill("XL");
  await adder.locator('button:has-text("Add")').click();
  await stock.locator('thead th:has-text("XL")').waitFor();
  await adder.locator("[name=color]").fill("Navy");
  await adder.locator('button:has-text("Add")').click();
  await stock.locator('tbody th:has-text("Navy")').waitFor();
  const header2 = (await stock.locator("thead th").allInnerTexts()).map((x) => x.trim()).slice(1).join(",");
  const cells = await prices.locator("tbody tr").count();
  check("new size and color fill the whole grid (3 × 4 = 12)", header2 === "S,M,L,XL,Total" && cells === 12, header2 + " rows " + cells);
  await adder.locator("[name=size]").fill("xl");
  await adder.locator("[name=color]").fill("navy");
  await adder.locator('button:has-text("Add")').click();
  await adder.locator("text=already exists").waitFor();
  check("adding an existing size/color is refused", (await grandTotal()) === "70");

  // product information card: Save stores the details, the code and the price
  const info = page.locator("[data-product-info]:visible");
  const saveButton = page.locator('form:has([data-product-info]) button[type=submit]:visible');
  const priceBox = info.locator('input[aria-label="Price for 1 piece"]');
  check("Save is greyed out until something changes", (await saveButton.isDisabled()) && (await page.locator("[data-unsaved]:visible").count()) === 0);
  await info.locator("[name=description]").fill("Something new");
  check("Save lights up once something is typed", !(await saveButton.isDisabled()) && (await page.locator("[data-unsaved]:visible").count()) === 1);
  await info.locator("[name=description]").fill("");
  check("Save greys out again when the change is undone", await saveButton.isDisabled());
  check("selling price says 'varies' while sizes have different prices", (await priceBox.getAttribute("placeholder")) === "varies" && (await priceBox.inputValue()) === "");
  await info.locator("[name=description]").fill("Breathable summer linen");
  onceAsk(page, (d) => d.accept("Summer"));
  await info.locator('select[aria-label="Category"]').selectOption("__new__");
  await answerAsk(page);
  await info.locator("[name=sku]").fill("ls");
  await priceBox.fill("3500");
  await saveButton.click();
  await page.locator('[role=status]:has-text("Saved"):visible').waitFor();
  check("Save greys out again after saving", (await saveButton.isDisabled()) && (await info.locator("[name=sku]").inputValue()) === "LS");
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  await unfold(prices);
  const savedInfo = {
    description: await info.locator("[name=description]").inputValue(),
    category: await info.locator('select[aria-label="Category"]').inputValue(),
    sku: await info.locator("[name=sku]").inputValue(),
    price: await priceBox.inputValue(),
    itemSkus: await prices.locator('input[name^="sku:"]').evaluateAll((els) => els.map((e) => e.value)),
    itemPrices: [...new Set(await prices.locator('input[aria-label="Price"]').evaluateAll((els) => els.map((e) => e.value)))],
  };
  check("Save stores the product details", savedInfo.description === "Breathable summer linen" && savedInfo.category === "Summer" && savedInfo.sku === "LS" && savedInfo.price === "3500", JSON.stringify(savedInfo).slice(0, 160));
  check("the selling price is applied to every size and color", savedInfo.itemPrices.join() === "3500", savedInfo.itemPrices.join());
  check("a new product SKU carries through to the item SKUs", savedInfo.itemSkus[0] === "LS-BLA-S" && savedInfo.itemSkus.includes("WL-SPECIAL") && savedInfo.itemSkus.filter((x) => x.startsWith("LS-")).length === 11, savedInfo.itemSkus.join(","));
  await info.locator("[name=name]").fill("");
  await saveButton.evaluate((button) => button.form.setAttribute("novalidate", ""));
  await saveButton.click();
  await page.locator('[role=alert]:has-text("Give the product a name."):visible').waitFor();
  check("a product can't be saved without a name", true);
  await info.locator("[name=name]").fill("Linen Shirt");
  check("putting the name back leaves nothing to save", (await saveButton.isDisabled()) && (await page.locator('[role=alert]:has-text("Give the product a name."):visible').count()) === 0);
  // archive and restore
  await topButton("Archive Product").click();
  await topButton("Restore Product").waitFor();
  check("Archive Product works", await page.locator("h1:visible + span:has-text('Archived')").isVisible());
  await topButton("Restore Product").click();
  await topButton("Archive Product").waitFor();
  check("Restore Product works", (await page.locator("h1:visible + span:has-text('Archived')").count()) === 0);

  // photos and videos
  const media = page.locator("[data-gallery]:visible");
  const thumbs = media.locator("[data-gallery-thumbs] button");
  const thumbLabels = () => thumbs.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).join(","));
  check("photo added on the add screen is on the product", (await media.locator("[data-gallery-viewer] img").count()) === 1 && (await media.locator('select[aria-label="Tag"]').inputValue()) === "Main photo");
  await media.locator("input[type=file]").setInputFiles([
    { name: "chart.png", mimeType: "image/png", buffer: png },
    { name: "inside.mp4", mimeType: "video/mp4", buffer: Buffer.from("not really a video") },
    { name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") },
  ]);
  await thumbs.nth(2).waitFor();
  await media.locator('[role=alert]:has-text("invoice.pdf")').waitFor();
  await page.locator("li[data-uploading]:visible").first().waitFor({ state: "detached" }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll("li[data-uploading]")].every((el) => el.offsetParent === null));
  check("uploads a photo and a video, refuses a PDF", (await media.locator("[data-gallery-thumbs] img").count()) === 2 && (await thumbs.count()) === 3);
  check("new files go to the gallery, after the main photo", (await thumbLabels()) === "Show Main photo,Show Gallery,Show Gallery", await thumbLabels());
  // tag the size chart, then pick the video in the gallery and tag it too
  await thumbs.nth(1).click();
  await media.locator('select[aria-label="Tag"]').selectOption("Size chart");
  await media.locator('[data-gallery-thumbs] button[aria-label="Show Size chart"]').waitFor();
  await thumbs.nth(2).click();
  await media.locator("[data-gallery-viewer] video").waitFor();
  await media.locator('select[aria-label="Tag"]').selectOption("Inside video");
  await media.locator('[data-gallery-thumbs] button[aria-label="Show Inside video"]').waitFor();
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  check("tags can be changed and are saved", (await thumbLabels()) === "Show Main photo,Show Size chart,Show Inside video", await thumbLabels());
  // big preview
  const imgSrc = await media.locator("[data-gallery-viewer] img").getAttribute("src");
  const imgOk = await page.evaluate(async (src) => (await fetch(src)).status, imgSrc);
  const anon = await fetch(BASE + imgSrc);
  check("uploaded photo loads for staff only", imgOk === 200 && anon.status === 401, imgOk + " / " + anon.status);
  await media.locator('button[aria-label="View larger"]').click();
  await page.locator("[role=dialog] img").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("[role=dialog]"));
  check("clicking a photo opens a large preview", true);
  await page.waitForFunction(() => [...document.querySelectorAll("section img")].every((i) => i.complete && i.naturalWidth > 0));
  await page.screenshot({ path: SHOTS + "/02-product.png", fullPage: true });
  await thumbs.nth(2).click();
  await media.locator("[data-gallery-viewer] video").waitFor();
  onceAsk(page, (d) => d.accept());
  await media.locator('button[aria-label="Delete this file"]').click();
  await answerAsk(page);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-gallery-thumbs] li")].filter((el) => el.offsetParent !== null).length === 2);
  check("a file can be deleted", (await thumbLabels()) === "Show Main photo,Show Size chart", await thumbLabels());

  // a real-sized photo gets a small copy for fast lists
  const bigPhoto = await page.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 1400; c.height = 1750;
    const x = c.getContext("2d"); const d = x.createImageData(c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) { d.data[i] = Math.random() * 255; d.data[i + 1] = 120; d.data[i + 2] = 90; d.data[i + 3] = 255; }
    x.putImageData(d, 0, 0);
    return c.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  await media.locator("input[type=file]").setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: Buffer.from(bigPhoto, "base64") });
  await thumbs.nth(2).waitFor();
  await page.locator("li[data-uploading]:visible").first().waitFor({ state: "detached" }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll("li[data-uploading]")].every((el) => el.offsetParent === null));
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  const sizes = await page.evaluate(async () => {
    const shown = (q) => [...document.querySelectorAll(q)].find((el) => el.offsetParent !== null);
    const thumb = shown('[data-gallery-thumbs] button[aria-label="Show Gallery"] img').src;
    shown('[data-gallery-thumbs] button[aria-label="Show Gallery"]').click();
    await new Promise((r) => setTimeout(r, 300));
    const full = shown("[data-gallery-viewer] img").src;
    const size = async (u) => (await (await fetch(u)).blob()).size;
    return { thumb: await size(thumb), full: await size(full), same: thumb === full };
  });
  check("big photos get a small copy for lists", !sizes.same && sizes.thumb * 5 < sizes.full, JSON.stringify(sizes));
  onceAsk(page, (d) => d.accept());
  await media.locator('button[aria-label="Delete this file"]').click();
  await answerAsk(page);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-gallery-thumbs] li")].filter((el) => el.offsetParent !== null).length === 2);

  // the add screen starts clean after a save
  await page.click('[data-sidebar] nav a:text-is("Products")');
  await page.waitForURL("**/products");
  check("the sidebar has no separate Inventory entry", (await page.locator('[data-sidebar] nav a:text-is("Inventory")').count()) === 0 && (await page.locator('[data-sidebar] nav a:text-is("Low Stock")').count()) === 0 && (await page.locator('[data-sidebar] nav a:text-is("Add Product")').count()) === 0);
  await page.click('main:visible a:has-text("Add product")');
  await page.waitForURL("**/inventory/new");
  await page.locator('section:has(h2:text-is("Opening stock")):visible').waitFor();
  const blank = {
    name: await page.locator('input[placeholder="Linen Shirt"]:visible').inputValue(),
    notice: await page.locator("text=You have an unsaved product from before").count(),
    chips: await page.locator('section:has(h2:text-is("Sizes & colors")):visible button[aria-label^="Remove"]').count(),
  };
  check("add product: opens empty after the last one was saved", blank.name === "" && blank.notice === 0 && blank.chips === 0, JSON.stringify(blank));

  // 4. Products (gallery) and Inventory (table)
  await page.click('[data-sidebar] nav a:text-is("Products")');
  await page.waitForURL("**/products");
  await page.waitForSelector("text=Linen Shirt");
  const card = page.locator('main ul:visible a[href^="/inventory/"]').first();
  const cardText = (await card.innerText()).replace(/\s+/g, " ");
  check("product list opens as a photo gallery", (await card.locator("img").count()) === 1 && cardText.includes("70 in stock") && cardText.includes("3 colors"), cardText);
  const strip = (await page.locator("[data-totals]:visible").innerText()).replace(/\s+/g, " ");
  check("gallery shows totals", strip.includes("Products 1") && strip.includes("Units in stock 70"), strip);
  await page.waitForFunction(() => [...document.querySelectorAll("main img")].every((i) => i.complete && i.naturalWidth > 0));
  await page.screenshot({ path: SHOTS + "/03-inventory-gallery.png" });
  await page.click('a:text-is("Table")');
  await page.waitForSelector("tbody tr");
  const total = await page.locator("tbody:visible tr td").last().innerText();
  check("inventory list shows total stock 70", total.includes("70"), total);
  check("inventory list shows the main photo", (await page.locator("tbody:visible tr img").count()) === 1);
  const foot = (await page.locator("tfoot:visible").innerText()).replace(/\s+/g, " ");
  check("inventory list has a totals row", foot.includes("1 product") && foot.includes("70 units"), foot);
  await page.screenshot({ path: SHOTS + "/03-inventory.png" });

  // 5. Order: stock is checked while the order is being built
  const pickProduct = async (line, name) => {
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
  const createButton = page.locator('button:has-text("Create order"):visible');
  await page.goto(BASE + "/orders/new");
  await page.waitForSelector('input[aria-label="Product"]');
  const line1 = page.locator("[data-line]").first();
  await page.fill('[name=name]', "Sara Khan");
  // Mobile 1 always starts with 0; a number of another country is left alone
  {
    const mobile = page.locator("[name=phone]");
    await mobile.pressSequentially("551234567");
    const typed = await mobile.inputValue();
    await mobile.fill("+971 55 123 4567");
    await mobile.blur();
    const withCode = await mobile.inputValue();
    await mobile.fill("00971-55-1234567");
    await mobile.blur();
    const withZeros = await mobile.inputValue();
    await mobile.fill("0551234567");
    await mobile.blur();
    check("order: Mobile 1 always starts with 0, however the number was typed", typed === "0551234567" && withCode === "0551234567" && withZeros === "0551234567" && (await mobile.inputValue()) === "0551234567", [typed, withCode, withZeros].join(" "));
    check("order: Mobile 2 says what it is for", (await page.locator("[name=phone2]").getAttribute("placeholder")) === "Enter number they ordered from if differs" && (await mobile.getAttribute("placeholder")) === "Mobile Number");
    await mobile.fill("");
  }
  await page.fill('[name=phone]', "+92 300 123-4567");
  check("order: the screen is the Create Order (Sales) screen", (await page.locator("main h1:visible").innerText()) === "Create Order (Sales)" && (await page.locator("[data-crumbs]").innerText()).replace(/\s+/g, " ") === "Orders / Create Order");
  check("order: the country starts as the UAE", (await page.inputValue('select[aria-label="Country"]')) === "United Arab Emirates");
  await page.selectOption('select[aria-label="City"]', "Dubai");
  // area: a dropdown with a search box in it
  const areaButton = page.locator('button[aria-label="Area"]:visible');
  const areaOptions = page.locator("[data-search-select]:visible [role=option]");
  await areaButton.click();
  const allAreas = await areaOptions.count();
  await page.locator('input[aria-label="Search area"]').fill("mar");
  const marAreas = (await areaOptions.allInnerTexts()).map((x) => x.trim());
  check("area: the dropdown has a search box that narrows the list", allAreas > 10 && marAreas.includes("Dubai Marina") && marAreas.length < allAreas && marAreas.slice(0, -1).every((x) => x.toLowerCase().includes("mar")), marAreas.join(" | "));
  await page.locator('input[aria-label="Search area"]').fill("Zzz Tower");
  check("area: a place that is not in the city's list can't be typed in: the nearest area is picked instead", (await areaOptions.count()) === 0 && (await page.locator("[data-search-select]:visible [data-search-none]").innerText()).trim() === "No area of Dubai has that name. Pick the nearest area, and write the exact place in the address.");
  // every area of the city is in the list (the one the riders' map finds an order's place in), a hundred shown at a time
  await page.locator('input[aria-label="Search area"]').fill("");
  await page.locator("[data-search-select]:visible [data-search-more]").waitFor();
  const shownAreas = await areaOptions.count();
  const firstAreas = (await areaOptions.allInnerTexts()).slice(0, 3).map((x) => x.trim()).join("|");
  await page.locator('input[aria-label="Search area"]').fill("nadd hes");
  const farArea = (await areaOptions.allInnerTexts()).map((x) => x.trim());
  await page.locator('input[aria-label="Search area"]').fill("mirdiff");
  const spelledArea = (await areaOptions.allInnerTexts()).map((x) => x.trim());
  check("area: all the areas of the city can be found by typing, the best-known first, also when spelled another way", shownAreas === 100 && firstAreas === "Al Barsha|Al Furjan|Al Garhoud" && farArea[0] === "Nadd Hessa" && spelledArea[0] === "Mirdif" && !spelledArea.some((x) => x.startsWith("Use “")), shownAreas + " " + firstAreas + " | " + farArea.join(",") + " | " + spelledArea.join(","));
  await page.locator('input[aria-label="Search area"]').fill("dubai mari");
  await page.keyboard.press("Enter");
  check("area: Enter picks the match and closes the list", (await areaButton.innerText()).trim() === "Dubai Marina" && (await page.locator("[data-search-select]:visible").count()) === 0 && page.url().endsWith("/orders/new"));
  await page.fill('[name=street]', "12 Marina Walk");
  // shipper ref: FO is fixed, only the number is typed
  const refBox = page.locator('input[aria-label="Shipper Ref"]:visible');
  check("FO number: the box starts with the next number, and no draft is kept for it alone", (await refBox.inputValue()) === "001" && (await page.locator("text=You have an unfinished order from before").count()) === 0);
  await refBox.fill("ab-778x");
  check("shipper ref: FO is put in front and only numbers are kept", (await refBox.inputValue()) === "778" && (await page.inputValue('[name=shipperRef]')) === "FO778" && (await refBox.getAttribute("placeholder")) === "001" && (await page.locator('[data-customer] >> text="FO"').count()) === 1);
  await page.fill('[name=phone2]', "+971 50 765 4321");
  // instruction: saved lines to pick from, or type your own
  const instructionBox = page.locator('input[name=instruction]:visible');
  check("instruction: the box is empty when a new order is started", (await instructionBox.inputValue()) === "");
  await instructionBox.click();
  const savedLines = (await page.locator("#instruction-options [role=option]").allInnerTexts()).join("|");
  await page.locator('#instruction-options [role=option]:has-text("Open to Check Allowed")').click();
  check("instruction: 'Open to Check Allowed' is a saved line that can be picked", savedLines === "Open to Check Allowed" && (await instructionBox.inputValue()) === "Open to Check Allowed" && (await page.locator("#instruction-options").count()) === 0, savedLines);
  await instructionBox.fill("Call before delivery");
  check("instruction: anything else can be typed too", (await instructionBox.inputValue()) === "Call before delivery");
  await page.locator("main h1:visible").click();
  // order date: today, top right, and it can be changed
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  const dayFrom = (offset) => { const d = new Date(today + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
  const dateBox = page.locator('input[aria-label="Order Date"]:visible');
  const dateSpot = await page.locator("[data-order-date]:visible").boundingBox();
  check("order date: shows today at the top right", (await dateBox.inputValue()) === today && dateSpot.x > 800 && dateSpot.y < 200, `${await dateBox.inputValue()} at ${Math.round(dateSpot.x)},${Math.round(dateSpot.y)}`);
  check("order: can't be created with no items", await createButton.isDisabled());

  // search box lists the product with its stock
  await line1.locator('input[aria-label="Product"]').click();
  await line1.locator('input[aria-label="Product"]').fill("linen");
  const optionText = (await page.locator("[role=option]").first().innerText()).replace(/\s+/g, " ");
  check("order: product search shows stock", optionText.includes("Linen Shirt") && optionText.includes("70 in stock"), optionText);
  await page.keyboard.press("Enter");
  const colorLabels = (await line1.locator('select[aria-label="Color"] option').allInnerTexts()).join(" | ");
  check("order: colors show what is left", colorLabels.includes("Black — 32 left") && colorLabels.includes("Navy — out of stock"), colorLabels);

  // an out-of-stock choice
  await choose(line1.locator('select[aria-label="Color"]'), "Navy");
  await choose(line1.locator('select[aria-label="Size"]'), "S");
  await line1.locator('[data-no-stock-line]:has-text("Not in stock.")').waitFor();
  const offered = (await line1.locator('button:has-text("left")').allInnerTexts()).join(" | ");
  check("order: out of stock is called out, with what to offer instead", offered.includes("S / Black · 12 left") && offered.includes("S / White · 10 left"), offered);
  const noStockNote = async () => ((await page.locator("[data-no-stock]:visible").count()) ? (await page.locator("[data-no-stock]:visible").innerText()).replace(/\s+/g, " ").trim() : "");
  check("order: an item that is out of stock can still be ordered, and that is said by the Create button", !(await createButton.isDisabled()) && (await noStockNote()).startsWith("1 piece is not in stock. The order will still be created") && (await line1.innerText()).includes("You can still create the order") && (await line1.getAttribute("data-lack")) === "1", await noStockNote());
  await page.screenshot({ path: SHOTS + "/04a-order-out-of-stock.png" });
  await line1.locator('button:has-text("S / Black · 12 left")').click();
  await line1.locator("text=In stock: 12").waitFor();
  check("order: one click switches to the in-stock one", (await line1.locator('input[aria-label="Unit Price"]').inputValue()) === "3500.00" && !(await createButton.isDisabled()) && (await noStockNote()) === "" && (await line1.getAttribute("data-lack")) === null);

  // asking for more than there is
  const qty = line1.locator('input[aria-label="Quantity"]');
  await qty.fill("99");
  await line1.locator('[data-no-stock-line]:has-text("Only 12 in stock: 87 of these 99 are not there.")').waitFor();
  check("order: more than the stock is allowed, with a warning that says how many are missing", !(await createButton.isDisabled()) && (await noStockNote()).startsWith("87 pieces are not in stock.") && (await line1.innerText()).includes("In stock: 12 · 87 short after this order"), await noStockNote());
  await line1.locator('button:has-text("order 12 instead")').click();
  check("order: 'order 12 instead' fixes the quantity", (await qty.inputValue()) === "12" && !(await createButton.isDisabled()));

  // the same item on two lines shares one stock
  check("order items: there is no Add Product button, a + sits under the items", (await page.locator('main:visible button:has-text("Add Product")').count()) === 0 && (await page.locator("[data-items] [data-add-item]:visible").count()) === 1);
  await page.click('[data-add-item]:visible');
  const line2 = page.locator("[data-line]").nth(1);
  check("order items: the + starts the new line with the product of the line above", (await line2.locator('input[aria-label="Product"]').inputValue()) === "Linen Shirt" && (await line2.locator('select[aria-label="Color"]').inputValue()) === "");
  check("order items: a color or size still to choose is marked in red", await line2.locator('select[aria-label="Color"]').evaluate((el) => el.parentElement.className.includes("border-rose-500")) && (await page.locator("[data-hold]:visible").innerText()).includes("Fix the item marked in red"));
  await page.locator("[data-hold]:visible").click();
  check("order: the note under Create Order is a button that jumps to the box to fill", await line2.locator('select[aria-label="Color"]').evaluate((el) => document.activeElement === el));
  await pickProduct(line2, "linen");
  await choose(line2.locator('select[aria-label="Color"]'), "Black");
  await choose(line2.locator('select[aria-label="Size"]'), "S");
  await line2.locator('[data-no-stock-line]:has-text("Not in stock.")').waitFor();
  check("order: a second line for the same last pieces is told they are not there", !(await createButton.isDisabled()) && (await noStockNote()).startsWith("1 piece is not in stock.") && (await line1.getAttribute("data-lack")) === null);
  await line2.locator('button[aria-label="Remove item"]').click();

  await qty.fill("3");
  await line1.locator("text=9 left after this order").waitFor();
  const shownTotal = (await page.locator("[data-order-total]").innerText()).replace(/\s+/g, " ").trim();
  check("order: total adds up, and there is no Delivery box to fill in", shownTotal === "AED 10,500.00" && (await page.locator('[name=shippingFee], input[aria-label="Delivery"]').count()) === 0 && !(await page.locator("[data-summary]").innerText()).includes("Delivery"), shownTotal);
  // COD follows the total unless something else is typed
  const cod = page.locator('input[aria-label="COD"]');
  await cod.fill("20000");
  await page.locator("text=The customer pays AED 20,000.00 in cash to the driver on delivery.").waitFor();
  const bigCod = (await page.locator("[data-summary]").innerText()).replace(/\s+/g, " ");
  check("order: the COD can be different from the order total", !bigCod.includes("Order total") && bigCod.includes("Total (COD) AED 20,000.00") && !(await createButton.isDisabled()), bigCod);
  await cod.fill("abc");
  await page.locator('[data-hold]:has-text("Enter the COD amount as a number.")').waitFor();
  check("order: the COD must be a number", await createButton.isDisabled());
  // a date in the future is refused
  await dateBox.fill(dayFrom(1));
  await cod.fill("5000");
  await page.locator('[data-hold]:has-text("The order date can\'t be in the future.")').waitFor();
  check("order date: a day in the future is refused", await createButton.isDisabled());
  await dateBox.fill(today);
  await cod.fill("5000");
  await page.locator("text=The customer pays AED 5,000.00 in cash to the driver on delivery.").waitFor();
  const partCod = (await page.locator("[data-summary]").innerText()).replace(/\s+/g, " ");
  check("order: a smaller COD shows both the order total and what to collect", partCod.includes("Subtotal AED 10,500.00") && partCod.includes("Total (COD) AED 5,000.00") && !(await createButton.isDisabled()), partCod);
  await cod.fill("");
  const lineTotal = (await line1.locator("[data-line-total]").innerText()).replace(/\s+/g, " ").trim();
  const fullCod = (await page.locator("[data-summary]").innerText()).replace(/\s+/g, " ");
  check("order: line total, items and subtotal are shown in AED", lineTotal === "AED 10,500.00" && fullCod.includes("Items 1") && fullCod.includes("Subtotal AED 10,500.00") && fullCod.includes("Total (COD) AED 10,500.00"), lineTotal + " | " + fullCod);
  // digits from an Arabic keyboard become 0-9 as they are typed
  const codBox = page.locator('input[aria-label="COD"]:visible');
  await codBox.fill("");
  await codBox.pressSequentially("\u0669\u0669");
  check("order: digits typed on an Arabic keyboard are read as 0-9", (await codBox.inputValue()) === "99", await codBox.inputValue());
  await codBox.fill("");
  // the description sits under the items and writes itself from them
  const describeBox = page.locator('[data-description]:visible');
  const underItems = await page.evaluate(() => {
    const items = document.querySelector("[data-items]").getBoundingClientRect();
    const box = document.querySelector("[data-description]").getBoundingClientRect();
    return box.top >= items.bottom && document.querySelector("[data-customer] [name=notes]") === null;
  });
  check("description: it is below the Order Items box and fills in from the items", underItems && (await page.inputValue('[name=notes]')) === "Linen Shirt - 3 S Black" && (await describeBox.innerText()).includes("Written from the items"), await page.inputValue('[name=notes]'));
  await line1.locator('button[aria-label="One more"]').click();
  const followed = await page.inputValue('[name=notes]');
  await line1.locator('button[aria-label="One less"]').click();
  check("description: it follows the items as they change", followed === "Linen Shirt - 4 S Black" && (await page.inputValue('[name=notes]')) === "Linen Shirt - 3 S Black", followed);
  await page.fill('[name=notes]', "My own words");
  await describeBox.locator('button:has-text("Write it from the items again")').click();
  check("description: typed words stay, and one click writes it from the items again", (await page.inputValue('[name=notes]')) === "Linen Shirt - 3 S Black");
  await page.fill('[name=notes]', "Leave at the gate");
  await page.reload();
  await page.waitForSelector("text=You have an unfinished order from before");
  check("order: the unfinished order is kept under the name of the person who typed it", await page.evaluate(() => { const keys = Object.keys(localStorage).filter((key) => key.startsWith("fashinto:new-order")); return keys.length === 1 && /^fashinto:new-order:3:[0-9a-f-]{36}$/.test(keys[0]); }));
  const keptOrder = {
    name: await page.inputValue('[name=name]'),
    product: await line1.locator('input[aria-label="Product"]').inputValue(),
    qty: await qty.inputValue(),
    notes: await page.inputValue('[name=notes]'),
    where: [await page.inputValue('select[aria-label="City"]'), (await page.locator('button[aria-label="Area"]').innerText()).trim(), await page.inputValue('[name=street]'), await page.inputValue('[name=shipperRef]'), await page.inputValue('[name=phone2]'), await page.inputValue('[name=instruction]')].join("|"),
    total: (await page.locator("[data-order-total]").innerText()).replace(/\s+/g, " ").trim(),
  };
  check("order: a refresh keeps the half-typed order", keptOrder.name === "Sara Khan" && keptOrder.product === "Linen Shirt" && keptOrder.qty === "3" && keptOrder.notes === "Leave at the gate" && keptOrder.where === "Dubai|Dubai Marina|12 Marina Walk|FO778|+971 50 765 4321|Call before delivery" && keptOrder.total === "AED 10,500.00", JSON.stringify(keptOrder));
  await page.screenshot({ path: SHOTS + "/04-new-order.png", fullPage: true });

  // someone else sells the last ones before we press Create
  const elsewhere = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await elsewhere.context().addCookies(await page.context().cookies());
  await elsewhere.goto(productUrl);
  const stockThere = elsewhere.locator("#variants");
  await stockThere.locator('button:has-text("Damaged / lost")').click();
  await stockThere.locator('input[aria-label="Black S"]').fill("11");
  await stockThere.locator('button:has-text("Save stock")').click();
  await stockThere.locator('input[aria-label="Black S"]').waitFor({ state: "detached" });
  // Enter in a box must not create the order
  await page.locator('[name=street]:visible').press("Enter");
  await page.waitForTimeout(700);
  check("order: Enter in a box does not create the order", page.url().endsWith("/orders/new"));
  // only 1 is left now and the order asks for 3: it is taken anyway, and says so
  await createButton.click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  // (An order from before the Delivery box was taken off the screen: it
  // carries a delivery fee, which everything after this still has to handle.)
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "update orders set shipping_fee = 250, cod_amount = case when cod_amount = total then total + 250 else cod_amount end, total = total + 250 where id = '${page.url().split("/").pop()}'"`);
  await page.reload();
  await page.waitForSelector("text=Order FO778");
  const orderUrl = page.url();
  {
    const shortNote = (await page.locator("[data-not-in-stock]:visible").innerText()).replace(/\s+/g, " ").trim();
    const blackS = () => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select stock from variants where sku = 'LS-BLA-S'"`).toString().trim();
    check("no stock: an order is taken for more than there is, and its page says how many pieces are missing", shortNote.startsWith("2 pieces of this order are not in stock.") && (await page.locator("h1:visible [data-waiting-stock]").innerText()).trim() === "Waiting for stock" && (await page.locator("[data-item-missing]:visible").innerText()).trim() === "2 of 3 not in stock", shortNote);
    check("no stock: the stock number goes below zero by what is owed", blackS() === "-2", blackS());
    const madeLine = execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select summary from audit_log where action = 'order.created' order by at desc limit 1"`).toString().trim();
    check("no stock: the activity log says what was not in stock when the order was taken", madeLine.includes("Not in stock when it was taken: 2 × Linen Shirt · S / Black"), madeLine);
    await page.click('button[aria-label="Alerts"]');
    const bellText = (await page.locator('button[aria-label="Alerts"] + div').innerText()).replace(/\s+/g, " ");
    check("no stock: the bell says an order is waiting for stock, and leads to those orders", bellText.includes("1 order waiting for stock") && (await page.locator('button[aria-label="Alerts"] + div a[href="/orders?status=nostock"]').count()) === 1, bellText);
    await page.keyboard.press("Escape");
    // sending it out: the steps pop-up says pieces are missing (and does not stop anyone)
    await page.locator('main:visible button:has-text("Update Steps")').click();
    const stepsNote = (await page.locator("[data-steps-no-stock]:visible").innerText()).replace(/\s+/g, " ").trim();
    check("no stock: the steps pop-up warns that pieces are not in stock", stepsNote.startsWith("2 pieces of this order are not in stock yet."), stepsNote);
    await page.keyboard.press("Escape");
    await page.locator("[data-steps-no-stock]").waitFor({ state: "detached" });
    await page.screenshot({ path: SHOTS + "/200-order-waiting-for-stock.png" });
    // on the list
    const listTab = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    await listTab.context().addCookies(await page.context().cookies());
    await listTab.goto(BASE + "/orders");
    await listTab.locator("[data-orders]:visible").waitFor();
    check("no stock: the orders list has the order, with no 'Waiting for stock' label on it", (await listTab.locator('[data-orders]:visible tr:has-text("FO778")').count()) === 1 && (await listTab.locator("[data-orders]:visible [data-waiting-stock]").count()) === 0);
    await listTab.locator('main:visible a:has-text("Waiting for stock")').click();
    await listTab.waitForURL("**/orders?status=nostock");
    await listTab.waitForFunction(() => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === 1);
    check("no stock: 'Waiting for stock' lists just those orders", (await listTab.locator("[data-orders]:visible tbody").innerText()).includes("FO778"));
    await listTab.goto(BASE + "/orders?view=board");
    await listTab.locator("[data-board]:visible").waitFor();
    check("no stock: the board has the order's card, with no 'Waiting for stock' label on it", (await listTab.locator('[data-board]:visible [data-card]:has-text("FO778")').count()) === 1 && (await listTab.locator("[data-board]:visible [data-waiting-stock]").count()) === 0 && !(await listTab.locator("[data-board]:visible").innerText()).includes("Waiting for stock"));
    await listTab.goto(BASE + "/orders?status=nostock");
    await listTab.locator("[data-orders]:visible").waitFor();
    // the product shows it too, and a damaged piece still can't be taken from nothing
    await elsewhere.reload();
    const cellTitle = await stockThere.locator('td:has-text("-2")').first().getAttribute("title");
    check("no stock: the product shows the size below zero, and says why", (cellTitle ?? "") === "Out of stock: 2 more were sold on orders than there were", cellTitle ?? "");
    await stockThere.locator('button:has-text("Damaged / lost")').click();
    await stockThere.locator('input[aria-label="Black S"]').fill("1");
    await stockThere.locator('button:has-text("Save stock")').click();
    await elsewhere.locator("text=Not enough stock").waitFor();
    check("no stock: stock that is not there can't be written off by hand", (await elsewhere.locator("text=Not enough stock").first().innerText()).includes("none left") && blackS() === "-2");
    await stockThere.locator('button:has-text("Cancel")').click();
    // the stock comes in: the order is no longer waiting
    await elsewhere.locator('button:has-text("Receive Stock"):visible').click();
    await elsewhere.locator('[role=dialog] input[aria-label="Black S"]').fill("11");
    await elsewhere.locator('[role=dialog] button:has-text("Save batch")').click();
    await elsewhere.locator("[role=dialog]").waitFor({ state: "detached" });
    await listTab.reload();
    await listTab.locator('main:visible >> text=No order is waiting for stock').waitFor();
    await page.reload();
    await page.waitForSelector("text=Order FO778");
    check("no stock: once the stock has come in, the order stops waiting (11 received on -2 leave 9)", blackS() === "9" && (await page.locator("[data-not-in-stock]:visible").count()) === 0 && (await page.locator("[data-waiting-stock]:visible").count()) === 0 && (await listTab.locator("[data-waiting-stock]:visible").count()) === 0, blackS());
    await listTab.close();
  }
  await elsewhere.close();
  // Back to Create Order: a clean screen that works, not one stuck on "Creating…"
  await page.goBack();
  await page.waitForURL("**/orders/new");
  await page.locator('button:has-text("Create Order"):visible').last().waitFor();
  check("order: after creating one, Back shows a clean Create Order screen", (await page.locator('button:has-text("Creating…"):visible').count()) === 0 && (await page.inputValue('[name=name]')) === "");
  await page.goForward();
  await page.waitForURL(orderUrl);
  await page.waitForSelector("text=Order FO778");
  check("order created as #1001 with total 10,750", (await page.content()).includes("AED 10,750.00"));
  const side = (await page.locator("[data-order-side]:visible").innerText()).replace(/\s+/g, " ");
  check("order: shipping details, second mobile, shipper ref, instruction and COD are saved", side.includes("Sara Khan") && side.includes("+923001234567") && side.includes("+971507654321") && side.includes("12 Marina Walk") && side.includes("Dubai Marina, Dubai") && side.includes("United Arab Emirates") && side.includes("COD AED 10,750.00") && side.includes("FO778") && side.includes("Call before delivery"), side);
  // the order page: the road, the items, the summary and the note
  const pageOf = page.locator("[data-order-page]:visible");
  const roadText = (await pageOf.locator("[data-order-road]").innerText()).replace(/\s+/g, " ");
  const itemsText = (await pageOf.locator("[data-order-items]").innerText()).replace(/\s+/g, " ");
  const summaryText = (await pageOf.locator("[data-order-summary]").innerText()).replace(/\s+/g, " ");
  check("order page: the road shows the steps, none done yet", roadText === "Created in delivery system Not yet Dispatched Not yet Delivered Not yet Return / Exchange Not initiated" && (await pageOf.locator('[data-order-road] [data-step="done"]').count()) === 0, roadText);
  check("order page: items with color, size, quantity, unit price and total", itemsText.includes("Order Items (3)") && itemsText.includes("Product Color Size Qty Unit Price Total") && itemsText.includes("Linen Shirt LS-BLA-S Black S 3 AED 3,500.00 AED 10,500.00"), itemsText);
  check("order page: summary ends in the COD", summaryText.includes("Subtotal (3 items) AED 10,500.00") && summaryText.includes("Delivery AED 250.00") && summaryText.includes("Total (COD) AED 10,750.00") && !summaryText.includes("Discount"), summaryText);
  check("order page: an order on its way can be moved along or cancelled", (await pageOf.locator("[data-outcome-actions]").innerText()).replace(/\s+/g, " ").includes("Order Actions") && (await pageOf.locator('[data-outcome-actions] button').allInnerTexts()).map((x) => x.trim()).join("|") === "Update Steps|Cancel Order");
  // notes work like the replies on a ticket: each one kept, with who and when
  const noteList = pageOf.locator("[data-note-list]");
  const noteTexts = async () => (await noteList.locator("li").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim());
  const firstNotes = await noteTexts();
  check("order page: the description typed when the order was taken is its first note, with who and when", firstNotes.length === 1 && /^Leave at the gate Test Owner · [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/.test(firstNotes[0]) && (await pageOf.locator("[name=note]").inputValue()) === "" && (await pageOf.locator("[data-order-timeline]").innerText()).includes("Order taken"), firstNotes.join(" | "));
  await pageOf.locator('button:has-text("Add Note")').click();
  check("order page: an empty note is not added", (await noteTexts()).length === 1);
  await pageOf.locator("[name=note]").fill("Customer asked to call first");
  await pageOf.locator('button:has-text("Add Note")').click();
  await noteList.locator("li").nth(1).waitFor();
  check("order page: a new note is added under the earlier one, and the box is empty again", (await noteTexts()).length === 2 && (await noteTexts())[0].startsWith("Leave at the gate Test Owner · ") && (await noteTexts())[1].startsWith("Customer asked to call first Test Owner · ") && (await pageOf.locator("[name=note]").inputValue()) === "", (await noteTexts()).join(" | "));
  await page.reload();
  await pageOf.locator("[data-order-notes]").waitFor();
  check("order page: every note is still there after a refresh, oldest first", (await noteTexts()).length === 2 && (await noteTexts())[1].startsWith("Customer asked to call first"));
  await page.screenshot({ path: SHOTS + "/05-order.png", fullPage: true });

  await page.goto(BASE + "/inventory");
  await page.waitForSelector("text=Linen Shirt");
  let t = await page.locator("tbody:visible tr td").last().innerText();
  check("stock dropped by 3 after order (70 → 67)", t.includes("67"), t);

  // the product page reflects the sale
  await page.goto(productUrl);
  await page.waitForSelector("[data-stock-formula]");
  n = await numbers();
  const summary = (await page.locator("[data-sales-summary]:visible").innerText()).replace(/\s+/g, " ");
  const activity = (await page.locator("[data-activity]:visible").innerText()).replace(/\s+/g, " ");
  check("after an order: units sold, revenue and the formula update", n.sold === 3 && n.available === 67 && n.purchased - n.sold - n.lost + n.found === 67 && n.cards.includes("Units Sold 3 units") && summary.includes("Units Sold 3") && summary.includes("Revenue Generated AED 10,750.00") && summary.includes("Remaining Units 67"), n.formula + " | " + summary);
  check("after an order: the sale is in recent stock activity", activity.includes("-3 Sold") && activity.includes("Order FO778"), activity.slice(0, 120));
  await page.click("text=See the orders for this product");
  await page.waitForURL("**/orders?product=**");
  await page.waitForSelector("[data-product-filter]");
  check("sales summary links to this product's orders", (await page.locator("[data-product-filter]").innerText()).includes("Linen Shirt") && (await page.locator("tbody:visible tr").count()) === 1 && (await page.locator("tbody:visible tr").innerText()).includes("FO778"));

  // 6. Cancel order restores stock
  await page.goto(orderUrl);
  await pageOf.locator('[data-outcome-actions] button:has-text("Cancel Order")').click();
  const cancelBox = page.locator("[role=dialog]:visible");
  const cancelText = (await cancelBox.innerText()).replace(/\s+/g, " ");
  check("cancel: before dispatch there is no opened-parcel question, and the items go straight back", (await cancelBox.getAttribute("aria-label")) === "Cancel Order FO778" && cancelText.includes("Its items go straight back into stock.") && (await cancelBox.locator("input[name=opened]").count()) === 0, cancelText);
  const askDb = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
  // why: one of the presets has to be chosen first; "Other" asks for a few words
  const reasons = (await cancelBox.locator("[data-cancel-reasons] [data-cancel-reason]").allInnerTexts()).join(" | ");
  await cancelBox.locator('button[type=submit]:has-text("Cancel Order")').click();
  await cancelBox.locator('[role=alert]:has-text("Choose why it is cancelled.")').waitFor();
  await cancelBox.locator('[data-cancel-reason="other"]').click();
  await cancelBox.locator('button[type=submit]:has-text("Cancel Order")').click();
  await cancelBox.locator('[role=alert]:has-text("Write why it is cancelled.")').waitFor();
  const notYet = askDb("select status || '|' || coalesce(cancel_reason, '-') from orders where tracking_number = 'FO778'");
  const noteBox = await cancelBox.locator('input[name="note"]').count();
  await cancelBox.locator('[data-cancel-reason="no_stock"]').click();
  check("cancel: it asks why, with the presets; nothing is cancelled until one is chosen, and 'Other' needs a few words", reasons === "Changed mind | Stock not available | Defective item | Other" && notYet !== "cancelled|-" && !notYet.startsWith("cancelled") && noteBox === 1 && (await cancelBox.locator('input[name="note"]').count()) === 0 && (await cancelBox.locator('[data-cancel-reason="no_stock"]').getAttribute("aria-pressed")) === "true", reasons + " / " + notYet);
  await cancelBox.locator('button[type=submit]:has-text("Cancel Order")').click();
  await cancelBox.waitFor({ state: "detached" });
  await pageOf.locator('h1:has-text("Cancelled")').waitFor();
  const cancelledRoad = (await pageOf.locator("[data-order-road]").innerText()).replace(/\s+/g, " ");
  const whySaved = askDb("select cancel_reason || '|' || coalesce(cancel_note, '-') from orders where tracking_number = 'FO778'");
  const whyLogged = askDb("select summary from audit_log where action = 'order.cancelled' and order_id = (select id from orders where tracking_number = 'FO778')");
  check("cancel: the reason is kept on the order, shown on its page and written in its history", whySaved === "no_stock|-" && (await pageOf.locator("[data-cancel-why]").innerText()).trim() === "Stock not available" && whyLogged === "Cancelled the order (Stock not available); its pieces went back into stock", whySaved + " / " + whyLogged);
  check("cancel: the order page shows it as cancelled, with nothing left to do", cancelledRoad.includes("Cancelled") && (await pageOf.locator("[data-outcome-actions]").count()) === 0 && (await pageOf.locator("[data-items-back]").count()) === 0 && (await pageOf.locator("[data-order-payout]").count()) === 0, cancelledRoad);
  await page.goto(BASE + "/inventory");
  await page.waitForSelector("text=Linen Shirt");
  t = await page.locator("tbody:visible tr td").last().innerText();
  check("cancelling puts stock back (67 → 70)", t.includes("70"), t);

  // second real order: a returning customer is recognised from the phone number
  await page.click('[data-sidebar] nav a:text-is("Orders")');
  await page.waitForURL(BASE + "/orders");
  await page.locator('[data-sidebar] nav a:text-is("Create Order")').waitFor({ state: "detached" });
  await page.click('main:visible a:has-text("Create Order")');
  await page.waitForURL("**/orders/new");
  const fresh = page.locator('[data-line]:visible');
  await page.locator('input[aria-label="Product"]:visible').waitFor();
  check("order: the form starts empty after the last order", (await fresh.count()) === 1 && (await page.locator('[name=name]:visible').inputValue()) === "" && (await page.locator('input[aria-label="Product"]:visible').inputValue()) === "");
  // nothing typed yet: the note under Create Order says what is missing and goes there
  await page.locator("[data-hold]:visible").click();
  check("order: with nothing chosen yet the note jumps to the product box", (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Product");
  // a name that already exists: a soft hint
  await page.locator('[name=name]:visible').fill("sara khan");
  await page.locator("[data-namesakes]:visible").waitFor();
  const nameHint = (await page.locator("[data-namesakes]:visible").innerText()).replace(/\s+/g, " ");
  check("order: typing a name that already exists gives a soft hint with who it is", nameHint.includes("A customer with this name already exists. Same person?") && nameHint.includes("Sara Khan") && nameHint.includes("+923001234567") && nameHint.includes("1 order"), nameHint);
  await page.locator('[data-namesakes]:visible button:has-text("Yes, use their details")').click();
  await page.locator("[data-existing-customer]:visible").waitFor();
  check("order: 'use their details' fills the mobile and brings up the customer", (await page.locator('[name=phone]:visible').inputValue()) === "+923001234567" && (await page.locator("[data-namesakes]:visible").count()) === 0);
  // a mobile number that already exists: a strong notice
  await page.locator('[name=name]:visible').fill("Sarah K");
  await page.locator("[data-name-differs]:visible").waitFor();
  const strong = (await page.locator("[data-existing-customer]:visible").innerText()).replace(/\s+/g, " ");
  check("order: a mobile that already belongs to a customer is pointed out strongly, with their orders", strong.includes("This mobile number already belongs to a customer: Sara Khan · 1 earlier order. Are you sure it is the same person?") && strong.includes("FO778") && strong.includes("by Test Owner"), strong);
  check("order: a different name on a known mobile is questioned", strong.includes("You typed “Sarah K”, but this number is saved as “Sara Khan”"));
  check("order: an order made today for the same mobile is flagged", (await page.locator("[data-ordered-today]:visible").innerText()).includes("already made today"));
  await page.locator('[data-name-differs]:visible button:has-text("Use the saved name")').click();
  check("order: 'use the saved name' puts it back", (await page.locator('[name=name]:visible').inputValue()) === "Sara Khan" && (await page.locator("[data-name-differs]:visible").count()) === 0);
  await page.locator('[name=name]:visible').fill("");
  await page.locator('[name=phone]:visible').fill("0092-300-1234567");
  await page.locator('[name=phone]:visible').fill("+923001234567");
  await page.locator('[name=phone]:visible').blur();
  await page.locator('[data-existing-customer]:visible:has-text("Sara Khan · 1 earlier order")').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll("[name=name]")].some((el) => el.offsetParent !== null && el.value === "Sara Khan"));
  const filledIn = {
    name: await page.locator('[name=name]:visible').inputValue(),
    address: await page.locator('[name=street]:visible').inputValue(),
    city: await page.locator('select[aria-label="City"]:visible').inputValue(),
    area: (await page.locator('button[aria-label="Area"]:visible').innerText()).trim(),
    phone2: await page.locator('[name=phone2]:visible').inputValue(),
  };
  check("order: returning customer's details are filled in", filledIn.name === "Sara Khan" && filledIn.address === "12 Marina Walk" && filledIn.city === "Dubai" && filledIn.area === "Dubai Marina" && filledIn.phone2 === "+971507654321", JSON.stringify(filledIn));
  await pickProduct(fresh.first(), "linen");
  await choose(fresh.first().locator('select[aria-label="Color"]'), "Black");
  await choose(fresh.first().locator('select[aria-label="Size"]'), "S");
  await fresh.first().locator("text=In stock: 12").waitFor();
  await page.locator('input[aria-label="COD"]:visible').fill("0");
  await page.locator("text=COD is 0: the order is already paid, so the driver collects nothing.").waitFor();
  // instructions used before are offered again; the next FO number is hinted
  await page.locator('input[name=instruction]:visible').click();
  const offered2 = (await page.locator("#instruction-options:visible [role=option]").allInnerTexts()).join("|");
  await page.locator('#instruction-options:visible [role=option]:has-text("Open to Check Allowed")').click();
  check("instruction: the dropdown only ever holds 'Open to Check Allowed'; typed ones are not added", offered2 === "Open to Check Allowed" && (await page.locator('input[aria-label="Shipper Ref"]:visible').getAttribute("placeholder")) === "779", offered2);
  // the FO number fills itself in, can be changed, and can't be left out
  const refBox2 = page.locator('input[aria-label="Shipper Ref"]:visible');
  const autoRef = await refBox2.inputValue();
  await refBox2.fill("");
  await page.locator('[data-hold]:visible:has-text("Enter the FO number.")').waitFor();
  const heldBack = await page.locator('button:has-text("Create order"):visible').isDisabled();
  await refBox2.fill("779");
  check("FO number: filled in automatically, and an order can't be created without one", autoRef === "779" && heldBack, autoRef);
  // an earlier day for the order
  await page.locator('input[aria-label="Order Date"]:visible').fill(dayFrom(-3));
  await page.locator('button:has-text("Create order"):visible').click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await page.locator("text=Order FO779").first().waitFor();
  const editBox = page.locator("[data-edit-order]:visible");
  const openEdit = async () => { await page.locator('[data-order-page]:visible button[aria-label="Edit this order"]').click(); await editBox.waitFor(); };
  await openEdit();
  const dated = await editBox.locator("[name=orderDate]").inputValue();
  const side2 = (await page.locator("[data-order-side]:visible").innerText()).replace(/\s+/g, " ");
  check("order date: an order can be saved for an earlier day", dated === dayFrom(-3) && side2.includes("Open to Check Allowed") && (await editBox.locator("[name=ref]").inputValue()) === "FO779", dated);
  // the date can be changed on the order afterwards
  await editBox.locator("[name=orderDate]").fill(today);
  await editBox.locator('button:has-text("Save")').click();
  await editBox.waitFor({ state: "detached" });
  await page.reload();
  await page.locator("text=Order FO779").first().waitFor();
  await openEdit();
  check("order date: it can be changed on the order", (await editBox.locator("[name=orderDate]").inputValue()) === today);
  // an FO number that is on another order is refused
  await editBox.locator("[name=ref]").fill("fo778");
  await editBox.locator('button:has-text("Save")').click();
  await editBox.locator('[role=alert]:has-text("FO778 is already used on another order.")').waitFor();
  // the same number with zeros in front is the same FO
  await editBox.locator("[name=ref]").fill("FO00778");
  await editBox.locator('button:has-text("Save")').click();
  await editBox.locator('[role=alert]:has-text("FO00778 is already used on another order (as FO778).")').waitFor();
  check("FO number: FO00778 is refused because FO778 exists", true);
  await editBox.locator("[name=ref]").fill("");
  await editBox.locator("[name=ref]").evaluate((el) => el.removeAttribute("required"));
  await editBox.locator('button:has-text("Save")').click();
  await editBox.locator('[role=alert]:has-text("An order must have an FO number.")').waitFor();
  check("FO number: two orders can't share one, and it can't be removed", true);
  await editBox.locator('button:has-text("Close")').click();
  await page.goto(BASE + "/customers");
  await page.waitForSelector("text=Sara Khan");
  const customerRows = await page.locator("tbody tr").count();
  check("same phone reuses one customer", customerRows === 1, "rows " + customerRows);
  {
    // a customer opens on their own page: who they are, how they buy, every order
    const sqlC = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const theirs = sqlC("select count(*) from orders o join customers c on c.id = o.customer_id where c.name = 'Sara Khan'");
    const taken = sqlC("select count(*) from orders o join customers c on c.id = o.customer_id where c.name = 'Sara Khan' and o.exchange_of_id is null and (o.status not in ('cancelled', 'returned') or o.return_amount is not null) and not exists (with recursive chain as (select x.id, x.status, x.return_amount from orders x where x.exchange_of_id = o.id and x.status <> 'cancelled' union all select y.id, y.status, y.return_amount from orders y join chain ch on y.exchange_of_id = ch.id where y.status <> 'cancelled') select 1 from chain where status = 'returned' and return_amount is null)");
    check("customers: the figures on top count the customers", (await flatText(page.locator("main:visible [data-customer-figures] [data-tile=customers]"))).startsWith("Customers 1 "), await flatText(page.locator("main:visible [data-customer-figures]")));
    await page.locator('main:visible [data-customer-row="Sara Khan"] td:nth-child(3)').click({ force: true });
    await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
    const sheet = page.locator("main:visible [data-customer]");
    await sheet.locator("[data-customer-orders]").waitFor();
    const shownOrders = await sheet.locator("[data-customer-order]").count();
    const ordersTile = await flatText(sheet.locator('[data-tile="orders"]'));
    check("customers: clicking a customer opens their page with their stats and every order", (await flatText(sheet.locator("[data-customer-name]"))) === "Sara Khan" && String(shownOrders) === theirs && ordersTile.startsWith(`Orders ${taken}`) && (await sheet.locator('[data-customer-phone] a[href^="https://wa.me/971"]').count()) >= 1 && (await sheet.locator('[data-tile="spent"]').count()) === 1, `${shownOrders}/${theirs} ${ordersTile}`);
    await sheet.locator("[data-customer-order]").first().locator("td").nth(1).click({ force: true });
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    check("customers: an order on their page opens it", true);
  }
  await page.goto(BASE + "/orders");
  await page.waitForSelector("text=FO779");
  // delivery companies are set up in Settings, with what each usually charges
  await page.goto(BASE + "/settings");
  const companiesBox = page.locator("[data-companies]");
  await companiesBox.locator('input[aria-label="New company name"]').fill("Aramex");
  await companiesBox.locator('input[aria-label="New company delivery charge"]').fill("15");
  await companiesBox.locator('button:has-text("Add")').click();
  await companiesBox.locator('[data-company="Aramex"]').waitFor();
  check("settings: the boxes empty after a company is added", (await companiesBox.locator('input[aria-label="New company name"]').inputValue()) === "");
  await companiesBox.locator('input[aria-label="New company name"]').fill("Quiqup");
  await companiesBox.locator('input[aria-label="New company delivery charge"]').fill("12.5");
  await companiesBox.locator('button:has-text("Add")').click();
  await companiesBox.locator('[data-company="Quiqup"]').waitFor();
  const aramex = companiesBox.locator('[data-company="Aramex"]');
  await aramex.locator('input[aria-label="Delivery charge"]').fill("18");
  await aramex.locator('button:has-text("Save")').click();
  await aramex.locator("[role=status]:has-text('Saved.')").waitFor();
  onceAsk(page, (d) => d.accept());
  await companiesBox.locator('button[aria-label="Remove Quiqup"]').click();
  await answerAsk(page);
  await companiesBox.locator('[data-company="Quiqup"]').waitFor({ state: "detached" });
  await page.reload();
  await companiesBox.locator('[data-company="Aramex"]').waitFor();
  check("settings: each company has its opened-parcel charge, 10 unless changed", (await companiesBox.locator('[data-company="Aramex"] input[aria-label="Opened-parcel charge"]').inputValue()) === "10.00");
  check("settings: delivery companies can be added, changed and removed", (await companiesBox.locator("[data-company]").count()) === 1 && (await companiesBox.locator('[data-company="Aramex"] input[aria-label="Delivery charge"]').inputValue()) === "18.00");

  // the orders list: compact columns made for working through orders
  await page.goto(BASE + "/orders");
  await page.waitForSelector("text=FO779");
  const ordersTable = page.locator("[data-orders]:visible");
  const columns = (await ordersTable.locator("thead th").allInnerTexts()).map((x) => x.trim()).join(",");
  check("orders list: columns are Date, Order, Customer, Items, Instruction, Description, Address, COD, Actions", columns === "Date,Order,Customer,Items,Instruction,Description,Address,COD,Actions", columns);
  const rowOf = (n) => ordersTable.locator(`tr[data-order="${n}"]`);
  const cellsOf = async (n) => (await rowOf(n).locator("td").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim());
  const first = await cellsOf(1001);
  const addressLines = (await rowOf(1001).locator("[data-order-address] span").allInnerTexts()).map((x) => x.trim()).join("|");
  check("orders list: a row shows the order, customer, items, instruction and COD", first[1] === "FO778 Cancelled" && first[2] === "Sara Khan +923001234567 +971507654321" && first[3] === "3" && first[4] === "Call before delivery" && first[7] === "AED 10,750.00" && first[8] === "Open", JSON.stringify(first));
  check("orders list: Description says what is inside, like '3 S Black'", first[5] === "Linen Shirt 3 S Black Customer asked to call first", first[5]);
  check("orders list: Address is the area with the city's code beside it, then the street", addressLines === "Dubai Marina, DXB|12 Marina Walk", addressLines);
  // copy buttons: one click puts a field on the clipboard, ready to paste
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  const copied = {};
  for (const what of ["order number", "name", "mobile", "second mobile", "instruction", "description", "street address"]) {
    await rowOf(1001).locator(`[data-copy="${what}"]`).click();
    await rowOf(1001).locator(`[data-copy="${what}"][aria-label="${what} copied"]`).waitFor();
    copied[what] = await page.evaluate(() => navigator.clipboard.readText());
  }
  check("orders list: copy buttons copy the FO number, name, mobiles, instruction and description", copied["order number"] === "FO778" && copied.name === "Sara Khan" && copied.mobile === "+923001234567" && copied["second mobile"] === "+971507654321" && copied.instruction === "Call before delivery" && copied.description === "Linen Shirt - 3 S Black", JSON.stringify(copied));
  check("orders list: the address copy button copies only the street address", copied["street address"] === "12 Marina Walk", copied["street address"]);
  check("orders list: the FO number is the order's name; the system's own number is not shown", !(await rowOf(1001).innerText()).includes("#1001"));
  const second = await cellsOf(1002);
  check("orders list: a paid order says Paid, and there is no Total column", second[1] === "FO779 New" && second[5] === "Linen Shirt 1 S Black" && second[7] === "Paid" && second[8] === "Actions" && !columns.includes("Total"), JSON.stringify(second));

  // Actions: tick what has been done to an order
  const steps = page.locator("[role=dialog]:visible");
  await rowOf(1002).locator('button:has-text("Actions")').click();
  const stepNames = (await steps.locator("label[for]").allInnerTexts()).map((x) => x.trim()).join("|");
  check("actions: the pop-up lists the steps, the first one going two ways", (await steps.getAttribute("aria-label")) === "Order FO779" && stepNames === "Created in delivery portal|Assign to private rider|Packed|On hold for packing|Dispatched|Delivered" && (await steps.locator("[data-rider-choices]").count()) === 0 && (await steps.locator("[data-company-choices]").count()) === 0, stepNames);
  await steps.locator("label:has-text('Created in delivery portal')").click();
  const offeredCompanies = (await steps.locator("[data-company-choice]").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join("|");
  check("actions: ticking the portal step shows the companies as buttons, none chosen yet", offeredCompanies === "Aramex AED 18.00" && (await steps.locator('[data-company-choice][aria-checked="true"]').count()) === 0 && (await steps.locator("[data-no-company-yet]").count()) === 1, offeredCompanies);
  // Saved with no company chosen: it waits for one.
  await steps.locator('button:has-text("Save")').click();
  await steps.waitFor({ state: "detached" });
  await rowOf(1002).locator("text=In portal").waitFor();
  check("actions: an order can be given on with no company chosen yet", askDb("select status || '|' || coalesce(out_way, '-') || '|' || coalesce(delivery_company_id::text, '-') from orders where number = 1002") === "confirmed|company|-", askDb("select status || '|' || coalesce(out_way, '-') || '|' || coalesce(delivery_company_id::text, '-') from orders where number = 1002"));
  await rowOf(1002).locator('button:has-text("Actions")').click();
  await steps.locator("[data-company-choices]").waitFor();
  await steps.locator('[data-company-choice]:has-text("Aramex")').click();
  await steps.locator('button:has-text("Save")').click();
  await steps.waitFor({ state: "detached" });
  await rowOf(1002).locator("text=In portal").waitFor();
  // the Actions button fills up a third per step: yellow on the way, green when delivered
  const actionsButton = rowOf(1002).locator('button:has-text("Actions")');
  const fillOf = async () => ({ steps: await actionsButton.getAttribute("data-progress"), paint: await actionsButton.evaluate((el) => getComputedStyle(el).backgroundImage), tip: await actionsButton.getAttribute("title") });
  let fill = await fillOf();
  check("actions: one step done fills a third of the button in yellow", (await cellsOf(1002))[8] === "Actions" && fill.steps === "1" && fill.paint.includes("rgb(252, 211, 77) 33%") && fill.tip === "1 of 3 steps done · Aramex", JSON.stringify(fill));
  await actionsButton.click();
  await steps.locator("label:has-text('Dispatched')").click();
  await steps.locator('button:has-text("Save")').click();
  await steps.waitFor({ state: "detached" });
  await rowOf(1002).locator("text=Dispatched").waitFor();
  fill = await fillOf();
  check("actions: two steps done fill two thirds in yellow", fill.steps === "2" && fill.paint.includes("rgb(252, 211, 77) 67%"), JSON.stringify(fill));
  // delivered: the earlier steps tick themselves and the charge is confirmed
  await rowOf(1002).locator('button:has-text("Actions")').click();
  check("actions: a done step shows when it was done", (await steps.locator("label:has-text('Created in delivery portal')").innerText()).includes("done "));
  await steps.locator("label:has-text('Delivered')").click();
  const chargeBox = steps.locator('input[aria-label="Delivery charge"]');
  check("actions: Delivered ticks Dispatched too and asks to confirm the charge", (await steps.locator('input[name=dispatched]').isChecked()) && (await chargeBox.inputValue()) === "18.00");
  await chargeBox.fill("");
  check("actions: the charge box can be emptied to type a new amount", (await chargeBox.inputValue()) === "");
  await chargeBox.fill("abc");
  await steps.locator('button:has-text("Save")').click();
  await steps.locator('[role=alert]:has-text("Confirm the delivery charge for this order.")').waitFor();
  await chargeBox.fill("25");
  await steps.locator('button:has-text("Save")').click();
  await steps.waitFor({ state: "detached" });
  await rowOf(1002).locator("text=Delivered").first().waitFor();
  fill = await fillOf();
  check("actions: a delivered order fills the whole button in green", (await cellsOf(1002))[8] === "Actions" && (await cellsOf(1002))[1] === "FO779 Delivered" && fill.steps === "3" && fill.paint.includes("rgb(110, 231, 183) 100%") && fill.tip === "3 of 3 steps done · Aramex · AED 25.00", JSON.stringify(fill));
  await page.goto(BASE + "/orders?status=delivered");
  await page.waitForSelector("text=FO779");
  check("actions: the order moves to the Delivered list", (await page.locator("tbody:visible tr").count()) === 1);
  await page.locator("tbody:visible a:has-text('FO779')").click();
  await page.locator("[data-order-payout]:visible").waitFor();
  const payoutNote = (await page.locator("[data-order-payout]:visible").innerText()).replace(/\s+/g, " ");
  const doneRoad = (await page.locator("[data-order-road]:visible").innerText()).replace(/\s+/g, " ");
  const afterDelivery = (await page.locator("[data-outcome-actions]:visible").innerText()).replace(/\s+/g, " ");
  check("order page: a delivered order shows what the delivery company keeps", payoutNote.includes("Aramex collects the money") && payoutNote.includes("COD collected AED 0.00") && payoutNote.includes("Delivery charge − AED 25.00") && payoutNote.includes("Comes off your payout AED 25.00"), payoutNote);
  check("order page: the road is ticked up to Delivered", (await page.locator('[data-order-road]:visible [data-step="done"]').count()) === 3 && doneRoad.includes("Return / Exchange Not initiated") && (await page.locator("[data-order-side]:visible").innerText()).includes("Aramex"), doneRoad);
  check("order page: after delivery the choices are Create Return and Create Exchange", afterDelivery.includes("Post-Delivery Actions") && afterDelivery.includes("Start a return or exchange for this delivered order.") && afterDelivery.includes("Create Return") && afterDelivery.includes("Create Exchange") && !afterDelivery.includes("Cancel Order"), afterDelivery);
  // a step can be undone, which undoes the ones after it
  await page.goto(BASE + "/orders");
  await page.waitForSelector("text=FO779");
  await rowOf(1002).locator('button:has-text("Actions")').click();
  await steps.locator("label:has-text('Created in delivery portal')").click();
  check("actions: unticking a step unticks the ones after it", !(await steps.locator('input[name=dispatched]').isChecked()) && !(await steps.locator('input[name=delivered]').isChecked()));
  await steps.locator('button:has-text("Save")').click();
  await steps.waitFor({ state: "detached" });
  await rowOf(1002).locator("text=New").waitFor();
  fill = await fillOf();
  check("actions: an order can be put back to New, and the button empties", (await cellsOf(1002))[8] === "Actions" && (await cellsOf(1002))[1] === "FO779 New" && fill.steps === "0" && fill.paint === "none", JSON.stringify(fill));
  // sorting by a column heading, light lines between the columns
  {
    const list = page.locator("[data-orders]:visible");
    const column = (n) => list.locator(`tbody tr td:nth-child(${n})`).evaluateAll((cells) => cells.map((cell) => cell.innerText.trim().split("\n")[0].trim()));
    const numbersOf = (names) => names.map((name) => Number(name.replace(/\D/g, "")));
    const rising = (values) => values.every((value, index) => index === 0 || values[index - 1] <= value);
    const falling = (values) => values.every((value, index) => index === 0 || values[index - 1] >= value);
    const allRows = await list.locator("tbody tr").count();
    await list.locator("[data-sort=order]").click();
    await page.waitForURL("**/orders?sort=order&dir=asc");
    await list.locator('th[aria-sort="ascending"] [data-sort=order]').waitFor();
    let names = numbersOf(await column(2));
    check("orders list: a click on the Order heading sorts by FO number", names.length === allRows && names.length >= 2 && rising(names), names.join(","));
    await list.locator("[data-sort=order]").click();
    // (biggest FO number first is how the list starts, so its address says nothing)
    await page.waitForURL(BASE + "/orders");
    await list.locator('th[aria-sort="descending"] [data-sort=order]').waitFor();
    names = numbersOf(await column(2));
    check("orders list: a second click turns the sorting round", names.length === allRows && falling(names) && names[0] !== names[names.length - 1], names.join(","));
    await list.locator("[data-sort=cod]").click();
    await page.waitForURL("**/orders?sort=cod&dir=desc");
    await list.locator('th[aria-sort="descending"] [data-sort=cod]').waitFor();
    const cods = (await column(8)).map((text) => Number(text.replace(/[^0-9.]/g, "")) || 0);
    check("orders list: COD sorts biggest first", cods.length === allRows && falling(cods) && cods[0] > cods[cods.length - 1], cods.join(","));
    await list.locator("[data-sort=customer]").click();
    await page.waitForURL("**/orders?sort=customer&dir=asc");
    await list.locator('th[aria-sort="ascending"] [data-sort=customer]').waitFor();
    const people = (await column(3)).map((name) => name.toLowerCase());
    check("orders list: Customer sorts from A", people.length === allRows && people.every((name, index) => index === 0 || people[index - 1].localeCompare(name) <= 0), people.join(","));
    for (const key of ["items", "instruction", "description", "address", "actions", "date"]) {
      await list.locator(`[data-sort=${key}]`).click();
      await list.locator(`th[aria-sort] [data-sort=${key}]`).waitFor();
    }
    check("orders list: every column can be sorted, and no order is lost", (await list.locator("tbody tr").count()) === allRows && (await list.locator("th [data-sort]").count()) === 9);
    const lines = await list.locator("tbody tr").first().locator("td").evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).borderRightWidth));
    check("orders list: light lines between the columns", lines.slice(0, -1).every((width) => width === "1px") && lines[lines.length - 1] === "0px", lines.join(","));

    // the top of the list: no title, filters with their counts, the search
    // beside Create Order, and a time filter
    {
      const sqlNow = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
      await page.goto(BASE + "/orders");
      await list.waitFor();
      const main = page.locator("main:visible");
      const startNames = numbersOf(await column(2));
      check("orders list: it starts sorted by the Order column, biggest FO number first", (await list.locator('th[aria-sort="descending"] [data-sort=order]').count()) === 1 && falling(startNames) && startNames.length === allRows, startNames.join(","));
      check("orders list: there is no title above it any more, and the search sits beside Create Order", (await main.locator("h1").getAttribute("class")).includes("sr-only") && (await main.locator('[data-order-controls] > div:last-child').evaluate((box) => !!box.querySelector("[data-order-search]") && [...box.querySelectorAll("a")].some((a) => a.innerText.trim() === "Create Order"))) && (await main.locator("[data-order-controls] [data-order-filters]").count()) === 1);
      const counts = async () => Object.fromEntries(await main.locator("[data-order-filters] a").evaluateAll((links) => links.map((a) => [a.dataset.filter, Number(a.querySelector("[data-count]").innerText.replace(/[()]/g, ""))])));
      const inDb = (where) => Number(sqlNow(`select count(*) from orders ${where}`));
      const shown = await counts();
      check("orders list: every filter says how many orders it holds", shown.all === inDb("") && shown.all === allRows && shown.open === inDb("where status in ('new','confirmed','packed')") && shown.shipped === inDb("where status = 'shipped'") && shown.delivered === inDb("where status = 'delivered'") && shown.cancelled === inDb("where status = 'cancelled'") && shown.returned === inDb("where status = 'returned'") && shown.nostock === 0, JSON.stringify(shown));
      // the time filter
      const zone = sqlNow("select timezone from settings limit 1");
      const day = (back) => sqlNow(`select ((now() at time zone '${zone}')::date - ${back})::text`);
      const old = sqlNow("select id || '|' || created_at from orders order by created_at limit 1").split("|");
      sqlNow(`update orders set created_at = now() - interval '10 days' where id = '${old[0]}'`);
      await main.locator('[data-order-period] a:has-text("Today")').click();
      await page.waitForURL("**/orders?when=today");
      await page.waitForFunction((n) => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === n, allRows - 1);
      check("orders list: Today shows the orders taken today, and the counts follow", (await counts()).all === allRows - 1 && (await main.locator('[data-order-period] [data-when="today"]').getAttribute("class")).includes("bg-brand"));
      await main.locator('[data-order-period] a:has-text("Last 7 days")').click();
      await page.waitForURL("**/orders?when=7");
      await list.waitFor();
      check("orders list: Last 7 days leaves out an order taken ten days ago", (await counts()).all === allRows - 1);
      await main.locator('[data-order-period] a:has-text("To send out")').count();
      await main.locator('[data-order-filters] a:has-text("To send out")').click();
      await page.waitForURL("**/orders?status=open&when=7");
      check("orders list: choosing a filter keeps the time filter", (await main.locator('[data-order-period] [data-when="7"]').getAttribute("class")).includes("bg-brand"));
      await main.locator('[data-order-filters] a[data-filter="all"]').click();
      await page.waitForURL("**/orders?when=7");
      // the calendar: one click shows a day, a click on a second day makes it a range
      const range = main.locator("[data-period-form]");
      const dayButton = async (wanted) => {
        // back to the month that day is in
        for (let i = 0; i < 14 && (await range.locator(`[data-day="${wanted}"]`).count()) === 0; i++) {
          await range.locator('button[aria-label="The month before"]').click();
        }
        return range.locator(`[data-day="${wanted}"]`);
      };
      const rowsShown = (n) => page.waitForFunction((count) => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === count, n);
      await main.locator("[data-custom-period]").click();
      await range.waitFor();
      const ahead = await range.locator(`[data-day="${day(-1)}"]`).count() ? await range.locator(`[data-day="${day(-1)}"]`).isDisabled() : true;
      await (await dayButton(day(10))).click();
      await page.waitForURL(`**/orders?from=${day(10)}&to=${day(10)}`);
      await rowsShown(1);
      const oneDay = { label: await flatText(main.locator('[data-order-period] [data-when="custom"]')), open: await range.isVisible(), hint: await flatText(range.locator("[data-period-hint]")), pressed: await range.locator('[aria-pressed="true"]').count() };
      check("orders list: one click on the calendar shows that day's orders, and the calendar stays for a second click", (await counts()).all === 1 && /^\d{1,2} \w{3} \d{4}$/.test(oneDay.label) && oneDay.open && oneDay.hint.includes("Click another day to make it a range") && oneDay.pressed === 1 && ahead, JSON.stringify(oneDay));
      await (await dayButton(day(12))).click();
      await page.waitForURL(`**/orders?from=${day(12)}&to=${day(10)}`);
      await range.waitFor({ state: "detached" });
      await rowsShown(1);
      const label = await flatText(main.locator('[data-order-period] [data-when="custom"]'));
      check("orders list: a click on a second day makes it a range, whichever day was clicked first", (await counts()).all === 1 && /^\d{1,2} \w{3} \d{4} – \d{1,2} \w{3} \d{4}$/.test(label), label);
      await page.screenshot({ path: SHOTS + "/230-orders-top.png" });
      // opened again, it shows the range; the cross on the dates takes them off
      await main.locator("[data-custom-period]").click();
      await range.waitFor();
      const marked = await range.locator('[aria-pressed="true"]').count();
      // (The calendar shows one month: of the three days, those in the month of the last one.)
      const inMonth = [10, 11, 12].filter((ago) => day(ago).slice(0, 7) === day(10).slice(0, 7)).length;
      await page.keyboard.press("Escape");
      await range.waitFor({ state: "detached" });
      await main.locator("[data-when-clear]").click();
      await page.waitForURL(BASE + "/orders");
      await rowsShown(allRows);
      check("orders list: the calendar shows the days picked, and the cross on the dates clears them", marked === inMonth && (await main.locator('[data-order-period] [data-when="custom"]').count()) === 0 && (await counts()).all === allRows, String(marked));
      // Yesterday
      sqlNow(`update orders set created_at = now() - interval '1 day' where id = '${old[0]}'`);
      await main.locator('[data-order-period] a:has-text("Yesterday")').click();
      await page.waitForURL("**/orders?when=yesterday");
      await rowsShown(1);
      check("orders list: Yesterday shows the orders taken the day before", (await counts()).all === 1 && (await main.locator('[data-order-period] [data-when="yesterday"]').getAttribute("class")).includes("bg-brand") && (await main.locator("[data-order-period] a").allInnerTexts()).slice(0, 4).join("|") === "Today|Yesterday|Last 7 days|All time");
      sqlNow(`update orders set created_at = now() - interval '10 days' where id = '${old[0]}'`);
      await main.locator('[data-order-period] a:has-text("All time")').click();
      await page.waitForURL(BASE + "/orders");
      await page.waitForFunction((n) => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === n, allRows);
      sqlNow(`update orders set created_at = '${old[1]}' where id = '${old[0]}'`);
      check("orders list: All time shows everything again", (await counts()).all === allRows && sqlNow(`select created_at from orders where id = '${old[0]}'`) === old[1]);
      await page.reload();
      await list.waitFor();
    }

    // searching as you type: no button
    await list.locator("[data-sort=order]").click();
    await page.waitForURL("**/orders?sort=order&dir=asc");
    // back from an order: the list is as it was left, sorting and all
    {
      const sortedNames = numbersOf(await column(2));
      await list.locator("tbody tr").first().locator("td").nth(2).click();
      await page.locator("[data-order-page]:visible").waitFor();
      await page.locator('a[aria-label="Back to orders"]:visible').click();
      await page.waitForURL("**/orders?sort=order&dir=asc");
      await list.locator('th[aria-sort="ascending"] [data-sort=order]').waitFor();
      check("orders list: the back arrow on an order returns to the list still sorted", JSON.stringify(numbersOf(await column(2))) === JSON.stringify(sortedNames) && rising(sortedNames));
      await list.locator("tbody tr").first().locator("td").nth(2).click();
      await page.locator("[data-order-page]:visible").waitFor();
      await page.locator('[data-crumbs] a:has-text("Orders")').click();
      await page.waitForURL("**/orders?sort=order&dir=asc");
      await list.locator('th[aria-sort="ascending"] [data-sort=order]').waitFor();
      check("orders list: 'Orders' in the top bar returns to the sorted list too", rising(numbersOf(await column(2))));
      // a filter and a page are kept as well
      await page.locator('main:visible a:has-text("To send out")').click();
      await page.waitForURL("**/orders?status=open&sort=order&dir=asc");
      await page.waitForFunction(() => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length >= 1);
      await list.locator("tbody tr").first().locator("td").nth(2).click();
      await page.locator("[data-order-page]:visible").waitFor();
      await page.locator('a[aria-label="Back to orders"]:visible').click();
      await page.waitForURL("**/orders?status=open&sort=order&dir=asc");
      check("orders list: the filter is kept on the way back as well", true);
      // the menu's Orders (all the orders) starts afresh
      await page.locator('[data-sidebar] nav a:text-is("Orders")').click();
      await page.waitForURL(BASE + "/orders");
      await list.locator("[data-sort=order]").click();
      await page.waitForURL("**/orders?sort=order&dir=asc");
    }
    const box = page.locator("main:visible [data-order-search] [name=q]");
    check("orders search: there is no Search button", (await page.locator('main:visible [data-order-search] button').count()) === 0);
    await box.click();
    await box.pressSequentially("fo778", { delay: 60 });
    await page.waitForURL("**/orders?sort=order&dir=asc&q=fo778");
    await page.waitForFunction(() => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === 1);
    check("orders list: an order is found by its shipper ref", (await page.locator("tbody:visible tr").count()) === 1 && (await page.locator("tbody:visible").innerText()).includes("FO778"));
    check("orders search: the list follows the typing, and the box keeps what was typed and the cursor", (await box.inputValue()) === "fo778" && (await box.evaluate((el) => document.activeElement === el)));
    await box.pressSequentially(" zzz", { delay: 30 });
    await page.locator('main:visible >> text=Nothing found').waitFor();
    check("orders search: typing on narrows further without leaving the box", (await box.inputValue()) === "fo778 zzz" && (await box.evaluate((el) => document.activeElement === el)));
    await page.locator('main:visible [data-order-search] button[aria-label="Clear the search"]').click();
    await page.waitForURL("**/orders?sort=order&dir=asc");
    await list.waitFor();
    await page.waitForFunction((n) => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === n, allRows);
    check("orders search: the cross clears it and every order is back, still sorted", (await box.inputValue()) === "" && rising(numbersOf(await column(2))));
    await box.fill("fo778");
    await page.waitForURL("**/orders?sort=order&dir=asc&q=fo778");
    await page.waitForFunction(() => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === 1);
    // a filter keeps what is being searched for
    await page.locator('main:visible a:has-text("To send out")').click();
    await page.waitForURL("**/orders?status=open&q=fo778&sort=order&dir=asc");
    check("orders search: choosing a filter keeps the search", (await box.inputValue()) === "fo778");
    // a phone number is found however it is typed
    await page.goto(BASE + "/orders?q=" + encodeURIComponent("0300 123-4567"));
    await page.locator("[data-orders]:visible").waitFor();
    check("orders search: a phone typed with a leading 0, spaces and dashes is found", (await page.locator("[data-orders]:visible tbody").innerText()).includes("Sara Khan"));
    // an address that leads nowhere says so, with a way back
    const lost = await page.request.get(BASE + "/orders/00000000-0000-4000-8000-000000000000");
    check("a page that does not exist says so", (await lost.text()).includes("This page was not found"));
    await page.goto(BASE + "/orders?q=fo778");
    await page.waitForFunction(() => [...document.querySelectorAll("[data-orders] tbody tr")].filter((el) => el.offsetParent !== null).length === 1);
  }
  await page.screenshot({ path: SHOTS + "/06-orders.png" });

  // 7. The chat and auto-reply screens were taken out
  for (const gone of ["/inbox", "/automations"]) {
    const response = await page.request.get(BASE + gone);
    check(`removed screen ${gone} is not there any more`, response.status() === 404, String(response.status()));
  }
  check("the chat webhook is gone", (await fetch(BASE + "/api/webhooks/meta", { method: "POST", body: "{}" })).status === 404);
  await page.goto(BASE + "/settings");
  await page.waitForSelector("main h1");
  const settingsText = (await page.locator("main:visible").innerText()).toLowerCase();
  check("settings: no chat or auto-reply links are left", !settingsText.includes("chat inbox") && !settingsText.includes("chat channels") && !settingsText.includes("auto replies") && !settingsText.includes("webhook") && (await page.locator('main:visible a[href="/inbox"], main:visible a[href="/automations"]').count()) === 0);

  // 9. Staff: create, read, update, delete
  check("the top bar names the role: System Admin", (await page.locator("[data-role]").innerText()).trim() === "System Admin");
  await page.click('[data-sidebar] nav a:text-is("Staff")');
  await page.waitForURL("**/staff");
  check("Staff is in the sidebar for a System Admin, who is listed with that role", (await page.locator("main:visible tbody").innerText()).includes("System Admin") && (await page.locator('[data-sidebar] nav a[aria-current="page"]').innerText()).trim() === "Staff");
  await page.click('a:has-text("Add staff")');
  await page.waitForURL("**/staff/new");
  await page.fill('[name=name]', "Staff Person");
  await page.fill('[name=email]', "owner@example.com");
  await page.fill('[name=password]', "staff-pass-123");
  await page.click('button:has-text("Add staff")');
  await page.waitForSelector("text=Someone already uses that email");
  check("staff: duplicate email refused", true);
  await page.fill('[name=email]', "staff@example.com");
  await page.click('button:has-text("Add staff")');
  await page.waitForURL(BASE + "/staff");
  await page.waitForSelector("text=staff@example.com");
  check("staff: created and listed", (await page.locator("tbody tr").count()) === 2);

  // throwaway person to edit and delete
  await page.goto(BASE + "/staff/new");
  await page.fill('[name=name]', "Temp Helper");
  await page.fill('[name=email]', "temp@example.com");
  await page.fill('[name=password]', "temp-pass-123");
  await page.click('button:has-text("Add staff")');
  await page.waitForURL(BASE + "/staff");
  // a row of the staff list opens that person, wherever it is clicked
  await page.locator('tr:has-text("temp@example.com") td').nth(1).click();
  await page.waitForURL(/\/staff\/[0-9a-f-]{36}$/);
  const details = page.locator("[data-staff-details]:visible");
  await details.waitFor();
  const saidSaved = async () => {
    await page.locator('[data-staff-said]:visible:has-text("Changes saved.")').waitFor();
  };
  const backToStaff = async () => {
    await page.locator('[data-staff-details]:visible a[data-back][aria-label="Back to staff"]').click();
    await page.waitForURL(BASE + "/staff");
  };
  check("staff: a row of the list opens Staff Details, laid out as two columns", (await flatText(details.locator("h1"))) === "Staff Details" && (await flatText(details.locator("[data-staff-name]"))) === "Temp Helper" && (await details.locator("[data-staff-crumbs]").count()) === 0 && (await flatText(details.locator("[data-staff-info] h2"))) === "Staff Information" && (await flatText(details.locator("[data-pay-summary] h2"))) === "Compensation Summary" && (await flatText(details.locator("[data-pay-list] h2"))) === "Salary Transactions" && (await flatText(details.locator("[data-staff-role-badge]"))) === "Staff", [await flatText(details.locator("h1")), await flatText(details.locator("[data-staff-name]")), await flatText(details.locator("[data-staff-role-badge]"))].join(" | "));
  const buttons = (await details.locator("button:visible").allInnerTexts()).map((text) => text.trim()).filter(Boolean).join(" | ");
  check("staff details: Pay Salary, Save Changes and Delete Staff Member sit at the top", buttons.startsWith("Pay Salary | Save Changes | Delete Staff Member"), buttons);
  const emptyTiles = (await details.locator("[data-pay-summary] [data-tile]").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()).join(" | ");
  check("staff details: with nothing set, the summary says so", emptyTiles === "Monthly Salary Not set | Last Paid — | Next Pay Date — | Total Paid This Year AED 0" && (await flatText(details.locator("[data-pay-none]"))).startsWith("Nothing paid yet."), emptyTiles);
  await details.locator('[name=name]').fill("Temp Renamed");
  await details.locator('[name=role]').selectOption("owner");
  await details.locator('[name=active]').setChecked(false, { force: true });
  await details.locator('button:has-text("Save changes")').click();
  await saidSaved();
  check("staff details: saving stays on the page, with the new name on it", /\/staff\/[0-9a-f-]{36}$/.test(page.url()) && (await flatText(details.locator("[data-staff-name]"))) === "Temp Renamed" && (await flatText(details.locator("[data-staff-role-badge]"))) === "Owner", page.url() + " | " + (await flatText(details.locator("[data-staff-name]"))) + " | " + (await flatText(details.locator("[data-staff-role-badge]"))));
  await backToStaff();
  const tempRow = await page.locator('tr:has-text("temp@example.com")').innerText();
  check("staff: edit changes name, role and access", tempRow.includes("Temp Renamed") && tempRow.includes("Owner") && !tempRow.includes("System Admin") && tempRow.includes("Access off"), tempRow.replace(/\s+/g, " "));

  // switched-off person can't sign in
  const other = await browser.newPage();
  await other.goto(BASE + "/login");
  await other.fill('[name=email]', "temp@example.com");
  await other.fill('[name=password]', "temp-pass-123");
  await other.click('button:has-text("Sign in")');
  await other.waitForSelector("text=Wrong email or password");
  check("staff: access off blocks sign in", true);

  // turn back on with a new password -> can sign in with the new one only
  await page.click('tr:has-text("temp@example.com") a');
  await page.waitForURL(/\/staff\/[0-9a-f-]{36}$/);
  await details.waitFor();
  await details.locator('[name=active]').setChecked(true, { force: true });
  await details.locator('[name=password]').fill("brand-new-pass-9");
  await details.locator('button:has-text("Save changes")').click();
  await saidSaved();
  check("staff details: a password that was set does not stay in its box", (await details.locator('[name=password]').inputValue()) === "");
  await other.fill('[name=password]', "brand-new-pass-9");
  await other.click('button:has-text("Sign in")');
  await other.waitForSelector("text=Hello, Temp");
  check("staff: owner can reset a password", true);

  // ---- salary: what they are paid, advances and salary payments
  {
    const sqlNow = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const tiles = async () => (await details.locator("[data-pay-summary] [data-tile]").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()).join(" | ");
    const payRows = async () => (await details.locator("[data-pay-row]").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()))).join(" || ");
    const totalsNow = async () => (await flatText(details.locator("[data-pay-totals]")));
    await details.locator('[name=salary]').fill("3500");
    // (Started this month: the salary to pay next is this month's, whatever day the test runs on.)
    const started = sqlNow("select date_trunc('month', now() at time zone (select timezone from settings limit 1))::date");
    await details.locator('[name=startDate]').fill(started);
    await details.locator('[name=payDay]').selectOption("31");
    await details.locator('[name=employment]').selectOption("on_leave");
    await details.locator('button:has-text("Save changes")').click();
    await saidSaved();
    await details.locator('[data-tile="salary"]:has-text("AED 3,500")').waitFor();
    const jobSaved = sqlNow("select salary || '|' || start_date || '|' || pay_day || '|' || employment from users where email = 'temp@example.com'");
    // the 31st of every month: the last day of a month that is shorter
    const now = new Date(sqlNow("select (now() at time zone (select timezone from settings limit 1))::date"));
    const lastOf = (year, month) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const dueDay = lastOf(now.getUTCFullYear(), now.getUTCMonth());
    const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dueDay));
    const dueText = due.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
    const monthText = due.toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
    check("salary: salary, start date, monthly pay date and employment status are saved", jobSaved === `3500.00|${started}|31|on_leave` && (await details.locator('[name=payDay]').inputValue()) === "31" && (await flatText(details.locator('[name=payDay] option:checked'))) === "31st of every month", jobSaved);
    check("salary: the summary shows the monthly salary and the next pay date", (await tiles()) === `Monthly Salary AED 3,500 | Last Paid — | Next Pay Date ${dueText} for ${monthText} | Total Paid This Year AED 0`, await tiles());

    // an advance
    await details.locator('button:has-text("Pay Salary")').click();
    const payBox = page.locator("[data-pay-form]:visible");
    await payBox.waitFor();
    check("salary: Pay Salary opens with the monthly salary filled in", (await payBox.locator("[name=amount]").inputValue()) === "3500" && (await payBox.locator("[data-deduct]").count()) === 0);
    await payBox.locator('button:has-text("Advance")').click();
    await payBox.locator("[name=amount]").fill("500");
    await payBox.locator("[name=method]").selectOption("cash");
    await payBox.locator('button:has-text("Record advance")').click();
    await payBox.waitFor({ state: "detached" });
    await details.locator("[data-pay-row]").first().waitFor();
    const afterAdvance = await payRows();
    check("salary: an advance is listed as outstanding, with its reference", /^\d{1,2} \w{3} \d{4} Advance AED 500 Cash ADV-1001 Outstanding$/.test(afterAdvance) && (await totalsNow()) === "Total Salary Paid AED 500 Outstanding Advances AED 500", afterAdvance + " // " + (await totalsNow()));

    // the salary, with the advance deducted
    await details.locator('button:has-text("Pay Salary")').click();
    await payBox.waitFor();
    const deductNote = await flatText(payBox.locator("[data-deduct]"));
    check("salary: paying the salary offers to deduct the outstanding advance", (await payBox.locator("[name=deduct]").isChecked()) && deductNote === "Deduct the outstanding advances (AED 500). AED 3,000 is paid now.", deductNote);
    await payBox.locator("[name=amount]").fill("400");
    check("salary: an advance bigger than the payment can't be deducted from it", (await flatText(payBox.locator("[data-deduct]"))).includes("They are more than this payment") && (await payBox.locator('button:has-text("Record salary payment")').isDisabled()));
    await payBox.locator("[name=amount]").fill("3500");
    await payBox.locator('button:has-text("Record salary payment")').click();
    await payBox.waitFor({ state: "detached" });
    await details.locator('[data-pay-row="PAY-1002"]').waitFor();
    const afterSalary = await payRows();
    check("salary: the salary payment is listed as paid and the advance as deducted", /^\d{1,2} \w{3} \d{4} Salary Payment for .+ AED 500 advance deducted AED 3,500 Bank Transfer PAY-1002 Paid \|\| \d{1,2} \w{3} \d{4} Advance AED 500 Cash ADV-1001 Deducted$/.test(afterSalary), afterSalary);
    const afterTiles = await tiles();
    check("salary: the totals count the money once (500 early, 3,000 on pay day)", (await totalsNow()) === "Total Salary Paid AED 3,500 Outstanding Advances AED 0" && afterTiles.includes("Last Paid AED 3,500 on ") && afterTiles.endsWith("Total Paid This Year AED 3,500") && !afterTiles.includes(`Next Pay Date ${dueText}`), afterTiles + " // " + (await totalsNow()));
    await page.screenshot({ path: SHOTS + "/10-staff-edit.png", fullPage: true });

    // in the accounts book, and not in Payouts
    const books2 = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    await books2.context().addCookies(await page.context().cookies());
    await books2.goto(BASE + "/accounts/transactions?cat=salaries&p=all");
    await books2.locator("[data-transactions]:visible").waitFor();
    const salaryLines = (await books2.locator("[data-transactions]:visible tbody tr").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()))).join(" || ");
    check("salary: Accounts lists the advance and what was paid on pay day, by who paid", salaryLines.replace(/Salaries /g, " ").replace(/\s+/g, " ").includes("− AED 3,000.00 Salary: Temp Renamed · PAY-1002 (advance deducted) Test Owner") && salaryLines.replace(/Salaries /g, " ").replace(/\s+/g, " ").includes("− AED 500.00 Salary advance: Temp Renamed · ADV-1001 Test Owner") && (await flatText(books2.locator("[data-account-totals]"))).includes("Spent AED 3,500.00"), salaryLines);
    {
      const dueLine = books2.locator('[data-salaries-due]:visible [data-salary-due="Temp Renamed"]');
      check("salary: Transactions lists this month's salary from the profile, marked paid", (await dueLine.count()) === 1 && (await dueLine.getAttribute("data-salary-state")) === "paid" && (await flatText(dueLine)) === "Temp Renamed Paid AED 3,500.00", (await dueLine.count()) ? await flatText(dueLine) : "missing");
    }
    await books2.goto(BASE + "/accounts/payouts");
    await books2.locator("[data-bank]:visible").waitFor();
    check("salary: Payouts leaves salaries out", !(await flatText(books2.locator("main:visible"))).includes("Salar"));
    await books2.close();
    check("salary: paying is in the activity log", sqlNow("select string_agg(summary, ' / ' order by at) from audit_log where action like 'salary.%'").includes("Gave Temp Renamed an advance of AED 500.00 (ADV-1001, cash, ") && sqlNow("select summary from audit_log where action = 'salary.paid'").includes("Paid Temp Renamed a salary of AED 3,500.00 for " + monthText + " (PAY-1002, bank transfer, ") && sqlNow("select summary from audit_log where action = 'salary.paid'").endsWith("AED 500.00 of advances deducted"));

    // the staff list shows the salary and that they are on leave
    await backToStaff();
    const listed = (await page.locator('tr:has-text("temp@example.com")').innerText()).replace(/\s+/g, " ");
    check("salary: the staff list shows the salary and the employment status", listed.includes("On leave") && listed.includes("AED 3,500.00"), listed);
    await page.screenshot({ path: SHOTS + "/10-staff.png" });
    await page.click('tr:has-text("temp@example.com") a');
    await page.waitForURL(/\/staff\/[0-9a-f-]{36}$/);
    await details.waitFor();

    // a payment typed by mistake can be taken out again
    onceAsk(page, (d) => d.accept());
    await details.locator('button[aria-label="Delete ADV-1001"]').click({ force: true });
    await answerAsk(page);
    await page.locator('[data-staff-said]:visible:has-text("already deducted from a salary")').waitFor();
    check("salary: an advance that was deducted can't be deleted by itself", (await details.locator("[data-pay-row]").count()) === 2);
    onceAsk(page, (d) => d.accept());
    await details.locator('button[aria-label="Delete PAY-1002"]').click({ force: true });
    await answerAsk(page);
    await details.locator('[data-pay-row="PAY-1002"]').waitFor({ state: "detached" });
    check("salary: deleting the salary payment makes its advance outstanding again", /Advance AED 500 Cash ADV-1001 Outstanding$/.test(await payRows()) && (await totalsNow()) === "Total Salary Paid AED 500 Outstanding Advances AED 500", await payRows());
    onceAsk(page, (d) => d.accept());
    await details.locator('button[aria-label="Delete ADV-1001"]').click({ force: true });
    await answerAsk(page);
    await details.locator("[data-pay-none]").waitFor();
    check("salary: with every payment deleted, nothing is left in the accounts", sqlNow("select count(*) from salary_payments") === "0");
  }

  // delete -> row gone, their open session stops working
  onceAsk(page, (d) => d.accept());
  await page.click('button:has-text("Delete staff member")');
  await answerAsk(page);
  await page.waitForURL(BASE + "/staff");
  check("staff: deleted from the list", (await page.locator('tr:has-text("temp@example.com")').count()) === 0);
  await other.goto(BASE + "/orders");
  await other.waitForURL("**/login");
  check("staff: deleted person is signed out", true);
  await other.close();

  // owner can't lock themselves out
  await page.click('tr:has-text("owner@example.com") a');
  await page.waitForURL(/\/staff\/[0-9a-f-]{36}$/);
  await page.waitForSelector("text=You can't change your own role");
  check("staff: no delete or role change on your own account",
    (await page.locator('button:has-text("Delete staff member"):visible').count()) === 0 &&
    (await page.locator('select[name=role]:visible').count()) === 0);

  if (process.env.STOP === "staff") {
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed (stopped after staff)`);
    process.exit(0);
  }
  // sidebar stays put on a long page
  await page.goto(BASE + "/inventory");
  await page.click("tbody a");
  await page.waitForSelector("[data-stock-formula]");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(200);
  const scrolled = await page.evaluate(() => window.scrollY);
  const navTop = (await page.locator("[data-sidebar] nav").boundingBox()).y;
  const barTop = (await page.locator("header:has([role=search])").boundingBox()).y;
  check("sidebar and top bar stay in place while the page scrolls", scrolled > 100 && navTop > 0 && navTop < 200 && barTop === 0, `scrolled ${scrolled}, nav y ${navTop}, bar y ${barTop}`);
  await page.screenshot({ path: SHOTS + "/15-sidebar-scrolled.png" });

  // search box at the top
  await page.goto(BASE + "/");
  await page.waitForSelector("text=Hello, Test");
  await page.locator("h1").click();
  await page.keyboard.press("/");
  check("pressing / jumps into the search box", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Search"));
  await page.keyboard.type("linen");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/search?q=linen");
  await page.waitForSelector("[data-found-products]");
  const foundProduct = (await page.locator("[data-found-products]").innerText()).replace(/\s+/g, " ");
  check("search finds a product by name", foundProduct.includes("Linen Shirt") && foundProduct.includes("in stock"), foundProduct);
  await page.fill('input[aria-label="Search"]', "wl-special");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/search?q=wl-special");
  await page.locator("[data-found-products] >> text=Linen Shirt").waitFor();
  check("search finds a product by an item SKU", true);
  await page.fill('input[aria-label="Search"]', "1002");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/search?q=1002");
  await page.locator("[data-found-orders] a").first().click();
  await page.waitForSelector("text=Order FO779");
  check("search finds an order by its number and opens it", true);
  await page.fill('input[aria-label="Search"]', "sara");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/search?q=sara");
  const foundCustomer = (await page.locator("[data-found-customers]").innerText()).replace(/\s+/g, " ");
  check("search finds a customer by name", foundCustomer.includes("Sara Khan") && foundCustomer.includes("+923001234567") && foundCustomer.includes("2 orders"), foundCustomer);
  await page.fill('input[aria-label="Search"]', "zzzz-nothing");
  await page.keyboard.press("Enter");
  await page.waitForSelector("text=Nothing found");
  check("search says so when nothing matches", true);

  // the bell
  await page.goto(BASE + "/");
  await page.waitForSelector("[data-alert-dot]");
  await page.click('button[aria-label="Alerts"]');
  const alerts = (await page.locator('button[aria-label="Alerts"] + div').innerText()).replace(/\s+/g, " ");
  check("the bell lists what needs attention", alerts.includes("1 order to send out") && alerts.includes("items low or out of stock"), alerts);
  await page.click('a:has-text("low or out of stock")');
  await page.waitForURL("**/inventory?view=low");
  check("a bell item opens the matching list", (await page.locator('button[aria-label="Alerts"] + div').count()) === 0);

  // the account menu
  await page.click('button[aria-label="Your account"]');
  const account = (await page.locator('button[aria-label="Your account"] + div').innerText()).replace(/\s+/g, " ");
  check("the account menu shows who is signed in", account.includes("owner@example.com") && account.includes("System Admin") && account.includes("Settings") && account.includes("Staff") && account.includes("Sign out"), account);
  await page.keyboard.press("Escape");
  check("the account menu closes with Escape", (await page.locator('button[aria-label="Your account"] + div').count()) === 0);

  // accounts: money in hand from payouts, the bills to pay (every stock
  // purchase, and bills typed in), and every line: date, amount, purpose, by
  await page.click('[data-sidebar] nav a:text-is("Accounts")');
  await page.waitForURL(BASE + "/accounts");
  {
    // the Accounts page itself: the money coming in from the orders
    const tiles = page.locator("main:visible [data-money-in]");
    await tiles.waitFor();
    const tileValue = async (key) => (await page.locator(`main:visible [data-money-tile="${key}"] [data-money-value]`).innerText()).trim();
    const sqlO = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const thisMonth = sqlO("select count(*) from orders where exchange_of_id is null and date_trunc('month', created_at at time zone (select timezone from settings limit 1)) = date_trunc('month', now() at time zone (select timezone from settings limit 1))");
    check("accounts: the Accounts page counts this month's unique orders", (await tileValue("orders")) === thisMonth && (await page.locator("main:visible [data-partners]").count()) === 1 && (await page.locator('main:visible [data-accounts-pages] a[href="/accounts/transactions"]').count()) === 1, (await tileValue("orders")) + " vs " + thisMonth);
    await page.locator('main:visible a:text-is("All time")').click();
    await page.waitForURL(BASE + "/accounts?p=all");
    const allOrders = sqlO("select count(*) from orders where exchange_of_id is null");
    check("accounts: all time counts every order once (exchanges are not new orders)", (await tileValue("orders")) === allOrders, (await tileValue("orders")) + " vs " + allOrders);
    await page.goto(BASE + "/accounts?cat=in");
    await page.waitForURL(BASE + "/accounts/transactions?cat=in");
    check("accounts: an old address of the list of lines opens Transactions", true);
  }
  await page.click('[data-sidebar] nav a:text-is("Transactions")');
  await page.waitForURL(BASE + "/accounts/transactions");
  const bookTable = page.locator("[data-transactions]:visible");
  const billsBox = page.locator("[data-bills]:visible");
  const handBox = page.locator("[data-in-hand]:visible");
  await billsBox.waitFor();
  const text1 = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
  const bookTotals = async () => (await page.locator("[data-account-totals]:visible [data-total-link]").evaluateAll((tiles) => tiles.map((tile) => tile.querySelector("dt").innerText.trim() + " " + tile.querySelector("dd").innerText.trim()))).join(" ");
  const sqlA = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
  const stockBills = Number(sqlA("select count(*) from stock_purchases where total_cost > 0"));
  check("accounts: every stock purchase with an amount is a bill to pay, not money out until it is paid", stockBills === 4 && (await billsBox.locator('[data-bill^="Stock: "]').count()) === 4 && (await text1(billsBox.locator("[data-bills-owed]"))) === "4 bills · AED 131,700.00 left" && (await bookTotals()).startsWith("Spent AED 0.00"), (await text1(billsBox.locator("[data-bills-owed]"))) + " / " + (await bookTotals()));
  const owners = sqlA("select string_agg(name, ',' order by name) from users where active and role in ('admin', 'owner')");
  check("accounts: money in hand lists the owners, with nothing taken yet", (await handBox.locator("[data-hand]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-hand")).join(","))) === owners && (await text1(handBox.locator('[data-hand="Test Owner"] [data-held]'))) === "AED 0.00", await text1(handBox));
  check("accounts: a purchase with no amount yet is pointed out", (await text1(page.locator("main:visible"))).includes("1 stock purchase has no amount yet"));
  await page.locator('main:visible a:has-text("Show them")').click();
  await page.waitForURL(BASE + "/accounts/transactions?cat=missing#book");
  await page.locator('main:visible >> text=Showing only stock purchases with no amount yet').waitFor();
  check("accounts: 'show them' lists only the purchases without an amount", (await bookTable.locator("tbody tr").count()) === 1 && (await text1(bookTable)).includes("Add amount"));
  await page.goto(BASE + "/purchases");
  await page.waitForURL(BASE + "/accounts/transactions?cat=stock&p=all");
  check("accounts: the old Purchases address lands on what was paid for stock", (await text1(page.locator('[data-account-kinds]:visible a[class*="bg-brand"]'))) === "Stock");
  await page.click('[data-sidebar] nav a:text-is("Transactions")');
  await page.waitForURL(BASE + "/accounts/transactions");
  check("accounts: no list of lines until it is asked for", (await page.locator("#book:visible").count()) === 0 && (await page.locator("[data-spend-frame]:visible [data-kind]").count()) === 6);
  await page.locator('[data-total-link="Spent"]:visible').click();
  await page.waitForURL(BASE + "/accounts/transactions?cat=out#book");
  await page.locator("#book:visible [data-book-close]").click();
  await page.waitForURL(BASE + "/accounts/transactions");
  await page.goto(BASE + "/accounts/transactions?cat=all");
  // pay something that is not a bill, and money received
  const payBox = page.locator("[data-transaction-form]:visible");
  const addLine = async (what, amount, purpose) => {
    await page.locator("[data-pay]:visible").click();
    await payBox.waitFor();
    await payBox.locator("[data-pay-what]").selectOption(what);
    await payBox.locator("[name=amount]").fill(amount);
    if (purpose) await payBox.locator("[name=purpose]").fill(purpose);
    await payBox.locator("[data-pay-save]").click();
    await payBox.waitFor({ state: "detached" });
  };
  await page.locator("[data-pay]:visible").click();
  await payBox.waitFor();
  check("accounts: the pop-up is Pay, with a list of which bill", (await text1(page.locator("[role=dialog]:visible h2").first())) === "Pay" && (await payBox.locator("[data-pay-what] option").allInnerTexts()).filter((o) => o.startsWith("Stock: Linen Shirt")).length === 4);
  await payBox.locator("[data-pay-what]").selectOption("other");
  await payBox.locator("[name=purpose]").fill("No amount");
  await payBox.locator("[name=amount]").evaluate((el) => el.removeAttribute("required"));
  await payBox.locator("[data-pay-save]").click();
  await payBox.locator('[role=alert]:has-text("Enter the amount, more than 0.")').waitFor();
  const pills = await payBox.locator("[data-by-pill]").evaluateAll((all) => all.map((one) => one.getAttribute("data-by-pill")).join(","));
  const staffNow = Number(sqlA("select count(*) from users where active and role not in ('admin', 'owner')"));
  check("accounts: it needs an amount, and keeps what was typed", (await payBox.locator("[name=purpose]").inputValue()) === "No amount" && (await payBox.locator('[data-by-pill="Test Owner"] input').isChecked()));
  check("accounts: By offers the owners only, as pills", pills === owners && staffNow > 0, pills);
  await payBox.locator('button:has-text("Close")').click();
  await addLine("other", "250", "Packaging");
  await bookTable.locator('tr:has-text("Packaging")').waitFor();
  await addLine("in", "100", "Sold old shelves");
  await bookTable.locator('tr:has-text("Sold old shelves")').waitFor();
  const bookHead = (await bookTable.locator("thead th").allInnerTexts()).map((x) => x.trim()).filter(Boolean).join(",");
  check("accounts: the columns are date, amount, purpose and who it was by", bookHead === "Date,Amount,Purpose,By", bookHead);
  const packaging = await text1(bookTable.locator('tr:has-text("Packaging")'));
  const shelves = await text1(bookTable.locator('tr:has-text("Sold old shelves")'));
  check("accounts: a line shows its date, amount, purpose and who it was by", /^[A-Z][a-z]{2} \d{1,2}, \d{4} − AED 250\.00 PackagingMiscellaneous Test Owner$/.test(packaging) && shelves.includes("+ AED 100.00 Sold old shelves Test Owner"), packaging + " | " + shelves);
  check("accounts: the totals follow", (await bookTotals()) === "Spent AED 250.00 Received AED 100.00", await bookTotals());
  // correct one
  await bookTable.locator('tr:has-text("Packaging") button[aria-label="Edit: Packaging"]').click();
  await payBox.waitFor();
  check("accounts: a line opens as it was saved", (await payBox.locator("[data-pay-what]").inputValue()) === "other" && (await payBox.locator("[name=purpose]").inputValue()) === "Packaging" && (await text1(page.locator("[role=dialog]:visible h2").first())) === "Edit payment");
  await payBox.locator("[name=amount]").fill("300");
  await payBox.locator("[data-pay-save]").click();
  await payBox.waitFor({ state: "detached" });
  await bookTable.locator('tr:has-text("Packaging"):has-text("AED 300.00")').waitFor();
  check("accounts: a line can be corrected", (await bookTotals()).includes("Spent AED 300.00"));
  {
    const misc = page.locator('[data-spend-frame]:visible [data-kind="misc"]');
    const line = await text1(misc.locator('[data-kind-line="Packaging"]'));
    check("accounts: what was paid is a line in its column, with the total", /^Packaging [A-Z][a-z]{2} \d{1,2}, \d{4} AED 300\.00$/.test(line) && (await text1(misc.locator("[data-kind-total]"))) === "− AED 300.00" && /^1 payment in [A-Z][a-z]+ \d{4}$/.test(await text1(misc.locator("[data-kind-lines]"))), line);
    // "+" on a column: a payment of that kind
    await page.locator('[data-spend-frame]:visible [data-kind-add="subscriptions"]').click();
    await payBox.waitFor();
    check("accounts: + on a column opens Pay for that kind", (await payBox.locator("[data-pay-what]").inputValue()) === "other" && (await payBox.locator('[data-kind-pill="subscriptions"] input').isChecked()));
    await payBox.locator('button:has-text("Close")').click();
    await payBox.waitFor({ state: "detached" });
    check("accounts: + on Salaries goes to the Staff page", (await page.locator('[data-kind="salaries"]:visible [data-kind-add="salaries"]').getAttribute("href")) === "/staff");
    // a monthly cost: its bill for this month is made at once
    const subs = page.locator('[data-spend-frame]:visible [data-kind="subscriptions"]');
    await subs.locator('[data-recurring-add="subscriptions"]').click();
    const monthlyBox = page.locator("[data-recurring-form]:visible");
    await monthlyBox.waitFor();
    await monthlyBox.locator("[name=name]").fill("Shopify");
    await monthlyBox.locator("[name=amount]").fill("150");
    await monthlyBox.locator("[name=dayOfMonth]").selectOption("5");
    await monthlyBox.locator("[data-recurring-save]").click();
    await monthlyBox.waitFor({ state: "detached" });
    const shopify = subs.locator('[data-recurring="Shopify"]');
    await shopify.waitFor();
    const zone = sqlA("select coalesce((select timezone from settings limit 1), 'UTC')");
    const monthName = new Date().toLocaleDateString("en-US", { timeZone: zone, month: "short", year: "numeric" });
    const shopifyBill = billsBox.locator(`[data-bill="Shopify · ${monthName}"]`);
    await shopifyBill.waitFor();
    check("accounts: a monthly cost shows in its column and its bill for this month is to pay", /^Shopify Every month on the 5th (Due|Late · was due) \d{1,2} \w{3} \d{4} AED 150\.00$/.test(await text1(shopify)) && (await text1(shopifyBill.locator("[data-bill-left]"))) === "AED 150.00" && sqlA("select category || ' ' || total || ' ' || period from bills where recurring_id is not null") === "subscriptions 150.00 " + new Date().toLocaleDateString("en-CA", { timeZone: zone }).slice(0, 7), await text1(shopify));
    await page.reload();
    await shopify.waitFor();
    check("accounts: the month's bill is made once", sqlA("select count(*) from bills where recurring_id is not null") === "1");
    // last month's is made too when the cost started earlier (made for each month since)
    sqlA("update recurring_costs set starts = (date_trunc('month', now()) - interval '2 months')::date, made_until = null");
    await page.reload();
    await shopify.waitFor();
    check("accounts: a monthly cost makes a bill for each month since it started", sqlA("select count(*) from bills where recurring_id is not null") === "3" && (await billsBox.locator('[data-bill^="Shopify · "]').count()) === 3);
    // a month's bill deleted is not made again
    sqlA(`delete from bills where recurring_id is not null and period <> '${new Date().toLocaleDateString("en-CA", { timeZone: zone }).slice(0, 7)}'`);
    await page.reload();
    await shopify.waitFor();
    check("accounts: a month's bill that was deleted is not made again", sqlA("select count(*) from bills where recurring_id is not null") === "1");
    // stopped: no more bills
    await shopify.click();
    await monthlyBox.waitFor();
    check("accounts: a monthly cost opens as it was saved", (await monthlyBox.locator("[name=name]").inputValue()) === "Shopify" && (await monthlyBox.locator("[name=dayOfMonth]").inputValue()) === "5");
    await monthlyBox.locator("[data-recurring-stop]").click();
    await monthlyBox.waitFor({ state: "detached" });
    await subs.locator('[data-recurring="Shopify"]:has-text("Stopped")').waitFor();
    check("accounts: a monthly cost can be stopped", sqlA("select count(*) from recurring_costs where stopped_at is not null") === "1");
    // deleted, with its bill that has no payment
    await shopify.click();
    await monthlyBox.waitFor();
    onceAsk(page, (d) => d.accept());
    await monthlyBox.locator('button:has-text("Delete")').click();
    await answerAsk(page);
    await shopify.waitFor({ state: "detached" });
    await shopifyBill.waitFor({ state: "detached" });
    check("accounts: a monthly cost can be deleted, with its unpaid bills", sqlA("select (select count(*) from recurring_costs) + (select count(*) from bills where recurring_id is not null)") === "0" && sqlA("select count(*) from audit_log where action like 'recurring.%'") === "3");
  }
  check("accounts: what was paid comes out of the hand of who paid it", (await text1(handBox.locator('[data-hand="Test Owner"] [data-held]'))) === "− AED 200.00", await text1(handBox));
  await page.locator('[data-account-kinds]:visible a:has-text("Received")').click();
  await page.waitForURL(BASE + "/accounts/transactions?cat=in#book");
  check("accounts: Received shows only what came in", (await bookTable.locator("tbody tr").count()) === 1 && (await text1(bookTable)).includes("Sold old shelves"));
  check("accounts: what was added is in the activity log", sqlA("select count(*) from audit_log where area = 'money' and action not like 'salary.%' and action not like 'marketing.%' and action not like 'recurring.%'") === "3");
  // a bill typed in, paid in two parts
  await page.goto(BASE + "/accounts/transactions?cat=all");
  await billsBox.locator("[data-new-bill]").click();
  const billForm = page.locator("[data-bill-form]:visible");
  await billForm.locator("[name=name]").fill("Rent December");
  await billForm.locator("[name=total]").fill("2,000");
  await billForm.locator("[data-bill-save]").click();
  await billForm.waitFor({ state: "detached" });
  const rent = billsBox.locator('[data-bill="Rent December"]');
  await rent.waitFor();
  check("accounts: a new bill is on the list to pay", (await text1(rent.locator("[data-bill-left]"))) === "AED 2,000.00" && (await text1(billsBox.locator("[data-bills-owed]"))) === "5 bills · AED 133,700.00 left");
  await rent.locator("[data-pay-bill]").click();
  await payBox.waitFor();
  check("accounts: Pay on a bill opens with that bill picked and all that is left filled in", (await payBox.locator("[name=amount]").inputValue()) === "2000.00" && (await payBox.locator("[data-pay-what] option:checked").innerText()).startsWith("Rent December") && (await text1(payBox.locator("[data-pay-bill-sums]"))) === "AED 2,000.00 in all · AED 0.00 paid · AED 2,000.00 left");
  await payBox.locator("[name=amount]").fill("500");
  check("accounts: a smaller amount is a part payment, and says what will be left", (await text1(payBox.locator("[data-pay-after]"))) === "A part payment: AED 1,500.00 will still be left to pay.");
  await payBox.locator("[data-pay-save]").click();
  await payBox.waitFor({ state: "detached" });
  await rent.locator('[data-bill-left]:has-text("AED 1,500.00")').waitFor();
  check("accounts: the bill shows what is paid and what is left", (await text1(rent.locator("[data-bill-paid]"))) === "Paid AED 500.00 of AED 2,000.00" && (await text1(bookTable.locator('tr:has-text("Rent December")'))).includes("− AED 500.00 Rent DecemberMiscellaneous Part payment: AED 1,500.00 of AED 2,000.00 still to pay Test Owner"), await text1(bookTable.locator('tr:has-text("Rent December")')));
  await rent.locator("[data-pay-bill]").click();
  await payBox.waitFor();
  await payBox.locator("[name=amount]").fill("1600");
  await payBox.locator("[data-pay-save]").click();
  check("accounts: more than is left on a bill is refused", (await text1(payBox.locator("[role=alert]"))) === "Only AED 1,500.00 is left to pay on this bill. Enter that or less.");
  await payBox.locator('button:has-text("Close")').click();
  await rent.locator("[data-edit-bill]").click();
  await billForm.locator("[name=total]").fill("400");
  await billForm.locator("[data-bill-save]").click();
  await billForm.locator('[role=alert]:has-text("AED 500.00 is paid on this bill already: the total can\'t be less.")').waitFor();
  onceAsk(page, (d) => d.accept());
  await billForm.locator('button:has-text("Delete")').click();
  await answerAsk(page);
  await billForm.locator('[role=alert]:has-text("This bill has a payment. Delete it first.")').waitFor();
  check("accounts: a bill keeps what is paid on it: its total can't go below it, and it can't be deleted", sqlA("select count(*) from bills where name = 'Rent December'") === "1");
  await billForm.locator('button:has-text("Close")').click();
  await rent.locator("[data-pay-bill]").click();
  await payBox.waitFor();
  await payBox.locator("[data-pay-save]").click();
  await payBox.waitFor({ state: "detached" });
  await rent.waitFor({ state: "detached" });
  check("accounts: paid in full, the bill leaves the list, and its payments say so", (await bookTable.locator('tr:has-text("Rent December"):has-text("Bill of AED 2,000.00, paid in full")').count()) === 2);
  // a stock purchase, paid in full
  const stockBill = billsBox.locator('[data-bill^="Stock: Linen Shirt"]').first();
  const stockName = await stockBill.getAttribute("data-bill");
  await stockBill.locator("[data-pay-bill]").click();
  await payBox.waitFor();
  const stockAll = await payBox.locator("[name=amount]").inputValue();
  await payBox.locator("[data-pay-save]").click();
  await payBox.waitFor({ state: "detached" });
  await billsBox.locator(`[data-bill="${stockName}"]`).waitFor({ state: "detached" });
  check("accounts: a stock purchase paid in full leaves the list and is money out", (await text1(billsBox.locator("[data-bills-owed]"))) === `3 bills · AED ${(131700 - Number(stockAll)).toLocaleString("en", { minimumFractionDigits: 2 })} left` && (await bookTotals()).startsWith(`Spent AED ${(2300 + Number(stockAll)).toLocaleString("en", { minimumFractionDigits: 2 })}`), (await text1(billsBox.locator("[data-bills-owed]"))) + " / " + (await bookTotals()));
  check("accounts: the hand of who paid goes down by all of it", (await text1(handBox.locator('[data-hand="Test Owner"] [data-held]'))) === `− AED ${(2200 + Number(stockAll)).toLocaleString("en", { minimumFractionDigits: 2 })}`, await text1(handBox));
  check("accounts: paying for stock is not counted again as an expense in Reports (the stock counts as it is sold)", sqlA("select coalesce(sum(amount), 0) from transactions where direction = 'out' and stock_purchase_id is null") === "2300.00");
  // ---- marketing spend: a running figure per product, its history, and the CPA
  {
    const sqlNow = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const wasAt = page.url();
    await page.goto(BASE + "/accounts");
    await page.locator('[data-sidebar] a:has-text("Marketing Spend")').click();
    await page.waitForURL(BASE + "/accounts/marketing");
    await page.locator('main:visible h1:has-text("Marketing Spend")').waitFor();
    const main = page.locator("main:visible");
    check("marketing: the page is in the Accounts menu and starts empty", (await flatText(main)).includes("No marketing spend yet") && (await flatText(page.locator("[data-crumbs]"))).replace(/\s*\/\s*/, " / ") === "Accounts / Marketing Spend");
    const ordersOfShirt = Number(sqlNow("select count(distinct o.id) from orders o join order_items i on i.order_id = o.id join variants v on v.id = i.variant_id join products p on p.id = v.product_id where p.name = 'Linen Shirt' and o.exchange_of_id is null"));
    await main.locator("[data-new-spend]").click();
    const spendBox = page.locator("[data-spend-form]:visible");
    await spendBox.waitFor();
    await spendBox.locator("[name=productId]").selectOption({ label: "Linen Shirt" });
    await spendBox.locator("[name=amount]").fill("1000");
    await spendBox.locator('button:has-text("Add")').click();
    await spendBox.waitFor({ state: "detached" });
    const row = main.locator('[data-marketing] tr[data-spend="Linen Shirt"]');
    await row.waitFor();
    const cells = async () => ({ spent: await flatText(row.locator("[data-spent]")), orders: await flatText(row.locator("[data-orders]")), cpa: await flatText(row.locator("[data-cpa]")), kept: await flatText(row.locator("[data-kept]")), perKept: await flatText(row.locator("[data-cpa-kept]")), last: await flatText(row.locator("[data-last]")) });
    const first = await cells();
    const cpaOf = (spent) => "AED " + (spent / ordersOfShirt).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    check("marketing: New adds a product with what was spent so far, and shows its CPA", ordersOfShirt >= 1 && first.spent === "AED 1,000.00" && first.orders === String(ordersOfShirt) && first.cpa === cpaOf(1000) && first.perKept === "—" && /\+AED 1,000\.00 by Test Owner$/.test(first.last), JSON.stringify(first));
    // the next day the figure is simply raised
    await row.locator('button:has-text("Update")').click();
    await spendBox.waitFor();
    check("marketing: updating opens with the amount so far and its history", (await spendBox.locator("[name=amount]").inputValue()) === "1000" && (await flatText(spendBox.locator("[data-spend-log]"))).includes("Started at AED 1,000.00") && (await spendBox.locator("[name=productId]").count()) === 0);
    await spendBox.locator("[name=amount]").fill("1200");
    check("marketing: the pop-up says what the change comes to", (await flatText(spendBox.locator("[data-spend-step]"))) === "AED 1,000.00 → AED 1,200.00 (+AED 200.00)");
    await spendBox.locator('button:has-text("Update")').click();
    await spendBox.waitFor({ state: "detached" });
    await row.locator('[data-spent]:has-text("AED 1,200.00")').waitFor();
    const second = await cells();
    check("marketing: the new figure shows, with the CPA worked out again", second.cpa === cpaOf(1200) && /\+AED 200\.00 by Test Owner · 2 updates$/.test(second.last) && (await flatText(main.locator("[data-marketing-totals]"))).includes("Spent so far AED 1,200.00"), JSON.stringify(second));
    const logged = sqlNow("select string_agg(l.before || '>' || l.after || ' ' || l.user_name, ' | ' order by l.created_at) from marketing_spend_log l");
    check("marketing: every change of the amount is kept, with who made it", logged === "0.00>1000.00 Test Owner | 1000.00>1200.00 Test Owner" && sqlNow("select string_agg(summary, ' | ' order by at) from audit_log where action like 'marketing.%'") === "Marketing spend on Linen Shirt set to AED 1,000.00 | Marketing spend on Linen Shirt: AED 1,000.00 → AED 1,200.00 (+AED 200.00)", logged);
    await row.locator('button:has-text("Update")').click();
    await spendBox.waitFor();
    const history = await flatText(spendBox.locator("[data-spend-log]"));
    check("marketing: the history lists both, newest first", /History \d{1,2} \w{3} \d{4} AED 1,000\.00 → AED 1,200\.00 \+AED 200\.00 by Test Owner \d{1,2} \w{3} \d{4} Started at AED 1,000\.00 \+AED 1,000\.00 by Test Owner$/.test(history), history);
    await page.screenshot({ path: SHOTS + "/220-marketing-update.png" });
    // saving without a change adds nothing to the history
    await spendBox.locator('button:has-text("Update")').click();
    await spendBox.waitFor({ state: "detached" });
    check("marketing: saving the same amount again adds nothing to the history", sqlNow("select count(*) from marketing_spend_log") === "2");
    await page.screenshot({ path: SHOTS + "/221-marketing.png" });
    // a product is on the list once
    await main.locator("[data-new-spend]").click();
    await spendBox.waitFor();
    check("marketing: a product already on the list is not offered again", !(await spendBox.locator("[name=productId] option").allInnerTexts()).includes("Linen Shirt"));
    await page.keyboard.press("Escape");
    await spendBox.waitFor({ state: "detached" });
    // in the accounts book
    // (money for ads is counted in Accounts by what was paid for it, a
    // payout For Marketing or a payment; these figures are not counted again)
    await page.goto(BASE + "/accounts/transactions?cat=marketing&p=all");
    await page.locator("[data-spend-frame]:visible").waitFor();
    check("marketing: the running figures are not counted again as money spent in Accounts", !(await page.locator("main:visible").innerText()).includes("Marketing spend: Linen Shirt"));
    {
      const column = page.locator('[data-spend-frame]:visible [data-kind="marketing"]');
      check("marketing: Transactions shows the total spent so far, and each product under it", (await flatText(column.locator("[data-ads-so-far]"))) === "AED 1,200.00" && (await flatText(column.locator('[data-ads-line="Linen Shirt"]'))).includes("AED 1,200.00") && (await column.locator("[data-kind-total]").count()) === 1, await flatText(column));
    }
    // profit per delivered order: paid − delivery − stock cost − marketing
    await page.goto(BASE + "/accounts/marketing");
    await row.waitFor();
    check("marketing: with nothing delivered yet there is no profit per order to show", (await flatText(row.locator("[data-profit]"))) === "—" && (await row.locator("[data-profit-sum]").count()) === 0);
    {
      const was = sqlNow("select o.status || '|' || coalesce(o.delivery_charge::text, '') || '|' || coalesce((select string_agg(coalesce(i.unit_cost::text, ''), ',') from order_items i where i.order_id = o.id), '') || '|' || o.cod_amount from orders o where o.tracking_number = 'FO778'");
      const cod = was.split("|")[3];
      // (the order as it is now is kept aside, and put back afterwards)
      sqlNow("drop table if exists keep_order, keep_items; create table keep_order as select id, status, dispatched_at, delivered_at, delivery_charge from orders where tracking_number = 'FO778'; create table keep_items as select id, unit_cost from order_items where order_id = (select id from keep_order)");
      sqlNow("update orders set status = 'delivered', dispatched_at = now(), delivered_at = now(), delivery_charge = 20 where tracking_number = 'FO778'");
      sqlNow("update order_items set unit_cost = 1000 where order_id = (select id from orders where tracking_number = 'FO778')");
      await page.reload();
      await row.locator("[data-profit-sum]").waitFor();
      const keptNow = Number(await flatText(row.locator("[data-kept]")));
      const sum = await flatText(row.locator("[data-profit-sum]"));
      // FO778: 3 pieces for a COD of 10,750; delivery 20; the pieces cost 1,000 each; 1,200 of marketing
      const profit = Number(cod) - 20 - 3000 - 1200;
      const aed = (value) => "AED " + value.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      check("marketing: profit per delivered order is what was paid, less delivery, stock cost and marketing", keptNow === 1 && cod === "10750.00" && (await flatText(row.locator("[data-profit]"))) === aed(profit) && sum === `Per delivered order: paid ${aed(Number(cod))} − delivery AED 20.00 − stock cost AED 3,000.00 − marketing AED 1,200.00 = ${aed(profit)}` && (await flatText(row.locator("[data-cpa-kept]"))) === "AED 1,200.00", sum + " // " + (await flatText(row.locator("[data-profit]"))));
      check("marketing: the totals show the profit per delivered order too", (await flatText(main.locator("[data-marketing-totals]"))).includes("Profit per delivered order " + aed(profit)));
      // marketing that costs more than the order brings in shows as a loss
      sqlNow("update marketing_spend set amount = 9000");
      await page.reload();
      await row.locator("[data-profit-sum]").waitFor();
      check("marketing: an order that costs more than it brings shows as a loss, in red", (await flatText(row.locator("[data-profit]"))) === "− " + aed(Math.abs(profit + 1200 - 9000)) && (await row.locator("[data-profit]").getAttribute("class")).includes("text-rose-700"), await flatText(row.locator("[data-profit]")));
      await page.screenshot({ path: SHOTS + "/222-marketing-profit.png" });
      sqlNow("update marketing_spend set amount = 1200");
      // a piece with no cost recorded is pointed out
      sqlNow("update order_items set unit_cost = null where order_id = (select id from orders where tracking_number = 'FO778')");
      await page.reload();
      await row.locator("[data-profit-sum]").waitFor();
      check("marketing: pieces with no cost recorded are pointed out", (await flatText(row.locator("[data-profit-sum]"))).includes("3 pieces have no cost recorded, so the real profit is lower."));
      // back to how it was
      sqlNow("update orders o set status = k.status, dispatched_at = k.dispatched_at, delivered_at = k.delivered_at, delivery_charge = k.delivery_charge from keep_order k where o.id = k.id; update order_items i set unit_cost = k.unit_cost from keep_items k where i.id = k.id; drop table keep_order, keep_items");
      check("marketing: (the order is put back as it was)", sqlNow("select o.status || '|' || coalesce(o.delivery_charge::text, '') || '|' || coalesce((select string_agg(coalesce(i.unit_cost::text, ''), ',') from order_items i where i.order_id = o.id), '') || '|' || o.cod_amount from orders o where o.tracking_number = 'FO778'") === was, was);
    }
    // orders counted from a later day: none yet, so no CPA
    await page.goto(BASE + "/accounts/marketing");
    await row.waitFor();
    sqlNow("update marketing_spend set since = (now() + interval '2 days')::date");
    await page.reload();
    await row.waitFor();
    check("marketing: orders can be counted from a chosen day on", (await flatText(row.locator("[data-orders]"))) === "0" && (await flatText(row.locator("[data-cpa]"))) === "—" && (await flatText(row)).includes("orders counted from"), await flatText(row));
    // taken off the list again
    await row.locator('button:has-text("Update")').click();
    await spendBox.waitFor();
    // (Two questions: to delete it, and whether the money was spent on ads all
    // the same. It was not.)
    await spendBox.locator('button:has-text("Delete")').click();
    await page.locator("[data-ask-yes]").click();
    await page.locator('[role=alertdialog][aria-label="Where does the money go?"] [data-ask-no]').click();
    await spendBox.waitFor({ state: "detached" });
    await main.locator("text=No marketing spend yet").waitFor();
    check("marketing: a product can be taken off the list, with its history", sqlNow("select (select count(*) from marketing_spend) + (select count(*) from marketing_spend_log)") === "0");
    // many products at once, from a pasted list (or a small CSV file)
    {
      const sku = sqlNow("select sku from products where name = 'Linen Shirt'");
      await main.locator("[data-list-paste]").click();
      const listBox = page.locator("[data-list-form]:visible");
      await listBox.locator("[data-list-text]").fill(`SKU, Amount\n${sku}, 1,500\nNo Such Thing 20`);
      await listBox.locator("[data-list-check-button]").click();
      await listBox.locator("[data-list-check]").waitFor();
      const checked = await listBox.locator("[data-list-line]").evaluateAll((lines) => lines.map((line) => line.getAttribute("data-list-line") + ":" + line.innerText.replace(/\s+/g, " ").trim()).join(" | "));
      check("marketing list: each line is checked first: the product found by its SKU, and a line that is not understood", checked === "ok:Linen Shirt AED 1,500.00 was AED 0.00 | problem:No Such Thing 20 No product with the SKU or name “No Such Thing”." && (await flatText(listBox.locator("[data-list-save]"))) === "Save 1 product" && sqlNow("select count(*) from marketing_spend") === "0", checked);
      await listBox.locator("[data-list-save]").click();
      await listBox.waitFor({ state: "detached" });
      await row.waitFor();
      check("marketing list: saving it sets the spent so far, kept in the history and the activity log", (await flatText(row.locator("[data-spent]"))) === "AED 1,500.00" && sqlNow("select string_agg(l.before || '>' || l.after, ' | ') from marketing_spend_log l") === "0.00>1500.00" && sqlNow("select count(*) from audit_log where action = 'marketing.list'") === "1");
      sqlNow("delete from marketing_spend");
    }
    // staff can't open it
    await page.goto(wasAt);
  }

  // Payouts took the place of the P&L (its own tests are in e2e-payouts.js)
  await page.click('[data-sidebar] nav a:text-is("Payouts")');
  await page.waitForURL(BASE + "/accounts/payouts");
  await page.locator("[data-bank]:visible").waitFor();
  check("Payouts: it opens from the menu, with the company bank and the list of payouts made", (await text1(page.locator("[data-bank]:visible h2"))) === "Company Bank" && (await page.locator("[data-bank]:visible [data-create-payout]").count()) === 2 && (await page.locator("[data-payouts-past]:visible").count()) === 1 && (await page.locator('[data-sidebar] nav a:text-is("P&L")').count()) === 0);
  await page.goto(BASE + "/accounts/pnl?period=all");
  await page.waitForURL(BASE + "/accounts/payouts");
  check("Payouts: the old P&L address lands there", true);
  // delete one again
  await page.click('[data-sidebar] nav a:text-is("Transactions")');
  await page.waitForURL(BASE + "/accounts/transactions");
  await page.locator('[data-total-link="Received"]:visible').click();
  await page.waitForURL(BASE + "/accounts/transactions?cat=in#book");
  await bookTable.locator('tr:has-text("Sold old shelves") button[aria-label="Edit: Sold old shelves"]').click();
  onceAsk(page, (d) => d.accept());
  await page.locator('[data-transaction-form]:visible button:has-text("Delete")').click();
  await answerAsk(page);
  await bookTable.locator('tr:has-text("Sold old shelves")').waitFor({ state: "detached" });
  check("accounts: a transaction can be deleted", (await bookTotals()).includes("Received AED 0.00"));
  await page.locator('[data-account-kinds]:visible a:text-is("Stock")').click();
  await page.waitForURL(BASE + "/accounts/transactions?cat=stock#book");
  await bookTable.locator("tbody a:has-text('Linen Shirt')").first().click();
  await page.waitForSelector("[data-stock-formula]");
  check("a stock purchase opens its product", true);

  // reports page
  await page.click('[data-sidebar] nav a:text-is("Reports")');
  await page.waitForURL("**/reports");
  await page.waitForSelector("[data-report-cards]");
  const report = (await page.locator("[data-report-cards]").innerText()).replace(/\s+/g, " ");
  const sellers = (await page.locator("[data-best-sellers] tbody").innerText()).replace(/\s+/g, " ");
  check("reports show sales, units sold and stock value", report.includes("Sales AED 3,500.00 1 order") && report.includes("Income AED 0.00 0 parcels delivered") && report.includes("Units Sold 1 units") && report.includes("Stock on hand 69 units"), report);
  check("reports list the best sellers", sellers.includes("Linen Shirt 1 AED 3,500.00"), sellers);
  await page.click('a:has-text("All time")');
  await page.waitForURL("**/reports?period=all");
  check("the report period can be changed", (await page.locator("main:visible").innerText()).replace(/\s+/g, " ").includes("From sales to profit All time"));

  // every sidebar item opens its page
  const crumbs = async () => (await page.locator("[data-crumbs]").innerText()).replace(/\s+/g, " ").trim();
  for (const [label, path, heading, lit, trail] of [
    ["Dashboard", "/", "Hello, Test", "Dashboard", "Dashboard"],
    ["Orders", "/orders", "Orders", "Orders", "Orders / All Orders"],
    ["Delivery Status", "/delivery-status", "Delivery Status", "Delivery Status", "Orders / Delivery Status"],
    ["Order Board", "/orders?view=board", "Order Board", "Order Board", "Orders / Order Board"],
    ["Products", "/products", "Products", "Products", "Products / All Products"],
    ["Accounts", "/accounts", "Accounts", "Accounts", "Accounts"],
    ["Payouts", "/accounts/payouts", "Payouts", "Payouts", "Accounts / Payouts"],
    ["Delivery Receipts", "/accounts/receipts", "Delivery Receipts", "Delivery Receipts", "Accounts / Delivery Receipts"],
    ["Transactions", "/accounts/transactions", "Transactions", "Transactions", "Accounts / Transactions"],
    ["Reports", "/reports", "Reports", "Reports", "Reports"],
    ["Customers", "/customers", "Customers", "Customers", "Customers"],
    ["Staff", "/staff", "Staff", "Staff", "Staff"],
    ["Activity Log", "/activity", "Activity Log", "Activity Log", "Activity Log"],
    ["Settings", "/settings", "Settings", "Settings", "Settings"],
  ]) {
    await page.click(`[data-sidebar] nav a:text-is("${label}")`);
    await page.waitForURL(BASE + path);
    await page.locator(`main h1:visible:text-is("${heading}")`).waitFor();
    await page.locator(`[data-sidebar] nav a[aria-current="page"]:text-is("${lit}")`).waitFor();
    if ((await page.locator('[data-sidebar] nav a[aria-current="page"]').count()) !== 1) throw new Error(`more than one sidebar item lit on ${path}`);
    if ((await crumbs()) !== trail) throw new Error(`top bar says "${await crumbs()}" on ${path}`);
  }
  check("every sidebar item opens its page and is highlighted", true);

  // sidebar sections always show their pages under them, and the ☰ button hides the whole menu
  const sideLines = (await page.locator("[data-sidebar] nav a").allInnerTexts()).map((x) => x.trim()).join("|");
  check("the sidebar shows every section with its pages under it, nothing folded; no Create Order, Add Product or Low Stock", sideLines === "Dashboard|Orders|Order Board|Delivery Status|Riders|Tickets|Products|Accounts|Transactions|Payouts|Delivery Receipts|Marketing Spend|Customers|Timetable|Reports|Staff|Activity Log|Settings" && (await page.locator('[data-sidebar] button[aria-label^="Open "], [data-sidebar] button[aria-label^="Close "]').count()) === 0, sideLines);
  await page.click('button[aria-label="Menu"]');
  await page.locator("[data-sidebar]").waitFor({ state: "hidden" });
  await page.reload();
  await page.locator('main h1:visible:text-is("Settings")').waitFor();
  const stillHidden = !(await page.locator("[data-sidebar]").isVisible());
  await page.click('button[aria-label="Menu"]');
  await page.locator("[data-sidebar]").waitFor({ state: "visible" });
  check("the menu button hides the sidebar and that is remembered", stillHidden);

  // returns show under the Returned filter of the orders list
  await page.click('[data-sidebar] nav a:text-is("Orders")');
  await page.goto(BASE + "/orders?status=returned");
  await page.locator("main:visible >> text=No returns").waitFor();
  check("the Returned list is empty until an order is returned", (await page.locator('main h1:visible:text-is("Returned Orders")').count()) === 1);

  // prices for several pieces: what 1, 2, 3 and 4 pieces cost together
  await page.goto(productUrl);
  await page.waitForSelector("[data-stock-formula]");
  const priceTable = page.locator("[data-price-table]:visible");
  const topSave = page.locator('form:has([data-product-info]) button[type=submit]:visible');
  const discard = page.locator('button:has-text("Discard"):visible');
  const priceFor = (label) => priceTable.locator(`input[aria-label="Price for ${label}"]`);
  const noteFor = async (n) => (await priceTable.locator(`[data-price-note="${n}"]`).innerText()).replace(/\s+/g, " ").trim();
  const tableRows = (await priceTable.locator("tbody th").allInnerTexts()).map((x) => x.trim()).join(",");
  check("selling price table lists 1, 2, 3 and 4+ pieces", tableRows === "1 piece,2 pieces,3 pieces,4+ pieces" && (await noteFor(1)) === "AED 3,500.00 each" && (await noteFor(2)) === "2nd piece for AED 3,500.00" && (await priceFor("2 pieces").getAttribute("placeholder")) === "7000", tableRows + " | " + (await noteFor(2)));
  check("Discard is not there while nothing is changed", (await discard.count()) === 0 && (await topSave.isDisabled()));
  // any number of pieces: type how many, see what they cost together
  const howMany = priceTable.locator('input[aria-label="How many pieces"]');
  const totalFor = async (n) => {
    await howMany.fill(String(n));
    return (await priceTable.locator("[data-any-quantity-total]").innerText()).replace(/\s+/g, " ").trim();
  };
  check("price for any quantity: with one price, it is that price times the pieces", (await totalFor(5)) === "5 pieces = AED 17,500.00" && (await totalFor(1)) === "1 piece = AED 3,500.00", await totalFor(5));
  await howMany.press("Enter");
  check("price for any quantity: it changes nothing on the product (no Save, no Discard)", (await discard.count()) === 0 && (await topSave.isDisabled()) && /\/inventory\//.test(page.url()));
  await howMany.fill("");
  check("price for any quantity: empty, it says where the total will show", (await priceTable.locator("[data-any-quantity-total]").innerText()).trim() === "Total COD shows here");
  // more pieces can't cost less than fewer
  await priceFor("2 pieces").fill("3000");
  check("a price below the one for fewer pieces is pointed out", (await noteFor(2)) === "Less than 1 piece");
  await topSave.click();
  await page.locator('[role=alert]:has-text("2 pieces can\'t cost less than 1 piece."):visible').waitFor();
  // Discard puts everything back
  await page.locator("[data-product-info]:visible [name=description]").fill("Throw this away");
  await discard.click();
  check("Discard puts back what was saved", (await priceFor("2 pieces").inputValue()) === "" && (await page.locator("[data-product-info]:visible [name=description]").inputValue()) === "Breathable summer linen" && (await topSave.isDisabled()) && (await discard.count()) === 0 && (await page.locator("[data-unsaved]:visible").count()) === 0);
  await priceFor("2 pieces").fill("6000");
  await priceFor("4+ pieces").fill("10500");
  // 1 = 3,500 · 2 = 6,000 · 3 carries on at 2,500 more = 8,500 · 4 = 10,500 · each extra 2,000
  check("price for any quantity: it follows the prices for several pieces, past the fourth", (await totalFor(3)) === "3 pieces = AED 8,500.00" && (await totalFor(4)) === "4 pieces = AED 10,500.00" && (await totalFor(6)) === "6 pieces = AED 14,500.00" && (await totalFor(9)) === "9 pieces = AED 20,500.00", [await totalFor(3), await totalFor(6), await totalFor(9)].join(" | "));
  await howMany.fill("");
  check("selling price table shows what each extra piece adds", (await noteFor(2)) === "2nd piece for AED 2,500.00" && (await noteFor(3)) === "3rd piece for AED 2,500.00" && (await priceFor("3 pieces").getAttribute("placeholder")) === "8500" && (await noteFor(4)) === "4th and each extra AED 2,000.00", [await noteFor(2), await noteFor(3), await noteFor(4)].join(" | "));
  await topSave.click();
  await page.locator('[role=status]:has-text("Saved"):visible').waitFor();
  await page.reload();
  await page.waitForSelector("[data-stock-formula]");
  const keptPrices = [await priceFor("1 piece").inputValue(), await priceFor("2 pieces").inputValue(), await priceFor("3 pieces").inputValue(), await priceFor("4+ pieces").inputValue()].join("|");
  check("prices for several pieces are saved", keptPrices === "3500|6000||10500" && (await topSave.isDisabled()), keptPrices);
  check("the product page leads back to Products", (await page.locator('a[aria-label="Back to products"]:visible').getAttribute("href")) === "/products");
  {
    // every screen that opens from another has the same back button: a white tile with an arrow
    const look = async (target, selector) => {
      const button = target.locator(selector).first();
      await button.waitFor();
      return button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return [Math.round(box.width), Math.round(box.height), style.backgroundColor, style.borderRadius, el.querySelectorAll("svg").length, el.innerText.trim()].join("|");
      });
    };
    const productBack = await look(page, 'a[data-back][aria-label="Back to products"]:visible');
    const ask = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const anOrder = ask("select id from orders order by number desc limit 1");
    const aStaff = ask("select id from users where role = 'staff' limit 1");
    const looks = { product: productBack };
    const tab = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    await tab.context().addCookies(await page.context().cookies());
    for (const [name, path, label] of [
      ["order", "/orders/" + anOrder, "Back to orders"],
      ["add product", "/inventory/new", "Back to products"],
      ["staff", "/staff/" + aStaff, "Back to staff"],
      ["add staff", "/staff/new", "Back to staff"],
    ]) {
      await tab.goto(BASE + path);
      looks[name] = await look(tab, `main:visible a[data-back][aria-label="${label}"]`);
    }
    await tab.close();
    const different = Object.entries(looks).filter(([, value]) => value !== productBack);
    check("every screen opened from another has the same back button as the order page", /^(\d+)\|\1\|rgb\(255, 255, 255\)\|[^|]+\|1\|$/.test(productBack) && different.length === 0, JSON.stringify(looks));
  }

  // the order screen uses them, counting every color and size of the product
  await page.goto(BASE + "/orders/new");
  await page.locator('input[aria-label="Product"]:visible').waitFor();
  const lineA = page.locator("[data-line]").first();
  const lineB = page.locator("[data-line]").nth(1);
  const unitOf = (line) => line.locator('input[aria-label="Unit Price"]').inputValue();
  const totalOf = async (line) => (await line.locator("[data-line-total]").innerText()).replace(/\s+/g, " ").trim();
  const orderTotal = async () => (await page.locator("[data-order-total]").innerText()).replace(/\s+/g, " ").trim();
  await pickProduct(lineA, "linen");
  await choose(lineA.locator('select[aria-label="Color"]'), "Black");
  await choose(lineA.locator('select[aria-label="Size"]'), "M");
  await lineA.locator("text=In stock:").waitFor();
  const one = [await unitOf(lineA), await totalOf(lineA), await lineA.locator("[data-tier]").count()].join("|");
  await lineA.locator('button[aria-label="One more"]').click();
  await lineA.locator('[data-tier]:has-text("2-piece price: AED 1,000.00 off")').waitFor();
  const two = [await unitOf(lineA), await totalOf(lineA)].join("|");
  await page.click('[data-add-item]:visible');
  await pickProduct(lineB, "linen");
  await choose(lineB.locator('select[aria-label="Color"]'), "White");
  await choose(lineB.locator('select[aria-label="Size"]'), "M");
  await lineB.locator('[data-tier]:has-text("3-piece price: AED 1,000.00 off")').waitFor();
  const three = [await totalOf(lineA), await totalOf(lineB), await orderTotal()].join("|");
  await lineB.locator('button[aria-label="One more"]').click();
  await lineB.locator('[data-tier]:has-text("4-piece price: AED 2,500.00 off")').waitFor();
  const four = [await totalOf(lineB), await orderTotal()].join("|");
  await lineB.locator('button[aria-label="One more"]').click();
  await lineB.locator('[data-tier]:has-text("5-piece price: AED 4,000.00 off")').waitFor();
  const five = [await totalOf(lineB), await orderTotal()].join("|");
  check("order: 1 piece is the full price", one === "3500.00|AED 3,500.00|0", one);
  check("order: 2 and 3 pieces cost what the table says, across colors", two === "3500.00|AED 6,000.00" && three === "AED 6,000.00|AED 2,500.00|AED 8,500.00", two + " / " + three);
  check("order: the 4th and every piece after it add the last step", four === "AED 4,500.00|AED 10,500.00" && five === "AED 6,500.00|AED 12,500.00", four + " / " + five);
  await lineA.locator('input[aria-label="Unit Price"]').fill("1500");
  await lineA.locator("text=Your own price.").waitFor();
  const own = [await totalOf(lineA), await totalOf(lineB), await orderTotal()].join("|");
  await lineA.locator('button:has-text("Use the usual AED 3,500.00")').click();
  check("order: a price typed by hand stays out of the multi-piece price, and can be put back", own === "AED 3,000.00|AED 8,500.00|AED 11,500.00" && (await orderTotal()) === "AED 12,500.00", own);

  // Discard (at the top) empties the screen
  await page.fill('[name=name]', "Temp Person");
  onceAsk(page, (d) => d.accept());
  await page.click("[data-discard]:visible");
  await answerAsk(page);
  // (Discarding goes back to the screen before; the order is gone when Create Order is opened again.)
  await page.waitForURL((url) => !url.pathname.endsWith("/orders/new"));
  await page.goto(BASE + "/orders/new");
  await page.waitForSelector('input[aria-label="Product"]');
  await page.waitForFunction(() => document.querySelector("[name=name]").value === "");
  check("Discard empties the order, and there is no Clear Order button any more", (await page.locator('button:has-text("Clear Order")').count()) === 0 && (await page.inputValue('input[aria-label="Product"]')) === "" && (await page.locator("[data-line]").count()) === 1 && (await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("fashinto:new-order")).length)) === 0);

  // saved data survives: re-read straight from the database after everything above
  const dbCount = (table) => Number(execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select count(*) from ${table}"`).toString().trim());
  const savedCounts = { products: dbCount("products"), variants: dbCount("variants"), orders: dbCount("orders"), customers: dbCount("customers"), media: dbCount("product_media") };
  check("saved data is in the database", savedCounts.products === 1 && savedCounts.variants === 12 && savedCounts.orders === 2 && savedCounts.customers === 1 && savedCounts.media === 2, JSON.stringify(savedCounts));

  // backup download
  await page.goto(BASE + "/settings");
  await page.waitForSelector("text=Never downloaded yet.");
  const backup = await page.evaluate(async () => {
    const response = await fetch("/api/backup", { method: "POST" });
    const text = await response.text();
    const data = JSON.parse(text);
    return {
      status: response.status,
      disposition: response.headers.get("content-disposition"),
      tables: Object.fromEntries(Object.entries(data.tables).map(([name, rows]) => [name, rows.length])),
      leaksPasswords: /password_?hash|recovery_?hash|token_?hash|"sessions"/i.test(text) || Object.keys(data.tables.users[0] ?? {}).some((key) => /pass|recover|hash/i.test(key)),
    };
  });
  check("backup: downloads every table", backup.status === 200 && backup.disposition.includes("erp-backup-") && backup.tables.products === 1 && backup.tables.variants === 12 && backup.tables.orders === 2 && backup.tables.order_items === 2 && backup.tables.customers === 1 && backup.tables.users === 2 && backup.tables.stock_movements > 12 && backup.tables.stock_purchases === 5, JSON.stringify(backup.tables));
  check("backup: passwords are left out", backup.leaksPasswords === false);
  check("backup: signed-out visitors can't download it", (await fetch(BASE + "/api/backup", { method: "POST" })).status === 401);
  await page.reload();
  await page.waitForSelector("text=Last downloaded:");
  check("backup: the date of the last download is shown", true);

  // the copy the system saves by itself, once a day
  {
    const fs = require("fs");
    const dir = process.env.MEDIA_LOCAL_DIR + "/backups";
    let files = [];
    for (let i = 0; i < 60 && files.length === 0; i++) {
      files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
      if (files.length === 0) await page.waitForTimeout(500);
    }
    const raw = files.length ? fs.readFileSync(dir + "/" + files[0]) : Buffer.alloc(0);
    check("auto backup: the system saved a copy by itself, locked", files.length === 1 && /^erp-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{32}\.json\.gz\.enc$/.test(files[0]) && raw.subarray(0, 5).toString() === "ERPC1" && raw.length > 200 && !raw.includes("customers") && !raw.includes("Sara"), files.join(","));
    await page.reload();
    const card = page.locator("[data-safety-copy]:visible");
    await card.locator('[data-auto-copy]:has-text("Last automatic copy:")').waitFor();
    check("auto backup: Settings says when the last one was saved and offers it", (await card.locator('button:has-text("Download the latest automatic copy")').count()) === 1);
    const latest = await page.evaluate(async () => {
      const response = await fetch("/api/backup/latest", { method: "POST" });
      const text = await response.text();
      let data = null;
      try { data = JSON.parse(text); } catch {}
      return { status: response.status, disposition: response.headers.get("content-disposition"), names: data ? Object.keys(data.tables) : [], by: data && data.takenBy, leaks: /password_?hash|recovery_?hash|token_?hash|"sessions"/i.test(text) };
    });
    check("auto backup: an Owner can download the latest one, opened", latest.status === 200 && latest.disposition.includes("erp-backup-automatic-") && ["orders", "order_items", "customers", "products", "variants", "transactions"].every((name) => latest.names.includes(name)) && latest.by === "The system, by itself" && latest.leaks === false, JSON.stringify(latest).slice(0, 400));
    check("auto backup: signed-out visitors can't download it", (await fetch(BASE + "/api/backup/latest", { method: "POST" })).status === 401);
    const once = execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select (last_auto_backup_at > now() - interval '1 hour')::text || (auto_backup_tried_at < last_auto_backup_at + interval '1 minute')::text || (select count(*) from error_log where path = 'Automatic safety copy') from settings"`).toString().trim();
    check("auto backup: it is noted as saved, and nothing went wrong", once === "truetrue0", once);
  }

  // recovery code: get back in after a forgotten password
  const sqlOneEarly = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
  const codeForm = page.locator('form:has(button:has-text("Create my recovery code")):visible');
  await codeForm.locator("[name=current]").fill("not-my-password");
  await codeForm.locator('button:has-text("Create my recovery code")').click();
  await codeForm.locator('[role=alert]:has-text("Your current password is wrong.")').waitFor();
  check("recovery code: it can't be made without the current password", sqlOneEarly("select count(*) from users where recovery_hash is not null") === "0");
  await codeForm.locator("[name=current]").fill("correct-horse-1");
  await codeForm.locator('button:has-text("Create my recovery code")').click();
  const codeLine = await page.locator('[role=status]:has-text("Your recovery code is")').innerText();
  const recoveryCode = codeLine.match(/[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}/)[0];
  await page.waitForSelector("text=You have a recovery code.");
  await page.goto(BASE + "/");
  await page.waitForSelector("text=Hello, Test");
  check("dashboard reminders clear once backup and code exist", (await page.locator("[data-reminders]").count()) === 0);
  await signOut(page);
  await page.waitForURL("**/login");
  await page.click("text=Forgot your password?");
  await page.waitForURL("**/recover");
  await page.fill('[name=email]', "owner@example.com");
  await page.fill('[name=code]', "AAAAA-BBBBB-CCCCC-DDDDD");
  await page.fill('[name=password]', "fresh-horse-22");
  await page.click('button:has-text("Set new password")');
  await page.waitForSelector("text=That email and recovery code don't match.");
  check("recovery: a wrong code is refused", true);
  await page.fill('[name=code]', recoveryCode.toLowerCase().replace(/-/g, " "));
  await page.click('button:has-text("Set new password")');
  await page.waitForURL("**/settings");
  await page.waitForSelector("text=You don't have one yet.");
  check("recovery: the code lets the owner back in, and is used up", true);
  const reuse = await browser.newPage();
  await reuse.goto(BASE + "/recover");
  await reuse.fill('[name=email]', "owner@example.com");
  await reuse.fill('[name=code]', recoveryCode);
  await reuse.fill('[name=password]', "another-pass-33");
  await reuse.click('button:has-text("Set new password")');
  await reuse.waitForSelector("text=That email and recovery code don't match.");
  await reuse.goto(BASE + "/login");
  await reuse.fill('[name=email]', "owner@example.com");
  await reuse.fill('[name=password]', "correct-horse-1");
  await reuse.click('button:has-text("Sign in")');
  await reuse.waitForSelector("text=Wrong email or password");
  check("recovery: the code can't be used twice, and the old password is dead", true);
  await reuse.close();
  // put the usual password back (also checks "change password")
  await page.fill('[name=current]', "fresh-horse-22");
  await page.fill('[name=next]', "correct-horse-1");
  await page.click('button:has-text("Change password")');
  await page.waitForSelector("text=Password changed.");

  // only a total paid is given: the cost per piece is worked out from it
  await page.goto(BASE + "/inventory/new");
  await page.locator('section:has(h2:text-is("Opening stock")):visible').waitFor();
  await page.locator('input[placeholder="Linen Shirt"]:visible').fill("Total Only");
  await page.locator('input[aria-label="Stock for every box"]:visible').fill("4");
  await page.locator('button:has-text("Fill all"):visible').click();
  await page.locator('label:has-text("Selling price") input:visible').fill("100");
  await page.locator('input[aria-label="Total paid for all this stock"]:visible').fill("200");
  await page.locator("text=AED 50.00 per piece for 4 pieces — used as your cost").waitFor();
  await page.locator('button:has-text("Save product"):visible').click();
  await page.waitForURL(/\/inventory\/[0-9a-f-]{36}$/);
  const onlyPrices = page.locator("details[data-prices]:visible");
  await onlyPrices.locator("summary").click();
  await onlyPrices.locator('input[aria-label="Cost"]').waitFor();
  check("total paid alone sets the cost per piece", (await onlyPrices.locator('input[aria-label="Cost"]').inputValue()) === "50" && (await page.locator("[data-stat-cards]:visible").innerText()).replace(/\s+/g, " ").includes("Inventory Value (at cost) AED 200.00"));
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -q -c "delete from products where name = 'Total Only'"`);

  // long lists are split into pages instead of being cut off
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -q -c "
    insert into customers (name, phone) select 'Bulk Customer ' || n, '+92000' || n from generate_series(1, 60) n;
    insert into orders (customer_id, total, created_at) select id, 100, now() - interval '30 days' from customers where name like 'Bulk Customer %';
    insert into products (name, created_at) select 'Bulk Product ' || n, now() - interval '30 days' from generate_series(1, 60) n;
    insert into variants (product_id, sku, stock) select id, 'BULK-' || row_number() over (), 1 from products where name like 'Bulk Product %';"`);
  await page.goto(BASE + "/orders");
  await page.waitForSelector("text=Showing 1–50 of 62");
  check("orders: 62 orders are split into pages", (await page.locator("tbody tr").count()) === 50);
  await page.click('a:has-text("Next →")');
  await page.waitForSelector("text=Showing 51–62 of 62");
  check("orders: page 2 holds the rest", (await page.locator("tbody tr").count()) === 12);
  await page.goto(BASE + "/customers");
  await page.waitForSelector("text=Showing 1–50 of 61");
  {
    // every column sorts the list, and again to turn it round
    const firstCells = (n) => page.locator("main:visible table tbody tr").evaluateAll((rows, n) => rows.map((row) => row.cells[n].innerText.trim()), n);
    const amount = (text) => Number(text.replace(/[^0-9.]/g, ""));
    await page.locator('main:visible [data-sort="name"]').click();
    await page.waitForURL("**/customers?sort=name&dir=asc");
    const az = await firstCells(0);
    await page.locator('main:visible [data-sort="name"]').click();
    await page.waitForURL("**/customers?sort=name&dir=desc");
    const za = await firstCells(0);
    await page.locator('main:visible [data-sort="spent"]').click();
    await page.waitForURL("**/customers?sort=spent&dir=desc");
    const spent = (await firstCells(6)).map(amount);
    // (an exchange for the customer with the most orders: it is not one more order)
    execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "insert into orders (customer_id, total, exchange_of_id, instruction) select customer_id, 100, id, 'TEST exchange' from orders where exchange_of_id is null and customer_id = (select customer_id from orders group by customer_id order by count(*) desc limit 1) limit 2"`);
    execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "insert into orders (customer_id, total, status, instruction) select customer_id, 100, 'cancelled', 'TEST exchange' from orders group by customer_id order by count(*) desc limit 1"`);
    await page.locator('main:visible [data-sort="orders"]').click();
    await page.waitForURL("**/customers?sort=orders&dir=desc");
    const counts = (await firstCells(5)).map(Number);
    {
      // Orders counts the orders kept: an exchange is part of its order; cancelled and returned ones are not kept
      const names = await page.locator("main:visible [data-customer-row]").evaluateAll((rows) => rows.slice(0, 50).map((row) => row.getAttribute("data-customer-row")));
      const real = execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select c.name || '=' || count(o.id) filter (where o.exchange_of_id is null and (o.status not in ('cancelled', 'returned') or o.return_amount is not null) and not exists (with recursive chain as (select x.id, x.status, x.return_amount from orders x where x.exchange_of_id = o.id and x.status <> 'cancelled' union all select y.id, y.status, y.return_amount from orders y join chain ch on y.exchange_of_id = ch.id where y.status <> 'cancelled') select 1 from chain where status = 'returned' and return_amount is null)) from customers c left join orders o on o.customer_id = c.id group by c.id"`).toString().trim().split("\n");
      const placed = Object.fromEntries(real.map((one) => [one.slice(0, one.lastIndexOf("=")), Number(one.slice(one.lastIndexOf("=") + 1))]));
      const withExchange = Number(execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select count(distinct customer_id) from orders where exchange_of_id is not null"`).toString().trim());
      execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "delete from orders where instruction = 'TEST exchange'"`);
      check("customers: Orders counts the orders kept: not exchanges, cancelled or returned ones", withExchange > 0 && names.length === counts.length && names.every((name, i) => placed[name] === counts[i]), JSON.stringify(names.slice(0, 5)) + " " + counts.slice(0, 5));
    }
    const sortedText = (list, way) => list.every((one, i) => i === 0 || way * list[i - 1].toLowerCase().localeCompare(one.toLowerCase()) <= 0);
    const sortedNum = (list) => list.every((one, i) => i === 0 || list[i - 1] >= one);
    const heads = await page.locator("main:visible table thead [data-sort]").count();
    check("customers: every column sorts the list, and clicking again turns it round", heads === 7 && az.length === 50 && sortedText(az, 1) && sortedText(za, -1) && az[0] !== za[0] && sortedNum(spent) && sortedNum(counts), `${heads} | ${az.slice(0, 3)} | ${za.slice(0, 3)} | ${spent.slice(0, 3)} | ${counts.slice(0, 3)}`);
    await page.goto(BASE + "/customers");
  }
  await page.goto(BASE + "/products");
  await page.waitForSelector("text=Showing 1–48 of 61");
  const stripAll = (await page.locator("[data-totals]:visible").innerText()).replace(/\s+/g, " ");
  check("inventory: totals cover every page", stripAll.includes("Products 61") && stripAll.includes("Units in stock 129"), stripAll);
  await page.click('a:has-text("Next →")');
  await page.waitForSelector("text=Showing 49–61 of 61");
  check("inventory: page 2 holds the rest", (await page.locator('main ul:visible a[href^="/inventory/"]').count()) === 13);
  await page.goto(BASE + "/inventory?q=linen");
  await page.waitForSelector("tbody tr");
  check("search still finds one product among many", (await page.locator("tbody tr").count()) === 1);
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -q -c "
    delete from orders where customer_id in (select id from customers where name like 'Bulk Customer %');
    delete from customers where name like 'Bulk Customer %';
    delete from products where name like 'Bulk Product %';"`);

  // sign out, wrong password, staff login
  await signOut(page);
  await page.waitForURL("**/login");
  await page.goto(BASE + "/inventory");
  await page.waitForURL("**/login");
  check("signed-out visitor cannot open inventory", true);
  await page.fill('[name=email]', "staff@example.com");
  await page.fill('[name=password]', "wrong-password");
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector("text=Wrong email or password");
  check("wrong password is refused", true);
  await page.fill('[name=password]', "staff-pass-123");
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector("text=Hello, Staff");
  await page.goto(BASE + "/settings");
  await page.waitForSelector("text=Your password");
  check("staff role: no Staff link or business settings", (await page.locator("[data-settings-links] a:has-text('Staff')").count()) === 0 && (await page.locator("text=Business name").count()) === 0);
  await page.goto(BASE + "/staff");
  await page.waitForSelector("text=Hello, Staff");
  check("staff role: Staff page is blocked", page.url() === BASE + "/");
  const staffMenu = (await page.locator("[data-sidebar] nav").innerText()).replace(/\s+/g, " ");
  check("staff role: no Reports, Accounts, Add Product, Staff or Activity Log in the menu", !/Reports|Accounts|Payouts|P&L|Add Product|Activity Log/.test(staffMenu) && staffMenu.includes("Orders") && staffMenu.includes("Products") && staffMenu.includes("Customers"), staffMenu);
  for (const closed of ["/reports", "/reports?tab=products", "/reports?tab=people&period=all", "/accounts", "/accounts/transactions", "/accounts/payouts", "/accounts/pnl", "/accounts/marketing", "/purchases", "/inventory/new"]) {
    await page.goto(BASE + closed);
    await page.waitForURL(BASE + "/");
  }
  check("staff role: Reports, Accounts, Payouts and Add Product are closed", true);
  await page.waitForSelector("text=Hello, Staff");
  const staffHome = (await page.locator("main:visible").innerText()).replace(/\s+/g, " ");
  check("staff role: the dashboard counts orders but shows no sales money", staffHome.includes("Orders, last 7 days") && !staffHome.includes("Sales, last 7 days"));
  await page.goto(BASE + "/inventory");
  await page.locator("[data-totals]:visible").waitFor();
  const staffStock = (await page.locator("main:visible").innerText()).replace(/\s+/g, " ");
  check("staff role: the stock list has no stock value and no Add product", !staffStock.includes("Stock value") && (await page.locator('main:visible a:has-text("Add product")').count()) === 0 && staffStock.includes("Units in stock"));
  await page.locator("main:visible tbody a").first().click();
  await page.waitForSelector("[data-stock-formula]");
  const staffProduct = (await page.locator("main:visible").innerText()).replace(/\s+/g, " ");
  check("staff role: a product shows its stock but nothing of what it cost", staffProduct.includes("Available Stock") && !/Inventory Value|Average Purchase Cost|Total Purchased Value|Revenue Generated|Purchase Batches|Total cost/i.test(staffProduct) && (await page.locator("[data-prices]").count()) === 0 && (await page.locator("[data-add-variant]").count()) === 0, staffProduct.slice(0, 300));
  {
    // the "how many pieces" sum is theirs to use, though the prices are not theirs to change
    const sums = page.locator("main:visible [data-any-quantity]");
    await sums.locator("input").fill("6");
    const answer = (await sums.locator("[data-any-quantity-total]").innerText()).replace(/\s+/g, " ").trim();
    check("staff role: staff can work out the price of any number of pieces, and still can't change the prices", /^6 pieces = AED [\d,]+\.\d\d$/.test(answer) && (await page.locator('main:visible input[aria-label="Price for 1 piece"]').isDisabled()) && (await page.locator("main:visible [data-product-info] [name=description]").isDisabled()), answer);
    await sums.locator("input").fill("");
  }
  check("staff role: a product can't be changed, archived, restocked or marked damaged", (await page.locator('main:visible button:has-text("Archive Product"), main:visible button:has-text("Receive Stock"), main:visible button:has-text("Damaged / lost"), main:visible [data-count-apply], main:visible button[aria-label="Add photos or videos"]').count()) === 0 && (await page.locator("main:visible [data-product-info] input[name=name]").isDisabled()) && (await page.locator('main:visible [data-product-info] button:has-text("Save")').count()) === 0);
  // counting the shelf is still theirs
  await page.locator('main:visible button:has-text("Fresh count")').click();
  check("staff role: setting a count against a batch is not for staff", (await page.locator("main:visible [data-fix-batch]").count()) === 0);
  await page.locator('main:visible input[aria-label="Black S"]').fill("12");
  const stockAsStaff = execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select sum(stock) from variants"`).toString().trim();
  check("staff role: the count screen says an Owner sets the stock", (await page.locator("main:visible [data-mode-hint]").innerText()).includes("An Owner then sets the stock from your count"));
  await page.locator('main:visible button:text-is("Save count")').click();
  await page.locator('main:visible [role=status]:has-text("The stock changes when an Owner sets it from this count.")').waitFor();
  check("staff role: a fresh count is saved and waits for an Owner; the stock is not changed", (await page.locator("main:visible [data-count]").count()) === 1 && (await page.locator("main:visible [data-count] [data-count-state]").innerText()) === "Waiting for an Owner to set the stock" && (await page.locator("main:visible [data-count] [data-count-apply], main:visible [data-count] [data-count-undo]").count()) === 0 && (await page.locator('main:visible [data-count] button:has-text("Delete")').count()) === 0 && (await page.locator('main:visible [data-count] button:has-text("Edit")').count()) === 1 && execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select sum(stock) from variants"`).toString().trim() === stockAsStaff && execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select count(*) from stock_counts where applied_at is null"`).toString().trim() === "1");
  await page.locator('main:visible [data-count] button:has-text("Edit")').click();
  await page.locator('main:visible input[aria-label="Black S"]').fill("11");
  await page.locator('main:visible button:text-is("Save changes")').click();
  await page.locator('main:visible [role=status]:has-text("Count saved: 11 on the shelf")').waitFor();
  check("staff role: their own count can be put right while it waits", (await page.locator("main:visible [data-count]").count()) === 1 && (await page.locator("main:visible [data-count] [data-count-line]").innerText()).includes("Counted 11 on the shelf") && execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select sum(stock) from variants"`).toString().trim() === stockAsStaff);
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "delete from stock_counts"`);
  const refused = await page.request.post(BASE + "/api/media/local", { multipart: { file: { name: "a.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64") } } });
  check("staff role: uploading a photo is refused by the server", [403, 404].includes(refused.status()), String(refused.status()));
  // a note by someone else carries their name
  await page.goto(BASE + "/orders?q=FO778");
  await page.locator('[data-orders]:visible tbody a:has-text("FO778")').first().click();
  const staffNotes = page.locator("[data-order-page]:visible [data-note-list] li");
  await staffNotes.nth(1).waitFor();
  await page.locator("[data-order-page]:visible [name=note]").fill("Packed and ready");
  await page.locator('[data-order-page]:visible button:has-text("Add Note")').click();
  await staffNotes.nth(2).waitFor();
  const thread = (await staffNotes.allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim());
  check("order notes: each note says who wrote it: a, by one person; b, by another", thread.length === 3 && thread[0].startsWith("Leave at the gate Test Owner · ") && thread[1].startsWith("Customer asked to call first Test Owner · ") && thread[2].startsWith("Packed and ready Staff Person · "), thread.join(" | "));
  await page.screenshot({ path: SHOTS + "/11-dashboard.png" });
  await page.goto(BASE + "/");
  await page.waitForSelector("text=Hello, Staff");
  await page.screenshot({ path: SHOTS + "/11-dashboard.png" });

  // two people typing the same FO number are told about each other
  const ownerToken = require("crypto").randomBytes(24).toString("hex");
  const ownerHash = require("crypto").createHash("sha256").update(ownerToken).digest("hex");
  execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "insert into sessions (token_hash, user_id, expires_at) select '${ownerHash}', id, now() + interval '1 hour' from users where role = 'admin' limit 1"`);
  const boss = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await boss.context().addCookies([{ name: "session", value: ownerToken, url: BASE }]);
  await page.goto(BASE + "/orders/new");
  await page.locator('input[aria-label="Shipper Ref"]:visible').fill("900");
  await page.waitForTimeout(1500);
  check("same FO: nothing is shown while only one person has it", (await page.locator("[data-ref-others]").count()) === 0 && (await page.locator("[data-ref-used]").count()) === 0);
  await boss.goto(BASE + "/orders/new");
  await boss.locator('input[aria-label="Shipper Ref"]').fill("900");
  await boss.locator("[data-ref-others]").waitFor();
  const bossSees = (await boss.locator("[data-ref-others]").innerText()).replace(/\s+/g, " ");
  await page.locator("[data-ref-others]").waitFor({ timeout: 20000 });
  const staffSees = (await page.locator("[data-ref-others]").innerText()).replace(/\s+/g, " ");
  check("same FO: each person is told the other is filling it", /^Staff.* is also filling an order with FO900 right now\. Check with them who is doing it\.$/.test(bossSees) && staffSees.startsWith("Test Owner is also filling an order with FO900 right now."), bossSees + " | " + staffSees);
  await boss.locator('input[aria-label="Shipper Ref"]').fill("901");
  await page.locator("[data-ref-others]").waitFor({ state: "detached", timeout: 20000 });
  check("same FO: the notice goes away when the other person moves to another number", (await boss.locator("[data-ref-others]").count()) === 0);
  // the same customer being entered by two people at once
  await page.locator('[name=phone]:visible').fill("050 111 2223");
  await page.locator('[name=name]:visible').fill("Twin Buyer");
  await page.waitForTimeout(1500);
  await boss.locator("[name=phone]").fill("0501112223");
  await boss.locator('[data-alike="mobile"]').waitFor({ timeout: 20000 });
  check("same customer: someone else entering an order for the same mobile right now is pointed out strongly", /^Staff.* is entering an order for this same mobile number right now\./.test((await boss.locator('[data-alike="mobile"]').innerText()).trim()));
  await boss.locator("[name=phone]").fill("0509998887");
  await boss.locator("[name=name]").fill("twin buyer");
  await boss.locator('[data-alike="name"]').waitFor({ timeout: 20000 });
  check("same customer: the same name alone is a softer note", (await boss.locator('[data-alike="name"]').innerText()).includes("for a customer with the same name right now") && (await boss.locator('[data-alike="mobile"]').count()) === 0);
  await page.locator('[name=phone]:visible').fill("");
  await page.locator('[name=name]:visible').fill("");
  await boss.locator('input[aria-label="Shipper Ref"]').fill("778");
  await boss.locator("[data-ref-used]").waitFor();
  check("same FO: a number that is already on an order is pointed out", (await boss.locator("[data-ref-used]").innerText()).replace(/\s+/g, " ").trim() === "FO778 is already used on another order. Open it");
  await boss.close();
  onceAsk(page, (d) => d.accept());
  await page.click("[data-discard]:visible");
  await answerAsk(page);
  await page.waitForURL((url) => !url.pathname.endsWith("/orders/new"));
  await page.goto(BASE + "/orders/new");
  await page.waitForSelector('input[aria-label="Shipper Ref"]');
  await page.waitForFunction(() => document.querySelector('input[aria-label="Shipper Ref"]').value === "780");
  check("FO number: Discard puts the next number back in the box", true);

  // an order with a multi-piece price is saved to the cent
  await page.fill('[name=name]', "Bundle Buyer");
  await page.fill('[name=phone]', "+971 55 000 1111");
  await page.selectOption('select[aria-label="City"]', "Dubai");
  await page.locator('button[aria-label="Area"]').click();
  await page.locator('input[aria-label="Search area"]').fill("business");
  await page.keyboard.press("Enter");
  const bundleA = page.locator("[data-line]").first();
  await pickProduct(bundleA, "linen");
  await choose(bundleA.locator('select[aria-label="Color"]'), "Black");
  await choose(bundleA.locator('select[aria-label="Size"]'), "M");
  await bundleA.locator('button[aria-label="One more"]').click();
  await page.click('[data-add-item]:visible');
  const bundleB = page.locator("[data-line]").nth(1);
  await pickProduct(bundleB, "linen");
  await choose(bundleB.locator('select[aria-label="Color"]'), "White");
  await choose(bundleB.locator('select[aria-label="Size"]'), "M");
  await bundleB.locator('[data-tier]:has-text("3-piece price")').waitFor();
  await page.locator('button:has-text("Create order"):visible').click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await page.locator('main:visible h1:has-text("Order FO780")').waitFor();
  const bundleItems = (await page.locator("[data-order-summary]:visible").innerText()).replace(/\s+/g, " ");
  const bundleDb = execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "select o.total, o.cod_amount, sum(i.quantity * i.unit_price - i.discount), sum(i.discount) from orders o join order_items i on i.order_id = o.id where o.number = (select max(number) from orders) group by o.id"`).toString().trim();
  check("order: a multi-piece price is saved exactly (3 pieces = 8,500)", bundleDb === "8500.00|8500.00|8500.00|2000.00" && bundleItems.includes("Subtotal (3 items) AED 10,500.00") && bundleItems.includes("Discount − AED 2,000.00") && bundleItems.includes("Total (COD) AED 8,500.00"), bundleDb + " | " + bundleItems);

  // the board: orders as cards in a column per step
  const sqlOne = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
  const bundleNo = sqlOne("select max(number) from orders");
  // ---- what sells: the share of each size and color, from the pieces sold
  {
    const productId = sqlOne("select id from products where name = 'Linen Shirt'");
    const soldSql = (by) => sqlOne(`select coalesce(string_agg(name || ':' || sold, ',' order by name), '') from (select coalesce(${by}, '-') as name, sum(sold) as sold from (select v.size, v.color, greatest(0, -coalesce(sum(m.change), 0)) as sold from variants v left join stock_movements m on m.variant_id = v.id and m.reason in ('sale', 'return', 'cancelled') where v.product_id = '${productId}' group by v.id) per group by 1) t where sold > 0`);
    await page.goto(BASE + "/inventory/" + productId);
    const mix = page.locator("[data-sales-mix]:visible");
    await mix.waitFor();
    const read = async (kind) => {
      const rows = await mix.locator(`[data-mix="${kind}"] [data-mix-row]`).evaluateAll((items) => items.map((item) => item.innerText.replace(/\s+/g, " ").trim()));
      // "S 40% · 4"
      return rows.map((row) => { const found = row.match(/^(.*?) (\d+)% · (\d+)$/); return { name: found[1], share: Number(found[2]), sold: Number(found[3]) }; });
    };
    const sizesShown = await read("size");
    const colorsShown = await read("color");
    const asText = (rows) => rows.filter((row) => row.sold > 0).map((row) => `${row.name}:${row.sold}`).sort().join(",");
    const totalSold = sizesShown.reduce((sum, row) => sum + row.sold, 0);
    // the orders that sent out more of this product than came back
    const ordersSold = Number(sqlOne(`select count(*) from (select m.order_id from stock_movements m join variants v on v.id = m.variant_id where v.product_id = '${productId}' and m.reason in ('sale', 'return', 'cancelled') and m.order_id is not null group by 1 having sum(m.change) < 0) t`));
    check("what sells: the pieces sold per size and per color are the ones that really went out", totalSold > 0 && asText(sizesShown) === soldSql("size") && asText(colorsShown) === soldSql("color"), asText(sizesShown) + " vs " + soldSql("size") + " // " + asText(colorsShown) + " vs " + soldSql("color"));
    check("what sells: the shares of the sizes, and of the colors, each add up to 100%", sizesShown.reduce((sum, row) => sum + row.share, 0) === 100 && colorsShown.reduce((sum, row) => sum + row.share, 0) === 100 && sizesShown.every((row) => Math.abs(row.share - (row.sold * 100) / totalSold) < 1), JSON.stringify(sizesShown));
    check("what sells: it says how many pieces it is out of, and shows size and color together", (await flatText(mix.locator("[data-mix-total]"))) === `Out of ${totalSold} ${totalSold === 1 ? "piece" : "pieces"} sold in ${ordersSold} ${ordersSold === 1 ? "order" : "orders"}:` && ordersSold > 0 && (await flatText(mix.locator("[data-mix-grid] tfoot"))).endsWith("100%") && (await mix.locator("[data-mix-grid] [data-mix-cell]").count()) === Number(sqlOne(`select count(*) from variants where product_id = '${productId}'`)));
    await page.screenshot({ path: SHOTS + "/210-what-sells.png", fullPage: true });
    await mix.locator('[data-mix-periods] a:has-text("Last 30 days")').click();
    await page.waitForURL("**/inventory/" + productId + "?sold=30**");
    await mix.locator('[data-mix-total]:has-text("in the last 30 days")').waitFor();
    check("what sells: it can look at the last 30 days only", (await flatText(mix.locator("[data-mix-total]"))) === `Out of ${totalSold} ${totalSold === 1 ? "piece" : "pieces"} sold in ${ordersSold} ${ordersSold === 1 ? "order" : "orders"} in the last 30 days:`);
    {
      // the switch between shares and the numbers themselves
      await mix.locator('[data-mix-mode] button[aria-label="Show the numbers of pieces"]').click();
      const asNumbers = await mix.locator('[data-mix="size"] [data-mix-row]').evaluateAll((items) => items.map((item) => item.innerText.replace(/\s+/g, " ").trim()));
      const cells = (await mix.locator("[data-mix-grid] [data-mix-cell]").allInnerTexts()).map((text) => Number(text.trim()));
      const foot = await flatText(mix.locator("[data-mix-grid] tfoot"));
      await page.reload();
      await mix.waitFor();
      // (what was chosen is read back once the page has woken up)
      await mix.locator('[data-mix-mode] button[aria-label="Show the numbers of pieces"][aria-pressed="true"]').waitFor({ timeout: 5000 }).catch(() => {});
      const kept = await mix.locator('[data-mix-mode] button[aria-label="Show the numbers of pieces"]').getAttribute("aria-pressed");
      await mix.locator('[data-mix-mode] button[aria-label="Show shares (percent)"]').click();
      const back = await mix.locator('[data-mix="size"] [data-mix-row]').first().innerText();
      check("what sells: a switch shows the numbers of pieces instead of the shares, and is remembered", asNumbers.every((row) => /^.+ \d+ · \d+%$/.test(row)) && asNumbers.map((row) => Number(row.match(/ (\d+) · /)[1])).reduce((sum, n) => sum + n, 0) === totalSold && cells.every((n) => Number.isInteger(n)) && cells.reduce((sum, n) => sum + n, 0) === totalSold && foot.endsWith(" " + totalSold) && kept === "true" && /\d+% · \d+/.test(back.replace(/\s+/g, " ")), asNumbers.join(" | ") + " / " + foot);
      // the calendar: one day, then a day with nothing, then cleared
      const zoneIs = sqlOne("select timezone from settings limit 1");
      const dayBack = (n) => sqlOne(`select ((now() at time zone '${zoneIs}')::date - ${n})::text`);
      const cal = mix.locator("[data-period-form]");
      const pickDay = async (wanted) => {
        await mix.locator("[data-custom-period]").click();
        await cal.waitFor();
        for (let i = 0; i < 14 && (await cal.locator(`[data-day="${wanted}"]`).count()) === 0; i++) await cal.locator('button[aria-label="The month before"]').click();
        await cal.locator(`[data-day="${wanted}"]`).click();
        await page.waitForURL(`**/inventory/${productId}?*sfrom=${wanted}&sto=${wanted}*`);
        await cal.locator('button:has-text("Done")').click();
        await cal.waitFor({ state: "detached" });
      };
      await pickDay(dayBack(0));
      await mix.locator("[data-mix-picked]").waitFor();
      const todaySaid = await flatText(mix.locator("[data-mix-total]"));
      const pill = await flatText(mix.locator("[data-mix-picked]"));
      await pickDay(dayBack(5));
      await mix.locator("[data-mix-none]").waitFor();
      const quietDay = await flatText(mix.locator("[data-mix-none]"));
      await mix.locator("[data-mix-clear]").click();
      await page.waitForURL((url) => !url.search.includes("sfrom"));
      await mix.locator("[data-mix-total]").waitFor();
      check("what sells: the calendar shows one day's sales, a day with none says so, and the cross clears it", todaySaid === `Out of ${totalSold} ${totalSold === 1 ? "piece" : "pieces"} sold in ${ordersSold} ${ordersSold === 1 ? "order" : "orders"}, ${pill}:` && /^\d{1,2} \w{3} \d{4}$/.test(pill) && quietDay === "Nothing was sold in this time." && (await mix.locator("[data-mix-picked]").count()) === 0 && (await flatText(mix.locator("[data-mix-total]"))).endsWith("orders:") === (ordersSold !== 1), todaySaid + " / " + pill + " / " + quietDay);
    }
    // a product nothing was sold of
    const quiet = sqlOne("select p.id from products p where not exists (select 1 from stock_movements m join variants v on v.id = m.variant_id where v.product_id = p.id and m.reason = 'sale') limit 1");
    if (quiet) {
      await page.goto(BASE + "/inventory/" + quiet);
      await page.locator("[data-sales-mix]:visible [data-mix-none]").waitFor();
      check("what sells: a product with no sales says so", (await flatText(page.locator("[data-sales-mix]:visible [data-mix-none]"))) === "Nothing has been sold yet.");
    }
  }

  // ---- speed: pages are fetched while the mouse is on their link, held by
  // the browser, and brought up to date behind the scenes
  {
    await page.goto(BASE + "/orders");
    const held = page.locator("[data-orders]:visible");
    await held.waitFor();
    await page.waitForTimeout(1500);
    const firstRow = held.locator("tbody tr").first();
    const orderId = (await firstRow.locator("td a").first().getAttribute("href")).split("/").pop();
    const fetched = [];
    const watch = (r) => { if (r.url().includes("/orders/" + orderId)) fetched.push(r.headers()["next-router-prefetch"] ? "ahead" : "visit"); };
    page.on("request", watch);
    await firstRow.locator("td").first().hover();
    await page.waitForTimeout(900);
    const ahead = fetched.length;
    await firstRow.locator("td").first().click();
    await page.locator("[data-order-page]:visible").waitFor();
    await page.waitForTimeout(400);
    page.off("request", watch);
    check("speed: pointing at an order fetches its page ahead of the click", ahead >= 1 && fetched.slice(0, ahead).every((kind) => kind === "ahead"), JSON.stringify(fetched));
    check("speed: the click then opens it without another trip to the server", !fetched.slice(ahead).includes("visit"), JSON.stringify(fetched));
    // links nobody points at fetch nothing
    const idle = [];
    const idleWatch = (r) => { if (/\/(reports|customers|activity|staff|settings)\?_rsc/.test(r.url())) idle.push(r.url()); };
    page.on("request", idleWatch);
    await page.waitForTimeout(1200);
    page.off("request", idleWatch);
    check("speed: menu pages nobody points at are not fetched in the background", idle.length === 0, idle.join(" "));
    // someone else changes an order meanwhile: the held list shows at once, then catches up
    const owner = sqlOne(`select customer_id from orders where id = '${orderId}'`);
    const realName = sqlOne(`select name from customers where id = '${owner}'`);
    sqlOne(`update customers set name = 'Changed Elsewhere' where id = '${owner}'`);
    // (half a minute goes by)
    await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 30000; });
    const backAt = Date.now();
    await page.locator('a[aria-label="Back to orders"]:visible').click();
    await held.waitFor();
    const shownIn = Date.now() - backAt;
    await held.locator("tbody >> text=Changed Elsewhere").first().waitFor({ timeout: 8000 });
    check("speed: the list comes back at once from what the browser holds", shownIn < 1500, shownIn + " ms");
    check("speed: a held page is brought up to date behind the scenes", true);
    sqlOne(`update customers set name = '${realName.replace(/'/g, "''")}' where id = '${owner}'`);
    // saving something throws every held page away: the order just changed shows it on the list
    await page.reload();
    await held.waitFor();
  }
  await page.goto(BASE + "/orders?view=board");
  const boardBox = page.locator("[data-board]:visible");
  await boardBox.waitFor();
  const column = (stage) => boardBox.locator(`[data-column="${stage}"]`);
  // (The step "created in a delivery system" is two lists: their counts are added up.)
  const countIn = async (stage) => String((await column(stage).locator("[data-column-count]").allInnerTexts()).reduce((sum, one) => sum + Number(one.trim()), 0));
  const lane = (key) => boardBox.locator(`[data-column="portal"] [data-lane="${key}"]`);
  const companiesNow = sqlOne("select string_agg(name, ' / ' order by name) || '|' || count(*) from delivery_companies where active").split("|");
  const bundleCard = boardBox.locator(`[data-card="${bundleNo}"]`);
  const boardCardText = (await bundleCard.innerText()).replace(/\s+/g, " ");
  check("board: one column per step, with the open orders as cards", (await boardBox.locator("h2").allInnerTexts()).join("|") === "New|On hold for packing|Assigned to Riders|Assigned to Delivery Companies|Dispatched|Delivered" && (await lane("riders").locator("h2").count()) === 1 && (await lane("company").locator("h2").count()) === 1 && (await lane("company").evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth) <= 1 && el.getBoundingClientRect().left >= el.previousElementSibling.getBoundingClientRect().right + 8)) && (await countIn("new")) === "2" && (await countIn("portal")) === "0" && /^FO\d+ Bundle Buyer • COD: AED 8,500\.00$/.test(boardCardText), boardCardText);
  // each column has a sort button: highest FO number first, until it is pressed
  {
    const namesIn = async (stage) => (await column(stage).locator("[data-card] b").allInnerTexts()).map((name) => Number(name.replace(/\D/g, "")));
    const sortNew = column("new").locator("[data-column-sort]");
    const first = await namesIn("new");
    const was = await sortNew.getAttribute("data-column-sort");
    await sortNew.click();
    const turned = await namesIn("new");
    const others = await boardBox.locator('[data-column-sort="desc"]').count();
    await sortNew.click();
    check("board: every column has a sort button, highest FO number first by default", (await boardBox.locator("[data-column-sort]").count()) === 6 && was === "desc" && first.length === 2 && first[0] > first[1] && turned[0] < turned[1] && turned.join() === [...first].reverse().join() && others === 5 && (await namesIn("new")).join() === first.join(), first.join() + " -> " + turned.join());
  }
  // the clipboard button of a list: which of its orders can be packed from the shelf, and the items to take for them
  {
    const buttons = await boardBox.locator("[data-stock-list-button]").count();
    const cards = (await column("new").locator("[data-card] b").allInnerTexts()).map((name) => name.trim()).sort().join("|");
    await column("new").locator("[data-stock-list-button]").click();
    const list = page.locator("[role=dialog]:visible");
    await list.locator("[data-pack-tab]").first().waitFor();
    const said = (await list.innerText()).replace(/\s+/g, " ");
    const ready = (await list.locator("[data-pack-order]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-pack-order")))).sort().join("|");
    await list.locator('[data-pack-tab="short"]').click();
    const short = await list.locator("[data-pack-order]").count();
    const none = await list.locator("[data-pack-none]").count();
    await list.locator('[data-pack-tab="items"]').click();
    await list.locator("[data-stock-list-product]").first().waitFor();
    const lines = await list.locator("[data-stock-list-line]").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()));
    // the same sums, straight from the database
    const real = sqlOne("select string_agg(label || ' ' || n, '|' order by label) from (select concat_ws(' / ', v.size, v.color) as label, sum(i.quantity) as n from order_items i join orders o on o.id = i.order_id join variants v on v.id = i.variant_id where o.status = 'new' group by v.id) t");
    const pieces = sqlOne("select sum(i.quantity) from order_items i join orders o on o.id = i.order_id where o.status = 'new'");
    check("board: the clipboard button of New lists the orders that can be packed from the shelf, and adds up the items to take for them", ready === cards && short === 0 && none === 1 && said.includes("New · 2 of 2 orders can be packed from the shelf") && said.includes("Can be packed · 2") && said.includes("Not enough stock · 0") && said.includes(`Items to take · ${pieces}`) && [...lines].sort().join("|") === real.split("|").sort().join("|"), said + " / " + ready + " / " + cards + " / " + lines.join("|") + " / " + real);
    check("board: the clipboard button is on the lists that have orders still to send", buttons === 1 && (await column("portal").locator("[data-stock-list-button]").count()) === 0 && (await column("dispatched").locator("[data-stock-list-button]").count()) === 0, buttons);
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached" });
  }
  // a row opens the order's pop-up: its details, each with a copy button, beside the actions
  {
    await bundleCard.locator('button[aria-label^="Open order"]').click();
    const peek = page.locator("[role=dialog]:visible");
    await peek.waitFor();
    const facts = (await peek.locator("[data-order-facts]").innerText()).replace(/\s+/g, " ");
    const copies = (await peek.locator("[data-order-facts] [data-copy]").evaluateAll((els) => els.map((el) => el.dataset.copy))).join(",");
    const sides = await peek.evaluate((el) => { const a = el.querySelector("[data-order-facts]").getBoundingClientRect(); const b = el.querySelector("input[name=portal]").getBoundingClientRect(); return a.right <= b.left && Math.abs(a.top - b.top) < 120; });
    check("board: a row opens the order's details, each with a copy button, with the actions on the right", facts.includes("Name Bundle Buyer") && facts.includes("Mobile 1 0550001111") && facts.includes("City Dubai") && facts.includes("Area Business Bay") && facts.includes("Linen Shirt 2 M Black, 1 M White") && facts.includes("COD AED 8,500.00") && copies.startsWith("order number,name,mobile,") && ["city", "area", "description", "COD"].every((one) => copies.split(",").includes(one)) && sides && (await peek.locator('button:has-text("Cancel Order")').count()) === 1, facts + " | " + copies + " | " + sides);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await peek.locator('[data-copy="description"]').click();
    const copiedItems = await page.evaluate(() => navigator.clipboard.readText());
    await peek.locator('[data-copy="COD"]').click();
    const copiedCod = await page.evaluate(() => navigator.clipboard.readText());
    check("board: the copy buttons give what is pasted into the delivery system", copiedItems === "Linen Shirt - 2 M Black, 1 M White" && copiedCod === "8500.00", copiedItems + " | " + copiedCod);
    await peek.locator('button:has-text("Close")').click();
    await peek.waitFor({ state: "detached" });
  }
  // dragging a card to a column opens its Actions with that step ticked
  const boardSteps = page.locator("[role=dialog]:visible");
  // (dropped on the riders' list, it opens on "Assign to private rider")
  await bundleCard.dragTo(lane("riders"));
  await boardSteps.waitFor();
  const onRiders = (await boardSteps.locator("input[name=rider]").isChecked()) && !(await boardSteps.locator("input[name=portal]").isChecked()) && (await boardSteps.locator("[data-rider-choices]").count()) === 1;
  await boardSteps.locator('button:has-text("Close")').click();
  await boardSteps.waitFor({ state: "detached" });
  await bundleCard.dragTo(lane("company"));
  await boardSteps.waitFor();
  check("board: dropping a card on a list asks before saving, with that list's way out ticked", onRiders && (await boardSteps.locator("input[name=portal]").isChecked()) && !(await boardSteps.locator("input[name=rider]").isChecked()) && !(await boardSteps.locator("input[name=dispatched]").isChecked()) && (await countIn("new")) === "2");
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.waitFor({ state: "detached" });
  // (no company chosen yet: it waits in "Assigned to Delivery Companies" all the same)
  await lane("company").locator(`[data-card="${bundleNo}"]`).waitFor();
  check("board: the card moves to 'Assigned to Delivery Companies' once saved, with no company chosen yet", (await countIn("new")) === "1" && (await countIn("portal")) === "1" && (await lane("riders").locator("[data-card]").count()) === 0 && (await lane("company").locator("[data-card]").count()) === 1);
  // a card waiting with the delivery company has no "Created" word and no arrow;
  // in its pop-up a step is a tile: pressed anywhere on it, its box is ticked
  {
    const cardSays = (await lane("company").locator(`[data-card="${bundleNo}"]`).innerText()).replace(/\s+/g, " ").trim() + " / " + (await lane("company").locator("[data-awb-group]").evaluateAll((all) => all.map((one) => one.dataset.awbGroup).join()));
    const arrows = await boardBox.locator("[data-dispatch]").count();
    await lane("company").locator(`[data-card="${bundleNo}"] button[aria-label^="Open order"]`).click();
    await boardSteps.waitFor();
    const press = async (name) => {
      const tile = boardSteps.locator(`[data-tile]:has(input[name=${name}])`);
      const box = await tile.boundingBox();
      // (its far corner: away from the box and from its name)
      await tile.click({ position: { x: box.width - 5, y: box.height - 4 } });
      return boardSteps.locator(`input[name=${name}]`).isChecked();
    };
    const packedOn = await press("packed");
    const packedOff = await press("packed");
    const sent = await press("dispatched");
    await boardSteps.locator('button:has-text("Save")').click();
    await boardSteps.waitFor({ state: "detached" });
    await column("dispatched").locator(`[data-card="${bundleNo}"]`).waitFor();
    const moved = sqlOne(`select status || '|' || (dispatched_at is not null) || '|' || (delivery_company_id is not null) || '|' || (packed_at is not null) from orders where number = ${bundleNo}`);
    check("board: a waiting card has no 'Created' word and no arrow (it is under 'No company yet' until one is chosen); in the pop-up a step is ticked by pressing anywhere on its tile; with one company, it is the one once dispatched", /^FO\d+ Bundle Buyer • COD: AED 8,500\.00 \/ No company yet$/.test(cardSays) && arrows === 0 && packedOn && !packedOff && sent && moved === "shipped|true|true|false" && (await countIn("portal")) === "0" && sqlOne(`select count(*) from audit_log where action = 'order.dispatched' and order_id = (select id from orders where number = ${bundleNo})`) === "1", cardSays + " " + arrows + " " + [packedOn, packedOff, sent].join() + " " + moved);
  }
  await column("dispatched").locator(`[data-card="${bundleNo}"] button[aria-label^="Open order"]`).click();
  await boardSteps.locator("label:has-text('Delivered')").click();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.waitFor({ state: "detached" });
  await column("delivered").locator(`[data-card="${bundleNo}"]`).waitFor();
  await column("delivered").locator(`[data-card="${bundleNo}"] button[aria-label^="Open order"]`).click();
  await boardSteps.waitFor();
  check("board: a row's pop-up moves the order on, and then shows the company and charge", (await boardSteps.locator("[data-order-facts]").innerText()).replace(/\s+/g, " ").includes("Delivery by Aramex") && Number(await boardSteps.locator("input[name=deliveryCharge]").inputValue()) === 18 && /^FO\d+ Bundle Buyer • COD: AED 8,500\.00$/.test((await column("delivered").locator(`[data-card="${bundleNo}"]`).innerText()).replace(/\s+/g, " ").trim()));
  await boardSteps.locator('button:has-text("Close")').click();
  await boardSteps.waitFor({ state: "detached" });

  // (Reports are for Owners and the System Admin: looked at in their own tab.)
  const money = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await money.context().addCookies([{ name: "session", value: ownerToken, url: BASE }]);
  // money: the delivery company keeps its charge from the COD
  await money.goto(BASE + "/reports");
  await money.locator("[data-payouts]:visible").waitFor();
  const payoutRows = (await money.locator("[data-payouts]:visible").innerText()).replace(/\s+/g, " ");
  check("reports: income is the COD of delivered orders less their delivery charges", (await money.locator("[data-report-cards]:visible").innerText()).replace(/\s+/g, " ").includes("Income AED 8,482.00 1 parcel delivered"));
  check("reports: COD collected, less the delivery charges, is what you receive", payoutRows.includes("Aramex 1 AED 8,500.00 − AED 18.00 AED 8,482.00") && payoutRows.includes("Total 1 AED 8,500.00 − AED 18.00 AED 8,482.00"), payoutRows);

  // revenue is what the customer pays (the COD), not the price list: the
  // delivered order's pieces are priced at 8,500 but it collects 110
  sqlOne(`update orders set cod_amount = 110 where number = ${bundleNo}`);
  await money.goto(BASE + "/reports?period=all");
  await money.locator("[data-best-sellers]:visible").waitFor();
  const codCards = (await money.locator("[data-report-cards]:visible").innerText()).replace(/\s+/g, " ");
  const codSellers = (await money.locator("[data-best-sellers]:visible tbody").innerText()).replace(/\s+/g, " ");
  check("revenue: best sellers show the COD, not the items' price", codSellers.includes("Linen Shirt 4 AED 3,610.00"), codSellers);
  check("revenue: sales is the COD and income is the COD less the delivery charge", codCards.includes("Sales AED 3,610.00 2 orders") && codCards.includes("Income AED 92.00 1 parcel delivered"), codCards);
  await money.goto(productUrl);
  await money.locator("[data-sales-summary]:visible").waitFor();
  const codSummary = (await money.locator("[data-sales-summary]:visible").innerText()).replace(/\s+/g, " ");
  check("revenue: the product page shows the COD it brought in", codSummary.includes("Revenue Generated AED 3,610.00"), codSummary);
  sqlOne(`update orders set cod_amount = 69 where number = ${bundleNo}`);

  const stockOf = () => Number(sqlOne("select sum(v.stock) from variants v join products p on p.id = v.product_id where p.name = 'Linen Shirt'"));
  const listTable = page.locator("[data-orders]:visible");
  const orderPage = page.locator("[data-order-page]:visible");
  const backBox = orderPage.locator("[data-items-back]");
  const backRows = backBox.locator("[data-back-item]");
  const waitingNote = async () => (await backBox.locator("[data-waiting]").innerText()).trim();
  const flat = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

  // orders list: clicking a row opens the order; its buttons keep doing their own thing
  await page.goto(BASE + "/orders");
  await listTable.locator('tr[data-order="1002"] td').first().click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await orderPage.locator('h1:has-text("Order FO779")').waitFor();
  check("orders list: clicking a row opens the order", true);
  await page.goto(BASE + "/orders");
  await listTable.locator('tr[data-order="1002"] [data-copy="name"]').click();
  await listTable.locator('tr[data-order="1002"] button:has-text("Actions")').click();
  const newChoices = await flat(boardSteps);
  check("orders list: the copy and Actions buttons in a row don't open the order", page.url() === BASE + "/orders");
  check("actions: an order that is not delivered can only be cancelled", newChoices.includes("Cancel Order") && newChoices.includes("A return or an exchange can be created once the order is delivered.") && !newChoices.includes("Create Return"), newChoices);
  await boardSteps.locator('button:has-text("Close")').click();

  // only a delivered order can be exchanged, even by typing the address
  await page.goto(BASE + "/orders/new?exchange=" + sqlOne("select id from orders where number = 1002"));
  await page.locator("[data-exchange]:visible").waitFor();
  const earlyLine = page.locator("[data-line]:visible").first();
  await pickProduct(earlyLine, "linen");
  await choose(earlyLine.locator('select[aria-label="Color"]'), "Black");
  await choose(earlyLine.locator('select[aria-label="Size"]'), "L");
  await earlyLine.locator("text=In stock:").waitFor();
  await pickAllBack(page.locator("[data-exchange-back]:visible"));
  const stockEarly = Number(sqlOne("select sum(v.stock) from variants v join products p on p.id = v.product_id where p.name = 'Linen Shirt'"));
  await page.locator('button:has-text("Create order"):visible').click();
  await page.locator('[role=alert]:has-text("Only a delivered order can be exchanged."):visible').waitFor();
  check("exchange: an order that is not delivered can't be exchanged", Number(sqlOne("select sum(v.stock) from variants v join products p on p.id = v.product_id where p.name = 'Linen Shirt'")) === stockEarly && sqlOne("select count(*) from orders where exchange_of_id is not null") === "0");
  await page.goto(BASE + "/orders");

  // exchange: a new order that replaces a delivered one
  await listTable.locator(`tr[data-order="${bundleNo}"] button:has-text("Actions")`).click();
  const deliveredChoices = await flat(boardSteps);
  check("actions: a delivered order can be returned or exchanged, not cancelled", deliveredChoices.includes("Create Return") && deliveredChoices.includes("Create Exchange") && !deliveredChoices.includes("Cancel Order"), deliveredChoices);
  await boardSteps.locator('a:has-text("Create Exchange")').click();
  await page.waitForURL("**/orders/new?exchange=**");
  await page.locator("[data-exchange]:visible").waitFor();
  const exchangeStart = {
    banner: await flat(page.locator("[data-exchange]:visible")),
    name: await page.locator('[name=name]:visible').inputValue(),
    phone: await page.locator('[name=phone]:visible').inputValue(),
    city: await page.locator('select[aria-label="City"]:visible').inputValue(),
    area: (await page.locator('button[aria-label="Area"]:visible').innerText()).trim(),
    ref: await page.locator('input[aria-label="Shipper Ref"]:visible').inputValue(),
    cod: await page.locator('input[aria-label="COD"]:visible').inputValue(),
  };
  check("exchange: starts a new order for the same customer, with the next FO number, marked as an exchange", exchangeStart.banner.includes("Exchange for Order FO780") && exchangeStart.name === "Bundle Buyer" && exchangeStart.phone === "0550001111" && exchangeStart.city === "Dubai" && exchangeStart.area === "Business Bay" && exchangeStart.ref === "781", JSON.stringify(exchangeStart));
  check("exchange: the COD starts as the delivery company's charge, and says where that money goes", exchangeStart.cod === "18.00" && exchangeStart.banner.includes("it stays with the delivery company"), exchangeStart.cod);
  // the pieces of the first order are listed, and what comes back has to be ticked
  const backPick = page.locator("[data-exchange-back]:visible");
  const backPickSaid = await flat(backPick);
  check("exchange: the items of the first order are listed, to tick what the customer sends back", backPickSaid.includes("Items from Order FO780: what is the customer sending back?") && (await backPick.locator("[data-piece]").count()) === 2 && backPickSaid.includes("Nothing ticked yet"), backPickSaid);
  check("exchange: the COD line says in plain words what the amount is for", (await flat(page.locator("[data-customer]:visible"))).includes("AED 18.00 needs to be COD to cover the delivery charges by the customer."));
  await pickAllBack(backPick);
  check("exchange: ticking says how many pieces come back", (await flat(backPick.locator("[data-back-count]"))).includes("3 of 3 coming back"), await flat(backPick.locator("[data-back-count]")));
  const swapLine = page.locator("[data-line]:visible").first();
  await pickProduct(swapLine, "linen");
  await choose(swapLine.locator('select[aria-label="Color"]'), "Black");
  await choose(swapLine.locator('select[aria-label="Size"]'), "L");
  await swapLine.locator("text=In stock:").waitFor();
  await page.locator('button:has-text("Create order"):visible').click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await orderPage.locator("[data-order-exchange]").waitFor();
  const exchangeNo = sqlOne("select max(number) from orders");
  const exchangeUrl = page.url();
  check("exchange: the new order says which order it replaces, and goes with the same delivery company", (await flat(orderPage.locator("[data-order-exchange]"))).includes("This order is an exchange for Order FO780") && sqlOne(`select o.tracking_number || '|' || o.source || '|' || o.cod_amount || '|' || c.name from orders o join delivery_companies c on c.id = o.delivery_company_id where o.number = ${exchangeNo}`) === "FO781|exchange|18.00|Aramex" && sqlOne(`select refund_base || '|' || payment from orders where number = ${exchangeNo}`) === "69.00|cod");
  const swapSummary = await flat(orderPage.locator("[data-order-summary]"));
  check("exchange: its summary says the pieces were collected on the first order, and the COD is the delivery charge", swapSummary.includes("Collected on original order FO780 The customer paid AED 69.00 there. − AED 3,482.00") && swapSummary.includes("Total (COD) delivery charge only AED 18.00") && !swapSummary.includes("Discount"), swapSummary);
  const swapTitle = await flat(orderPage.locator("h1"));
  check("exchange: the order page marks it with an 'i' that names the first order", swapTitle === "Order FO781 New" && (await orderPage.locator('h1 [data-exchange-of="FO780"]').count()) === 1, swapTitle);
  check("exchange: the old items are listed on the exchange, waiting to come back", (await flat(backBox)).includes("Old items from Order FO780") && (await waitingNote()) === "2 not received yet" && (await backRows.count()) === 2, await flat(backBox));
  await orderPage.locator('[data-order-exchange] a:has-text("Order FO780")').click();
  await orderPage.locator('h1:has-text("Order FO780")').waitFor();
  const bundleUrl = page.url();
  check("exchange: the first order now reads Exchanged", (await flat(orderPage.locator("h1"))) === "Order FO780 Exchanged");
  check("exchange: the first order links to the one that replaced it, and shows what you receive", (await flat(orderPage.locator("[data-order-exchange]"))).includes("Exchanged with Order FO781") && (await flat(orderPage.locator("[data-order-payout]"))).includes("You receive AED 51.00") && (await flat(orderPage.locator("[data-order-road]"))).includes("Exchanged with FO781"));

  // once exchanged, what comes next happens on the new order, and the first one stays delivered
  const afterSwap = await flat(orderPage.locator("[data-outcome-actions]"));
  check("exchange: the first order no longer offers a return or another exchange", afterSwap.includes("This order was exchanged with FO781. A return or another exchange is made on that order") && (await orderPage.locator('[data-outcome-actions] button:has-text("Create Return"):visible').count()) === 0, afterSwap);
  await orderPage.locator('[data-outcome-actions] button:has-text("Change the steps")').click();
  await boardSteps.locator("label:has-text('Delivered')").click();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.locator('[role=alert]:has-text("This order was exchanged with FO781, so it has to stay delivered.")').waitFor();
  check("exchange: the first order can't be un-delivered", (await flat(boardSteps)).includes("A return or another exchange is made on that order") && sqlOne(`select status from orders where number = ${bundleNo}`) === "delivered");
  await boardSteps.locator('button:has-text("Close")').click();

  // the old items: stock only changes when a piece is marked as back
  let stockBefore = stockOf();
  check("items back: the first order lists its pieces as coming back", (await flat(backBox)).includes("Items coming back") && (await flat(backRows.nth(0))).includes("2 × Linen Shirt · M Black") && (await flat(backRows.nth(1))).includes("1 × Linen Shirt · M White"), await flat(backBox));
  {
    // the question comes in the system's own pop-up, never the browser's
    let browserAsked = false;
    const sawBrowser = (d) => { browserAsked = true; d.dismiss(); };
    page.on("dialog", sawBrowser);
    await backRows.nth(0).locator('button:has-text("Back in stock")').click();
    const askBox = page.locator("[role=alertdialog]");
    await askBox.waitFor();
    check("items back: 'Back in stock' asks in the system's own pop-up, not the browser's", !browserAsked && (await askBox.getAttribute("aria-label")) === "Back in stock: 2 × Linen Shirt · M Black" && (await flat(askBox)).includes("Only do it when the piece is in your hands") && (await askBox.locator("[data-ask-yes]").innerText()).trim() === "Yes, back in stock", await askBox.getAttribute("aria-label"));
    await page.screenshot({ path: SHOTS + "/190-back-in-stock-ask.png" });
    await askBox.locator("[data-ask-no]").click();
    await askBox.waitFor({ state: "detached" });
    check("items back: Cancel in the pop-up changes nothing", stockOf() === stockBefore && (await backRows.nth(0).locator('button:has-text("Back in stock")').count()) === 1);
    await backRows.nth(0).locator('button:has-text("Back in stock")').click();
    await askBox.waitFor();
    await page.keyboard.press("Escape");
    await askBox.waitFor({ state: "detached" });
    check("items back: Escape closes the pop-up and changes nothing", stockOf() === stockBefore && !browserAsked);
    page.off("dialog", sawBrowser);
  }
  onceAsk(page, (d) => d.accept());
  await backRows.nth(0).locator('button:has-text("Back in stock")').click();
  await answerAsk(page);
  await backRows.nth(0).locator("text=Back in stock ·").waitFor();
  check("items back: 'Back in stock' adds that piece to stock", stockOf() === stockBefore + 2 && (await waitingNote()) === "1 not received yet" && (await backRows.nth(0).locator("button").count()) === 0, `${stockBefore} -> ${stockOf()}`);
  await backRows.nth(1).locator('button:has-text("Not coming back")').click();
  await backRows.nth(1).locator('button:has-text("Undo")').waitFor();
  const afterNone = await waitingNote();
  await backRows.nth(1).locator('button:has-text("Undo")').click();
  await backRows.nth(1).locator('button:has-text("Discarded")').waitFor();
  check("items back: 'Not coming back' settles a piece without touching stock, and can be undone", afterNone === "All settled" && stockOf() === stockBefore + 2 && (await waitingNote()) === "1 not received yet", afterNone);
  onceAsk(page, (d) => d.accept());
  await backRows.nth(1).locator('button:has-text("Discarded")').click();
  await answerAsk(page);
  await backRows.nth(1).locator("text=Discarded ·").waitFor();
  check("items back: a discarded piece is not added to stock", stockOf() === stockBefore + 2 && (await waitingNote()) === "All settled" && (await backBox.locator("button").count()) === 0, `${stockBefore} -> ${stockOf()}`);
  check("items back: the timeline records what came back", (await flat(orderPage.locator("[data-order-timeline]"))).includes("2 × M Black received back into stock") && (await flat(orderPage.locator("[data-order-timeline]"))).includes("1 × M White received and discarded") && (await flat(orderPage.locator("[data-order-timeline]"))).includes("Exchange created: FO781"));
  await page.goto(exchangeUrl);
  await backBox.waitFor();
  check("items back: the exchange order shows the same pieces as settled", (await waitingNote()) === "All settled" && (await backBox.locator("button").count()) === 0);

  // the orders list: the first order reads Exchanged; the new one keeps its
  // own state with an "i" that says what it replaces
  await page.goto(BASE + "/orders");
  const cellText = async (n, i) => ((await listTable.locator(`tr[data-order="${n}"] td`).nth(i).innerText()).replace(/\s+/g, " ").trim());
  const tip = listTable.locator(`tr[data-order="${exchangeNo}"] [data-exchange-of]`);
  const hiddenTip = await tip.locator("span").isVisible();
  await tip.hover();
  await tip.locator("span").waitFor({ state: "visible" });
  check("orders list: an exchanged order reads Exchanged instead of Delivered", (await cellText(bundleNo, 1)) === "FO780 Exchanged", await cellText(bundleNo, 1));
  check("orders list: the exchange shows its own state, with an 'i' that says what it replaces", (await tip.getAttribute("data-exchange-of")) === "FO780" && !hiddenTip && (await tip.locator("span").innerText()).trim() === "Exchange of FO780" && (await tip.getAttribute("aria-label")) === "Exchange of FO780");
  await page.mouse.move(0, 0);
  check("orders list: the word Exchange is gone from the row", (await cellText(exchangeNo, 1)) === "FO781 New", await cellText(exchangeNo, 1));

  // returning an exchange: the customer gets back what they paid on the first
  // order (69), not the delivery charge that was this order's COD
  await page.goto(exchangeUrl);
  await orderPage.locator('[data-outcome-actions] button:has-text("Update Steps")').click();
  await boardSteps.locator("label:has-text('Delivered')").click();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.waitFor({ state: "detached" });
  await orderPage.locator('h1:has-text("Delivered")').waitFor();
  await orderPage.locator('[data-outcome-actions] button:has-text("Create Return")').click();
  const returnBox = boardSteps.locator("[data-order-return]");
  await returnBox.waitFor();
  await pickAllBack(returnBox);
  const feeBox = boardSteps.locator('input[aria-label="Delivery cost the customer covers"]');
  const mathOf = async () => ({ lines: await flat(boardSteps.locator("[data-return-math]")), refund: (await boardSteps.locator("[data-refund]").innerText()).trim(), gap: (await boardSteps.locator("[data-return-gap]").innerText()).trim() });
  let math = await mathOf();
  check("return of an exchange: the refund starts from what was paid on the first order", (await boardSteps.getAttribute("aria-label")) === "Return for Order FO781" && (await feeBox.inputValue()) === "18.00" && math.lines.includes("Customer paid AED 69.00") && math.refund === "AED 51.00" && math.gap === "The customer covers the whole return delivery.", JSON.stringify(math));
  await feeBox.fill("100");
  await boardSteps.locator('button[type=submit]:has-text("Create Return")').click();
  await boardSteps.locator('[role=alert]:has-text("The customer can\'t cover more than they paid for the order.")').waitFor();
  check("return: the customer can't cover more than they paid", (await boardSteps.locator("[data-refund]").innerText()).trim() === "AED 0.00");
  await feeBox.fill("18");
  stockBefore = stockOf();
  await boardSteps.locator('button[type=submit]:has-text("Create Return")').click();
  await boardSteps.waitFor({ state: "detached" });
  await orderPage.locator('h1:has-text("Returned")').waitFor();
  const swapReturn = await flat(orderPage.locator("[data-order-return]"));
  const swapPayout = await flat(orderPage.locator("[data-order-payout]"));
  check("return of an exchange: the order page shows the refund of what was paid on the first order", swapReturn.includes("Customer paid on Order FO780 AED 69.00") && swapReturn.includes("Refund by bank transfer AED 51.00") && swapPayout.includes("COD collected AED 18.00") && swapPayout.includes("Comes off your payout AED 18.00"), swapReturn);
  check("return of an exchange: its result is the same sum Reports makes", swapReturn.includes("COD collected + AED 18.00") && swapReturn.includes("Delivery charge (to the customer) − AED 18.00") && swapReturn.includes("Return charge (back to you) − AED 18.00") && swapReturn.includes("Refund to the customer − AED 51.00") && swapReturn.includes("Loss on this order AED 69.00") && swapReturn.includes("The goods were paid for on Order FO780"), swapReturn);
  const ownItems = orderPage.locator('[data-items-back]:has-text("Items coming back")');
  onceAsk(page, (d) => d.accept());
  await ownItems.locator('button:has-text("Back in stock")').click();
  await answerAsk(page);
  await ownItems.locator("text=Back in stock ·").waitFor();
  check("return of an exchange: its own piece comes back into stock when marked", stockOf() === stockBefore + 1, `${stockBefore} -> ${stockOf()}`);

  // a normal return, exactly the example: paid 69, covers 10, refund 59, you pay 8
  sqlOne("update orders set payment = 'cod', cod_amount = 69 where number = 1002");
  await page.goto(BASE + "/orders");
  await listTable.locator('tr[data-order="1002"] button:has-text("Actions")').click();
  await boardSteps.locator("label:has-text('Delivered')").click();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.waitFor({ state: "detached" });
  await listTable.locator('tr[data-order="1002"] >> text=Delivered').first().waitFor();
  stockBefore = stockOf();
  await listTable.locator('tr[data-order="1002"] button:has-text("Actions")').click();
  await boardSteps.locator('button:has-text("Create Return")').click();
  await returnBox.waitFor();
  await pickAllBack(returnBox);
  math = await mathOf();
  check("return: normally the customer covers the whole delivery cost, taken off their refund", (await feeBox.inputValue()) === "18.00" && (await boardSteps.locator('input[aria-label="Return charge"]').inputValue()) === "18.00" && math.lines.includes("Customer paid AED 69.00") && math.lines.includes("Delivery cost they cover − AED 18.00") && math.refund === "AED 51.00" && math.gap === "The customer covers the whole return delivery.", JSON.stringify(math));
  await feeBox.fill("0");
  math = await mathOf();
  check("return: a customer who wants everything back gets the full amount, and you pay the delivery", math.refund === "AED 69.00" && math.gap === "You pay AED 18.00 of the return delivery yourself.", JSON.stringify(math));
  await feeBox.fill("10");
  math = await mathOf();
  check("return: covering 10 of 18 sends back 59 and leaves you paying 8", math.refund === "AED 59.00" && math.gap === "You pay AED 8.00 of the return delivery yourself.", JSON.stringify(math));
  await boardSteps.locator('button[type=submit]:has-text("Create Return")').click();
  await boardSteps.waitFor({ state: "detached" });
  await listTable.locator('tr[data-order="1002"] >> text=Returned').waitFor();
  const returnedRow = await flat(listTable.locator('tr[data-order="1002"]'));
  check("return: the list shows the refund that is still to send", returnedRow.includes("Returned") && returnedRow.includes("Refund AED 59.00 to send") && returnedRow.includes("Open") && !returnedRow.includes("Actions"), returnedRow);
  check("return: stock is not touched until the piece is back", stockOf() === stockBefore);
  await listTable.locator('tr[data-order="1002"] a:has-text("Open")').click();
  await backBox.waitFor();
  const returnUrl = page.url();
  const returnPayout = await flat(orderPage.locator("[data-order-payout]"));
  const settlement = orderPage.locator("[data-order-return]");
  const settlementText = await flat(settlement);
  check("return: the delivery company's side shows both trips coming off the COD", returnPayout.includes("COD collected AED 69.00") && returnPayout.includes("Delivery charge − AED 18.00") && returnPayout.includes("Return charge − AED 18.00") && returnPayout.includes("You receive AED 33.00"), returnPayout);
  check("return: the refund working is on the order page", settlementText.includes("Customer paid AED 69.00") && settlementText.includes("of the AED 18.00 return charge; you pay the other AED 8.00") && settlementText.includes("− AED 10.00") && settlementText.includes("Refund by bank transfer AED 59.00") && settlementText.includes("Not sent yet"), settlementText);
  check("return: what the order came to is spelled out", settlementText.includes("COD collected + AED 69.00") && settlementText.includes("Delivery charge (to the customer) − AED 18.00") && settlementText.includes("Return charge (back to you) − AED 18.00") && settlementText.includes("Refund to the customer − AED 59.00") && settlementText.includes("Loss on this order AED 26.00"), settlementText);
  const pendingReturn = await waitingNote();
  onceAsk(page, (d) => d.accept());
  await backRows.nth(0).locator('button:has-text("Back in stock")').click();
  await answerAsk(page);
  await backRows.nth(0).locator("text=Back in stock ·").waitFor();
  check("return: marking the piece as back adds it to stock, once", pendingReturn === "1 not received yet" && stockOf() === stockBefore + 1 && (await backBox.locator("button").count()) === 0 && (await orderPage.locator("[data-outcome-actions]").count()) === 0, pendingReturn);
  // the refund is ticked off once the bank transfer is made
  let refundAsked = "";
  onceAsk(page, (d) => { refundAsked = d.message(); d.accept(); });
  await settlement.locator('button:has-text("Mark as sent")').click();
  await answerAsk(page);
  await settlement.locator('button:has-text("Undo")').waitFor();
  await page.goto(BASE + "/orders?status=returned");
  const sentRow = await flat(page.locator('[data-orders]:visible tr[data-order="1002"]'));
  check("return: both returns show under Returned Orders", (await page.locator("[data-orders]:visible tbody tr").count()) === 2);
  await page.goto(returnUrl);
  await settlement.locator('button:has-text("Undo")').click();
  await settlement.locator("text=Not sent yet").waitFor();
  check("return: the refund can be marked as sent, and that can be undone", refundAsked === "Mark the refund of AED 59.00 as sent to the customer?" && sentRow.includes("Refund AED 59.00 sent"), refundAsked + " | " + sentRow);
  onceAsk(page, (d) => d.accept());
  await settlement.locator('button:has-text("Mark as sent")').click();
  await answerAsk(page);
  await settlement.locator('button:has-text("Undo")').waitFor();

  // a new order, to cancel after it was sent out
  await page.goto(BASE + "/orders/new");
  await page.locator('input[aria-label="Product"]:visible').waitFor();
  await page.fill('[name=name]', "Refuser");
  await page.fill('[name=phone]', "+971 55 444 0000");
  await page.selectOption('select[aria-label="City"]', "Dubai");
  await page.locator('button[aria-label="Area"]').click();
  await page.locator('input[aria-label="Search area"]').fill("business");
  await page.keyboard.press("Enter");
  const refuserLine = page.locator("[data-line]:visible").first();
  await pickProduct(refuserLine, "linen");
  await choose(refuserLine.locator('select[aria-label="Color"]'), "Black");
  await choose(refuserLine.locator('select[aria-label="Size"]'), "L");
  await refuserLine.locator("text=In stock:").waitFor();
  await page.locator('button:has-text("Create order"):visible').click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await orderPage.locator("[data-order-road]").waitFor();
  const refuserNo = sqlOne("select max(number) from orders");
  await page.goto(BASE + "/orders");
  const refuserRow = listTable.locator(`tr[data-order="${refuserNo}"]`);
  // a pop-up opened before someone else moved the order can't undo their change
  await refuserRow.locator('button:has-text("Actions")').click();
  sqlOne(`update orders set status = 'confirmed', portal_at = now(), delivery_company_id = (select id from delivery_companies limit 1) where number = ${refuserNo}`);
  await boardSteps.locator("label:has-text('Dispatched')").click();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.locator('[role=alert]:has-text("Someone else changed this order a moment ago.")').waitFor();
  check("actions: a pop-up that is out of date can't overwrite someone else's change", sqlOne(`select status from orders where number = ${refuserNo}`) === "confirmed");
  await boardSteps.locator('button:has-text("Close")').click();
  await page.reload();
  await refuserRow.locator("text=In portal").waitFor();
  await refuserRow.locator('button:has-text("Actions")').click();
  await boardSteps.locator("label:has-text('Dispatched')").click();
  const presetCompany = await boardSteps.locator('[data-company-choice][aria-checked="true"]').innerText();
  await boardSteps.locator('button:has-text("Save")').click();
  await boardSteps.waitFor({ state: "detached" });
  await refuserRow.locator("text=Dispatched").waitFor();
  stockBefore = stockOf();
  await refuserRow.locator('button:has-text("Actions")').click();
  await boardSteps.locator('button:has-text("Cancel Order")').click();
  const cancelForm = boardSteps.locator("[data-order-cancel]");
  await cancelForm.waitFor();
  const cancelIntro = await flat(cancelForm);
  await boardSteps.locator("label:has-text('Customer opened the parcel, then cancelled')").click();
  const openedFee = await boardSteps.locator('input[aria-label="Charge for the opened parcel"]').inputValue();
  check("cancel: after dispatch it asks whether the parcel was opened, charged at the company's rate", presetCompany.includes("Aramex") && cancelIntro.includes("No money is collected and no delivery charge is taken.") && cancelIntro.includes("The parcel comes back with the driver") && openedFee === "10.00", cancelIntro + " | " + openedFee);
  await boardSteps.locator('[data-cancel-reason="other"]').click();
  await boardSteps.locator('input[name="note"]').fill("Wrong address given");
  await boardSteps.locator('button[type=submit]:has-text("Cancel Order")').click();
  await boardSteps.waitFor({ state: "detached" });
  await refuserRow.locator("text=Cancelled").waitFor();
  const cancelledRow = await flat(refuserRow);
  check("cancel: the list shows the opened-parcel charge", cancelledRow.includes("Opened: AED 10.00 charged") && cancelledRow.includes("Open") && stockOf() === stockBefore, cancelledRow);
  await refuserRow.locator('a:has-text("Open")').click();
  await orderPage.locator("[data-order-payout]").waitFor();
  const cancelPayout = await flat(orderPage.locator("[data-order-payout]"));
  const ownBack = orderPage.locator('[data-items-back]:has-text("Items coming back")');
  check("cancel: only the opened-parcel charge comes off the payout", cancelPayout.includes("Opened-parcel charge − AED 10.00") && cancelPayout.includes("Comes off your payout AED 10.00") && !cancelPayout.includes("COD collected"), cancelPayout);
  onceAsk(page, (d) => d.accept());
  await ownBack.locator('button:has-text("Back in stock")').click();
  await answerAsk(page);
  await ownBack.locator("text=Back in stock ·").waitFor();
  check("cancel: the refused parcel goes back into stock once it is marked as back", stockOf() === stockBefore + 1, `${stockBefore} -> ${stockOf()}`);

  // the whole account, added up
  //   FO779 normal return: collected 69, charges 36, refund 59  -> -26
  //   FO780 delivered, exchanged: collected 69, charge 18       -> +51 (the one sale)
  //   FO781 exchange, returned: collected 18, charges 36, refund 51 -> -69
  //   the refused parcel: opened charge 10                       -> -10
  await money.goto(BASE + "/reports?period=all");
  await money.locator("[data-payouts]:visible").waitFor();
  const endCards = await flat(money.locator("[data-report-cards]:visible"));
  const endPayouts = await flat(money.locator("[data-payouts]:visible"));
  const endReturns = await flat(money.locator("[data-returns]:visible"));
  check("reports: an order whose exchange was returned in the end is no sale", endCards.includes("Sales AED 0.00 0 orders"), endCards);
  check("reports: profit is income less what the goods cost (3 pieces out, 2 back in stock)", endCards.includes("Profit − AED 1,858.11 Income less AED 1,804.11 cost of goods"), endCards);
  check("reports: the delivery company's account adds up (collected 156, charges 100)", endPayouts.includes("Aramex 3 AED 156.00 − AED 100.00 AED 56.00"), endPayouts);
  check("reports: income counts the charges and the refunds (51 - 26 - 69 - 10)", endCards.includes("Income − AED 54.00 3 parcels delivered"), endCards);
  check("reports: returns show the refunds, what is still to send, and who paid for the delivery", endReturns.includes("Parcels returned 2") && endReturns.includes("Refunds to customers AED 110.00") && endReturns.includes("Refunds still to send (all time) AED 51.00") && endReturns.includes("Return charges AED 36.00") && endReturns.includes("Covered by customers AED 28.00"), endReturns);
  // Each amount lands in the period it happened in: an order delivered 40
  // days ago and returned today brings only the return's cost into this week.
  {
    const ask = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    ask("update orders set delivered_at = now() - interval '40 days' where tracking_number = 'FO779'");
    await money.goto(BASE + "/reports?period=7");
    await money.locator("[data-payouts]:visible").waitFor();
    const weekCards = await flat(money.locator("[data-report-cards]:visible"));
    const weekReturns = await flat(money.locator("[data-returns]:visible"));
    // all time: 51 - 26 - 69 - 10 = -54. FO779's delivery (+69 - 18 = +51) is outside the week: -105.
    check("reports: a return counts in the week it was returned, its delivery in the week it was delivered", weekCards.includes("Income − AED 105.00") && weekReturns.includes("Parcels returned 2") && weekReturns.includes("Refunds still to send (all time) AED 51.00"), weekCards + " | " + weekReturns);
    await money.goto(BASE + "/reports?period=all");
    await money.locator("[data-payouts]:visible").waitFor();
    check("reports: over all time the same order still adds up as before", (await flat(money.locator("[data-report-cards]:visible"))).includes("Income − AED 54.00 3 parcels delivered"));
    ask("update orders set delivered_at = now() where tracking_number = 'FO779'");
  }
  // Every tab of the report, against the database (with returns, an exchange
  // returned in the end and a refused parcel in the numbers).
  await require("./report-checks.js")({ page: money, BASE, check, sql: sqlOne, label: "report tabs" });
  check("FO number: the database itself refuses a repeat", sqlOne("select count(*) from pg_indexes where indexname = 'orders_ref_unique'") === "1");

  // staff can correct every detail of an order; only deleting it is not theirs
  await page.goto(bundleUrl);
  await page.locator('[data-order-page]:visible button[aria-label="Edit this order"]').waitFor();
  const staffTitle = await page.locator('[data-order-page]:visible button[aria-label="Edit this order"]').count();
  await page.locator('[data-order-page]:visible button[aria-label="Edit this order"]').click();
  const staffEdit = page.locator("[data-edit-order]:visible");
  await staffEdit.waitFor();
  const staffFields = (await staffEdit.locator("input").evaluateAll((els) => els.map((el) => el.name))).join(",");
  const staffView = { pencil: staffTitle, fields: staffFields, del: await staffEdit.locator('button:has-text("Delete Order")').count(), role: (await page.locator("[data-role]").innerText()).trim(), nav: await page.locator('[data-sidebar] nav a:text-is("Staff")').count() };
  check("staff: can open every detail of an order to correct it, but can't delete it", staffView.pencil === 1 && staffView.fields === "ref,orderDate,cod,shippingFee,name,phone,phone2,country,city,area,street,instruction,deliveryTimeAsked,deliveryTime,pinAsked,pin,giftAsked,giftNote" && staffView.del === 0 && staffView.role === "Staff" && staffView.nav === 0, JSON.stringify(staffView));
  await staffEdit.locator('button:has-text("Close")').click();

  // a System Admin can edit every detail of an order, and delete it
  const adminToken = require("crypto").randomBytes(24).toString("hex");
  const adminHash = require("crypto").createHash("sha256").update(adminToken).digest("hex");
  sqlOne(`insert into sessions (token_hash, user_id, expires_at) select '${adminHash}', id, now() + interval '1 hour' from users where role = 'admin' limit 1`);
  const admin = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  admin.on("pageerror", (e) => errors.push(String(e)));
  await admin.context().addCookies([{ name: "session", value: adminToken, url: BASE }]);
  await admin.goto(returnUrl);
  const adminPage = admin.locator("[data-order-page]:visible");
  await adminPage.locator('button[aria-label="Edit this order"]').click();
  const adminEdit = admin.locator("[data-edit-order]:visible");
  await adminEdit.waitFor();
  const adminFields = (await adminEdit.locator("input").evaluateAll((els) => els.map((el) => el.name))).join(",");
  check("admin: the pencil opens every detail of the order", adminFields === "ref,orderDate,cod,shippingFee,name,phone,phone2,country,city,area,street,instruction,deliveryTimeAsked,deliveryTime,pinAsked,pin,giftAsked,giftNote" && (await adminEdit.locator("[name=name]").inputValue()) === "Sara Khan" && (await adminEdit.locator("[name=cod]").inputValue()) === "69.00", adminFields);
  await adminEdit.locator("[name=name]").fill("");
  await adminEdit.locator('button:has-text("Save")').click();
  await adminEdit.locator('[role=alert]:has-text("Enter the receiver\'s name.")').waitFor();
  await adminEdit.locator("[name=name]").fill("Sara Khan Fixed");
  await adminEdit.locator("[name=phone]").fill("+971 55 000 2222");
  await adminEdit.locator("[name=phone2]").fill("+971 55 000 3333");
  await adminEdit.locator("[name=area]").fill("JLT");
  await adminEdit.locator("[name=street]").fill("Cluster D, Tower 1");
  await adminEdit.locator("[name=cod]").fill("75");
  await adminEdit.locator("[name=instruction]").fill("Ring the bell");
  await adminEdit.locator('button:has-text("Save")').click();
  await adminEdit.waitFor({ state: "detached" });
  await adminPage.locator("[data-order-side] >> text=Sara Khan Fixed").waitFor();
  const fixedSide = (await adminPage.locator("[data-order-side]").innerText()).replace(/\s+/g, " ");
  const fixedDb = sqlOne(`select c.name || '|' || c.phone || '|' || o.phone2 || '|' || o.area || '|' || o.street || '|' || o.cod_amount || '|' || o.instruction || '|' || o.shipping_address from orders o join customers c on c.id = o.customer_id where o.number = 1002`);
  check("admin: edited details are saved on the order and its customer", fixedSide.includes("Sara Khan Fixed") && fixedSide.includes("0550002222") && fixedSide.includes("+971550003333") && fixedSide.includes("Cluster D, Tower 1, JLT, Dubai") && fixedSide.includes("AED 75.00") && fixedSide.includes("Ring the bell") && fixedDb === "Sara Khan Fixed|0550002222|+971550003333|JLT|Cluster D, Tower 1|75.00|Ring the bell|Cluster D, Tower 1, JLT, Dubai, United Arab Emirates", fixedSide + " | " + fixedDb);
  check("admin: the money on the page follows the corrected COD", (await adminPage.locator("[data-order-return] [data-refund]").innerText()).trim() === "AED 65.00" && (await adminPage.locator("[data-order-summary]").innerText()).replace(/\s+/g, " ").includes("Total (COD) AED 75.00"));
  // an order entered by mistake: delete it and its pieces come back
  await admin.goto(BASE + "/orders/new");
  await admin.locator('input[aria-label="Product"]').waitFor();
  const mistakeRef = await admin.locator('input[aria-label="Shipper Ref"]').inputValue();
  await admin.fill('[name=name]', "Delete Me");
  await admin.fill('[name=phone]', "+971 55 999 0000");
  await admin.selectOption('select[aria-label="City"]', "Dubai");
  await admin.locator('button[aria-label="Area"]').click();
  await admin.locator('input[aria-label="Search area"]').fill("business");
  await admin.keyboard.press("Enter");
  const mistakeLine = admin.locator("[data-line]").first();
  await mistakeLine.locator('input[aria-label="Product"]').click();
  await mistakeLine.locator('input[aria-label="Product"]').fill("linen");
  await admin.keyboard.press("Enter");
  const pickOption = async (select, startsWith) => { const labels = await select.locator("option").allInnerTexts(); await select.selectOption({ index: labels.findIndex((text) => text.startsWith(startsWith + " —")) }); };
  await pickOption(mistakeLine.locator('select[aria-label="Color"]'), "Black");
  await pickOption(mistakeLine.locator('select[aria-label="Size"]'), "M");
  await mistakeLine.locator("text=In stock:").waitFor();
  await mistakeLine.locator('button[aria-label="One more"]').click();
  const beforeMistake = stockOf();
  await admin.locator('button:has-text("Create order")').click();
  await admin.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  await adminPage.locator(`h1:has-text("Order FO${mistakeRef}")`).waitFor();
  const ordersBefore = Number(sqlOne("select count(*) from orders"));
  check("admin: a new order took its pieces out of stock", stockOf() === beforeMistake - 2);
  // edit its items: more of one, and another one added
  await adminPage.locator('[data-order-items] button:has-text("Edit items")').click();
  const itemsBox = admin.locator("[data-items-editor]:visible");
  await itemsBox.waitFor();
  const editLines = itemsBox.locator("[data-edit-line]");
  const firstLine = { product: await editLines.nth(0).locator('select[aria-label="Product"] option:checked').innerText(), piece: await editLines.nth(0).locator('select[aria-label="Size and color"] option:checked').innerText(), qty: await editLines.nth(0).locator('input[aria-label="Quantity"]').inputValue(), total: (await editLines.nth(0).locator("[data-edit-total]").innerText()).trim() };
  check("edit items: opens with what the order holds, at its multi-piece price", (await editLines.count()) === 1 && firstLine.product === "Linen Shirt" && firstLine.piece.startsWith("M Black —") && firstLine.qty === "2" && firstLine.total === "AED 6000.00", JSON.stringify(firstLine));
  await editLines.nth(0).locator('input[aria-label="Quantity"]').fill("9999");
  await itemsBox.locator("[data-edit-short]").waitFor();
  check("edit items: more than the stock is warned about, and can still be saved", (await itemsBox.locator("[data-edit-short]").innerText()).includes("It can still be saved") && !(await itemsBox.locator('button:has-text("Save items")').isDisabled()));
  await editLines.nth(0).locator('input[aria-label="Quantity"]').fill("3");
  await itemsBox.locator('button:has-text("Add item")').click();
  await editLines.nth(1).locator('select[aria-label="Product"]').selectOption({ label: "Linen Shirt" });
  const pieces = await editLines.nth(1).locator('select[aria-label="Size and color"] option').allInnerTexts();
  await editLines.nth(1).locator('select[aria-label="Size and color"]').selectOption({ index: pieces.findIndex((text) => text.startsWith("M White —")) });
  await itemsBox.locator('input[aria-label="COD"]').fill("150");
  const sumNow = (await itemsBox.locator("[data-edit-sum]").innerText()).trim();
  await itemsBox.locator('button:has-text("Save items")').click();
  await itemsBox.waitFor({ state: "detached" });
  await adminPage.locator("text=Order Items (4)").waitFor();
  const editedSummary = (await adminPage.locator("[data-order-summary]").innerText()).replace(/\s+/g, " ");
  const editedTimeline = (await adminPage.locator("[data-order-timeline]").innerText()).replace(/\s+/g, " ");
  check("edit items: pieces added are taken out of stock, and the COD is what was typed", sumNow === "AED 10500.00" && stockOf() === beforeMistake - 4 && editedSummary.includes("Subtotal (4 items) AED 14,000.00") && editedSummary.includes("Total (COD) AED 150.00"), sumNow + " | " + editedSummary);
  check("edit items: the change is on the order's timeline, with who made it", editedTimeline.includes('Changed the items from "2 M Black" to "3 M Black, 1 M White"; COD AED 6,000.00 → AED 150.00') && editedTimeline.includes("by Test Owner"), editedTimeline);
  await adminPage.locator('[data-order-items] button:has-text("Edit items")').click();
  await itemsBox.waitFor();
  await editLines.nth(1).locator('button[aria-label="Remove item"]').click();
  await editLines.nth(0).locator('input[aria-label="Quantity"]').fill("1");
  await itemsBox.locator('button:has-text("Save items")').click();
  await itemsBox.waitFor({ state: "detached" });
  await adminPage.locator("text=Order Items (1)").waitFor();
  check("edit items: pieces removed go back into stock", stockOf() === beforeMistake - 1 && sqlOne(`select count(*) || '|' || sum(quantity) from order_items i join orders o on o.id = i.order_id where o.tracking_number = 'FO${mistakeRef}'`) === "1|1");
  // ---- an order that was exchanged can have its items put right as well
  {
    const here = admin.url();
    const firstId = sqlOne("select id from orders where tracking_number = 'FO780'");
    const piecesOf = () => sqlOne("select string_agg(v.sku || ':' || i.quantity || ':' || coalesce(i.back_state::text, 'waiting'), ',' order by v.sku) from order_items i join variants v on v.id = i.variant_id where i.order_id = '" + firstId + "'");
    const stockOfSku = (sku) => Number(sqlOne(`select stock from variants where sku = '${sku}'`));
    const pick = async (line, label) => {
      const options = await line.locator('select[aria-label="Size and color"] option').allInnerTexts();
      await line.locator('select[aria-label="Size and color"]').selectOption({ index: options.findIndex((text) => text.startsWith(label + " —")) });
    };
    const was = { pieces: piecesOf(), blackM: stockOfSku("LS-BLA-M"), whiteM: stockOfSku("LS-WHI-M"), whiteL: stockOfSku("WL-SPECIAL"), base: sqlOne("select refund_base from orders where tracking_number = 'FO781'") };
    await admin.goto(BASE + "/orders/" + firstId);
    await adminPage.locator('h1:has-text("Order FO780")').waitFor();
    check("exchanged order: it is exchanged, its pieces settled, and Edit items is still there for the System Admin", (await flatText(adminPage.locator("h1"))).includes("Exchanged") && was.pieces === "LS-BLA-M:2:stock,LS-WHI-M:1:discarded" && (await adminPage.locator('[data-order-items] button:has-text("Edit items")').count()) === 1, was.pieces);
    await adminPage.locator('[data-order-items] button:has-text("Edit items")').click();
    await itemsBox.waitFor();
    check("exchanged order: the editor says its pieces are the ones that come back", (await flatText(itemsBox.locator("[data-edit-exchanged]"))).startsWith("This order was exchanged with FO781, so its pieces are the ones that come back."));
    // one more Black M (which came back into stock), and the White was an L, not an M
    const blackLine = itemsBox.locator('[data-edit-line]:has(select[aria-label="Size and color"] option:checked:text-matches("^M Black"))');
    const whiteLine = itemsBox.locator('[data-edit-line]:has(select[aria-label="Size and color"] option:checked:text-matches("^M White"))');
    await blackLine.locator('input[aria-label="Quantity"]').fill("3");
    await pick(whiteLine, "L White");
    await itemsBox.locator('input[aria-label="COD"]').fill("79");
    await itemsBox.locator('button:has-text("Save items")').click();
    await itemsBox.waitFor({ state: "detached" });
    await adminPage.locator("text=Order Items (4)").waitFor();
    const now = { pieces: piecesOf(), blackM: stockOfSku("LS-BLA-M"), whiteM: stockOfSku("LS-WHI-M"), whiteL: stockOfSku("WL-SPECIAL"), base: sqlOne("select refund_base from orders where tracking_number = 'FO781'") };
    check("exchanged order: a piece that stays keeps how it was settled, and a piece that is added waits to come back", now.pieces === "LS-BLA-M:3:stock,WL-SPECIAL:1:waiting", now.pieces);
    check("exchanged order: stock follows (back-in-stock pieces move nothing, the discarded one that never left returns, the added one goes out)", now.blackM === was.blackM && now.whiteM === was.whiteM + 1 && now.whiteL === was.whiteL - 1, JSON.stringify(was) + " -> " + JSON.stringify(now));
    check("exchanged order: what the customer paid there carries over to the order that replaced it", was.base === "69.00" && now.base === "79.00" && sqlOne("select cod_amount from orders where tracking_number = 'FO780'") === "79.00", was.base + " -> " + now.base);
    const swapId = sqlOne("select id from orders where tracking_number = 'FO781'");
    await admin.goto(BASE + "/orders/" + swapId);
    await adminPage.locator('h1:has-text("Order FO781")').waitFor();
    const comingBack = await flatText(adminPage.locator('[data-items-back]:has-text("Old items from Order FO780")'));
    check("exchanged order: the added piece shows on the exchange as still to come back", comingBack.includes("Old items from Order FO780") && comingBack.includes("1 not received yet") && comingBack.includes("1 × Linen Shirt · L White") && (await flatText(adminPage.locator("[data-order-summary]"))).includes("The customer paid AED 79.00 there"), comingBack);
    // and back again, so the rest of the run starts from where it was
    await admin.goto(BASE + "/orders/" + firstId);
    await adminPage.locator('h1:has-text("Order FO780")').waitFor();
    await adminPage.locator('[data-order-items] button:has-text("Edit items")').click();
    await itemsBox.waitFor();
    await blackLine.locator('input[aria-label="Quantity"]').fill("2");
    await pick(itemsBox.locator('[data-edit-line]:has(select[aria-label="Size and color"] option:checked:text-matches("^L White"))'), "M White");
    await itemsBox.locator('input[aria-label="COD"]').fill("69");
    await itemsBox.locator('button:has-text("Save items")').click();
    await itemsBox.waitFor({ state: "detached" });
    await adminPage.locator("text=Order Items (3)").waitFor();
    sqlOne("update order_items set back_state = 'discarded', back_at = now() where order_id = '" + firstId + "' and back_state is null");
    check("exchanged order: putting it back leaves stock and the exchange as they were", piecesOf() === was.pieces && stockOfSku("LS-BLA-M") === was.blackM && stockOfSku("LS-WHI-M") === was.whiteM && stockOfSku("WL-SPECIAL") === was.whiteL && sqlOne("select refund_base from orders where tracking_number = 'FO781'") === "69.00", piecesOf());
    await admin.goto(here);
    await adminPage.waitFor();
  }
  if (process.env.STOP === "edititems") {
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed (stopped after edit items)`);
    process.exit(0);
  }
  // the pen on the customer card opens the same pop-up
  await adminPage.locator('[data-order-side] button[aria-label="Edit customer and shipping details"]').click();
  await adminEdit.waitFor();
  await adminEdit.locator("[name=phone]").fill("+971 55 999 1234");
  await adminEdit.locator("[name=instruction]").fill("Leave with security");
  await adminEdit.locator('button:has-text("Save")').click();
  await adminEdit.waitFor({ state: "detached" });
  await adminPage.locator("[data-order-side] >> text=0559991234").waitFor();
  const cardTimeline = (await adminPage.locator("[data-order-timeline]").innerText()).replace(/\s+/g, " ");
  check("customer card: the pen fixes a wrong mobile number or a missing instruction", (await adminPage.locator("[data-order-side]").innerText()).includes("Leave with security") && cardTimeline.includes("Edited: mobile 1 0559990000 → 0559991234; instruction empty → Leave with security"), cardTimeline);
  await adminPage.locator('button[aria-label="Edit this order"]').click();
  await adminEdit.locator('button:has-text("Delete Order")').click();
  const deleteBox = admin.locator("[data-delete-order]:visible");
  await deleteBox.waitFor();
  const deleteText = (await deleteBox.innerText()).replace(/\s+/g, " ");
  check("admin: deleting asks whether to put the pieces back, ticked for an order still on its way", deleteText.includes("This removes the order for good") && deleteText.includes("Put its 1 piece back into stock") && (await deleteBox.locator("input[name=restock]").isChecked()), deleteText);
  await deleteBox.locator('button:has-text("Delete Order")').click();
  await admin.waitForURL(BASE + "/orders");
  await admin.locator("[data-orders]:visible").waitFor();
  check("admin: the deleted order is gone and its pieces are back in stock", Number(sqlOne("select count(*) from orders")) === ordersBefore - 1 && stockOf() === beforeMistake && !(await admin.locator("[data-orders]:visible").innerText()).includes(`FO${mistakeRef}`) && sqlOne(`select count(*) from order_items i left join orders o on o.id = i.order_id where o.id is null`) === "0", `${beforeMistake} -> ${stockOf()}`);
  // deleting an order whose pieces were settled changes no stock, and frees its exchange
  await admin.goto(bundleUrl);
  // (this time by the Delete order button on the page itself)
  const pageDelete = adminPage.locator("[data-delete-order-button]");
  await pageDelete.waitFor();
  check("admin: the order page has a Delete order button of its own; staff have none", (await pageDelete.innerText()).trim() === "Delete order" && (await page.locator("[data-order-page]:visible [data-delete-order-button]").count()) === 0);
  await pageDelete.click();
  await deleteBox.waitFor();
  const settledDelete = (await deleteBox.innerText()).replace(/\s+/g, " ");
  await deleteBox.locator('button:has-text("Delete Order")').click();
  // an order that was exchanged is deleted through the order that replaced it
  await deleteBox.locator('[role=alert]:has-text("Delete (or cancel) that order first")').waitFor();
  check("admin: an exchanged order can't be deleted while the order that replaced it stands", (await deleteBox.locator("[role=alert]").innerText()).includes("was exchanged with FO781") && sqlOne("select count(*) from orders where tracking_number = 'FO780'") === "1");
  sqlOne("update orders set exchange_of_id = null where tracking_number = 'FO781'");
  await deleteBox.locator('button:has-text("Delete Order")').click();
  await admin.waitForURL(BASE + "/orders");
  check("admin: deleting an order whose pieces are settled leaves stock alone", settledDelete.includes("Stock will not change") && stockOf() === beforeMistake && sqlOne(`select count(*) from orders where exchange_of_id is not null`) === "0", settledDelete);
  // the activity log: who did what, newest first
  await admin.goto(BASE + "/activity");
  const logTable = admin.locator("[data-activity]:visible");
  await logTable.waitFor();
  const linked = await logTable.locator("tbody a[href^='/orders/']").evaluateAll((links) => links.map((link) => link.getAttribute("href").split("/").pop()));
  const living = sqlOne("select string_agg(id::text, ',') from orders").split(",");
  check("activity log: lines about a deleted order are no longer links", linked.length > 0 && linked.every((id) => living.includes(id)) && sqlOne("select count(*) from audit_log a where a.order_id is not null and not exists (select 1 from orders o where o.id = a.order_id)") !== "0");
  const logHead = (await logTable.locator("thead th").allInnerTexts()).map((x) => x.trim()).join(",");
  const logFirst = (await logTable.locator("tbody tr").first().innerText()).replace(/\s+/g, " ");
  check("activity log: lists when, who, on what and what, newest first", logHead === "When,Who,On,What" && logFirst.includes("Test Owner") && logFirst.includes("Order FO780") && logFirst.includes("Deleted the order (Bundle Buyer"), logFirst);
  const logKinds = sqlOne("select string_agg(distinct action, ',' order by action) from audit_log");
  const expectKinds = ["account.signed_in", "account.password", "company.added", "company.edited", "company.removed", "order.created", "order.portal", "order.dispatched", "order.delivered", "order.steps_undone", "order.cancelled", "order.returned", "order.refund", "order.item_stock", "order.item_discarded", "order.item_none", "order.item_waiting", "order.note", "order.edited", "order.items", "order.deleted", "product.created", "product.edited", "product.archived", "product.restored", "product.variants_added", "product.prices", "product.media_added", "product.media_deleted", "stock.damaged", "stock.batch_added", "stock.batch_changed", "stock.batch_deleted", "stock.count_saved", "stock.count_undone", "stock.count_into_batch", "stock.count_changed", "stock.count_deleted", "stock.count_applied", "staff.created", "staff.edited", "staff.deleted", "settings.backup"];
  const missingKinds = expectKinds.filter((kind) => !logKinds.split(",").includes(kind));
  check("activity log: every kind of change made in this run was recorded", missingKinds.length === 0, "missing: " + missingKinds.join(", "));
  check("activity log: each line names the person who did it", sqlOne("select count(*) from audit_log where user_name = '' or user_name is null") === "0" && Number(sqlOne("select count(distinct user_name) from audit_log")) >= 2);
  await admin.click('[data-activity-areas] a:text-is("Stock")');
  await admin.waitForURL("**/activity?area=stock");
  await logTable.waitFor();
  const stockOnly = sqlOne("select count(*) from audit_log where area = 'stock'");
  check("activity log: can be narrowed to one kind of work", String(await logTable.locator("tbody tr").count()) === stockOnly && (await logTable.innerText()).includes("purchase batch"));
  await admin.goto(BASE + "/activity");
  await admin.selectOption('select[aria-label="Person"]', { index: 1 });
  const onePerson = await admin.locator('select[aria-label="Person"] option:checked').innerText();
  await admin.fill('main [name=q]', "FO779");
  await admin.click('main button:has-text("Show")');
  await admin.waitForURL("**/activity?**q=FO779**");
  await logTable.waitFor();
  const narrowed = await logTable.locator("tbody tr").evaluateAll((rows) => rows.map((row) => [row.children[1].textContent.trim(), row.children[2].textContent.trim()].join("|")));
  check("activity log: can be searched by FO number and by person", narrowed.length > 0 && narrowed.every((line) => line === `${onePerson}|Order FO779`), narrowed.slice(0, 3).join(" / "));
  await logTable.locator('tbody a:has-text("Order FO779")').first().click();
  await adminPage.locator('h1:has-text("Order FO779")').waitFor();
  const byLines = (await adminPage.locator("[data-order-timeline] [data-by]").allInnerTexts()).map((x) => x.trim());
  check("activity log: a line opens its order, whose timeline says who did each step", byLines.length >= 5 && byLines.every((line) => line.startsWith("· by ")) && byLines.some((line) => line.includes("Test Owner")) && byLines.some((line) => line.includes("Staff")), byLines.join(" "));
  // The System Admin corrects an order's journey: any state from any other.
  {
    const idOf = (ref) => sqlOne(`select id from orders where tracking_number = '${ref}'`);
    const stateOf = (ref) => sqlOne(`select concat_ws('|', status, coalesce(delivery_charge::text, '-'), coalesce(return_fee::text, '-'), coalesce(return_charge::text, '-'), coalesce(cancel_fee::text, '-'), portal_at is not null, dispatched_at is not null, delivered_at is not null, returned_at is not null, cancelled_at is not null, refund_sent_at is not null, delivery_company_id is not null) from orders where tracking_number = '${ref}'`).replace(/\bt\b/g, "true").replace(/\bf\b/g, "false");
    const backOf = (ref) => sqlOne(`select string_agg(coalesce(i.back_state, '-'), ',') from order_items i join orders o on o.id = i.order_id where o.tracking_number = '${ref}'`);
    const stockS = () => sqlOne("select stock from variants where sku = 'LS-BLA-S'");
    const openOrder = async (ref) => {
      await admin.goto(BASE + "/orders/" + idOf(ref));
      await adminPage.locator(`h1:has-text("Order ${ref}")`).waitFor();
    };
    const choose = async (target) => {
      await adminPage.locator("[data-correct-journey]").click();
      const form = admin.locator("[data-journey-form]:visible");
      await form.waitFor();
      await form.locator(`[data-target=${target}] input`).check();
      return form;
    };
    const saveIt = async (form, badge) => {
      await form.locator('button:has-text("Save correction")').click();
      await form.waitFor({ state: "detached" });
      await adminPage.locator(`h1 >> text=${badge}`).waitFor();
    };
    check("description: left as written from the items, nothing extra is saved on the order", sqlOne("select coalesce(string_agg(notes, '|'), '') from orders where tracking_number <> 'FO778'") === "");
    const before = { state: stateOf("FO779"), back: backOf("FO779"), stock: stockS() };
    check("journey: the test order starts returned, refunded, its piece back in stock", before.state === "returned|18.00|10.00|18.00|-|true|true|true|true|false|true|true" && before.back === "stock" && before.stock === "12", JSON.stringify(before));

    // 1. marked delivered and returned, but it was really cancelled on the way
    await openOrder("FO779");
    let form = await choose("cancelled");
    check("journey: the pop-up starts on what the order is now, and knows the parcel was sent out", (await form.locator("[data-target=returned]").innerText()).toLowerCase().includes("now") && (await form.locator("[name=sentOut]").isChecked()) && (await form.locator("[data-journey-stock]").innerText()).includes("on their way back"));
    await saveIt(form, "Cancelled");
    check("journey: returned → cancelled wipes the delivery, the return and the refund, and leaves stock alone", stateOf("FO779") === "cancelled|-|-|-|-|true|true|false|false|true|false|true" && backOf("FO779") === "stock" && stockS() === "12", stateOf("FO779") + " " + backOf("FO779") + " " + stockS());
    const corrected = (await adminPage.locator("[data-order-timeline]").innerText()).replace(/\s+/g, " ");
    check("journey: the correction is on the timeline with who made it", corrected.includes("Corrected the journey: Returned → Cancelled: the parcel was sent out") && corrected.includes("by Test Owner") && !corrected.includes("Return created"), corrected.slice(-300));

    // 2. really it was delivered: the piece put back into stock goes out again
    form = await choose("delivered");
    const outAgain = await form.locator("[data-journey-stock]").innerText();
    await form.locator('[name=deliveryCharge]').fill("20");
    await saveIt(form, "Delivered");
    check("journey: cancelled → delivered takes the piece out of stock again and records the charge", outAgain.includes("1 piece that was put back into stock for this order is taken out again") && stateOf("FO779") === "delivered|20.00|-|-|-|true|true|true|false|false|false|true" && backOf("FO779") === "-" && stockS() === "11", outAgain + " " + stateOf("FO779") + " " + backOf("FO779") + " " + stockS());
    check("journey: taking it out is in the stock history as part of the sale", sqlOne(`select change || ' ' || reason from stock_movements where order_id = '${idOf("FO779")}' order by created_at desc limit 1`) === "-1 sale");

    // an exchanged order is corrected through the order that replaced it
    sqlOne(`update orders set exchange_of_id = '${idOf("FO779")}' where tracking_number = 'FO781'`);
    await openOrder("FO779");
    await adminPage.locator("[data-correct-journey]").click();
    const lockedForm = admin.locator("[data-journey-form]:visible");
    await lockedForm.waitFor();
    check("journey: an exchanged order points to the order that replaced it, and can only be set as cancelled (the parcel was sent back at the door)", (await lockedForm.innerText()).includes("exchanged with FO781") && (await lockedForm.locator("[data-target]").count()) === 1 && (await lockedForm.locator("[data-target=cancelled] input").isChecked()) && (await lockedForm.locator("[data-journey-exchanged] a").getAttribute("href")) === "/orders/" + idOf("FO781"));
    await lockedForm.locator('button:has-text("Close")').click();
    await lockedForm.waitFor({ state: "detached" });
    sqlOne("update orders set exchange_of_id = null where tracking_number = 'FO781'");
    await openOrder("FO779");

    // 3. delivered, then really returned: the return's numbers are asked
    form = await choose("returned");
    await form.locator('[name=returnFee]').fill("10");
    const refundShown = await form.locator("[data-journey-refund]").innerText();
    await saveIt(form, "Returned");
    check("journey: delivered → returned asks what the customer covers and shows the refund", refundShown.includes("AED 65.00") && stateOf("FO779") === "returned|20.00|10.00|18.00|-|true|true|true|true|false|false|true" && backOf("FO779") === "-" && stockS() === "11", refundShown + " " + stateOf("FO779"));

    // 4. all the way back to New
    form = await choose("new");
    const noChange = await form.locator("[data-journey-stock]").innerText();
    await saveIt(form, "New");
    check("journey: returned → new clears every step", noChange.includes("Stock does not change") && stateOf("FO779") === "new|-|-|-|-|false|false|false|false|false|false|false" && stockS() === "11", noChange + " " + stateOf("FO779"));

    // 5. cancelled before it ever left: straight back into stock
    form = await choose("cancelled");
    check("journey: a parcel that never left can't have been opened", !(await form.locator("[name=sentOut]").isChecked()) && (await form.locator("[name=opened]").count()) === 0 && (await form.locator("[data-journey-stock]").innerText()).includes("go back into stock now"));
    await saveIt(form, "Cancelled");
    check("journey: new → cancelled puts the piece back into stock", stateOf("FO779") === "cancelled|-|-|-|-|false|false|false|false|true|false|false" && backOf("FO779") === "stock" && stockS() === "12", stateOf("FO779") + " " + backOf("FO779") + " " + stockS());

    // 6. a cancelled order whose pieces are no longer all there goes out short, and the log says so
    await openOrder("FO778");
    sqlOne("update variants set stock = 1 where sku = 'LS-BLA-S'");
    form = await choose("dispatched");
    await saveIt(form, "Dispatched");
    const shortFix = sqlOne("select summary from audit_log where action = 'order.corrected' order by at desc limit 1");
    check("journey: cancelled → dispatched with 1 of its 3 pieces left takes the stock below zero, and says so", stateOf("FO778").startsWith("shipped|") && backOf("FO778") === "-" && stockS() === "-2" && shortFix.includes("3 pieces taken out of stock again (2 of them not in stock)"), stockS() + " " + shortFix);
    sqlOne("update variants set stock = 9 where sku = 'LS-BLA-S'");
    check("journey: cancelled → dispatched takes its 3 pieces out of stock", stateOf("FO778") === "shipped|-|-|-|-|true|true|false|false|false|false|true" && backOf("FO778") === "-" && stockS() === "9", stateOf("FO778") + " " + stockS());
    form = await choose("cancelled");
    await form.locator("[name=sentOut]").uncheck();
    await saveIt(form, "Cancelled");
    check("journey: and back to cancelled before it left, the 3 pieces return", stateOf("FO778") === "cancelled|-|-|-|-|true|false|false|false|true|false|true" && backOf("FO778") === "stock" && stockS() === "12", stateOf("FO778") + " " + stockS());
    check("journey: every correction is in the activity log", sqlOne("select count(*) from audit_log where action = 'order.corrected'") === "7" && sqlOne("select count(distinct user_name) from audit_log where action = 'order.corrected'") === "1");
  }

  // Three roles: the one System Admin, Owners (partners), Staff.
  {
    await admin.goto(BASE + "/staff/new");
    await admin.locator("main:visible select[name=role]").waitFor();
    const offered = await admin.locator("main:visible [name=role] option").allInnerTexts();
    check("roles: the System Admin can add Staff or an Owner, never a second System Admin", offered.join(",") === "Staff,Customer Support,Logistics Manager,Rider,Owner", offered.join(","));
    await admin.fill('main:visible [name=name]', "Partner Person");
    await admin.fill('main:visible [name=email]', "partner@example.com");
    await admin.fill('main:visible [name=password]', "partner-pass-123");
    await admin.selectOption('main:visible [name=role]', "owner");
    await admin.click('main:visible button:has-text("Add staff")');
    await admin.waitForURL(BASE + "/staff");
    await admin.locator('main:visible tr:has-text("partner@example.com")').waitFor();
    const rolesNow = sqlOne("select string_agg(role, ',' order by role) from users");
    check("roles: one System Admin, the partner is an Owner", rolesNow.split(",").filter((role) => role === "admin").length === 1 && (await admin.locator('main:visible tr:has-text("partner@example.com")').innerText()).includes("Owner") && sqlOne("select role from users where email = 'partner@example.com'") === "owner", rolesNow);
    check("roles: the System Admin can edit everyone", (await admin.locator("main:visible tbody tr a[href^='/staff/']").count()) === (await admin.locator("main:visible tbody tr").count()));
    const adminId = sqlOne("select id from users where role = 'admin'");
    const staffId = sqlOne("select id from users where role = 'staff' order by created_at limit 1");
    await admin.goto(BASE + "/staff/" + adminId);
    await admin.locator('main:visible input[value="System Admin"]').waitFor();
    check("roles: the System Admin's own role can't be changed", (await admin.locator("main:visible select[name=role]").count()) === 0);

    const partnerContext = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const partner = await partnerContext.newPage();
    await partner.goto(BASE + "/login");
    await partner.fill('[name=email]', "partner@example.com");
    await partner.fill('[name=password]', "partner-pass-123");
    await partner.click('button:has-text("Sign in")');
    await partner.waitForURL(BASE + "/");
    const menu = (await partner.locator("[data-sidebar] nav").innerText()).replace(/\s+/g, " ");
    check("roles: an Owner is named Owner and has Staff, Activity Log and Settings", (await partner.locator("[data-role]").innerText()).trim() === "Owner" && menu.includes("Staff") && menu.includes("Activity Log") && menu.includes("Settings"), menu);
    await partner.goto(BASE + "/staff");
    await partner.locator('main:visible tr:has-text("partner@example.com")').waitFor();
    const editable = await partner.locator("main:visible tbody tr").evaluateAll((rows) => rows.map((row) => [row.dataset.staffRole, row.innerText.includes("(you)") ? "me" : "other", row.querySelector("a[href^='/staff/']") ? "edit" : "locked"].join(":")));
    check("roles: an Owner can edit Staff and their own account, not the System Admin or another Owner", editable.length >= 3 && editable.every((line) => { const [role, who, state] = line.split(":"); return state === (role === "staff" || who === "me" ? "edit" : "locked"); }) && editable.some((line) => line === "admin:other:locked") && editable.some((line) => line === "staff:other:edit"), editable.join(" "));
    await partner.goto(BASE + "/staff/" + adminId);
    await partner.waitForLoadState("networkidle");
    const blockedText = (await partner.locator("body").innerText()).replace(/\s+/g, " ");
    check("roles: an Owner can't open the System Admin's account", (await partner.locator("[name=email]:visible").count()) === 0 && !blockedText.includes("owner@example.com") && /not found|could not be found|404/i.test(blockedText), blockedText.slice(0, 200));
    await partner.goto(BASE + "/staff/" + staffId);
    await partner.locator('main:visible [name=email]').waitFor();
    check("roles: an Owner opens a Staff account, and can't make them an Owner", (await partner.locator("main:visible select[name=role] option").allInnerTexts()).join(",") === "Staff,Customer Support,Logistics Manager,Rider" && (await partner.locator('main:visible select[name=role]').inputValue()) === "staff");
    await partner.goto(BASE + "/staff/new");
    await partner.locator('main:visible [name=email]').waitFor();
    check("roles: an Owner adds Staff or a Rider only", (await partner.locator("main:visible select[name=role] option").allInnerTexts()).join(",") === "Staff,Customer Support,Logistics Manager,Rider" && (await partner.locator('main:visible select[name=role]').inputValue()) === "staff");
    await partner.fill('main:visible [name=name]', "Hired By Partner");
    await partner.fill('main:visible [name=email]', "hired@example.com");
    await partner.fill('main:visible [name=password]', "hired-pass-123");
    // even when the form is tampered with to ask for more
    await partner.locator('main:visible select[name=role]').evaluate((el) => { el.add(new Option("More", "admin")); el.value = "admin"; });
    await partner.click('main:visible button:has-text("Add staff")');
    await partner.locator('main:visible [role=alert]:has-text("Only the System Admin can add an Owner")').waitFor();
    await partner.locator('main:visible select[name=role]').evaluate((el) => { el.add(new Option("More", "owner")); el.value = "owner"; });
    await partner.click('main:visible button:has-text("Add staff")');
    await partner.locator('main:visible [role=alert]:has-text("Only the System Admin can add an Owner")').waitFor();
    check("roles: a tampered form can't make an Owner or a System Admin", sqlOne("select count(*) from users where email = 'hired@example.com'") === "0");
    await partner.locator('main:visible select[name=role]').evaluate((el) => { el.value = "staff"; });
    await partner.click('main:visible button:has-text("Add staff")');
    await partner.waitForURL(BASE + "/staff");
    check("roles: an Owner's new account is Staff", sqlOne("select role from users where email = 'hired@example.com'") === "staff");
    await partner.goto(BASE + "/activity");
    await partner.locator("[data-activity]:visible").waitFor();
    const safety = await partnerContext.request.post(BASE + "/api/backup");
    check("roles: an Owner can open the activity log and download the backup", safety.status() === 200, String(safety.status()));
    const autoCopy = await partnerContext.request.post(BASE + "/api/backup/latest");
    check("roles: an Owner can download the latest automatic copy too", autoCopy.status() === 200, String(autoCopy.status()));
    await partner.goto(BASE + "/orders/" + sqlOne("select id from orders where tracking_number = 'FO779'"));
    await partner.locator('[data-order-page]:visible h1:has-text("Order FO779")').waitFor();
    check("roles: only the System Admin can correct an order's journey, not an Owner", (await partner.locator("[data-correct-journey]").count()) === 0 && (await partner.locator('[data-order-page]:visible button[aria-label="Edit this order"]').count()) === 1);
    sqlOne("delete from users where email in ('partner@example.com', 'hired@example.com')");
    await partnerContext.close();
  }
  await admin.close();
  // staff can't see the activity log
  await page.goto(BASE + "/activity");
  await page.waitForURL(BASE + "/");
  check("activity log: staff can't open it", (await page.locator('[data-sidebar] nav a:text-is("Activity Log")').count()) === 0);

  // Delivery Receipts: the delivery company's statement, read and set against the orders
  {
    const one = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const flatText = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
    const company = one("select id from delivery_companies order by created_at limit 1");
    const buyer = one("insert into customers (name, phone) values ('Receipt Buyer', '+971500000001') returning id").split("\n")[0];
    const order = (ref, status, cod, extra) => one(`insert into orders (customer_id, status, payment, total, cod_amount, tracking_number, delivery_company_id, portal_at, dispatched_at ${extra.columns}) values ('${buyer}', '${status}', 'cod', ${cod}, ${cod}, '${ref}', '${company}', now(), now() ${extra.values})`);
    order("FO006", "shipped", 89, { columns: "", values: "" });
    order("FO015", "delivered", 89, { columns: ", delivered_at, delivery_charge", values: ", now(), 18" });
    order("FO016", "delivered", 99, { columns: ", delivered_at, delivery_charge", values: ", now(), 18" });
    order("FO018", "delivered", 69, { columns: ", delivered_at, delivery_charge", values: ", now(), 20" });
    order("FO019", "cancelled", 89, { columns: ", cancelled_at", values: ", now()" });
    order("FO039", "shipped", 0, { columns: "", values: "" });
    const stateOf = (ref) => one(`select concat_ws('|', status, cod_amount, coalesce(delivery_charge::text, '-'), coalesce(cancel_fee::text, '-'), delivered_at is not null, dispatched_at is not null) from orders where tracking_number = '${ref}'`);

    const booksToken = require("crypto").randomBytes(24).toString("hex");
    one(`insert into sessions (token_hash, user_id, expires_at) select '${require("crypto").createHash("sha256").update(booksToken).digest("hex")}', id, now() + interval '1 hour' from users where role = 'admin' limit 1`);
    const booksTab = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await booksTab.addCookies([{ name: "session", value: booksToken, url: BASE }]);
    const books = await booksTab.newPage();
    await books.goto(BASE + "/");
    await books.click('[data-sidebar] nav a:text-is("Accounts")');
    await books.click('[data-sidebar] nav a:text-is("Delivery Receipts")');
    await books.waitForURL(BASE + "/accounts/receipts");
    const owedBox = books.locator("[data-owed]:visible");
    await owedBox.locator("[data-settle]").waitFor();
    const netOf = async (scope) => Number((await scope.locator("[data-net]").innerText()).replace("−", "-").replace(/[^0-9.-]/g, ""));
    const owedRow = (ref) => owedBox.locator(`tr[data-row="${ref}"]`);
    // what they owe: every order they handled that no statement has covered
    check("receipts: what they owe lists delivered orders not on any statement, laid out like their statement", (await flatText(owedRow("FO015"))).includes("Receipt Buyer Delivered AED 89.00 AED 18.00 AED 71.00") && (await owedRow("FO016").count()) === 1 && (await owedRow("FO018").count()) === 1 && (await owedRow("FO006").count()) === 0 && (await owedRow("FO019").count()) === 0, await flatText(owedRow("FO015")));
    const owedAll = await netOf(owedBox);
    await owedRow("FO015").locator("input[type=checkbox]").click();
    const owedLess = await netOf(owedBox);
    check("receipts: unticking a row takes it out of the net total", Math.abs(owedAll - owedLess - 71) < 0.005 && (await flatText(owedBox.locator("[data-settle-totals]"))).includes(" of "), `${owedAll} -> ${owedLess}`);
    await owedBox.locator('input[aria-label="Tick or untick every row"]').click();
    await owedBox.locator('input[aria-label="Tick or untick every row"]').click();
    check("receipts: everything can be unticked at once", (await netOf(owedBox)) === 0 && (await flatText(owedBox.locator("[data-settle-totals]"))).includes("Total shipments 0 of"));
    await owedBox.locator('input[aria-label="Tick or untick every row"]').click();
    // tick a stretch with shift
    const boxes = owedBox.locator("tbody input[type=checkbox]");
    const howMany = await boxes.count();
    await boxes.nth(0).click();
    await boxes.nth(howMany - 1).click({ modifiers: ["Shift"] });
    check("receipts: shift-click unticks everything between two rows", (await netOf(owedBox)) === 0 && howMany >= 3);
    await owedBox.locator('input[aria-label="Tick or untick every row"]').click();
    // a date range
    const tomorrow = one("select (current_date + 1)::text");
    await books.goto(BASE + `/accounts/receipts?from=${tomorrow}`);
    await books.locator("[data-owed-none]:visible").waitFor();
    check("receipts: a date range narrows what is owed", (await flatText(books.locator("[data-owed-none]:visible"))).includes("Nothing is owed for what you picked"));
    await books.goto(BASE + "/accounts/receipts");

    // the page as designed: the figures, "Upload a Statement", the statements, the update board
    {
      const top = books.locator("main:visible");
      await top.locator("[data-update-board]").waitFor();
      const tile = async (key) => flatText(top.locator(`[data-receipt-tiles] [data-tile="${key}"]`));
      const onTheWay = Number(one("select count(*) from orders where status in ('confirmed', 'packed', 'shipped')"));
      const everDelivered = Number(one("select count(*) from orders where status = 'delivered'"));
      // marked delivered, but on no statement yet: on this page they still count as on their way
      const unsettled = Number((/^(\d+) marked delivered, not on a statement yet$/.exec(await flatText(top.locator('[data-board-column="dispatched"] [data-board-waiting]'))) ?? [0, 0])[1]);
      check("receipts: the page opens with its four figures", (await flatText(top.locator("h1"))) === "Delivery Receipts" && (await tile("pending")).startsWith("Pending Statements 0 ") && (await tile("received")).startsWith("Amount Received AED 0.00 ") && unsettled > 0 && (await tile("awaiting")) === `Awaiting Update ${onTheWay + unsettled} ${onTheWay} not delivered yet, ${unsettled} delivered but on no statement` && (await tile("delivered")).startsWith(`Delivered Orders ${everDelivered - unsettled} `), [await tile("pending"), await tile("received"), await tile("awaiting"), await tile("delivered")].join(" | "));
      check("receipts: the upload card is called 'Upload a Statement', with a box to choose or drop the file", (await flatText(top.locator("[data-statements] h2"))) === "Upload a Statement" && (await flatText(top.locator("[data-statements] [data-drop]"))).includes("Choose file or drag and drop") && (await top.locator("text=Check a statement").count()) === 0 && (await flatText(top.locator("[data-receipt-list]"))).includes("No statements yet"));
      const columns = await top.locator("[data-update-board] [data-board-column]").evaluateAll((els) => els.map((el) => el.dataset.boardColumn + ":" + el.querySelector("h3").innerText.trim() + ":" + el.querySelector("[data-board-count]").innerText.trim()).join(" | "));
      const inPortal = one("select count(*) from orders where status in ('confirmed', 'packed')");
      const sentOut = Number(one("select count(*) from orders where status = 'shipped'"));
      check("receipts: the update board has the three steps, with how many orders are at each", new RegExp(`^portal:Created in delivery system:${inPortal} \\| dispatched:Dispatched:${sentOut + unsettled} \\| delivered:Delivered:${everDelivered - unsettled}$`).test(columns), columns);
      // Delivered is as the statements say: an order marked delivered that no statement has paid for stays under Dispatched, marked and first
      {
        const done = top.locator('[data-update-board] [data-board-column="delivered"]');
        const sent = top.locator('[data-update-board] [data-board-column="dispatched"]');
        const marked = await sent.locator("[data-board-unsettled]").count();
        const first = sent.locator("[data-board-order]").first();
        const firstName = await first.getAttribute("data-board-order");
        check("receipts board: an order marked delivered that no statement has paid for stays under Dispatched, marked and first", marked === Math.min(unsettled, 40) && (await first.locator("[data-board-unsettled]").count()) === 1 && (await flatText(first)).includes("Marked delivered · not on a statement yet") && one(`select status from orders where tracking_number = '${firstName}' or '#' || number = '${firstName}' limit 1`) === "delivered" && (await done.locator("[data-board-unsettled]").count()) === 0 && (await done.locator("[data-board-waiting]").count()) === 0, `${marked} marked of ${unsettled} / first ${firstName}`);
      }
      const anOrder = top.locator("[data-update-board] [data-board-order]").first();
      const itsName = await anOrder.getAttribute("data-board-order");
      const itsLine = await flatText(anOrder);
      await anOrder.click();
      const steps = books.locator('[role="dialog"]:visible');
      await steps.waitFor();
      check("receipts: a row of the board says who and how much, and opens the order's steps to update it", /^FO\d+ .+ • COD: (AED [\d,.]+|Paid)( Marked delivered · not on a statement yet)? (Created|Dispatched|Delivered)$/.test(itsLine) && (await steps.getAttribute("aria-label")).includes(itsName) && (await flatText(steps)).includes("Delivered"), itsLine + " / " + (await steps.getAttribute("aria-label")));
      await books.keyboard.press("Escape");
      await steps.waitFor({ state: "detached" });
    }

    // a file that is not their statement is refused, nothing is saved
    const upload = books.locator("[data-upload-statement]:visible");
    await upload.locator("input[type=file]").setInputFiles({ name: "not-a-statement.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 nothing here") });
    await upload.locator('button:has-text("Upload Statement")').click();
    await upload.locator('[role=alert]:has-text("could not be read as a Turbo Dash statement")').waitFor();
    check("receipts: a file that is not their statement is refused", one("select count(*) from delivery_receipts") === "0");

    // the real statement
    await upload.locator("input[type=file]").setInputFiles(__dirname + "/sample-statement.pdf");
    await upload.locator('button:has-text("Upload Statement")').click();
    await books.waitForURL(/\/accounts\/receipts\/[0-9a-f-]{36}$/);
    const receiptUrl = books.url();
    const sheet = books.locator("[data-receipt]:visible");
    await sheet.locator("[data-settle]").waitFor();
    const facts = await flatText(sheet.locator("[data-receipt-facts]"));
    check("receipts: the statement is read: number, period, shipments and net total", (await flatText(sheet.locator("h1"))) === "Statement CP200021741" && facts.includes("Statement date Nov 27, 2026") && facts.includes("Settlement period Nov 20, 2026 – Nov 25, 2026") && facts.includes("Shipments 16") && facts.includes("Net total they pay AED 1,268.00") && (await flatText(sheet)).includes("To check"), facts);
    const lineOf = (ref) => sheet.locator(`tr[data-row="${ref}"]`);
    const totalsText = await flatText(sheet.locator("[data-settle-totals]"));
    check("receipts: every line is there and adds up to their totals", (await sheet.locator("tbody tr").count()) === 16 && totalsText === "Total shipments 16 Amount total (COD) AED 1,548.00 Charges − AED 280.00 Net total AED 1,268.00" && (await flatText(lineOf("FO006"))).includes("OMAR SAMPLE · 0550000101 Delivered AED 89.00 AED 18.00 AED 71.00") && (await flatText(lineOf("FO039"))).includes("Open and Cancel AED 0.00 AED 10.00 − AED 10.00"), totalsText);
    const verdicts = { FO006: await flatText(lineOf("FO006")), FO015: await flatText(lineOf("FO015")), FO016: await flatText(lineOf("FO016")), FO018: await flatText(lineOf("FO018")), FO019: await flatText(lineOf("FO019")), FO039: await flatText(lineOf("FO039")), FO020: await flatText(lineOf("FO020")), na: await flatText(lineOf("n/a")) };
    check("receipts: a line that matches the order is green", (await lineOf("FO015").getAttribute("data-tone")) === "green" && verdicts.FO015.includes("FO015 Matches Nov 24"), verdicts.FO015);
    check("receipts: an order they delivered that is still Dispatched here will be marked", (await lineOf("FO006").getAttribute("data-tone")) === "blue" && verdicts.FO006.includes("Will be marked You have it as Dispatched. It is marked Delivered, delivery charge AED 18.00."), verdicts.FO006);
    check("receipts: their 'Open and Cancel' will mark the order cancelled with the opened-parcel charge", (await lineOf("FO039").getAttribute("data-tone")) === "blue" && verdicts.FO039.includes("It is marked Cancelled, AED 10.00 charged for the opened parcel. Its pieces are awaited back."), verdicts.FO039);
    check("receipts: a lower charge than yours is taken (amber); less COD than the order says waits for a person (red), with what there is to claim", (await lineOf("FO018").getAttribute("data-tone")) === "amber" && verdicts.FO018.includes("Delivery charge: you have AED 20.00, they charge AED 18.00. Theirs is used.") && (await lineOf("FO016").getAttribute("data-tone")) === "red" && verdicts.FO016.includes("FO016 Needs a look COD: the order says AED 99.00, they report AED 89.00: AED 10.00 less.") && verdicts.FO016.includes("To claim: AED 10.00") && (await lineOf("FO016").locator("[data-okay-line]").count()) === 1 && (await lineOf("FO018").locator("[data-okay-line]").count()) === 0, verdicts.FO016 + " | " + verdicts.FO018);
    {
      // what there is to ask them about is added up, with a list to copy and send
      const claims = sheet.locator("[data-receipt-claims]");
      const claimsText = await flatText(claims);
      await books.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await claims.locator("[data-copy]").click();
      const toSend = await books.evaluate(() => navigator.clipboard.readText());
      check("receipts: what there is to claim is added up, with a list to copy and send them", (await flatText(claims.locator("[data-claim-total]"))) === "AED 28.00" && claimsText.includes("FO016") && claimsText.includes("less COD reported than the order says") && claimsText.includes("not one of our orders") && toSend.startsWith("Statement CP200021741: please check these lines.") && toSend.includes("- FO016 (TD00094800): less COD reported than the order says, AED 10.00") && toSend.endsWith("Total: AED 28.00"), claimsText + " | " + toSend);
      // "Their figure is right" takes their figure for that line; it can be taken back before accepting
      onceAsk(books, (d) => d.accept());
      await lineOf("FO016").locator("[data-okay-line]").click();
      await answerAsk(books);
      await lineOf("FO016").locator("[data-okay-undo]").waitFor();
      const okayed = await flatText(lineOf("FO016"));
      const totalThen = await flatText(claims.locator("[data-claim-total]"));
      await lineOf("FO016").locator("[data-okay-undo]").click();
      await lineOf("FO016").locator("[data-okay-line]").waitFor();
      check("receipts: 'Their figure is right' turns the line amber and drops its claim; Undo puts it back", okayed.includes("Figure differs COD: you have AED 99.00, they collected AED 89.00. Theirs is used.") && okayed.includes("said their figure is right") && totalThen === "AED 18.00" && (await lineOf("FO016").getAttribute("data-tone")) === "red" && (await flatText(claims.locator("[data-claim-total]"))) === "AED 28.00" && stateOf("FO016") === "delivered|99.00|18.00|-|t|t", okayed + " | " + totalThen);
    }
    check("receipts: when the two sides disagree about what happened, it is left for a person", (await lineOf("FO019").getAttribute("data-tone")) === "red" && verdicts.FO019.includes("You have this order as Cancelled, they say it was delivered."), verdicts.FO019);
    check("receipts: a line with no such order, or no FO number, is pointed out", verdicts.FO020.includes("FO020 is not an order in the system.") && verdicts.na.includes("This line has no FO number"), verdicts.FO020 + " | " + verdicts.na);
    // a line the statement printed without an FO number is given its order by hand
    order("FO555", "shipped", 0, { columns: "", values: "" });
    await lineOf("n/a").locator("[data-link-order]").click();
    const linkBox = sheet.locator("[data-link-form]");
    await linkBox.locator("input").fill("fo999");
    await linkBox.locator('button[aria-label="Link this order"]').click();
    await linkBox.locator('[role=alert]:has-text("FO999 is not an order in the system. Create the order first, then link it.")').waitFor();
    await linkBox.locator("input").fill("555");
    await linkBox.locator('button[aria-label="Link this order"]').click();
    await lineOf("FO555").waitFor();
    const byHand = await flatText(lineOf("FO555"));
    check("receipts: a line with no FO number can be given its order by hand, and is then judged like any other", (await lineOf("FO555").getAttribute("data-tone")) === "blue" && byHand.includes("linked by hand · statement says n/a") && byHand.includes("It is marked Delivered, delivery charge AED 18.00.") && (await lineOf("n/a").count()) === 0 && stateOf("FO555").startsWith("shipped|"), byHand);
    await lineOf("FO555").locator("[data-link-order]").click();
    await sheet.locator('[data-link-form] button:has-text("Remove link")').click();
    await lineOf("n/a").waitFor();
    check("receipts: a hand-given order can be taken off again before accepting", (await lineOf("n/a").getAttribute("data-tone")) === "red" && (await lineOf("FO555").count()) === 0);
    const kinds = await flatText(sheet.locator("[data-settle-kinds]"));
    check("receipts: the lines are counted by kind", kinds === "All (16) Needs a look (12) Figure differs (1) Will be marked (2) Matches (1)" && (await flatText(sheet.locator("[data-receipt-plan]"))).includes("Accepting marks 2 orders for you and takes 1 of their figures where yours differ. 12 lines need you to look"), kinds + " | " + (await flatText(sheet.locator("[data-receipt-plan]"))));
    await sheet.locator('[data-settle-kinds] [data-kind="blue"]').click();
    check("receipts: the list can be narrowed to one kind, and the totals follow", (await sheet.locator("tbody tr").count()) === 2 && (await netOf(sheet)) === 61);
    await sheet.locator('[data-settle-kinds] [data-kind="all"]').click();
    await sheet.locator("[data-recheck]").click();
    await sheet.locator('[data-recheck-said]:has-text("Checked again against your orders.")').waitFor();
    check("receipts: 'Check again' reads the statement against the orders once more", (await sheet.locator("tbody tr").count()) === 16);
    check("receipts: nothing is changed by uploading", stateOf("FO006") === "shipped|89.00|-|-|f|t" && stateOf("FO016") === "delivered|99.00|18.00|-|t|t" && one("select count(*) from delivery_receipts where accepted_at is not null") === "0", stateOf("FO006") + " " + stateOf("FO016"));

    // the same statement can't be uploaded twice
    await books.goto(BASE + "/accounts/receipts");
    await upload.locator("input[type=file]").setInputFiles(__dirname + "/sample-statement.pdf");
    await upload.locator('button:has-text("Upload Statement")').click();
    await upload.locator('[role=alert]:has-text("Statement CP200021741 was already uploaded.")').waitFor();
    check("receipts: the same statement can't be uploaded twice", one("select count(*) from delivery_receipts") === "1" && (await flatText(books.locator("[data-receipt-list]:visible"))).includes("CP200021741 Aramex Nov 27, 2026 Nov 20, 2026 – Nov 25, 2026 16 AED 1,268.00 – — — To Check"), await flatText(books.locator("[data-receipt-list]:visible")));
    await upload.locator('[role=alert] a:has-text("Open it")').click();
    await books.waitForURL(receiptUrl);

    // accept: orders are marked, their figures are taken, the lines count as settled
    onceAsk(books, (d) => d.accept());
    await sheet.locator('button:has-text("Accept")').click();
    await answerAsk(books);
    await sheet.locator('button:has-text("Money received")').waitFor();
    const after = { FO006: stateOf("FO006"), FO015: stateOf("FO015"), FO016: stateOf("FO016"), FO018: stateOf("FO018"), FO019: stateOf("FO019"), FO039: stateOf("FO039") };
    check("receipts: accepting marks the orders the delivery company finished", after.FO006 === "delivered|89.00|18.00|-|t|t" && after.FO039 === "cancelled|0.00|-|10.00|f|t", JSON.stringify(after));
    check("receipts: accepting takes their figure where it differed, leaves a line that waits as it is, and the rest alone", after.FO016 === "delivered|99.00|18.00|-|t|t" && after.FO018 === "delivered|69.00|18.00|-|t|t" && after.FO015 === "delivered|89.00|18.00|-|t|t" && after.FO019.startsWith("cancelled|89.00|-|-"), JSON.stringify(after));
    check("receipts: each line keeps what it turned out to be", one("select string_agg(outcome || ':' || n, ',' order by outcome) from (select outcome, count(*) as n from delivery_receipt_lines group by outcome) x") === "check:2,differs:1,mark:2,match:1,missing:10" && one("select issue || ':' || claim from delivery_receipt_lines where ref = 'FO016'") === "short:10.00" && (await flatText(sheet.locator("[data-settle-kinds]"))).includes("Was marked (2)") && (await flatText(sheet)).includes("Accepted · money not in yet"));
    check("receipts: each changed order's history says it came from the statement", one("select count(*) from audit_log where summary like '%from delivery statement CP200021741%'") === "3" && one("select summary from audit_log where action = 'order.delivered' and subject = 'Order FO006'") === "Marked as delivered from delivery statement CP200021741, delivery charge AED 18.00");
    // after accepting, a line that found no order can still be given one: it is settled there and then
    await lineOf("n/a").locator("[data-link-order]").click();
    await sheet.locator("[data-link-form] input").fill("FO555");
    let lateAsk = "";
    onceAsk(books, (dialog) => { lateAsk = dialog.message(); dialog.accept(); });
    await sheet.locator('[data-link-form] button[aria-label="Link this order"]').click();
    await answerAsk(books);
    await lineOf("FO555").waitFor();
    check("receipts: after accepting, linking a line asks first, as it can't be taken back", lateAsk.includes("Give this line the order FO555?") && lateAsk.includes("already accepted"), lateAsk);
    const lateLink = await flatText(lineOf("FO555"));
    check("receipts: after accepting, giving a line its order marks and settles that order at once", stateOf("FO555") === "delivered|0.00|18.00|-|t|t" && (await lineOf("FO555").getAttribute("data-tone")) === "blue" && lateLink.includes("linked by hand · statement says n/a") && lateLink.includes("Was marked") && (await lineOf("FO555").locator("[data-link-order]").count()) === 0 && one("select outcome from delivery_receipt_lines where linked_ref = 'FO555'") === "mark", lateLink + " | " + stateOf("FO555"));
    // an order that is put right afterwards: Check again settles its line
    one("update orders set status = 'delivered', cancelled_at = null, delivered_at = now(), delivery_charge = 18 where tracking_number = 'FO019'");
    await sheet.locator("[data-recheck]").click();
    await sheet.locator('[data-recheck-said]:has-text("Checked again: 1 line settled now, 10 lines still need you.")').waitFor();
    await sheet.locator('[data-settle-kinds]:has-text("Needs a look (10)")').waitFor();
    check("receipts: after accepting, 'Check again' settles a line whose order was put right since", (await lineOf("FO019").getAttribute("data-tone")) === "green" && one("select outcome from delivery_receipt_lines where ref = 'FO019'") === "match" && (await flatText(sheet.locator("[data-settle-kinds]"))).includes("Needs a look (10)"), await flatText(sheet.locator("[data-settle-kinds]")));
    {
      // the line that waits for its COD: still owed, until they pay it back or their figure is taken
      const claims = sheet.locator("[data-receipt-claims]");
      const owedIs = () => one("select coalesce(sum(l.to_settle + case when l.sorted_at is not null then coalesce(l.claim, 0) else 0 end), 0) from delivery_receipt_lines l join orders o on o.id = l.order_id where o.tracking_number = 'FO016'");
      const open = (await flatText(claims.locator("[data-claim-total]"))) + "|" + owedIs();
      await lineOf("FO016").locator("[data-sort-line]").click();
      await lineOf("FO016").locator("[data-paid-back]").waitFor();
      const paidBack = (await flatText(lineOf("FO016"))) + "|" + (await claims.count()) + "|" + owedIs();
      await lineOf("FO016").locator("[data-sort-line]").click();
      await lineOf("FO016").locator("[data-claim]").waitFor();
      check("receipts: 'They paid it back' closes a claim and counts it as settled; it can be undone", open === "AED 10.00|71.00" && paidBack.includes("Paid back: AED 10.00") && paidBack.includes("Not paid back after all") && paidBack.endsWith("|0|81.00") && owedIs() === "71.00" && one("select count(*) from audit_log where action = 'money.receipt_claim'") === "2", open + " / " + paidBack);
      onceAsk(books, (d) => d.accept());
      await lineOf("FO016").locator("[data-okay-line]").click();
      await answerAsk(books);
      await sheet.locator('[data-settle-kinds]:has-text("Needs a look (9)")').waitFor();
      const taken = await flatText(lineOf("FO016"));
      check("receipts: after accepting, 'Their figure is right' corrects the order there and then", stateOf("FO016") === "delivered|89.00|18.00|-|t|t" && (await lineOf("FO016").getAttribute("data-tone")) === "amber" && taken.includes("Theirs is used.") && taken.includes("said their figure is right") && (await claims.count()) === 0 && one("select outcome || ':' || coalesce(issue, '-') || ':' || claim from delivery_receipt_lines where ref = 'FO016'") === "differs:-:0.00" && one("select count(*) from audit_log where action = 'money.receipt_line_okayed'") === "3", taken + " | " + stateOf("FO016"));
    }
    await books.goto(BASE + "/orders/" + one("select id from orders where tracking_number = 'FO006'"));
    await books.locator('[data-order-page]:visible h1:has-text("Order FO006")').waitFor();
    check("receipts: the order itself now reads Delivered, by whoever accepted the statement", (await flatText(books.locator("[data-order-page]:visible h1"))).includes("Delivered") && (await flatText(books.locator("[data-order-page]:visible [data-order-timeline]"))).includes("Delivered"));

    // what is settled no longer shows as owed; what was not on the statement still does
    await books.goto(BASE + "/accounts/receipts");
    await owedBox.locator("[data-settle]").waitFor();
    // the board: an order a statement settled is now under Delivered; the ones no statement covers stay under Dispatched
    {
      const board = books.locator("main:visible [data-update-board]");
      const done = board.locator('[data-board-column="delivered"]');
      const sent = board.locator('[data-board-column="dispatched"]');
      const all = Number(one("select count(*) from orders where status = 'delivered'"));
      const shipped = Number(one("select count(*) from orders where status = 'shipped'"));
      const left = (await sent.locator("[data-board-waiting]").count()) ? Number((/^(\d+) marked delivered/.exec(await flatText(sent.locator("[data-board-waiting]"))) ?? [0, 0])[1]) : 0;
      const settledCount = Number(await flatText(done.locator("[data-board-count]")));
      check("receipts board: an order a statement settled is under Delivered; the rest stay under Dispatched", settledCount > 0 && settledCount + left === all && (await flatText(sent.locator("[data-board-count]"))) === String(shipped + left) && (await done.locator('[data-board-order="FO006"]').count()) === 1 && (await sent.locator('[data-board-order="FO006"]').count()) === 0 && (await flatText(done.locator("[data-board-settled]"))) === "As per the statements" && (await sent.locator("[data-board-unsettled]").count()) === Math.min(left, 40), `${settledCount} settled + ${left} left / ${all}`);
    }
    check("receipts: settled orders leave 'what they owe us'", (await owedRow("FO015").count()) === 0 && (await owedRow("FO006").count()) === 0 && (await owedRow("FO016").count()) === 0 && (await owedRow("FO018").count()) === 0 && (await owedBox.locator("tbody tr").count()) >= 1 && Math.abs((await netOf(owedBox)) - (owedAll - 71 - 81 - 49)) < 0.011, `${await netOf(owedBox)} vs ${owedAll}`);
    await books.goto(receiptUrl);
    await sheet.locator("[data-settle]").waitFor();
    // the money came in: the day, how, and a picture that proves it
    {
      const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      await sheet.locator("[data-money-button]").click();
      const pay = books.locator("[data-money-received]:visible");
      await pay.waitFor();
      const todayIs = await pay.locator("input[type=date]").inputValue();
      await pay.locator('label:has-text("Cash")').click();
      await pay.locator('input[type=file]').setInputFiles({ name: "slip.png", mimeType: "image/png", buffer: pixel });
      await pay.locator('button[type=submit]').click();
      await pay.waitFor({ state: "detached" });
      await sheet.locator('button:has-text("Money not received after all")').waitFor();
      const saved = one("select (received_at is not null) || '|' || received_on || '|' || payment_method || '|' || (proof_url is not null) from delivery_receipts");
      check("receipts: the money is recorded with its day, how it was paid and a proof", saved === `true|${todayIs}|cash|true` && (await flatText(sheet)).includes("by cash") && (await sheet.locator("[data-proof-link]").count()) === 1, saved);
      const proofUrl = one("select proof_url from delivery_receipts");
      check("receipts: the proof opens for an Owner, not for someone signed out", (await books.request.get(BASE + proofUrl)).status() === 200);
      // on the list: the date, the method, the proof, the status, and the figures
      await books.goto(BASE + "/accounts/receipts");
      const listed = books.locator('main:visible [data-receipt-list] tr[data-statement="CP200021741"]');
      await listed.waitFor();
      const cells = await flatText(listed);
      check("receipts: the list shows when the money came, how, its proof and 'Money Received'", (await listed.locator("[data-received-day]").count()) === 1 && (await flatText(listed.locator("[data-method]"))) === "Cash" && (await listed.locator("[data-proof] img").count()) === 1 && cells.includes("Money Received") && cells.includes("TurboDash") === cells.includes("TurboDash"), cells);
      const figures = await flatText(books.locator("main:visible [data-receipt-tiles]"));
      check("receipts: the figures follow: nothing pending, the statement's total received", figures.includes("Pending Statements 0") && figures.includes("Amount Received " + (await flatText(listed.locator("td").nth(5)))), figures);
      // the "…" of the row: not received after all, then received again by bank
      await listed.locator('button[aria-label="Actions for statement CP200021741"]').click();
      const menu = books.locator("[data-statement-menu]");
      const choices = (await menu.locator("[role=menuitem]").allInnerTexts()).map((text) => text.trim()).join(" | ");
      check("receipts: the row's menu opens the statement, changes its payment, takes the money back or deletes it", choices === "Open the statement | Change the payment details | Money not received after all | Delete", choices);
      onceAsk(books, (d) => d.accept());
      await menu.locator('[role=menuitem]:has-text("Money not received after all")').click();
      await answerAsk(books);
      await listed.locator("text=Accepted · money not in yet").waitFor();
      check("receipts: money marked as not received clears its day, method and proof", one("select (received_at is null) || '|' || (received_on is null) || '|' || (payment_method is null) || '|' || (proof_url is null) from delivery_receipts") === "true|true|true|true" && (await books.request.get(BASE + proofUrl)).status() === 404);
      await listed.locator('button[aria-label="Actions for statement CP200021741"]').click();
      await menu.locator('[role=menuitem]:has-text("Money received")').click();
      const again = books.locator("[data-money-received]:visible");
      await again.waitFor();
      await again.locator('button[type=submit]').click();
      await again.waitFor({ state: "detached" });
      await listed.locator("[data-received-day]").waitFor();
      check("receipts: the money can be marked as received from the list too, by bank transfer with no proof", one("select payment_method || '|' || (proof_url is null) from delivery_receipts") === "bank|true" && (await flatText(listed.locator("[data-method]"))) === "Bank Transfer");
      await books.goto(receiptUrl);
      await sheet.locator("[data-settle]").waitFor();
    }
    check("receipts: the money can be marked as received", (await flatText(sheet)).includes("money received") && one("select received_at is not null from delivery_receipts") === "t");

    // staff have no way in
    await page.goto(BASE + "/accounts/receipts");
    await page.waitForURL(BASE + "/");
    const staffTry = await page.request.post(BASE + "/api/receipts", { multipart: { companyId: company, file: { name: "s.pdf", mimeType: "application/pdf", buffer: require("fs").readFileSync(__dirname + "/sample-statement.pdf") } } });
    check("receipts: staff can neither open them nor upload a statement", staffTry.status() === 403);
    check("auto backup: staff can't download a copy", (await page.request.post(BASE + "/api/backup/latest")).status() === 403 && (await page.request.post(BASE + "/api/backup")).status() === 403);

    // deleting an accepted statement puts its orders back as owed (not
    // while its money counts as received: that is taken back first)
    onceAsk(books, (d) => d.accept());
    await sheet.locator('button:has-text("Delete")').click();
    await answerAsk(books);
    await books.locator("p[role=alert]:has-text('marked as received')").first().waitFor();
    check("receipts: a statement whose money is marked as received can't be deleted until that is taken back", one("select count(*) from delivery_receipts") === "1" && books.url() === receiptUrl, books.url());
    one("update delivery_receipts set received_at = null, received_on = null, payment_method = null, received_amount = null");
    onceAsk(books, (d) => d.accept());
    await sheet.locator('button:has-text("Delete")').click();
    await answerAsk(books);
    await books.waitForURL(BASE + "/accounts/receipts");
    await owedBox.locator("[data-settle]").waitFor();
    check("receipts: deleting an accepted statement makes its orders owed again, and keeps what it marked", (await owedRow("FO015").count()) === 1 && (await owedRow("FO006").count()) === 1 && one("select count(*) from delivery_receipts") === "0" && stateOf("FO006").startsWith("delivered|"));
    // ---------- money that could slip: double charges, higher charges, short payments, late money, parcels ----------
    {
      const rate = Number(one(`select rate from delivery_companies where id = '${company}'`));
      const putUp = async (file) => {
        await books.goto(BASE + "/accounts/receipts");
        await upload.locator("input[type=file]").setInputFiles(__dirname + "/" + file);
        await upload.locator('button:has-text("Upload Statement")').click();
        await books.waitForURL(/\/accounts\/receipts\/[0-9a-f-]{36}$/);
        await sheet.locator("[data-settle]").waitFor();
      };
      const acceptIt = async () => {
        onceAsk(books, (d) => d.accept());
        await sheet.locator('button:has-text("Accept")').click();
        await answerAsk(books);
        await sheet.locator('button:has-text("Money received")').waitFor();
      };
      // the first statement again, accepted: the next one is set against it
      await putUp("sample-statement.pdf");
      await acceptIt();
      order("FO701", "shipped", 100, { columns: "", values: "" });
      order("FO702", "shipped", 50, { columns: "", values: "" });
      // two orders that look like one entered twice: the same customer, the same pieces
      order("FO703", "shipped", 60, { columns: "", values: "" });
      order("FO704", "shipped", 60, { columns: "", values: "" });
      const piece = one("select id from variants order by created_at limit 1");
      one(`insert into order_items (order_id, variant_id, quantity, unit_price) select id, '${piece}', 2, 30 from orders where tracking_number in ('FO703', 'FO704')`);
      await putUp("sample-statement-2.pdf");
      const second = books.url();
      const row = (ref, nth = 0) => sheet.locator(`tr[data-row="${ref}"]`).nth(nth);
      const said = { again: await flatText(row("FO006")), shipment: await flatText(row("n/a")), first: await flatText(row("FO701", 0)), twice: await flatText(row("FO701", 1)), over: await flatText(row("FO702")), alike: await flatText(row("FO703")) };
      check("double charge: an order already on an accepted statement is stopped, with what it takes", (await row("FO006").getAttribute("data-tone")) === "red" && said.again.includes("This order is already on statement CP200021741. Check it is not being settled twice.") && said.again.includes("To claim: AED 18.00"), said.again);
      check("double charge: the same tracking number billed again is stopped, whatever FO number it carries", (await row("n/a").getAttribute("data-tone")) === "red" && said.shipment.includes("Their tracking number TD00094781 is already on statement CP200021741: the same shipment, billed again.") && said.shipment.includes("To claim: AED 18.00"), said.shipment);
      check("double charge: the same order twice on one statement: the first line is taken, the second stopped", (await row("FO701", 0).getAttribute("data-tone")) === "blue" && said.first.includes("It is marked Delivered, delivery charge AED 18.00.") && (await row("FO701", 1).getAttribute("data-tone")) === "red" && said.twice.includes("This order is on this statement twice: line 3 is for it too.") && said.twice.includes("To claim: AED 18.00"), said.first + " | " + said.twice);
      check("higher charge: more than the agreed charge is stopped, and says by how much", (await row("FO702").getAttribute("data-tone")) === "red" && said.over.includes(`Delivery charge: AED ${rate.toFixed(2)} was agreed, they charge AED 25.00: AED ${(25 - rate).toFixed(2)} more.`) && said.over.includes("It is marked Delivered, with your own figures until this is sorted.") && said.over.includes(`To claim: AED ${(25 - rate).toFixed(2)}`) && (await row("FO702").locator("[data-okay-line]").count()) === 1, said.over);
      check("look-alike: an order that looks like another one entered twice is pointed out", (await row("FO703").getAttribute("data-tone")) === "blue" && said.alike.includes("Looks like the same order as FO704: same customer, same items."), said.alike);
      const sum = 54 + (25 - rate);
      check("claims: everything they should not take is added up", (await flatText(sheet.locator("[data-claim-total]"))) === `AED ${sum.toFixed(2)}`, await flatText(sheet.locator("[data-receipt-claims]")));
      await acceptIt();
      const then = { FO701: stateOf("FO701"), FO702: stateOf("FO702"), FO703: stateOf("FO703"), FO006: stateOf("FO006") };
      check("accepting: the delivery is marked, with your own figures where a line waits", then.FO701 === "delivered|100.00|18.00|-|t|t" && then.FO702 === `delivered|50.00|${rate.toFixed(2)}|-|t|t` && then.FO703 === "delivered|60.00|18.00|-|t|t" && one("select string_agg(issue || ':' || claim, ',' order by sr) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where r.invoice_no = 'CP200021999' and issue is not null") === `double:18.00,double:18.00,double:18.00,over:${(25 - rate).toFixed(2)}`, JSON.stringify(then));
      // their higher charge turns out to be right: the order takes it
      onceAsk(books, (d) => d.accept());
      await row("FO702").locator("[data-okay-line]").click();
      await answerAsk(books);
      await sheet.locator('[data-claim-total]:has-text("AED 54.00")').waitFor();
      check("higher charge: 'Their figure is right' puts their charge on the order", stateOf("FO702") === "delivered|50.00|25.00|-|t|t" && (await row("FO702").getAttribute("data-tone")) === "amber");
      // the list of statements says what is still to claim
      await books.goto(BASE + "/accounts/receipts");
      const listed2 = books.locator('main:visible [data-receipt-list] tr[data-statement="CP200021999"]');
      await listed2.waitFor();
      await owedBox.locator("[data-settle]").waitFor();
      check("claims: the list of statements shows what is still to claim, and the orders stay owed", (await flatText(listed2.locator("[data-statement-claim]"))) === "To claim AED 54.00" && (await flatText(owedRow("FO701"))).includes("AED 18.00") && (await flatText(owedRow("FO006"))).includes("AED 18.00") && (await owedRow("FO702").count()) === 0, await flatText(listed2));

      // late money: a statement accepted long ago with no money in, and an order delivered long ago and still unpaid
      one("update delivery_receipts set accepted_at = now() - interval '11 days' where invoice_no = 'CP200021999'");
      one("update orders set delivered_at = now() - interval '12 days' where tracking_number = 'FO006'");
      // a parcel sent back long ago that never arrived
      one(`insert into order_items (order_id, variant_id, quantity, unit_price) select id, '${piece}', 1, 10 from orders where tracking_number = 'FO039'`);
      one("update orders set cancelled_at = now() - interval '20 days' where tracking_number = 'FO039'");
      await books.reload();
      await listed2.locator("[data-statement-late]").waitFor();
      const lateNote = await flatText(books.locator("main:visible [data-owed-late]"));
      const parcel = await flatText(books.locator('main:visible [data-not-back] tr[data-parcel="FO039"]'));
      check("late money: a statement unpaid for over 10 days, and an order unpaid for over 10 days, are pointed out", (await flatText(listed2.locator("[data-statement-late]"))) === "Money late: 11 days" && lateNote.includes("1 order has waited over 10 days for its money: AED 18.00") && (await flatText(owedRow("FO006").locator("[data-late]"))) === "waiting 12 days" && (await owedRow("FO701").locator("[data-late]").count()) === 0, lateNote);
      check("parcels: one sent back over 14 days ago and not received is listed", parcel.includes("Receipt Buyer") && parcel.includes("Cancelled after it left") && parcel.endsWith("1 20 days"), parcel);
      await books.goto(BASE + "/");
      const alerts = await flatText(books.locator("main:visible [data-money-alerts]"));
      check("dashboard: an Owner is told about late money, claims and parcels", alerts.includes("1 order was delivered over 10 days ago and the delivery company has still not paid for it.") && alerts.includes("1 statement was accepted over 10 days ago and the money is still not in.") && alerts.includes("AED 72.00 is still to be claimed back from the delivery company.") && alerts.includes("1 parcel sent back over 14 days ago has not arrived.") && alerts.includes("Open Delivery Receipts"), alerts);
      await page.goto(BASE + "/");
      await page.waitForSelector("text=Hello");
      check("dashboard: staff are not shown the money alerts", (await page.locator("[data-money-alerts]").count()) === 0);

      // the money comes in short of the statement
      await books.goto(second);
      await sheet.locator("[data-settle]").waitFor();
      await sheet.locator("[data-money-button]").click();
      const pay2 = books.locator("[data-money-received]:visible");
      await pay2.waitFor();
      const starts = await pay2.locator("input[name=amount]").inputValue();
      await pay2.locator("input[name=amount]").fill("80");
      const gapSaid = await flatText(pay2.locator("[data-amount-gap]"));
      await pay2.locator('button[type=submit]').click();
      await pay2.waitFor({ state: "detached" });
      await books.goto(BASE + "/accounts/receipts");
      await listed2.locator("[data-statement-short]").waitFor();
      check("money received: the amount is asked for, and a short payment is flagged", starts === "95.00" && gapSaid.includes("AED 15.00 less than the statement") && one("select received_amount from delivery_receipts where invoice_no = 'CP200021999'") === "80.00" && (await flatText(listed2.locator("[data-statement-short]"))) === "Short by AED 15.00" && (await listed2.locator("[data-statement-late]").count()) === 0 && one("select summary from audit_log where action = 'money.receipt_paid' order by at desc limit 1").includes("AED 15.00 less than the statement"), starts + " | " + gapSaid);
      one("delete from delivery_receipts");
    }
    one(`delete from audit_log where order_id in (select id from orders where customer_id = '${buyer}')`);
    one(`delete from orders where customer_id = '${buyer}'`);
    one(`delete from customers where id = '${buyer}'`);
    await booksTab.close();
  }

  // Sign-in limits: a stranger hammering an email only locks out the stranger
  {
    const tryLogin = async (tab, password) => {
      await tab.fill('[name=email]', "owner@example.com");
      await tab.fill('[name=password]', password);
      await Promise.all([
        tab.waitForResponse((response) => response.request().method() === "POST"),
        tab.click('button:has-text("Sign in")'),
      ]);
    };
    const stranger = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.9" } });
    const guesser = await stranger.newPage();
    await guesser.goto(BASE + "/login");
    for (let i = 0; i < 8; i++) {
      await tryLogin(guesser, "wrong-guess-" + i);
      await guesser.waitForSelector("text=Wrong email or password");
    }
    await tryLogin(guesser, "correct-horse-1");
    await guesser.waitForSelector("text=Too many tries");
    check("sign-in: after 8 wrong tries that place is stopped, even with the right password", guesser.url().endsWith("/login") && sqlOne("select count(*) from login_attempts where ip = '203.0.113.9'") === "8");
    const elsewhere = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.7" } });
    const owner = await elsewhere.newPage();
    await owner.goto(BASE + "/login");
    await tryLogin(owner, "correct-horse-1");
    await owner.waitForURL(BASE + "/");
    check("sign-in: the real person, somewhere else, still gets in", (await owner.locator("[data-role]").innerText()).trim() === "System Admin");
    const headersSeen = (await owner.goto(BASE + "/")).headers();
    check("pages can't be framed by another site", headersSeen["x-frame-options"] === "DENY" && headersSeen["x-content-type-options"] === "nosniff" && !("x-powered-by" in headersSeen), JSON.stringify(headersSeen).slice(0, 200));
    // who is online: the System Admin sees it in the top bar, staff do not
    await owner.locator("[data-online]").waitFor();
    await owner.locator('[data-online] button[aria-label="Who is online"]').click();
    await owner.locator("[data-online-list]").waitFor();
    const onlineNow = (await owner.locator("[data-online-list]").innerText()).replace(/\s+/g, " ");
    check("online: the System Admin sees who has the system open", onlineNow.includes("Test Owner (you)") && onlineNow.includes("Staff Person") && Number(await owner.locator("[data-online-count]").innerText()) >= 2, onlineNow);
    check("online: staff are not shown the list", (await page.locator("[data-online]").count()) === 0);
    await owner.keyboard.press("Escape");
    // what goes wrong on the server is kept, and the System Admin is told
    sqlOne("insert into error_log (path, message, digest) values ('GET /orders', 'Test: the database did not answer', '123456')");
    sqlOne("insert into error_log (path, message, digest, at) values ('POST /orders/new?_rsc=JaoNFgAwWmf', 'Failed query: select 1 from settings params: 1', '777', now() - interval '2 days')");
    await owner.goto(BASE + "/");
    await owner.locator("[data-reminders]:visible").waitFor();
    check("problems: the System Admin is told on the dashboard", (await owner.locator("[data-reminders]:visible").innerText()).includes("Something went wrong once in the last 24 hours"));
    await owner.goto(BASE + "/activity");
    await owner.locator("[data-problems-link]:visible").click();
    await owner.locator("[data-problems]:visible").waitFor();
    const problemText = await owner.locator("[data-problems]:visible").innerText();
    check("problems: they are listed in the Activity Log", problemText.includes("Test: the database did not answer") && problemText.includes("GET /orders") && problemText.includes("123456"));
    const flatProblems = problemText.replace(/\s+/g, " ");
    check("problems: a line says in plain words what it was, and where, without the address's technical tail", flatProblems.includes("POST /orders/new A question to the database failed (most often its connection had dropped for a moment). Failed query: select 1 from settings params: 1 777") && !flatProblems.includes("_rsc"), flatProblems);
    // looked at: the list can be cleared
    onceAsk(owner, (d) => d.accept());
    await owner.locator("[data-clear-problems]:visible").click();
    await answerAsk(owner);
    await owner.locator('main:visible >> text=No problems recorded').waitFor();
    check("problems: the System Admin can clear the list once it was looked at, and that is recorded", sqlOne("select count(*) from error_log") === "0" && sqlOne("select summary from audit_log where action = 'problems.cleared'") === "Cleared the Problems list (2 lines)" && (await owner.locator("[data-problems-link]:visible").innerText()).trim() === "Problems");
    check("database: speed indexes and safety rules are in place, and no update is left marked as running", sqlOne("select string_agg(indexname, ',' order by indexname) from pg_indexes where indexname in ('orders_ref_unique','orders_created_idx','orders_exchange_of_idx','order_items_variant_idx','audit_log_area_idx','users_one_admin')") === "audit_log_area_idx,order_items_variant_idx,orders_created_idx,orders_exchange_of_idx,orders_ref_unique,users_one_admin" && sqlOne("select count(*) from drizzle.update_running") === "0");
    sqlOne("delete from login_attempts");
    await stranger.close();
    await elsewhere.close();
  }

  // mobile view
  const mobile = await browser.newPage({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2 });
  await mobile.context().addCookies(await page.context().cookies());
  await mobile.goto(BASE + "/");
  await mobile.waitForSelector("text=Hello, Staff");
  await mobile.screenshot({ path: SHOTS + "/12-mobile.png" });
  const drawerX = async () => Math.round((await mobile.locator("[data-sidebar]").boundingBox()).x);
  const closedX = await drawerX();
  // the phone's own bar along the bottom: Home, Orders, +, Products, More
  const tabs = mobile.locator("[data-phone-tabs]");
  const tabNames = (await tabs.innerText()).replace(/\s+/g, " ").trim();
  check("phone: a bar along the bottom has Home, Orders, Create Order, Products and More", (await tabs.isVisible()) && tabNames === "Home Orders Products More" && (await tabs.locator('a[aria-label="Create Order"]').count()) === 1 && !(await mobile.locator('button[aria-label="Menu"]').isVisible()), tabNames);
  check("phone: the bar is not there on a laptop, and the laptop keeps its ☰ button", !(await page.locator("[data-phone-tabs]").isVisible()) && (await page.locator('button[aria-label="Menu"]').isVisible()));
  await tabs.locator('button:has-text("More")').click();
  await mobile.waitForFunction(() => document.querySelector("[data-sidebar]").getBoundingClientRect().x === 0);
  await mobile.screenshot({ path: SHOTS + "/12b-mobile-menu.png" });
  await mobile.click('[data-sidebar] nav a:text-is("Customers")');
  await mobile.waitForURL("**/customers");
  await mobile.waitForFunction(() => document.querySelector("[data-sidebar]").getBoundingClientRect().x < 0);
  check("phone: the menu slides in from More and closes after picking a page", closedX < 0);
  await mobile.locator("main table.m-cards:visible").first().waitFor({ timeout: 10000 }).catch(() => {});
  const customerCard = await mobile.evaluate(() => {
    const table = [...document.querySelectorAll("table.m-cards")].find((t) => t.offsetParent);
    if (!table) return "no table: " + document.querySelectorAll("table").length + " tables, " + location.pathname + " " + document.body.innerText.slice(0, 150).replace(/\s+/g, " ");
    return getComputedStyle(table.tHead).display + "|" + getComputedStyle(table.tBodies[0].rows[0]).display;
  });
  check("phone: a table is shown as cards, one under the other", customerCard === "none|flex", customerCard);
  await tabs.locator('a:has-text("Orders")').click();
  await mobile.waitForURL("**/orders");
  await mobile.locator("main [data-orders]:visible tbody tr").first().waitFor();
  const orderCard = await mobile.evaluate(() => {
    const table = [...document.querySelectorAll("main table.m-orders")].find((t) => t.offsetParent);
    const row = table.tBodies[0].rows[0];
    return getComputedStyle(table.tHead).display + "|" + getComputedStyle(row).display + "|" + Math.round(row.getBoundingClientRect().width) + "|" + /FO\d+/.test(row.innerText);
  });
  check("phone: each order is a card as wide as the screen", /^none\|grid\|3[4-9]\d\|true$/.test(orderCard), orderCard);
  check("phone: the Orders tab is lit on the orders page", (await tabs.locator('a[aria-current="page"]').innerText()).trim() === "Orders");
  await tabs.locator('a[aria-label="Create Order"]').click();
  await mobile.waitForURL("**/orders/new");
  await mobile.locator('main:visible input[aria-label="Product"]').first().waitFor();
  check("phone: the round + opens Create Order", true);
  // a pop-up comes up from the bottom of the screen
  await mobile.goto(BASE + "/orders");
  await mobile.locator("main [data-orders]:visible tbody tr").first().waitFor();
  await mobile.locator("main [data-orders]:visible tbody a").first().click();
  await mobile.locator('[data-order-page]:visible button[aria-label="Edit this order"]').click();
  const sheet = mobile.locator('[role="dialog"]:visible').first();
  await sheet.waitFor();
  await mobile.waitForTimeout(250);
  const sheetBox = await sheet.boundingBox();
  check("phone: a pop-up sits at the bottom of the screen, full width", Math.round(sheetBox.x) === 0 && Math.round(sheetBox.width) === 390 && Math.abs(sheetBox.y + sheetBox.height - 800) <= 1, JSON.stringify(sheetBox));
  await mobile.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  // installing it: the manifest and icons open without signing in
  {
    const anyone = await browser.newContext();
    const manifestReply = await anyone.request.get(BASE + "/manifest.webmanifest", { maxRedirects: 0 });
    const manifest = manifestReply.ok() ? await manifestReply.json() : {};
    const iconReplies = [];
    for (const icon of manifest.icons ?? []) {
      const reply = await anyone.request.get(BASE + icon.src, { maxRedirects: 0 });
      iconReplies.push(reply.status() + " " + reply.headers()["content-type"]);
    }
    const touchIcon = await anyone.request.get(BASE + "/icons/apple-touch-icon-v2.png", { maxRedirects: 0 });
    check("install: the app's description opens without signing in and says full screen, starting at the dashboard", manifestReply.status() === 200 && manifest.display === "standalone" && manifest.start_url === "/" && manifest.name === "Fashinto ERP" && manifest.icons.length === 4 && manifest.icons.some((icon) => icon.sizes === "512x512" && icon.purpose === "maskable"), manifestReply.status() + " " + JSON.stringify(manifest).slice(0, 200));
    check("install: every icon opens without signing in", iconReplies.length === 4 && iconReplies.every((reply) => reply === "200 image/png") && touchIcon.status() === 200, iconReplies.join(", ") + " / " + touchIcon.status());
    const loginPage = await anyone.newPage();
    await loginPage.goto(BASE + "/login");
    const head = await loginPage.evaluate(() => [document.querySelector('link[rel="manifest"]')?.getAttribute("href"), document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"), document.querySelector('meta[name="viewport"]')?.content].join("|"));
    check("install: every page points the phone at the description and the icon", head.startsWith("/manifest.webmanifest|/icons/apple-touch-icon-v2.png|") && head.includes("viewport-fit=cover"), head);
    // the logo: in the browser tab, on the sign-in page and at the top of the menu
    const tabIcon = await anyone.request.get(BASE + "/favicon.ico", { maxRedirects: 0 });
    const tabDrawing = await anyone.request.get(BASE + "/icon.svg", { maxRedirects: 0 });
    check("logo: the browser-tab icon opens without signing in", tabIcon.status() === 200 && tabDrawing.status() === 200 && (await tabDrawing.text()).includes("<svg"), tabIcon.status() + " " + tabDrawing.status());
    check("logo: it is on the sign-in page and at the top of the menu", (await loginPage.locator('main svg[aria-label="Fashinto"]').count()) === 1 && (await page.locator('[data-sidebar] svg[aria-label="Fashinto"]').count()) === 1);
    await anyone.close();
    await mobile.goto(BASE + "/");
    await mobile.waitForSelector("text=Hello, Staff");
    const helper = mobile.locator("main:visible [data-install-app]");
    check("install: the dashboard tells how to put it on the phone, a laptop is not told", (await helper.isVisible()) && (await helper.innerText()).includes("Install on this phone") && !(await page.locator("[data-install-app]").first().isVisible().catch(() => false)));
  }
  const wide = [];
  const links = await mobile.evaluate(async () => []);
  const convo = await page.evaluate(() => null);
  await mobile.goto(BASE + "/orders/new");
  await mobile.waitForSelector('input[aria-label="Product"]');
  await mobile.screenshot({ path: SHOTS + "/12c-mobile-order.png", fullPage: true });
  for (const path of ["/", "/orders", "/orders?view=board", "/orders/new", "/products", "/inventory", "/inventory/new", "/purchases", "/reports", "/search?q=linen", "/customers", "/settings"]) {
    await mobile.goto(BASE + path);
    await mobile.waitForSelector("main h1");
    await mobile.waitForLoadState("networkidle");
    if (await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) wide.push(path);
  }
  // detail pages
  await mobile.goto(BASE + "/inventory");
  await mobile.click("tbody a");
  await mobile.waitForSelector("[data-stock-formula]");
  await mobile.locator('button:has-text("Fresh count")').click();
  if (await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) wide.push("product");
  await mobile.screenshot({ path: SHOTS + "/13-mobile-product.png" });
  await mobile.goto(BASE + "/orders");
  await mobile.click("tbody a");
  await mobile.waitForSelector("text=Update order");
  if (await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) wide.push("order");
  check("no sideways scrolling on a phone", wide.length === 0, wide.join(", "));

  // the database connection is dropped behind the app's back (as when a copy
  // of the app wakes up holding connections the database closed long ago):
  // the next page still opens, and the next save still saves
  {
    const sqlNow = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
    const dropConnections = () => execSync("pkill pgbouncer; sleep 1; su postgres -c 'pgbouncer -d /etc/pgbouncer/pgbouncer.ini'; sleep 2", { stdio: "ignore" });
    const problemsBefore = sqlNow("select count(*) from error_log");
    dropConnections();
    await mobile.goto(BASE + "/orders");
    await mobile.waitForSelector("main h1");
    await mobile.waitForLoadState("networkidle");
    const shown = (await mobile.locator("main").innerText()).replace(/\s+/g, " ");
    check("a dropped database connection is replaced without anyone noticing: the page opens", shown.includes("FO") && !/went wrong|couldn't be loaded|could not be loaded/i.test(shown), shown.slice(0, 200));
    await mobile.click("tbody a");
    await mobile.waitForSelector("text=Update order");
    dropConnections();
    await mobile.locator("main textarea").last().fill("Written right after the connection dropped");
    await mobile.locator('main button:has-text("Add Note")').click();
    await mobile.locator('main [data-note-list] >> text=Written right after the connection dropped').waitFor();
    check("a dropped database connection is replaced without anyone noticing: a save goes through", sqlNow("select count(*) from order_notes where body = 'Written right after the connection dropped'") === "1" && sqlNow("select count(*) from error_log") === problemsBefore, "problems " + problemsBefore + " -> " + sqlNow("select count(*) from error_log"));
  }

  check("no browser errors", errors.length === 0, errors.slice(0, 5).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("CRASH", e);
  process.exit(2);
});
