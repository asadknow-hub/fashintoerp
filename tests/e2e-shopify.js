// Shopify (phase one), against a stand-in store on this computer: the
// connection test, mappings, the order-import preview, webhooks (signature,
// duplicates, retries), order import and updates, the look for missed
// orders, and stock and fulfillments in a dry run and then live, after the
// approval only. Run after the other suites (server on port 3000, started
// with the SHOPIFY_* test variables of tests/run.sh).
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const crypto = require("crypto");
const http = require("http");
const fs = require("fs");
const BASE = process.env.BASE ?? "http://localhost:3000";
const SHOP = process.env.SHOPIFY_SHOP_DOMAIN ?? "fashinto-test.myshopify.com";
const SECRET = process.env.SHOPIFY_CLIENT_SECRET ?? "test-secret";
const CLIENT = process.env.SHOPIFY_CLIENT_ID ?? "test-client";
const PORT = Number((process.env.SHOPIFY_API_BASE_URL ?? "http://127.0.0.1:3999").split(":").pop());
const TOKEN = "test-token-" + crypto.randomBytes(6).toString("hex");
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " — " + detail}`);
};
// (The query goes inside double quotes: never a double quote or a dollar sign in one.)
const sql = (query) => execSync(`PGPASSWORD=erp psql -h localhost -U erp fashinto -Atc "${query}"`).toString().trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// Waits for a database answer to be what is wanted (things happen just
// after a webhook is answered, in the background).
const until = async (query, wanted, seconds = 25) => {
  let last = "";
  for (let i = 0; i < seconds * 4; i++) {
    last = sql(query);
    if (typeof wanted === "function" ? wanted(last) : last === wanted) return last;
    await sleep(250);
  }
  return last;
};

/* ---------- The stand-in store ---------- */
const LOC1 = "gid://shopify/Location/1";
const LOC2 = "gid://shopify/Location/2";
const store = {
  scopes: [],
  customerBlocked: false,
  tokenCalls: 0,
  calls: [],
  failNext: {},
  hooks: [],
  variants: [],
  orders: new Map(),
  sentOrders: new Map(),
  loseAnswer: false,
  levels: new Map(),
};
const cost = { requestedQueryCost: 10, actualQueryCost: 10, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1990, restoreRate: 100 } };
const ALL_SCOPES = [
  "read_orders", "read_products", "read_locations", "write_inventory",
  "write_merchant_managed_fulfillment_orders", "write_orders",
];
let gidSeq = 9000;
const gid = (kind) => `gid://shopify/${kind}/${++gidSeq}`;

function answer(op, vars, query) {
  switch (op) {
    case "ErpCheck":
      return {
        shop: { name: "Fashinto Test", myshopifyDomain: SHOP, currencyCode: "AED", ianaTimezone: "Asia/Dubai" },
        currentAppInstallation: { accessScopes: store.scopes.map((handle) => ({ handle })) },
        locations: { nodes: [
          { id: LOC1, name: "Warehouse JLT", isActive: true, fulfillsOnlineOrders: true },
          { id: LOC2, name: "Pop-up Mall", isActive: true, fulfillsOnlineOrders: false },
        ] },
      };
    case "ErpCustomerData":
      if (store.customerBlocked) {
        return { errors: [{ message: "This app is not approved to access the Order object's shippingAddress field.", extensions: { code: "ACCESS_DENIED" } }] };
      }
      return { orders: { nodes: [...store.orders.values()].slice(0, 1).map((o) => ({ name: o.name, shippingAddress: o.shippingAddress })) } };
    case "ErpVariants":
      return { productVariants: { nodes: store.variants, pageInfo: { hasNextPage: false, endCursor: null } } };
    case "ErpOrders": {
      const search = vars.query ?? "";
      const from = (field) => {
        const found = new RegExp(`${field}:>='([^']+)'`).exec(search);
        return found ? Date.parse(found[1]) : -Infinity;
      };
      const nodes = [...store.orders.values()]
        .filter((o) => Date.parse(o.createdAt) >= from("created_at") && Date.parse(o.updatedAt) >= from("updated_at"))
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
        .map(publicOrder);
      return { orders: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } };
    }
    case "ErpOrder": {
      const order = store.orders.get(vars.id);
      return { order: order ? publicOrder(order) : null };
    }
    case "ErpLevel": {
      const level = store.levels.get(vars.item);
      if (!level) return { inventoryItem: null };
      return { inventoryItem: { tracked: level.tracked, inventoryLevel: level.stocked && vars.location === LOC1 ? { quantities: [{ name: "available", quantity: level.available }] } : null } };
    }
    case "ErpSetStock": {
      const keyed = /@idempotent\(key: \$key\)/.test(query) && typeof vars.key === "string" && vars.key.length > 0;
      const one = vars.input.quantities[0];
      const level = store.levels.get(one.inventoryItemId);
      if (!keyed) return { errors: [{ message: "An idempotency key is required.", extensions: { code: "BAD_REQUEST" } }] };
      if (!level || one.changeFromQuantity !== level.available) {
        return { inventorySetQuantities: { userErrors: [{ code: "CHANGE_FROM_QUANTITY_STALE", field: ["input"], message: "The quantity changed." }] } };
      }
      level.available = one.quantity;
      return { inventorySetQuantities: { userErrors: [] } };
    }
    case "ErpToFulfil": {
      const order = store.orders.get(vars.id);
      return { order: order ? { fulfillments: order.fulfillments, fulfillmentOrders: { nodes: order.fulfillmentOrders } } : null };
    }
    case "ErpFulfil": {
      const ids = vars.fulfillment.lineItemsByFulfillmentOrder.map((one) => one.fulfillmentOrderId);
      const order = [...store.orders.values()].find((o) => o.fulfillmentOrders.some((fo) => ids.includes(fo.id)));
      if (!order) return { fulfillmentCreate: { fulfillment: null, userErrors: [{ field: null, message: "Not found." }] } };
      const made = { id: gid("Fulfillment"), trackingInfo: [{ number: vars.fulfillment.trackingInfo.number, company: vars.fulfillment.trackingInfo.company }] };
      order.fulfillments.push(made);
      for (const fo of order.fulfillmentOrders) if (ids.includes(fo.id)) fo.status = "CLOSED";
      return { fulfillmentCreate: { fulfillment: { id: made.id }, userErrors: [] } };
    }
    case "ErpTracking": {
      for (const order of store.orders.values()) {
        const one = order.fulfillments.find((f) => f.id === vars.id);
        if (one) {
          one.trackingInfo = [{ number: vars.tracking.number, company: vars.tracking.company }];
          return { fulfillmentTrackingInfoUpdate: { userErrors: [] } };
        }
      }
      return { fulfillmentTrackingInfoUpdate: { userErrors: [{ field: null, message: "Not found." }] } };
    }
    case "ErpFindSent": {
      const found = /tag:(\S+) AND tag:(\S+)/.exec(vars.query);
      const nodes = [...store.sentOrders.values()].filter((o) => found && o.tags.includes(found[1]) && o.tags.includes(found[2])).map((o) => ({ id: o.id, name: o.name }));
      return { orders: { nodes } };
    }
    case "ErpSendOrder": {
      const input = vars.order;
      // (As Shopify does: a payment of 0 is refused.)
      if ((input.transactions || []).some((t) => Number(t.amountSet.shopMoney.amount) <= 0)) {
        return { errors: [{ message: "Order Transactions is invalid · Transactions Amount must be greater than zero for sale transactions", extensions: { code: "INVALID" } }] };
      }
      // (As Shopify does: a customer given needs an id or an email.)
      if (input.customer?.toUpsert && !input.customer.toUpsert.id && !input.customer.toUpsert.email) {
        return { errors: [{ message: "OrderCreateUpsertCustomerAttributesInput requires at least one of id, email", extensions: { code: "INVALID_FIELD_ARGUMENTS" } }] };
      }
      const at = stamp();
      const made = {
        id: gid("Order"),
        name: `#${1100 + store.sentOrders.size}`,
        createdAt: at,
        updatedAt: at,
        cancelledAt: null,
        tags: input.tags,
        input: vars,
        shippingAddress: { name: "x", phone: "x", address1: "x", address2: "", city: "x", province: "x", country: "x", countryCodeV2: "AE" },
        lineItems: { nodes: [] },
        fulfillments: [],
        fulfillmentOrders: [],
      };
      store.sentOrders.set(made.id, made);
      store.orders.set(made.id, made);
      if (store.loseAnswer) {
        store.loseAnswer = false;
        throw Object.assign(new Error("answer lost"), { status: 502 });
      }
      return { orderCreate: { order: { id: made.id, name: made.name }, userErrors: [] } };
    }
    case "ErpHooks":
      return { webhookSubscriptions: { nodes: store.hooks } };
    case "ErpHook": {
      const made = { id: gid("WebhookSubscription"), topic: vars.topic, uri: vars.uri };
      store.hooks.push(made);
      return { webhookSubscriptionCreate: { webhookSubscription: { id: made.id }, userErrors: [] } };
    }
    default:
      return { errors: [{ message: `The stand-in store does not know ${op}.` }] };
  }
}
const publicOrder = (o) => {
  const { fulfillments, fulfillmentOrders, ...rest } = o;
  return rest;
};

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const send = (status, json, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(json));
    };
    if (req.url === "/admin/oauth/access_token" && req.method === "POST") {
      store.tokenCalls++;
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== CLIENT || form.get("client_secret") !== SECRET) {
        return send(400, { error: "invalid_client" });
      }
      return send(200, { access_token: TOKEN, scope: store.scopes.join(","), expires_in: 86399 });
    }
    if (req.url !== "/admin/api/2026-10/graphql.json" || req.method !== "POST") return send(404, { errors: "Not Found" });
    if (req.headers["x-shopify-access-token"] !== TOKEN) return send(401, { errors: "[API] Invalid API key or access token" });
    const { query, variables = {} } = JSON.parse(body);
    const op = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? "?";
    store.calls.push({ op, vars: variables, query, at: Date.now() });
    const key = op === "ErpOrder" ? `${op}:${variables.id}` : op;
    const fail = store.failNext[key]?.shift();
    if (fail?.status) return send(fail.status, { errors: "Internal error" });
    if (fail?.throttled) {
      return send(200, { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: { cost: { requestedQueryCost: 50, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 0, restoreRate: 100 } } } });
    }
    if (fail?.error) return send(200, { errors: [{ message: fail.error, extensions: { code: "ACCESS_DENIED" } }], extensions: { cost } });
    let data;
    try {
      data = answer(op, variables, query);
    } catch (err) {
      return send(err.status ?? 500, { errors: "Internal error" });
    }
    if (data.errors) return send(200, { errors: data.errors, extensions: { cost } });
    return send(200, { data, extensions: { cost } });
  });
});

