import "server-only";
import { shopifyConfig } from "./config";

// Talking to the store's GraphQL Admin API.
//
// Safe by construction:
// - The access token never leaves this file: it is not returned, logged or
//   put into an error message.
// - Anything that changes the store says so ("write"), and is refused here
//   unless SHOPIFY_STORE_WRITES is "on". (The Shopify page also has to be
//   set to "live" for it, after an Owner approved the mappings.)
// - When Shopify says "too many requests" (it counts a cost per question,
//   per store), the call waits as long as Shopify says it needs and tries
//   again. A network fault or a fault on Shopify's side is tried again only
//   for a question, or for a change that is safe to send twice.

export class ShopifyError extends Error {
  // Worth trying again later (a fault on the way or on Shopify's side), as
  // opposed to something to fix first (a missing permission, a wrong key).
  retryable: boolean;
  code: string | null;
  constructor(message: string, retryable = false, code: string | null = null) {
    super(message);
    this.name = "ShopifyError";
    this.retryable = retryable;
    this.code = code;
  }
}

type Cost = {
  requestedQueryCost?: number;
  throttleStatus?: { maximumAvailable: number; currentlyAvailable: number; restoreRate: number };
};
type GraphqlError = { message?: string; extensions?: { code?: string } };

const tokens = globalThis as unknown as { shopifyToken?: { key: string; token: string; until: number } };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The token to ask with: the older apps' fixed one, or one asked for with the
// app's Client ID and secret (it lasts a day; a new one is asked for a
// minute before that).
async function accessToken(fresh = false): Promise<string> {
  const config = shopifyConfig();
  if (!config.ready || !config.base) {
    throw new ShopifyError("The Shopify connection is not set up yet (see the Shopify page in Settings).");
  }
  if (config.adminToken) return config.adminToken;
  const key = `${config.domain}|${config.clientId}`;
  const held = tokens.shopifyToken;
  if (!fresh && held && held.key === key && Date.now() < held.until - 60_000) return held.token;
  let response: Response;
  try {
    response = await fetch(`${config.base}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: config.clientId,
        client_secret: config.secret,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ShopifyError("Could not reach Shopify to sign in. Try again in a minute.", true);
  }
  if (!response.ok) {
    // What Shopify says is only a code like "shop_not_permitted": safe to show.
    let said = "";
    try {
      const body = (await response.json()) as { error?: string; errors?: string };
      said = String(body.error ?? body.errors ?? "").replace(/[^\w .:-]/g, "").slice(0, 80);
    } catch {}
    throw new ShopifyError(
      `Shopify refused to sign in (${response.status}${said ? `: ${said}` : ""}). ` +
        "Check the Client ID, the Client secret and the store address, and that the app is installed on the store.",
      response.status >= 500,
      "SIGN_IN",
    );
  }
  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new ShopifyError("Shopify answered the sign-in without a token.", true);
  tokens.shopifyToken = {
    key,
    token: body.access_token,
    until: Date.now() + Math.max(120, Number(body.expires_in) || 3600) * 1000,
  };
  return body.access_token;
}

export type Write = "webhooks" | "inventory" | "fulfillment" | "orders" | "products";

export async function shopifyGraphql<T>(
  query: string,
  variables: Record<string, unknown> = {},
  options: { write?: Write; safeToRepeat?: boolean; seconds?: number } = {},
): Promise<{ data: T; cost: Cost | null }> {
  const config = shopifyConfig();
  if (options.write && options.write !== "webhooks" && !config.writesOn) {
    throw new ShopifyError(
      "Changing the store is switched off on the server (SHOPIFY_STORE_WRITES is not \"on\").",
      false,
      "WRITES_OFF",
    );
  }
  // A question can always be asked again; a change only when it is safe.
  const repeatable = !options.write || options.safeToRepeat === true;
  let signedInAgain = false;
  for (let attempt = 1; ; attempt++) {
    const last = attempt >= 5;
    const token = await accessToken();
    let response: Response;
    try {
      response = await fetch(`${config.base}/admin/api/${config.version}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        cache: "no-store",
        signal: AbortSignal.timeout((options.seconds ?? 20) * 1000),
      });
    } catch {
      if (repeatable && !last) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw new ShopifyError("Could not reach Shopify (no answer in time).", true);
    }
    if (response.status === 401 && !signedInAgain && !config.adminToken) {
      // The day's token ran out early: ask for a new one, once.
      signedInAgain = true;
      await accessToken(true);
      continue;
    }
    if (response.status === 429 || response.status === 423) {
      // Nothing was done: waiting and asking again is always safe.
      if (last) throw new ShopifyError("Shopify is busy (too many requests). It will be tried again.", true, "THROTTLED");
      const wait = Number(response.headers.get("Retry-After"));
      await sleep(Math.min(Number.isFinite(wait) && wait > 0 ? wait * 1000 : 2000 * attempt, 30_000));
      continue;
    }
    if (response.status >= 500) {
      if (repeatable && !last) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw new ShopifyError(`Shopify had a problem (${response.status}). It will be tried again.`, true);
    }
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyError(
        `Shopify refused the request (${response.status}). Check the app's permissions and that it is installed.`,
        false,
        "ACCESS_DENIED",
      );
    }
    if (!response.ok) throw new ShopifyError(`Shopify answered ${response.status}.`, false);
    let body: { data?: T; errors?: GraphqlError[]; extensions?: { cost?: Cost } };
    try {
      body = await response.json();
    } catch {
      throw new ShopifyError("Shopify's answer could not be read.", true);
    }
    const cost = body.extensions?.cost ?? null;
    const errors = body.errors ?? [];
    if (errors.some((one) => one.extensions?.code === "THROTTLED")) {
      if (last) throw new ShopifyError("Shopify is busy (too many requests). It will be tried again.", true, "THROTTLED");
      const status = cost?.throttleStatus;
      const short = Math.max(0, (cost?.requestedQueryCost ?? 100) - (status?.currentlyAvailable ?? 0));
      const rate = Math.max(1, status?.restoreRate ?? 50);
      await sleep(Math.min(Math.max(1000, (short / rate) * 1000 + 250), 20_000));
      continue;
    }
    if (errors.length > 0) {
      const first = errors[0];
      const code = first.extensions?.code ?? null;
      const said = errors
        .map((one) => String(one.message ?? "").slice(0, 300))
        .filter(Boolean)
        .slice(0, 3)
        .join(" · ");
      throw new ShopifyError(
        `Shopify said: ${said || "an error"}`,
        code === "INTERNAL_SERVER_ERROR",
        code,
      );
    }
    // Room for the next questions: when the store's allowance is nearly used
    // up, wait a little before going on.
    const status = cost?.throttleStatus;
    if (status && status.currentlyAvailable < 100) {
      await sleep(Math.min(((100 - status.currentlyAvailable) / Math.max(1, status.restoreRate)) * 1000, 5000));
    }
    return { data: body.data as T, cost };
  }
}

// "gid://shopify/Order/123" → "123", for showing.
export const legacyId = (gid: string | null | undefined) => (gid ?? "").replace(/^gid:\/\/shopify\/\w+\//, "");
