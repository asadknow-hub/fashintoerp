import "server-only";

// The connection to the online store is set up with environment variables
// only (on Vercel: Project, Settings, Environment Variables). Nothing secret
// is ever kept in the database, sent to a browser, or written to a log.
//
//   SHOPIFY_SHOP_DOMAIN     the store's own address, e.g. fashinto.myshopify.com
//                           (not fashinto.ae: the API only answers there)
//   SHOPIFY_CLIENT_ID       the app's Client ID (Dev Dashboard, Settings)
//   SHOPIFY_CLIENT_SECRET   the app's Client secret: also checks webhooks
//   SHOPIFY_ADMIN_TOKEN     only for an older custom app made in the store
//                           admin (a token that starts with shpat_); then
//                           SHOPIFY_CLIENT_SECRET is that app's API secret key
//   SHOPIFY_STORE_WRITES    "on" lets the system change the store (stock and
//                           fulfillments) at all; anything else keeps it
//                           read-only whatever is chosen on the Shopify page
//   SHOPIFY_API_VERSION     optional; the version this was built and tested for
//                           is used otherwise
//   SHOPIFY_API_BASE_URL    for the automatic tests only (a stand-in store on
//                           this computer); never set it on the live site

// The Admin API version the queries here were written against (latest stable
// when this was built, December 2026). Shopify keeps each version for a year.
export const API_VERSION = "2026-10";

// What the system asks of the store, and why.
export const NEEDED_SCOPES: { scope: string; why: string; writes?: true }[] = [
  { scope: "read_orders", why: "read new orders and their changes (last 60 days)" },
  { scope: "read_products", why: "read products and variants, to map them to the ERP's" },
  { scope: "read_locations", why: "read the store's locations, to choose the ERP's shelf" },
  { scope: "read_inventory", why: "read the stock at that location before changing it" },
  { scope: "write_inventory", why: "send the ERP's stock to the store", writes: true },
  { scope: "read_merchant_managed_fulfillment_orders", why: "see what is to be sent for an order" },
  { scope: "write_merchant_managed_fulfillment_orders", why: "mark orders as sent, with tracking", writes: true },
  { scope: "write_orders", why: "send chosen ERP orders to the store as finished sales (only for that page)", writes: true },
  { scope: "write_products", why: "create a new ERP product in the store (only the \"Create in Shopify\" button)", writes: true },
  { scope: "write_files", why: "put the photos on a product created that way", writes: true },
];

const clean = (value: string | undefined) => (value ?? "").trim();

export function shopifyConfig() {
  const domain = clean(process.env.SHOPIFY_SHOP_DOMAIN).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const clientId = clean(process.env.SHOPIFY_CLIENT_ID);
  const secret = clean(process.env.SHOPIFY_CLIENT_SECRET);
  const adminToken = clean(process.env.SHOPIFY_ADMIN_TOKEN);
  const version = /^\d{4}-\d{2}$/.test(clean(process.env.SHOPIFY_API_VERSION))
    ? clean(process.env.SHOPIFY_API_VERSION)
    : API_VERSION;
  // The stand-in store of the tests: only ever on this computer.
  const override = clean(process.env.SHOPIFY_API_BASE_URL);
  const base = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(override) ? override : null;
  const domainOk = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain);
  return {
    domain,
    domainOk,
    clientId,
    secret,
    adminToken,
    version,
    base: base ?? (domainOk ? `https://${domain}` : null),
    writesOn: clean(process.env.SHOPIFY_STORE_WRITES).toLowerCase() === "on",
    // Enough to talk to the store at all.
    ready: domainOk && Boolean(secret) && (Boolean(adminToken) || Boolean(clientId)),
  };
}

// What the Shopify page may show about the set-up: which variables are there,
// never what they hold (the store's address is not a secret).
export function configShown() {
  const config = shopifyConfig();
  return {
    domain: config.domainOk ? config.domain : null,
    domainTyped: Boolean(config.domain) && !config.domainOk,
    clientId: Boolean(config.clientId),
    secret: Boolean(config.secret),
    adminToken: Boolean(config.adminToken),
    version: config.version,
    writesOn: config.writesOn,
    ready: config.ready,
  };
}