/* ---------- Made-up store orders ---------- */
const R = String(100 + Math.floor(Math.random() * 900));
const phoneOf = (n) => `05${R}120${String(n).padStart(2, "0")}`;
let lastStamp = 0;
const stamp = (at) => {
  lastStamp = Math.max(lastStamp + 1000, at ?? Date.now());
  return new Date(lastStamp).toISOString();
};
const V = {}; // the store's variants by our own name
function storeOrder(n, { name, createdAt, phone, area = "Al Barsha", lines, shipping = 15, paid = false }) {
  const id = `gid://shopify/Order/${R}${n}`;
  const items = lines.map(([variant, quantity, price, discount = 0]) => ({
    id: gid("LineItem"),
    name: variant ? variant.displayName : "Gift wrapping",
    sku: variant?.sku ?? null,
    quantity,
    currentQuantity: quantity,
    variant: variant ? { id: variant.id } : null,
    originalUnitPriceSet: { shopMoney: { amount: price.toFixed(2) } },
    discountAllocations: discount ? [{ allocatedAmountSet: { shopMoney: { amount: discount.toFixed(2) } } }] : [],
  }));
  const total = items.reduce((sum, l) => sum + l.quantity * Number(l.originalUnitPriceSet.shopMoney.amount), 0)
    - lines.reduce((sum, l) => sum + (l[3] ?? 0), 0) + shipping;
  const at = createdAt ?? stamp();
  const order = {
    id,
    name: name ?? `#${R}${n}`,
    createdAt: at,
    updatedAt: at,
    cancelledAt: null,
    email: null,
    phone: null,
    note: n === 4 ? "Please call before coming" : null,
    displayFinancialStatus: paid ? "PAID" : "PENDING",
    displayFulfillmentStatus: "UNFULFILLED",
    paymentGatewayNames: [paid ? "shopify_payments" : "Cash on Delivery (COD)"],
    currentTotalPriceSet: { shopMoney: { amount: total.toFixed(2), currencyCode: "AED" } },
    totalOutstandingSet: { shopMoney: { amount: paid ? "0.00" : total.toFixed(2) } },
    currentShippingPriceSet: { shopMoney: { amount: shipping.toFixed(2) } },
    customer: { firstName: "Test", lastName: `Buyer ${n}` },
    shippingAddress: {
      name: `Test Buyer ${n}`,
      phone: phone ?? `+971 ${phoneOf(n).slice(1)}`,
      address1: `Villa ${n}, Street 5`,
      address2: "",
      city: area,
      province: "Dubai",
      country: "United Arab Emirates",
      countryCodeV2: "AE",
    },
    lineItems: { nodes: items },
    fulfillments: [],
    fulfillmentOrders: [{ id: gid("FulfillmentOrder"), status: "OPEN", assignedLocation: { location: { id: LOC1, name: "Warehouse JLT" } } }],
  };
  store.orders.set(id, order);
  return order;
}
const changed = (order, change) => {
  change(order);
  order.updatedAt = stamp();
};

// A webhook as Shopify sends it: signed with the app's secret over the body.
let hookSeq = 0;
async function webhook(topic, order, { id, secret = SECRET, shop = SHOP, updatedAt } = {}) {
  const body = JSON.stringify({
    id: Number(order.id.split("/").pop()),
    admin_graphql_api_id: order.id,
    name: order.name,
    updated_at: updatedAt ?? order.updatedAt,
    // (What Shopify sends has the customer in it: none of it is to be kept.)
    phone: order.shippingAddress.phone,
    shipping_address: { name: order.shippingAddress.name, address1: order.shippingAddress.address1 },
  });
  const hmac = crypto.createHmac("sha256", secret).update(body, "utf8").digest("base64");
  const webhookId = id ?? `test-hook-${R}-${++hookSeq}`;
  const response = await fetch(BASE + "/api/shopify/webhooks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Hmac-Sha256": hmac,
      "X-Shopify-Shop-Domain": shop,
      "X-Shopify-Topic": topic,
      "X-Shopify-Webhook-Id": webhookId,
      "X-Shopify-Event-Id": `evt-${webhookId}`,
      "X-Shopify-Triggered-At": new Date().toISOString(),
      "X-Shopify-API-Version": "2026-10",
    },
    body,
  });
  return { status: response.status, webhookId };
}
const eventOf = (webhookId, what = "status") =>
  sql(`select ${what} from shopify_events where webhook_id = '${webhookId}'`);
const settled = (webhookId) => until(`select status from shopify_events where webhook_id = '${webhookId}'`, (s) => s !== "" && s !== "pending");
const ercOrder = (shopifyId, what) =>
  sql(`select ${what} from orders o join shopify_order_links l on l.order_id = o.id where l.shopify_order_id = '${shopifyId}'`);
const writes = () => store.calls.filter((c) => ["ErpSetStock", "ErpFulfil", "ErpTracking"].includes(c.op));

(async () => {
  await new Promise((done) => server.listen(PORT, "127.0.0.1", done));
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    return page;
  };
  const signedIn = async (role) => {
    const token = `shopify-${crypto.randomBytes(24).toString("hex")}`;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(`insert into sessions (token_hash, user_id, expires_at) select '${hash}', id, now() + interval '1 day' from users where role = '${role}' and active order by created_at limit 1`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
    return watch(await context.newPage());
  };

  // What a halfway run left behind goes; the made-up ERP items are made once.
  sql("delete from shopify_exports");
  sql("delete from audit_log where order_id in (select id from orders where tracking_number like 'FOSN%')");
  sql("delete from order_items where order_id in (select id from orders where tracking_number like 'FOSN%')");
  sql("delete from orders where tracking_number like 'FOSN%'");
  sql("delete from customers where name like 'Send Tester %'");
  sql("delete from shopify_jobs");
  sql("delete from shopify_events");
  sql("delete from shopify_order_links");
  sql("delete from shopify_variant_links");
  sql("delete from shopify_state");
  sql("insert into products (name, sku, price_2) select 'Shopify Test Tee', 'SHPT', 180 where not exists (select 1 from products where sku = 'SHPT')");
  const product = sql("select id from products where sku = 'SHPT' limit 1");
  for (const [sku, size, color, stock] of [["SHPT-RED-S", "S", "Red", 10], ["SHPT-RED-M", "M", "Red", 4], ["SHPT-BLU-S", "S", "Blue", 0], ["SHPT-DUP", "L", "Red", 3]]) {
    sql(`insert into variants (product_id, sku, size, color, price, cost, stock) values ('${product}', '${sku}', '${size}', '${color}', 99, 30, ${stock}) on conflict (sku) do update set stock = ${stock}`);
  }
  const erp = Object.fromEntries(sql("select sku, id from variants where sku like 'SHPT-%'").split("\n").map((l) => l.split("|")));
  const stockOf = (sku) => Number(sql(`select stock from variants where sku = '${sku}'`));
  for (const name of ["Shopify Test Courier", "Shopify Test Express"]) {
    sql(`insert into delivery_companies (name) select '${name}' where not exists (select 1 from delivery_companies where name = '${name}')`);
  }
  const courier = sql("select id from delivery_companies where name = 'Shopify Test Courier' limit 1");
  const express = sql("select id from delivery_companies where name = 'Shopify Test Express' limit 1");
  // Two orders typed by hand (to be found as look-alikes of store orders).
  const typed = (n, ref) => {
    const who = sql(`insert into customers (name, phone) values ('Typed Buyer ${n}', '${phoneOf(n)}') returning id`).split("\n")[0];
    const id = sql(`insert into orders (customer_id, payment, total, cod_amount, tracking_number, country, city, area, street) values ('${who}', 'cod', 99, 99, '${ref}', 'United Arab Emirates', 'Dubai', 'Al Barsha', 'Villa 1') returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price) values ('${id}', '${erp["SHPT-RED-S"]}', 1, 99)`);
    return id;
  };
  const typedA = typed(7, `SHPA${R}`);
  const typedB = typed(8, `SHPB${R}`);

  // The store's variants.
  const variant = (key, sku, title) => {
    const one = { id: gid("ProductVariant"), sku, displayName: title, product: { id: "gid://shopify/Product/1" }, inventoryItem: { id: gid("InventoryItem") } };
    store.variants.push(one);
    store.levels.set(one.inventoryItem.id, { tracked: true, stocked: true, available: 0 });
    V[key] = one;
  };
  variant("redS", "SHPT-RED-S", "Test Tee - Red / S");
  variant("redM", "SHPT-RED-M", "Test Tee - Red / M");
  variant("bluS", "OLD-BLU-S", "Test Tee - Blue / S");
  variant("dup1", "SHPT-DUP", "Test Tee - Red / L");
  variant("dup2", "SHPT-DUP", "Test Tee - Red / XL");
  variant("noSku", "", "Gift card");
  variant("nope", "SHPT-NOPE", "Test Cap");

  /* ---------- Webhooks: only from this store, signed, once ---------- */
  const old1 = storeOrder(1, { createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), lines: [[V.redS, 2, 99]] });
  old1.updatedAt = old1.createdAt;
  const bad = await webhook("orders/create", old1, { secret: "not-the-secret" });
  const otherShop = await webhook("orders/create", old1, { shop: "someone-else.myshopify.com" });
  const products = await webhook("products/update", old1);
  check("shopify webhooks: a wrong signature and another store are refused (401); a topic not followed is answered and dropped",
    bad.status === 401 && otherShop.status === 401 && products.status === 200 &&
      sql(`select count(*) from shopify_events where webhook_id in ('${bad.webhookId}', '${otherShop.webhookId}', '${products.webhookId}')`) === "0",
    `${bad.status} ${otherShop.status} ${products.status}`);
  const first = await webhook("orders/create", old1);
  const again = await webhook("orders/create", old1, { id: first.webhookId });
  const firstStatus = await settled(first.webhookId);
  const kept = eventOf(first.webhookId, "payload::text");
  check("shopify webhooks: a delivery is kept once (the same webhook id again is dropped), and none of the customer's details are kept",
    first.status === 200 && again.status === 200 && sql(`select count(*) from shopify_events where webhook_id = '${first.webhookId}'`) === "1" &&
      !/Buyer|Villa|\+971/.test(kept) && /updated_at/.test(kept),
    kept);
  check("shopify webhooks: with the order import off, the order is looked at and left alone",
    firstStatus === "skipped" && eventOf(first.webhookId, "error") === "Order import is switched off." &&
      sql(`select count(*) from shopify_order_links`) === "0",
    firstStatus + " " + eventOf(first.webhookId, "error"));
  const cron = await fetch(BASE + "/api/shopify/sync");
  const cronWrong = await fetch(BASE + "/api/shopify/sync", { headers: { Authorization: "Bearer wrong" } });
  check("shopify: the outside timer's address needs its secret", cron.status === 401 && cronWrong.status === 401, `${cron.status} ${cronWrong.status}`);

  /* ---------- Only an Owner sees the page ---------- */
  const staff = await signedIn("staff");
  await staff.goto(BASE + "/settings/shopify");
  await staff.waitForLoadState("networkidle");
  check("shopify: Staff can't open the Shopify page", !staff.url().includes("/settings/shopify") && (await staff.locator("[data-shopify]").count()) === 0, staff.url());
  await staff.context().close();

  const boss = await signedIn("admin");
  const page = () => boss.locator("main:visible [data-shopify]");
  const open = async (path = "/settings/shopify") => {
    await boss.goto(BASE + path);
    await page().waitFor();
  };
  // Presses a button, waits for its action to finish (the button is busy,
  // then free again, or its form is gone), and returns what it said.
  let pressSeq = 0;
  const press = async (scope, name, { yes = false } = {}) => {
    const mark = String(++pressSeq);
    await scope.locator("form").filter({ has: boss.getByRole("button", { name, exact: true }) }).first()
      .evaluate((form, value) => form.setAttribute("data-pressing", value), mark);
    const form = boss.locator(`form[data-pressing="${mark}"]`);
    await form.getByRole("button", { name, exact: true }).click();
    if (yes) await boss.locator("[data-ask-yes]").click();
    const gone = () => form.waitFor({ state: "detached", timeout: 90_000 });
    await Promise.race([form.locator("button[type=submit][disabled]").waitFor({ timeout: 10_000 }), gone()]).catch(() => {});
    await Promise.race([form.locator("button[type=submit]:not([disabled])").waitFor({ timeout: 90_000 }), gone()]).catch(() => {});
    if ((await form.count()) === 0) return "";
    const said = form.locator("[role=status], [role=alert]").first();
    return (await said.count()) ? (await said.innerText()).trim() : "";
  };
  await boss.goto(BASE + "/settings");
  await boss.locator("main:visible [data-settings-links]").waitFor();
  const linkThere = await boss.locator('main:visible [data-settings-links] a[href="/settings/shopify"]').count();
  await open();
  const envShown = (await page().locator("[data-shopify-env] [data-env]").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim()).join(" | ");
  check("shopify: Settings links to the Shopify page, which shows which settings are there (never their values)",
    linkThere === 1 && envShown.includes(`SHOPIFY_SHOP_DOMAIN ${SHOP}`) && envShown.includes("SHOPIFY_CLIENT_ID set") &&
      envShown.includes("SHOPIFY_CLIENT_SECRET set") && envShown.includes("SHOPIFY_STORE_WRITES on"),
    envShown);

  /* ---------- 1. The connection test (read only) ---------- */
  store.scopes = ALL_SCOPES.filter((s) => s !== "read_orders" && s !== "write_orders");
  let said = await press(page(), "Test the connection (read only)");
  const missingOrders = await page().locator('[data-shopify-scopes] [data-scope="read_orders"]').getAttribute("data-granted");
  check("shopify connection: a missing permission shows (read_orders not granted)",
    (await page().locator("[data-shopify-check]").getAttribute("data-shopify-check")) === "problem" && missingOrders === "false",
    said + " / " + missingOrders);
  store.scopes = ALL_SCOPES;
  store.customerBlocked = true;
  said = await press(page(), "Test the connection (read only)");
  check("shopify connection: customer details the app may not read yet show as the problem",
    (await page().locator("[data-shopify-customer-data]").getAttribute("data-shopify-customer-data")) === "blocked" &&
      (await page().locator("[data-shopify-check]").getAttribute("data-shopify-check")) === "problem",
    said);
  store.customerBlocked = false;
  said = await press(page(), "Test the connection (read only)");
  const scopesShown = await page().locator("[data-shopify-scopes] [data-scope]").evaluateAll((all) => all.map((one) => `${one.dataset.scope}:${one.dataset.granted}`).join(","));
  check("shopify connection: all permissions there, the test passes; it signed in once (the day's token is kept) and changed nothing",
    (await page().locator("[data-shopify-check]").getAttribute("data-shopify-check")) === "ok" && !scopesShown.includes("false") &&
      store.tokenCalls === 1 && writes().length === 0 && store.hooks.length === 0,
    `${said} / ${scopesShown} / token asked ${store.tokenCalls}×`);

  /* ---------- 2. The location ---------- */
  await page().locator("[data-shopify-locations] label").filter({ hasText: "Warehouse JLT" }).locator("input").check();
  said = await press(page(), "Save the location");
  check("shopify: the location chosen is the ERP's stock in Shopify",
    (await page().locator("[data-shopify-location]").getAttribute("data-shopify-location")) === "Warehouse JLT" &&
      sql("select location_id from shopify_state") === LOC1,
    said);

  /* ---------- 3. Products and variants: suggested by SKU, never guessed ---------- */
  said = await press(page(), "Load from Shopify (read only)");
  const stateOf = (key) => sql(`select state || '|' || coalesce(note, '') from shopify_variant_links where shopify_variant_id = '${V[key].id}'`);
  check("shopify mapping: a SKU unique on both sides is suggested; a shared SKU, no SKU or no ERP match is flagged",
    stateOf("redS") === "suggested|" && stateOf("redM") === "suggested|" &&
      stateOf("dup1").startsWith("ambiguous|2 store variants share") && stateOf("dup2").startsWith("ambiguous|") &&
      stateOf("noSku") === "unmatched|It has no SKU in Shopify." && stateOf("nope") === "unmatched|No ERP size and color has this SKU." &&
      stateOf("bluS").startsWith("unmatched|") &&
      sql(`select variant_id from shopify_variant_links where shopify_variant_id = '${V.redS.id}'`) === erp["SHPT-RED-S"],
    said);
  const flagged = await page().locator("[data-shopify-variants] [data-shopify-variant]").evaluateAll((all) => all.map((one) => `${one.dataset.shopifyVariant}:${one.dataset.state}`).sort().join(","));
  check("shopify mapping: the page shows what needs a look first", flagged.includes("SHPT-DUP:ambiguous") && flagged.includes("OLD-BLU-S:unmatched") && !flagged.includes("suggested"), flagged);
  said = await press(page(), "Approve all 2 suggested", { yes: true });
  check("shopify mapping: approving the suggested ones", sql("select count(*) from shopify_variant_links where state = 'approved'") === "2", said);
  const row = (sku) => page().locator(`[data-shopify-variant="${sku}"]`);
  await row("OLD-BLU-S").locator("[data-map-sku]").fill("shpt-blu-s");
  said = await press(row("OLD-BLU-S"), "Map");
  check("shopify mapping: a store variant mapped by typing the ERP SKU",
    sql(`select state || '|' || variant_id from shopify_variant_links where shopify_variant_id = '${V.bluS.id}'`) === `approved|${erp["SHPT-BLU-S"]}`, said);
  await row("SHPT-DUP").first().locator("[data-map-sku]").fill("SHPT-RED-S");
  said = await press(row("SHPT-DUP").first(), "Map");
  check("shopify mapping: one ERP size and color can't be mapped to two store variants", said.includes("already mapped to"), said);
  await open("/settings/shopify?show=look");
  said = await press(page().locator('[data-shopify-variant="Gift card"]'), "Ignore");
  check("shopify mapping: a store variant can be ignored", stateOf("noSku").startsWith("ignored|"), said);

  /* ---------- 4. The order-import preview (reads only) ---------- */
  storeOrder(2, { createdAt: new Date(Date.now() - 86_400_000).toISOString(), lines: [[V.redS, 1, 99], [V.nope, 1, 45]] });
  storeOrder(3, { createdAt: new Date(Date.now() - 3_600_000).toISOString(), phone: phoneOf(7), lines: [[V.redM, 1, 99]] });
  const ordersBefore = sql("select count(*) from orders");
  const stockBefore = stockOf("SHPT-RED-S");
  said = await press(page(), "Preview (read only)");
  const preview = page().locator("[data-shopify-preview]");
  const prow = (n) => preview.locator(`[data-preview-order="#${R}${n}"]`);
  const blocks = async (n) => (await prow(n).locator("[data-preview-block]").allInnerTexts()).join(" ");
  check("shopify preview: each recent order with what the ERP would make of it (ready, an unmapped item, a look-alike)",
    (await preview.locator("[data-preview-order]").count()) === 3 &&
      (await prow(1).getAttribute("data-ready")) === "true" &&
      (await blocks(2)).includes("is not mapped") &&
      (await blocks(3)).includes("may already be in the ERP"),
    `${said} / ${await blocks(2)} / ${await blocks(3)}`);
  check("shopify preview: nothing was imported, no stock moved, nothing was sent to the store",
    sql("select count(*) from orders") === ordersBefore && stockOf("SHPT-RED-S") === stockBefore &&
      sql("select count(*) from shopify_order_links") === "0" && writes().length === 0);

  /* ---------- 5. Webhooks registered; the order import switched on ---------- */
  said = await press(page(), "Register webhooks");
  const hooks = store.hooks.map((h) => `${h.topic}>${h.uri.replace(/^https?:\/\/[^/]+/, "")}`).sort().join(",");
  said += " / " + (await press(page(), "Register webhooks"));
  check("shopify: webhooks for new and changed orders are registered once, to this system",
    hooks === "ORDERS_CREATE>/api/shopify/webhooks,ORDERS_UPDATED>/api/shopify/webhooks" && store.hooks.length === 2 &&
      (await page().locator("[data-shopify-webhooks]").innerText()).startsWith("registered"),
    `${said} / ${hooks}`);
  said = await press(page().locator("[data-shopify-orders]"), "Switch on", { yes: true });
  // (A first look for missed orders now, so none runs in the background mid-test.)
  said += " / " + (await press(page(), "Run now"));
  check("shopify: the order import is on, for orders made from now on only (none of the earlier ones came in)",
    (await page().locator("[data-shopify-orders]").getAttribute("data-shopify-orders")) === "on" &&
      sql("select count(*) from shopify_order_links") === "0",
    said);
  const oldAgain = await webhook("orders/updated", (changed(old1, () => {}), old1));
  await settled(oldAgain.webhookId);
  check("shopify: an order made before the import was switched on is still not brought in",
    eventOf(oldAgain.webhookId, "error") === "Made before order import was switched on." && sql("select count(*) from shopify_order_links") === "0",
    eventOf(oldAgain.webhookId, "error"));

  /* ---------- 6. A new store order becomes an ERP order ---------- */
  const redSBefore = stockOf("SHPT-RED-S");
  const o4 = storeOrder(4, { lines: [[V.redS, 2, 99, 10]] });
  const hook4 = await webhook("orders/create", o4);
  await until(`select state from shopify_order_links where shopify_order_id = '${o4.id}'`, "imported");
  const made4 = ercOrder(o4.id, "o.status || '|' || o.source || '|' || o.payment || '|' || o.cod_amount || '|' || o.total || '|' || o.shipping_fee || '|' || o.city || '|' || o.area || '|' || o.street");
  const ref4 = ercOrder(o4.id, "o.tracking_number");
  const id4 = ercOrder(o4.id, "o.id");
  const items4 = sql(`select quantity || '|' || unit_price || '|' || discount from order_items where order_id = '${id4}'`);
  check("shopify import: the new store order is an ERP order (New, from Shopify, COD what is still to pay, its address and items)",
    made4 === "new|Shopify|cod|203.00|203.00|15.00|Dubai|Al Barsha|Villa 4, Street 5" && /^FO\d+$/.test(ref4) && items4 === "2|99.00|10.00" &&
      (await settled(hook4.webhookId)) === "done",
    `${made4} / ${ref4} / ${items4}`);
  check("shopify import: its pieces left the ERP's stock, with the reason; the customer is made; the store's note is on the order",
    stockOf("SHPT-RED-S") === redSBefore - 2 &&
      sql(`select reason || '|' || change from stock_movements where order_id = '${id4}'`) === "sale|-2" &&
      sql(`select c.phone from customers c join orders o on o.customer_id = c.id where o.id = '${id4}'`) === phoneOf(4) &&
      sql(`select count(*) from order_notes where order_id = '${id4}' and body like '%Please call before coming%'`) === "1",
    `${stockOf("SHPT-RED-S")} vs ${redSBefore}`);
  const dupHook = await webhook("orders/updated", o4);
  const dupSame = await webhook("orders/create", o4, { id: hook4.webhookId });
  await settled(dupHook.webhookId);
  check("shopify import: the same order delivered again is never made twice",
    sql(`select count(*) from shopify_order_links l join orders o on o.id = l.order_id where l.shopify_order_id = '${o4.id}'`) === "1" &&
      eventOf(dupHook.webhookId) === "skipped" && dupSame.status === 200 && stockOf("SHPT-RED-S") === redSBefore - 2,
    eventOf(dupHook.webhookId, "error"));

  // The store names its orders FO numbers: the ERP order keeps it.
  const foName = `FO9${R}${String(Date.now()).slice(-4)}`;
  const o5 = storeOrder(5, { name: foName, lines: [[V.redM, 1, 99]], paid: true });
  await webhook("orders/create", o5);
  await until(`select state from shopify_order_links where shopify_order_id = '${o5.id}'`, "imported");
  check("shopify import: an order named with an FO number keeps it; one paid online has no COD",
    ercOrder(o5.id, "o.tracking_number || '|' || o.payment || '|' || o.cod_amount") === `${foName}|prepaid|0.00`,
    ercOrder(o5.id, "o.tracking_number || '|' || o.payment || '|' || o.cod_amount"));

  /* ---------- 7. Held, never guessed ---------- */
  const o6 = storeOrder(6, { lines: [[V.nope, 1, 45]] });
  await webhook("orders/create", o6);
  await until(`select state from shopify_order_links where shopify_order_id = '${o6.id}'`, "held");
  const o7 = storeOrder(7, { lines: [[V.redS, 1, 99]] });
  const o8 = storeOrder(8, { lines: [[V.redM, 1, 99]] });
  await webhook("orders/create", o7);
  await webhook("orders/create", o8);
  await until(`select count(*) from shopify_order_links where state = 'held' and shopify_order_id in ('${o7.id}', '${o8.id}')`, "2");
  await open();
  const heldShown = (await page().locator("[data-shopify-held] [data-held]").allInnerTexts()).join(" | ").replace(/\s+/g, " ");
  check("shopify held: an unmapped item and a look-alike of an order typed by hand are held, with the reason, and make nothing",
    heldShown.includes(`#${R}6`) && heldShown.includes("is not mapped") && heldShown.includes(`#${R}7`) && heldShown.includes("may already be in the ERP") &&
      sql(`select count(*) from shopify_order_links where state = 'held' and order_id is not null`) === "0",
    heldShown);
  said = await press(page().locator(`[data-held="#${R}7"]`), "Same order: link them");
  check("shopify held: \"the same order\" links it to the one typed by hand, making nothing new",
    sql(`select state || '|' || order_id from shopify_order_links where shopify_order_id = '${o7.id}'`) === `imported|${typedA}` &&
      sql(`select count(*) from orders where id = '${typedA}'`) === "1",
    said);
  said = await press(page().locator(`[data-held="#${R}8"]`), "A new order: import it", { yes: true });
  const id8 = sql(`select order_id from shopify_order_links where shopify_order_id = '${o8.id}' and state = 'imported'`);
  check("shopify held: \"a new order\" imports it after all", id8 !== "" && id8 !== typedB, said);

  /* ---------- 8. Failures: tried again, or kept with a Retry ---------- */
  const o9 = storeOrder(9, { lines: [[V.redS, 1, 99]] });
  store.failNext[`ErpOrder:${o9.id}`] = [{ error: "Access denied for shippingAddress field." }];
  const hook9 = await webhook("orders/create", o9);
  await settled(hook9.webhookId);
  await open();
  const failedShown = await page().locator("[data-shopify-failed-events]").innerText().catch(() => "");
  check("shopify failures: a webhook that fails for a reason to fix is kept as failed, with what Shopify said",
    eventOf(hook9.webhookId) === "failed" && failedShown.includes("Access denied for shippingAddress field."), failedShown);
  said = await press(page().locator("[data-shopify-failed-events] li").first(), "Retry");
  check("shopify failures: Retry deals with it",
    eventOf(hook9.webhookId) === "done" && sql(`select state from shopify_order_links where shopify_order_id = '${o9.id}'`) === "imported", said);
  const o10 = storeOrder(10, { lines: [[V.redS, 1, 99]] });
  store.failNext[`ErpOrder:${o10.id}`] = [{ throttled: true }, { status: 502 }];
  const hook10 = await webhook("orders/create", o10);
  await settled(hook10.webhookId);
  check("shopify failures: \"too many requests\" and a fault on Shopify's side are waited out and asked again",
    eventOf(hook10.webhookId) === "done" && store.calls.filter((c) => c.op === "ErpOrder" && c.vars.id === o10.id).length === 3,
    `${eventOf(hook10.webhookId)} ${eventOf(hook10.webhookId, "error")}`);

  /* ---------- 9. The look for missed changes ---------- */
  const o11 = storeOrder(11, { lines: [[V.redM, 1, 99]] });
  said = await press(page(), "Run now");
  check("shopify reconcile: an order whose webhook never came is found by the regular look",
    sql(`select state from shopify_order_links where shopify_order_id = '${o11.id}'`) === "imported" && said.includes("changed order"), said);

  /* ---------- 10. Changes in Shopify after the import ---------- */
  changed(o4, (o) => {
    o.shippingAddress.city = "Jumeirah";
    o.shippingAddress.address1 = "Villa 40, Beach Road";
  });
  const move = await webhook("orders/updated", o4);
  await settled(move.webhookId);
  check("shopify updates: a new address is copied while the order is still New",
    ercOrder(o4.id, "o.area || '|' || o.street") === "Jumeirah|Villa 40, Beach Road" &&
      sql(`select count(*) from audit_log where order_id = '${id4}' and summary like 'Updated from Shopify%'`) === "1",
    ercOrder(o4.id, "o.area || '|' || o.street"));
  const late = await webhook("orders/updated", o4, { updatedAt: o4.createdAt });
  await settled(late.webhookId);
  check("shopify updates: an older version arriving late is ignored", eventOf(late.webhookId) === "skipped" && eventOf(late.webhookId, "error") === "A newer version was already seen.");
  sql(`update orders set delivery_company_id = '${courier}' where id = '${id4}'`);
  changed(o4, (o) => {
    o.shippingAddress.phone = "+971 509999999";
    o.lineItems.nodes[0].currentQuantity = 1;
  });
  const after = await webhook("orders/updated", o4);
  await settled(after.webhookId);
  const notice = sql(`select notice from shopify_order_links where shopify_order_id = '${o4.id}'`);
  check("shopify updates: once handed on (or for changed items) nothing is changed by itself; a notice is left instead",
    notice.includes("Its items changed in Shopify") && notice.includes("after work on it started") &&
      sql(`select c.phone from customers c join orders o on o.customer_id = c.id where o.id = '${id4}'`) === phoneOf(4) &&
      sql(`select sum(quantity) from order_items where order_id = '${id4}'`) === "2",
    notice);
  changed(o4, (o) => {
    o.cancelledAt = o.updatedAt;
  });
  const cancel = await webhook("orders/updated", o4);
  await settled(cancel.webhookId);
  await open();
  const noticeShown = await page().locator(`[data-notice="#${R}4"]`).innerText().catch(() => "");
  check("shopify updates: a cancellation in Shopify is a notice only (the ERP order stays as it is)",
    noticeShown.includes("cancelled in Shopify") && ercOrder(o4.id, "o.status") === "new" &&
      sql(`select cancelled_at is not null from shopify_order_links where shopify_order_id = '${o4.id}'`) === "t",
    noticeShown);
  said = await press(page().locator(`[data-notice="#${R}4"]`), "Dealt with");
  check("shopify updates: a notice is marked as dealt with", sql(`select notice is null from shopify_order_links where shopify_order_id = '${o4.id}'`) === "t", said);

  /* ---------- 11. Stock and fulfillments: a dry run first ---------- */
  const mode = (kind) => page().locator(`[data-shopify-mode="${kind}"]`);
  said = await press(mode("inventory"), "Dry run");
  said += " / " + (await press(mode("fulfillment"), "Dry run"));
  said += " / " + (await press(page(), "Work out all stock now"));
  await until("select count(*) from shopify_jobs where kind = 'inventory' and status = 'dry_run'", "3");
  const dry = sql(`select sent::text from shopify_jobs where kind = 'inventory' and subject_id = '${erp["SHPT-RED-S"]}' and status = 'dry_run'`);
  check("shopify dry run: the stock of each mapped size and color is worked out, and nothing is sent",
    dry.includes(`"available": ${stockOf("SHPT-RED-S")}`) && dry.includes("Warehouse JLT") &&
      store.calls.filter((c) => c.op === "ErpLevel").length === 0 && writes().length === 0,
    `${said} / ${dry}`);
  const id11 = ercOrder(o11.id, "o.id");
  const ref11 = ercOrder(o11.id, "o.tracking_number");
  sql(`update orders set status = 'shipped', dispatched_at = now(), delivery_company_id = '${courier}' where id = '${id11}'`);
  check("shopify dry run: an order going out puts its update in line (by the database itself)",
    sql(`select status from shopify_jobs where kind = 'fulfillment' and subject_id = '${id11}'`) === "waiting");
  said = await press(page(), "Run now");
  const dryOut = sql(`select sent::text from shopify_jobs where kind = 'fulfillment' and subject_id = '${id11}' and status = 'dry_run'`);
  check("shopify dry run: what would be sent for it (company, FO number, customer not told), and nothing sent",
    dryOut.includes('"company": "Shopify Test Courier"') && dryOut.includes(`"number": "${ref11}"`) && dryOut.includes('"notifyCustomer": false') &&
      store.calls.filter((c) => c.op === "ErpToFulfil").length === 0 && writes().length === 0,
    dryOut);
  await open();
  const shownResults = await page().locator("[data-shopify-results] [data-result-status=dry_run]").count();
  said = await press(mode("inventory"), "Live", { yes: true });
  check("shopify dry run: the results are on the page; live is refused before the approval",
    shownResults >= 4 && said.includes("Approve the mappings") && (await mode("inventory").getAttribute("data-current")) === "dry_run",
    `${shownResults} / ${said}`);

  /* ---------- 12. Approved: live ---------- */
  const writesBeforeApproval = writes().length;
  said = await press(page(), "Approve mappings and results", { yes: true });
  check("shopify live: the Owner's approval is recorded, and nothing was ever sent before it",
    (await page().locator("[data-shopify-approval]").getAttribute("data-shopify-approval")) === "yes" && writesBeforeApproval === 0, said);
  const level = (key) => store.levels.get(V[key].inventoryItem.id);
  level("redS").available = 50;
  level("redM").available = Math.max(0, stockOf("SHPT-RED-M"));
  level("bluS").tracked = false;
  said = await press(mode("inventory"), "Live", { yes: true });
  said += " / " + (await press(page(), "Work out all stock now"));
  await until(`select status from shopify_jobs where kind = 'inventory' and subject_id = '${erp["SHPT-BLU-S"]}' and status in ('failed', 'done')`, "failed");
  const setRedS = store.calls.filter((c) => c.op === "ErpSetStock" && c.vars.input.quantities[0].inventoryItemId === V.redS.inventoryItem.id);
  const sentQ = setRedS[0]?.vars.input;
  check("shopify live: the stock is set only from what the store had (compare-and-set, with an idempotency key)",
    setRedS.length === 1 && sentQ.name === "available" && sentQ.reason === "correction" &&
      sentQ.quantities[0].quantity === stockOf("SHPT-RED-S") && sentQ.quantities[0].changeFromQuantity === 50 &&
      sentQ.quantities[0].locationId === LOC1 && /^erp-stock-/.test(setRedS[0].vars.key) && level("redS").available === stockOf("SHPT-RED-S"),
    `${said} / ${JSON.stringify(sentQ)}`);
  check("shopify live: a size and color the store already has right is not changed",
    store.calls.filter((c) => c.op === "ErpSetStock" && c.vars.input.quantities[0].inventoryItemId === V.redM.inventoryItem.id).length === 0 &&
      store.calls.some((c) => c.op === "ErpLevel" && c.vars.item === V.redM.inventoryItem.id));
  await open();
  const jobShown = await page().locator("[data-shopify-jobs] [data-job-status=failed]").innerText().catch(() => "");
  check("shopify live: a variant the store does not count is a failed update, with the reason and a Retry", jobShown.includes("does not track quantity"), jobShown);
  level("bluS").tracked = true;
  level("bluS").available = 5;
  said = await press(page().locator("[data-shopify-jobs] [data-job-status=failed]").first(), "Retry");
  check("shopify live: Retry sends it once fixed",
    sql(`select status from shopify_jobs where kind = 'inventory' and subject_id = '${erp["SHPT-BLU-S"]}' order by created_at desc limit 1`) === "done" &&
      level("bluS").available === 0,
    said);
  sql(`update variants set stock = -2 where sku = 'SHPT-RED-M'`);
  said = await press(page(), "Run now");
  check("shopify live: a stock change in the ERP follows to the store (pieces owed count as none)",
    level("redM").available === 0 && store.calls.some((c) => c.op === "ErpSetStock" && c.vars.input.quantities[0].inventoryItemId === V.redM.inventoryItem.id && c.vars.input.quantities[0].quantity === 0),
    said);

  said = await press(mode("fulfillment"), "Live", { yes: true });
  said += " / " + (await press(page(), "Run now"));
  const fulfil = store.calls.find((c) => c.op === "ErpFulfil");
  check("shopify live: an order that went out during the dry run is marked fulfilled now, with the company and FO number, the customer not told",
    fulfil && fulfil.vars.fulfillment.notifyCustomer === false && fulfil.vars.fulfillment.trackingInfo.company === "Shopify Test Courier" &&
      fulfil.vars.fulfillment.trackingInfo.number === ref11 &&
      fulfil.vars.fulfillment.lineItemsByFulfillmentOrder[0].fulfillmentOrderId === o11.fulfillmentOrders[0].id &&
      sql(`select fulfillment_id from shopify_order_links where shopify_order_id = '${o11.id}'`) === o11.fulfillments[0]?.id,
    `${said} / ${JSON.stringify(fulfil?.vars)}`);
  sql(`update orders set delivery_company_id = '${express}' where id = '${id11}'`);
  said = await press(page(), "Run now");
  const track = store.calls.find((c) => c.op === "ErpTracking");
  check("shopify live: a change of company changes the tracking, without telling the customer",
    track && track.vars.tracking.company === "Shopify Test Express" && track.vars.id === o11.fulfillments[0].id && /notifyCustomer: false/.test(track.query) &&
      store.calls.filter((c) => c.op === "ErpFulfil").length === 1,
    said);
  const callsNow = writes().length;
  await press(page(), "Run now");
  check("shopify live: nothing is sent twice (no change, no update)", writes().length === callsNow, `${writes().length} vs ${callsNow}`);

  /* ---------- 12b. "On Shopify: yes/no" on the product ---------- */
  await boss.goto(BASE + "/inventory/" + product);
  const toggle = boss.locator("main:visible [data-on-shopify]");
  await toggle.waitFor();
  const startedAs = await toggle.getAttribute("data-on-shopify");
  const stockRedS = stockOf("SHPT-RED-S");
  await toggle.click();
  const wentOff = await until("select on_shopify from products where sku = 'SHPT'", "f", 15);
  const zeroed = await (async () => {
    for (let i = 0; i < 60; i++) {
      if (level("redS").available === 0 && level("redM").available === 0) return true;
      await sleep(250);
    }
    return false;
  })();
  const zeroCall = store.calls.filter((c) => c.op === "ErpSetStock" && c.vars.input.quantities[0].inventoryItemId === V.redS.inventoryItem.id).pop();
  check("shopify product: \"On Shopify: No\" sends 0 pieces of every linked size and color to the store (nothing deleted or hidden)",
    startedAs === "yes" && wentOff === "f" && zeroed && (stockRedS === 0 || zeroCall?.vars.input.quantities[0].quantity === 0) &&
      sql("select count(*) from audit_log where action = 'product.shopify_off'") !== "0",
    `${startedAs} ${wentOff} ${zeroed}`);
  sql(`update variants set stock = stock + 1 where sku = 'SHPT-RED-S'`);
  await open();
  said = await press(page(), "Run now");
  check("shopify product: while it is off, a stock change in the ERP keeps the store at 0",
    level("redS").available === 0, String(level("redS").available));
  await boss.goto(BASE + "/inventory/" + product);
  await boss.locator("main:visible [data-on-shopify]").click();
  const backOn = await until("select on_shopify from products where sku = 'SHPT'", "t", 15);
  let back = false;
  for (let i = 0; i < 60 && !back; i++) {
    back = level("redS").available === stockOf("SHPT-RED-S");
    if (!back) await sleep(250);
  }
  check("shopify product: \"On Shopify: Yes\" sends its real stock again", backOn === "t" && back, `${backOn} ${level("redS").available} vs ${stockOf("SHPT-RED-S")}`);
  const writesAfterOn = writes().length;
  await open();
  await press(page(), "Run now");
  check("shopify product: nothing is sent again once the store is right", writes().length === writesAfterOn);

  /* ---------- 12c. Past orders sent to Shopify (for Zoko) ---------- */
  const sendRef = (n) => `FOSN${R}${n}`;
  const madeSend = (n, { status = "delivered", country = "United Arab Emirates", sku = "SHPT-RED-S", back = false, qty = 1 } = {}) => {
    const who = sql(`insert into customers (name, phone) values ('Send Tester ${n}', '05${R}30${String(n).padStart(2, "0")}0') returning id`).split("\n")[0];
    const id = sql(`insert into orders (customer_id, status, payment, total, shipping_fee, cod_amount, tracking_number, country, city, area, street, created_at, dispatched_at, delivered_at) values ('${who}', '${status}', 'cod', ${99 * qty + 15}, 15, ${99 * qty + 15}, '${sendRef(n)}', '${country}', 'Dubai', 'Al Barsha', 'Villa ${n}, Street 9', now() - interval '20 days', now() - interval '19 days', now() - interval '18 days') returning id`).split("\n")[0];
    sql(`insert into order_items (order_id, variant_id, quantity, unit_price${back ? ", back_state" : ""}) values ('${id}', '${erp[sku]}', ${qty}, 99${back ? ", 'stock'" : ""})`);
    return id;
  };
  const sA = madeSend(1);
  madeSend(2);
  madeSend(3, { sku: "SHPT-RED-M" });
  madeSend(4);
  madeSend(5, { sku: "SHPT-DUP" });
  madeSend(6, { back: true });
  madeSend(7, { country: "Oman" });
  madeSend(8, { status: "shipped" });
  const sendPage = () => boss.locator("main:visible [data-shopify-send]");
  const openSend = async () => {
    await boss.goto(BASE + "/settings/shopify/send");
    await sendPage().waitFor();
  };
  const sendCalls = () => store.calls.filter((c) => c.op === "ErpSendOrder");

  // The app may not create orders yet (permission missing): nothing can be sent.
  store.scopes = ALL_SCOPES.filter((scope) => scope !== "write_orders");
  await open();
  await press(page(), "Test the connection (read only)");
  await openSend();
  const noPermission = await sendPage().locator("[data-send-ready]").innerText();
  check("shopify send: without the write_orders permission the page says so and nothing is offered to send",
    (await sendPage().locator("[data-send-ready]").getAttribute("data-send-ready")) === "no" && noPermission.includes("write_orders"), noPermission);
  store.scopes = ALL_SCOPES;
  await open();
  await press(page(), "Test the connection (read only)");
  await openSend();
  const rows = await sendPage().locator("[data-send-candidates] [data-send-order]").evaluateAll((all) => all.map((one) => `${one.dataset.sendOrder}:${one.dataset.ready}`));
  const reasonOf = async (n) => (await sendPage().locator(`[data-send-order="${sendRef(n)}"] [data-send-block]`).allInnerTexts()).join(" ");
  check("shopify send: delivered orders are listed with what is wrong with some (an unlinked item, a piece that came back, outside the UAE); an order not delivered is not listed",
    rows.includes(`${sendRef(1)}:true`) && rows.includes(`${sendRef(4)}:true`) && rows.includes(`${sendRef(5)}:false`) &&
      rows.includes(`${sendRef(6)}:false`) && rows.includes(`${sendRef(7)}:false`) && !rows.some((x) => x.startsWith(sendRef(8))) &&
      (await reasonOf(5)).includes("not linked") && (await reasonOf(6)).includes("came back") && (await reasonOf(7)).includes("inside the UAE"),
    rows.join(" ") + " / " + (await reasonOf(5)));
  check("shopify send: the page itself sent nothing (a list only)", sendCalls().length === 0);
  await boss.locator("[data-tick=all]").click();
  said = await press(sendPage(), "Send the ticked orders", { yes: true });
  check("shopify send: more than 3 at first is refused (a trial first), and nothing is sent",
    said.includes("as a trial") && sendCalls().length === 0 && sql("select count(*) from shopify_exports") === "0", said);
  await boss.locator("[data-tick=first]").click();
  said = await press(sendPage(), "Send the ticked orders", { yes: true });
  await until("select count(*) from shopify_exports where state = 'sent'", "3");
  const firstCall = sendCalls()[0]?.vars;
  check("shopify send: the first 3 are created in the store as finished sales: paid, past date, tagged, no emails, stock untouched, customer by phone",
    sendCalls().length === 3 && firstCall.options.inventoryBehaviour === "BYPASS" && firstCall.options.sendReceipt === false && firstCall.options.sendFulfillmentReceipt === false &&
      firstCall.order.financialStatus === "PAID" && firstCall.order.fulfillmentStatus === "FULFILLED" &&
      firstCall.order.tags.includes("erp-sent") && firstCall.order.tags.some((t) => t.startsWith("erp-FOSN")) &&
      Date.parse(firstCall.order.processedAt) < Date.now() - 15 * 86_400_000 &&
      /^\+971\d{9}$/.test(firstCall.order.phone) && firstCall.order.customer === undefined && /^\+971\d{9}$/.test(firstCall.order.shippingAddress.phone),
    said + " / " + JSON.stringify(firstCall?.order).slice(0, 400));
  const orderInput = firstCall.order;
  // (The three go out in any order; the third holds another size.)
  const sentSize = orderInput.tags.includes(`erp-${sendRef(3)}`) ? V.redM : V.redS;
  check("shopify send: the order's items, delivery fee, address and payment are right",
    orderInput.lineItems.length === 1 && orderInput.lineItems[0].variantId === sentSize.id && orderInput.lineItems[0].quantity === 1 &&
      orderInput.lineItems[0].priceSet.shopMoney.amount === "99.00" && orderInput.shippingLines[0].priceSet.shopMoney.amount === "15.00" &&
      orderInput.transactions[0].amountSet.shopMoney.amount === "114.00" && orderInput.transactions[0].gateway.includes("COD") &&
      orderInput.shippingAddress.countryCode === "AE" && orderInput.shippingAddress.provinceCode === "DU" && orderInput.shippingAddress.address1.startsWith("Villa "),
    JSON.stringify(orderInput).slice(0, 500));
  check("shopify send: each sent order is kept once, with its Shopify number; its pieces are put in line so the store's stock follows the ERP",
    sql("select count(*) from shopify_exports where state = 'sent' and shopify_name like '#%'") === "3" &&
      sql(`select count(*) from shopify_jobs where kind = 'inventory' and subject_id = '${erp["SHPT-RED-S"]}' and created_at > now() - interval '5 minutes'`) !== "0");
  // A webhook for the order the ERP itself made: never imported back.
  const ours = [...store.sentOrders.values()][0];
  const oursHook = await webhook("orders/create", ours);
  await settled(oursHook.webhookId);
  check("shopify send: the order the ERP sent is never imported back as a new order",
    eventOf(oursHook.webhookId) === "skipped" && eventOf(oursHook.webhookId, "error") === "Sent from the ERP: not imported back." &&
      sql(`select count(*) from shopify_order_links where shopify_order_id = '${ours.id}'`) === "0",
    eventOf(oursHook.webhookId, "error"));
  await openSend();
  check("shopify send: they are listed as sent, and no longer offered",
    (await sendPage().locator('[data-sent-state="sent"]').count()) === 3 && !(await sendPage().locator("[data-send-candidates]").innerText()).includes(sendRef(1)));
  said = await press(sendPage(), "The trial orders look right", { yes: true });
  check("shopify send: after the Owner says the trial looks right, bigger batches are allowed",
    sql("select exports_trial_ok_at is not null from shopify_state") === "t", said);
  // An answer lost on the way: the order is in the store, the ERP does not know.
  store.loseAnswer = true;
  await openSend();
  await boss.locator("[data-tick=all]").click();
  said = await press(sendPage(), "Send the ticked orders", { yes: true });
  const lostRef = sql("select o.tracking_number from shopify_exports e join orders o on o.id = e.order_id where e.state = 'waiting'");
  check("shopify send: a fault on the way is not repeated by itself; it waits to be looked at again",
    /^FOSN/.test(lostRef) && sendCalls().length === 4 && sql("select error from shopify_exports where state = 'waiting'").includes("problem"),
    `${lostRef} ${sendCalls().length}`);
  sql("update shopify_exports set next_at = now() where state = 'waiting'");
  await openSend();
  said = await press(sendPage(), "Send the next ones");
  await until("select count(*) from shopify_exports where state = 'sent'", "4");
  check("shopify send: the next try finds the order already in the store (by its tag) and creates no second one",
    sendCalls().length === 4 && sql("select count(*) from shopify_exports where state = 'sent'") === "4" &&
      store.calls.some((c) => c.op === "ErpFindSent" && c.vars.query.includes(`tag:erp-${lostRef}`)) && sql(`select count(*) from shopify_exports e join orders o on o.id = e.order_id where o.tracking_number = '${lostRef}' and e.shopify_name is not null`) === "1",
    said);
  const reconciled = await (async () => {
    await open();
    return press(page(), "Run now");
  })();
  check("shopify send: the regular look for changed orders leaves the sent ones alone",
    sql(`select count(*) from shopify_order_links where shopify_order_id in (${[...store.sentOrders.keys()].map((id) => `'${id}'`).join(",")})`) === "0", reconciled);

  /* ---------- 13. A mapping changed: the approval is taken back ---------- */
  await open("/settings/shopify?show=approved");
  said = await press(page().locator(`[data-shopify-variant="SHPT-RED-M"]`), "Take back", { yes: true });
  check("shopify: changing a mapping takes the approval back, and live sending goes back to a dry run",
    (await page().locator("[data-shopify-approval]").getAttribute("data-shopify-approval")) === "no" &&
      sql("select inventory_mode || '|' || fulfillment_mode from shopify_state") === "dry_run|dry_run",
    said);

  /* ---------- Secrets stay on the server ---------- */
  const html = await boss.content();
  const log = fs.existsSync("tests/shots/server.log") ? fs.readFileSync("tests/shots/server.log", "utf8") : "";
  const events = sql("select string_agg(payload::text, ' ') from shopify_events");
  check("shopify: the secret and the token are never on the page or in the server's log; webhooks keep no customer details",
    !html.includes(SECRET) && !html.includes(TOKEN) && !log.includes(SECRET) && !log.includes(TOKEN) && !/Buyer|Villa|971/.test(events),
    events.slice(0, 200));

  check("shopify: no errors on the pages", errors.length === 0, errors.slice(0, 3).join(" | "));

  // Everything off again (so nothing runs in the background afterwards).
  sql("update shopify_state set orders_on = false, inventory_mode = 'off', fulfillment_mode = 'off', approved_at = null");
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(async (err) => {
  console.log("CRASH", err);
  try {
    sql("update shopify_state set orders_on = false, inventory_mode = 'off', fulfillment_mode = 'off', approved_at = null");
  } catch {}
  process.exit(1);
});
