import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Block, PageHeader } from "@/components/ui";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import {
  orders,
  products,
  shopifyEvents,
  shopifyJobs,
  shopifyOrderLinks,
  shopifyState,
  shopifyVariantLinks,
  variants,
} from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDateTime, formatMoney, orderName, variantLabel } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { getPrefs } from "@/lib/settings";
import { configShown, NEEDED_SCOPES } from "@/lib/shopify/config";
import { legacyId } from "@/lib/shopify/client";
import { inTheStore } from "@/lib/shopify/mapping";
import {
  approveForLive,
  approveSuggested,
  type ConnectionCheck,
  clearNotice,
  chooseLocation,
  loadProducts,
  mapVariant,
  type PreviewOrder,
  previewOrders,
  registerWebhooks,
  resolveHeld,
  retryEvent,
  retryJob,
  runNow,
  sendAllStock,
  setOrderImport,
  setSendMode,
  testConnection,
} from "./actions";

const SHOWS = {
  look: { label: "To look at", states: ["ambiguous", "unmatched"] },
  suggested: { label: "Suggested", states: ["suggested"] },
  approved: { label: "Approved", states: ["approved"] },
  ignored: { label: "Ignored", states: ["ignored"] },
} as const;

const stateTone = { approved: "green", suggested: "blue", ambiguous: "amber", unmatched: "red", ignored: "gray" } as const;
const modeLabel = { off: "Off", dry_run: "Dry run", live: "Live" } as const;

// The online store: set up the connection, map products and the location,
// preview the order import, and switch each part on, step by step. Only an
// Owner or the System Admin sees it.
export default async function ShopifyPage(props: PageProps<"/settings/shopify">) {
  "use cache: private";
  heldPage();
  await requireOwner();
  const params = await props.searchParams;
  const show = (typeof params.show === "string" && params.show in SHOWS ? params.show : "look") as keyof typeof SHOWS;
  const { timezone, currency } = await getPrefs();
  const env = configShown();
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  const check = (row?.check ?? null) as ConnectionCheck | null;
  const preview = (row?.preview ?? null) as { days: number; orders: PreviewOrder[] } | null;
  const when = (date: Date | null | undefined) => (date ? formatDateTime(date, timezone) : "never");

  const [counts, links, held, notices, failedEvents, openEvents, jobs, recentJobs] = await Promise.all([
    db
      .select({ state: shopifyVariantLinks.state, count: sql<number>`count(*)::int` })
      .from(shopifyVariantLinks)
      .where(inTheStore)
      .groupBy(shopifyVariantLinks.state),
    db
      .select({
        id: shopifyVariantLinks.id,
        title: shopifyVariantLinks.title,
        sku: shopifyVariantLinks.sku,
        state: shopifyVariantLinks.state,
        note: shopifyVariantLinks.note,
        approvedByName: shopifyVariantLinks.approvedByName,
        lastQty: shopifyVariantLinks.lastQty,
        erpSku: variants.sku,
        erpName: products.name,
        size: variants.size,
        color: variants.color,
        stock: variants.stock,
      })
      .from(shopifyVariantLinks)
      .leftJoin(variants, eq(variants.id, shopifyVariantLinks.variantId))
      .leftJoin(products, eq(products.id, variants.productId))
      .where(and(inArray(shopifyVariantLinks.state, [...SHOWS[show].states]), inTheStore))
      .orderBy(shopifyVariantLinks.title)
      .limit(300),
    db
      .select()
      .from(shopifyOrderLinks)
      .where(eq(shopifyOrderLinks.state, "held"))
      .orderBy(desc(shopifyOrderLinks.shopifyCreatedAt))
      .limit(100),
    db
      .select({
        id: shopifyOrderLinks.id,
        name: shopifyOrderLinks.name,
        notice: shopifyOrderLinks.notice,
        noticeAt: shopifyOrderLinks.noticeAt,
        orderId: shopifyOrderLinks.orderId,
        ref: orders.trackingNumber,
        number: orders.number,
      })
      .from(shopifyOrderLinks)
      .leftJoin(orders, eq(orders.id, shopifyOrderLinks.orderId))
      .where(isNotNull(shopifyOrderLinks.notice))
      .orderBy(desc(shopifyOrderLinks.noticeAt))
      .limit(100),
    db
      .select()
      .from(shopifyEvents)
      .where(eq(shopifyEvents.status, "failed"))
      .orderBy(desc(shopifyEvents.receivedAt))
      .limit(50),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(shopifyEvents)
      .where(eq(shopifyEvents.status, "pending")),
    db
      .select({
        id: shopifyJobs.id,
        kind: shopifyJobs.kind,
        status: shopifyJobs.status,
        attempts: shopifyJobs.attempts,
        error: shopifyJobs.error,
        nextAt: shopifyJobs.nextAt,
      })
      .from(shopifyJobs)
      .where(or(eq(shopifyJobs.status, "failed"), eq(shopifyJobs.status, "waiting")))
      .orderBy(desc(shopifyJobs.createdAt))
      .limit(100),
    db
      .select({
        id: shopifyJobs.id,
        kind: shopifyJobs.kind,
        status: shopifyJobs.status,
        sent: shopifyJobs.sent,
        doneAt: shopifyJobs.doneAt,
      })
      .from(shopifyJobs)
      .where(inArray(shopifyJobs.status, ["done", "dry_run"]))
      .orderBy(desc(shopifyJobs.doneAt))
      .limit(40),
  ]);
  const count = (state: string) => counts.find((one) => one.state === state)?.count ?? 0;
  const imported = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(shopifyOrderLinks)
    .where(eq(shopifyOrderLinks.state, "imported"));

  const step = "flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-white";
  const sendModes = (kind: "inventory" | "fulfillment", current: string) => (
    <div className="flex flex-wrap gap-1.5" data-shopify-mode={kind} data-current={current}>
      {(["off", "dry_run", "live"] as const).map((mode) => (
        <ActionForm
          key={mode}
          action={setSendMode}
          submit={modeLabel[mode]}
          submitClassName={mode === current ? "btn btn-sm" : "btn-secondary btn-sm"}
          confirm={mode === "live" ? `Send ${kind === "inventory" ? "the ERP's stock" : "fulfillments and tracking"} to the live store from now on?` : undefined}
        >
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="mode" value={mode} />
        </ActionForm>
      ))}
    </div>
  );

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader
        title="Shopify"
        subtitle="The online store: new orders come in, stock and shipping go out. Each part is switched on by itself, after a look."
        back={{ href: "/settings", label: "Settings" }}
      />

      <div className="space-y-4" data-shopify>
        {/* 1. The connection */}
        <Block title="1. Connection" icon={<span className={step}>1</span>} subtitle="Set on the server (Vercel). The keys are never shown here or sent to a browser.">
          <ul className="mb-3 grid gap-1 text-sm sm:grid-cols-2" data-shopify-env>
            {[
              ["SHOPIFY_SHOP_DOMAIN", env.domain ?? (env.domainTyped ? "not a ….myshopify.com address" : "missing"), Boolean(env.domain)],
              ["SHOPIFY_CLIENT_ID", env.clientId ? "set" : env.adminToken ? "not needed (older app)" : "missing", env.clientId || env.adminToken],
              ["SHOPIFY_CLIENT_SECRET", env.secret ? "set" : "missing", env.secret],
              ["SHOPIFY_STORE_WRITES", env.writesOn ? "on: the store may be changed" : "off: read only", true],
            ].map(([name, value, ok]) => (
              <li key={String(name)} className="flex items-center justify-between gap-2 rounded-lg bg-stone-50 px-3 py-1.5" data-env={String(name)}>
                <code className="text-xs">{String(name)}</code>
                <span className={"text-xs font-semibold " + (ok ? "text-emerald-700" : "text-rose-700")}>{String(value)}</span>
              </li>
            ))}
          </ul>
          <p className="mb-2 text-xs text-stone-500">API version {env.version}. Set-up steps: docs/shopify.md in the system&apos;s code.</p>
          <ActionForm action={testConnection} submit="Test the connection (read only)" working="Testing…" />
          {check && (
            <div className="mt-3 rounded-lg border border-stone-200 p-3 text-sm" data-shopify-check={check.ok ? "ok" : "problem"}>
              <p className="mb-1 text-xs text-stone-500">Last test: {when(row?.checkedAt)}</p>
              {check.error && <p className="font-semibold text-rose-700">{check.error}</p>}
              {check.shop && (
                <p>
                  <b>{check.shop.name}</b> ({check.shop.domain}) · {check.shop.currency} · {check.shop.timezone}
                  {check.shop.currency !== currency && (
                    <span className="block font-semibold text-rose-700">The store is in {check.shop.currency}, the ERP in {currency}.</span>
                  )}
                </p>
              )}
              {check.granted && (
                <ul className="mt-2 space-y-0.5 text-xs" data-shopify-scopes>
                  {NEEDED_SCOPES.map((one) => {
                    // (From what was granted, so a permission that is new here
                    // is not shown as given before the next test. Writing
                    // includes reading.)
                    const missing = !check.granted!.includes(one.scope) && !check.granted!.includes(one.scope.replace(/^read_/, "write_"));
                    return (
                      <li key={one.scope} data-scope={one.scope} data-granted={!missing}>
                        <span className={missing ? "font-semibold text-rose-700" : "text-emerald-700"}>{missing ? "✗" : "✓"}</span>{" "}
                        <code>{one.scope}</code> — {one.why}
                        {missing && one.writes && " (needed only to send; fine for now)"}
                      </li>
                    );
                  })}
                </ul>
              )}
              {check.customerData && (
                <p className={"mt-2 text-xs " + (check.customerData === "blocked" ? "font-semibold text-rose-700" : "text-stone-600")} data-shopify-customer-data={check.customerData}>
                  Customer names, phones and addresses:{" "}
                  {check.customerData === "ok"
                    ? "can be read."
                    : check.customerData === "no orders"
                      ? "no order to try with yet."
                      : `can't be read yet. Give the app "Protected customer data" access in the Dev Dashboard (${check.customerNote ?? ""}).`}
                </p>
              )}
            </div>
          )}
        </Block>

        {/* 2. The location */}
        <Block title="2. Location" icon={<span className={step}>2</span>} subtitle="The Shopify location whose stock is the ERP's stock, and that orders are sent from.">
          {check?.locations?.length ? (
            <ActionForm action={chooseLocation} submit="Save the location" submitClassName="btn-secondary btn-sm">
              <div className="space-y-1" data-shopify-locations>
                {check.locations.map((one) => (
                  <label key={one.id} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="location" value={one.id} defaultChecked={row?.locationId === one.id} />
                    <span className="font-semibold">{one.name}</span>
                    {!one.isActive && <Badge tone="gray">Inactive</Badge>}
                    {one.fulfillsOnlineOrders && <Badge tone="blue">Sends online orders</Badge>}
                  </label>
                ))}
              </div>
            </ActionForm>
          ) : (
            <p className="text-sm text-stone-500">Test the connection first: the store&apos;s locations are listed then.</p>
          )}
          <p className="mt-2 text-sm" data-shopify-location={row?.locationName ?? ""}>
            Chosen: <b>{row?.locationName ?? "none yet"}</b>
          </p>
        </Block>

        {/* 3. Products and variants */}
        <Block
          title="3. Products and variants"
          icon={<span className={step}>3</span>}
          subtitle="Each store variant is matched to an ERP size and color by SKU, as a suggestion. Nothing is used until it is approved. Unclear ones are flagged, not guessed."
          aside={<ActionForm action={loadProducts} submit="Load from Shopify (read only)" submitClassName="btn-secondary btn-sm" working="Loading…" />}
          flush
        >
          <div className="flex flex-wrap items-center gap-2 px-4 pb-3 text-sm" data-shopify-counts>
            <span className="text-xs text-stone-500">Loaded: {when(row?.variantsLoadedAt)}</span>
            {(Object.keys(SHOWS) as (keyof typeof SHOWS)[]).map((key) => {
              const total = SHOWS[key].states.reduce((sum, state) => sum + count(state), 0);
              return (
                <Link
                  key={key}
                  href={`/settings/shopify?show=${key}`}
                  className={"rounded-full px-3 py-1 text-xs font-semibold " + (show === key ? "bg-brand text-white" : "bg-stone-100 text-stone-700")}
                  data-shopify-show={key}
                >
                  {SHOWS[key].label} <span data-count>{total}</span>
                </Link>
              );
            })}
            {count("suggested") > 0 && (
              <ActionForm action={approveSuggested} submit={`Approve all ${count("suggested")} suggested`} submitClassName="btn btn-sm" confirm="Approve every suggested mapping (same SKU on both sides)?" />
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm" data-shopify-variants>
              <thead className="border-b border-stone-200">
                <tr>
                  <th className="th">In Shopify</th>
                  <th className="th">State</th>
                  <th className="th">ERP size and color</th>
                  <th className="th">Do</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {links.length === 0 && (
                  <tr>
                    <td colSpan={4} className="td text-stone-500">Nothing here.</td>
                  </tr>
                )}
                {links.map((one) => (
                  <tr key={one.id} data-shopify-variant={one.sku ?? one.title} data-state={one.state}>
                    <td data-label="In Shopify" className="td">
                      <span className="font-semibold">{one.title}</span>
                      <span className="block text-xs text-stone-500">SKU {one.sku ?? "none"}</span>
                    </td>
                    <td data-label="State" className="td">
                      <Badge tone={stateTone[one.state as keyof typeof stateTone] ?? "gray"}>{one.state}</Badge>
                      {one.note && <span className="mt-0.5 block text-xs text-stone-500">{one.note}</span>}
                    </td>
                    <td data-label="ERP size and color" className="td text-xs">
                      {one.erpName ? (
                        <>
                          <span className="font-semibold">{one.erpName} · {variantLabel(one)}</span>
                          <span className="block text-stone-500">
                            SKU {one.erpSku} · {one.stock} in stock
                            {one.lastQty !== null && ` · last sent ${one.lastQty}`}
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="td">
                      <div className="flex flex-wrap items-start gap-1.5">
                        {one.state === "suggested" && (
                          <ActionForm action={mapVariant} submit="Approve" submitClassName="btn btn-sm">
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="approve" />
                          </ActionForm>
                        )}
                        {one.state !== "approved" && (
                          <ActionForm action={mapVariant} submit="Map" submitClassName="btn-secondary btn-sm" className="flex items-start gap-1">
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="sku" />
                            <input name="sku" placeholder="ERP SKU" aria-label="ERP SKU" className="input h-8 w-32 text-xs" data-map-sku />
                          </ActionForm>
                        )}
                        {one.state !== "ignored" && one.state !== "approved" && (
                          <ActionForm action={mapVariant} submit="Ignore" submitClassName="btn-secondary btn-sm">
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="ignore" />
                          </ActionForm>
                        )}
                        {(one.state === "approved" || one.state === "ignored") && (
                          <ActionForm action={mapVariant} submit="Take back" submitClassName="btn-secondary btn-sm" confirm={`Take back the mapping of "${one.title}"?`}>
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="unapprove" />
                          </ActionForm>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Block>

        {/* 4. Order import preview */}
        <Block
          title="4. Order import preview"
          icon={<span className={step}>4</span>}
          subtitle="Reads the store's recent orders and shows what the ERP would make of each. Nothing is imported or changed."
          flush
        >
          <div className="px-4 pb-3">
            <ActionForm action={previewOrders} submit="Preview (read only)" submitClassName="btn-secondary btn-sm" working="Reading…" className="flex items-end gap-2">
              <label className="text-xs font-semibold text-stone-600">
                Orders of the last
                <input name="days" defaultValue={preview?.days ?? 3} inputMode="numeric" className="input ml-1 h-8 w-14 text-xs" /> days
              </label>
            </ActionForm>
            {preview && <p className="mt-1 text-xs text-stone-500">Last preview: {when(row?.previewAt)} · {preview.orders.length} orders</p>}
          </div>
          {preview && preview.orders.length > 0 && (
            <div className="overflow-x-auto">
              <table className="m-cards w-full text-sm" data-shopify-preview>
                <thead className="border-b border-stone-200">
                  <tr>
                    <th className="th">Shopify order</th>
                    <th className="th">Customer</th>
                    <th className="th">Items → ERP</th>
                    <th className="th">Money</th>
                    <th className="th">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {preview.orders.map((one) => (
                    <tr key={one.name} data-preview-order={one.name} data-ready={one.blocks.length === 0}>
                      <td data-label="Shopify order" className="td">
                        <span className="font-bold">{one.name}</span>
                        <span className="block text-xs text-stone-500">{formatDateTime(new Date(one.createdAt), timezone)}</span>
                        {one.ref && <span className="block text-xs text-stone-500">FO number {one.ref}</span>}
                      </td>
                      <td data-label="Customer" className="td text-xs">
                        <span className="font-semibold">{one.customer || "—"}</span>
                        <span className="block">{one.phone || "no phone"}</span>
                        <span className="block text-stone-500">{one.place || "—"}</span>
                      </td>
                      <td data-label="Items → ERP" className="td text-xs">
                        {one.lines.map((line, index) => (
                          <span key={index} className="block">
                            {line.quantity} × {line.title}
                            {line.print ? ` (${line.print} print)` : ""} →{" "}
                            {line.erpItem ? <span className="text-emerald-700">{line.erpItem}</span> : <span className="font-semibold text-rose-700">not mapped</span>}
                          </span>
                        ))}
                      </td>
                      <td data-label="Money" className="td text-xs tabular-nums">
                        {one.payment}
                        <span className="block text-stone-500">Total {formatMoney(one.total, currency)}</span>
                      </td>
                      <td data-label="Result" className="td text-xs">
                        {one.already === "imported" ? (
                          <Badge tone="green">Already imported</Badge>
                        ) : one.blocks.length === 0 ? (
                          <Badge tone="green">Would be imported</Badge>
                        ) : (
                          <Badge tone="red">Would be held</Badge>
                        )}
                        {one.blocks.map((text, index) => (
                          <span key={`b${index}`} className="mt-0.5 block font-semibold text-rose-700" data-preview-block>{text}</span>
                        ))}
                        {one.warnings.map((text, index) => (
                          <span key={`w${index}`} className="mt-0.5 block text-amber-800" data-preview-warning>{text}</span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Block>

        {/* 5. Switching on */}
        <Block title="5. Switch on, step by step" icon={<span className={step}>5</span>} subtitle="Order import first. Stock and fulfillments: dry run first (worked out and listed below, nothing sent), then live once approved.">
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2" data-shopify-orders={row?.ordersOn ? "on" : "off"}>
              <div>
                <b>New orders from Shopify</b>: {row?.ordersOn ? <Badge tone="green">On</Badge> : <Badge tone="gray">Off (preview only)</Badge>}
                <span className="block text-xs text-stone-500">
                  {row?.ordersOn
                    ? `Orders made in Shopify since ${when(row.ordersFrom)} become ERP orders (${imported[0]?.count ?? 0} so far). Older orders are never brought in.`
                    : "When on, each new Shopify order becomes an ERP order (status New). Older orders are not brought in."}
                </span>
              </div>
              <ActionForm action={setOrderImport} submit={row?.ordersOn ? "Switch off" : "Switch on"} submitClassName="btn-secondary btn-sm" confirm={row?.ordersOn ? undefined : "Make every new Shopify order an ERP order from now on?"}>
                <input type="hidden" name="on" value={row?.ordersOn ? "0" : "1"} />
              </ActionForm>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <b>Webhooks</b> (Shopify tells the system about new and changed orders at once):{" "}
                <span data-shopify-webhooks>{row?.webhooksAt ? `registered ${when(row.webhooksAt)}` : "not registered"}</span>
                <span className="block text-xs text-stone-500">Without them, orders still come in by the regular check, every 10 minutes while the system is open.</span>
              </div>
              <ActionForm action={registerWebhooks} submit="Register webhooks" submitClassName="btn-secondary btn-sm" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <b>Stock to Shopify</b> ({row?.locationName ?? "no location"})
                <span className="block text-xs text-stone-500">The ERP&apos;s stock of each approved variant is set as &quot;available&quot; there.</span>
              </div>
              {sendModes("inventory", row?.inventoryMode ?? "off")}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <b>Fulfillments and tracking to Shopify</b>
                <span className="block text-xs text-stone-500">When an imported order goes out: marked fulfilled there, with the company and FO number (the customer is not emailed).</span>
              </div>
              {sendModes("fulfillment", row?.fulfillmentMode ?? "off")}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-stone-50 p-3" data-shopify-approval={row?.approvedAt ? "yes" : "no"}>
              <div>
                <b>Approval for live sending</b>:{" "}
                {row?.approvedAt ? `approved by ${row.approvedByName} on ${when(row.approvedAt)}` : "not approved"}
                <span className="block text-xs text-stone-500">
                  Look at the mappings and the dry-run results first. Changing a mapping on this page, or the location, takes the approval back. The server must also allow it (SHOPIFY_STORE_WRITES: {env.writesOn ? "on" : "off"}).
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <ActionForm action={approveForLive} submit="Approve mappings and results" submitClassName="btn btn-sm" confirm="Approve the mappings and the dry-run results for live sending?" />
                {row?.inventoryMode !== "off" && (
                  <ActionForm action={sendAllStock} submit="Work out all stock now" submitClassName="btn-secondary btn-sm" />
                )}
              </div>
            </div>
          </div>
        </Block>

        {/* Past orders to the store */}
        <Block title="Send past orders to Shopify" subtitle="For an app that asks the store for an order history (Zoko, say): real, delivered ERP orders chosen by hand.">
          <Link href="/settings/shopify/send" data-shopify-send-link className="btn-secondary btn-sm">Choose orders to send</Link>
        </Block>

        {/* What happened, and what needs a person */}
        <Block
          title="Sync"
          subtitle={`Last check for missed changes: ${when(row?.reconciledAt)}${row?.reconcileNote ? ` · ${row.reconcileNote}` : ""}`}
          aside={<ActionForm action={runNow} submit="Run now" submitClassName="btn-secondary btn-sm" working="Running…" />}
        >
          <div className="space-y-4 text-sm">
            <p className="text-xs text-stone-500" data-shopify-inbox>
              Webhooks waiting: {openEvents[0]?.count ?? 0} · failed: {failedEvents.length} · updates for Shopify waiting or failed: {jobs.length}
            </p>

            {held.length > 0 && (
              <section data-shopify-held>
                <h3 className="mb-1 font-bold text-rose-800">Held: not imported until sorted out ({held.length})</h3>
                <ul className="divide-y divide-stone-100">
                  {held.map((one) => (
                    <li key={one.id} className="py-2" data-held={one.name}>
                      <b>{one.name}</b> <span className="text-xs text-stone-500">({when(one.shopifyCreatedAt)})</span>
                      <span className="block text-xs text-rose-800">{one.heldReason}</span>
                      {one.heldReason?.includes("may already be in the ERP") && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          <ActionForm action={resolveHeld} submit="Same order: link them" submitClassName="btn-secondary btn-sm">
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="link" />
                          </ActionForm>
                          <ActionForm action={resolveHeld} submit="A new order: import it" submitClassName="btn-secondary btn-sm" confirm={`Import ${one.name} as a new ERP order?`}>
                            <input type="hidden" name="link" value={one.id} />
                            <input type="hidden" name="how" value="new" />
                          </ActionForm>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-stone-500">Others are tried again by themselves once their reason is fixed (a mapping, say).</p>
              </section>
            )}

            {notices.length > 0 && (
              <section data-shopify-notices>
                <h3 className="mb-1 font-bold text-amber-800">Changed in Shopify: for someone to look at ({notices.length})</h3>
                <ul className="divide-y divide-stone-100">
                  {notices.map((one) => (
                    <li key={one.id} className="flex flex-wrap items-start justify-between gap-2 py-2" data-notice={one.name}>
                      <div>
                        <b>{one.name}</b>
                        {one.orderId && (
                          <>
                            {" → "}
                            <Link href={`/orders/${one.orderId}`} className="font-semibold text-brand hover:underline">{orderName(one.ref, one.number ?? 0)}</Link>
                          </>
                        )}
                        <span className="block text-xs text-amber-900">{one.notice}</span>
                      </div>
                      <ActionForm action={clearNotice} submit="Dealt with" submitClassName="btn-secondary btn-sm">
                        <input type="hidden" name="link" value={one.id} />
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {failedEvents.length > 0 && (
              <section data-shopify-failed-events>
                <h3 className="mb-1 font-bold text-rose-800">Webhooks that failed</h3>
                <ul className="divide-y divide-stone-100">
                  {failedEvents.map((one) => (
                    <li key={one.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                      <div className="text-xs">
                        <b>{one.topic}</b> · order {legacyId(one.resourceId)} · {when(one.receivedAt)} · tried {one.attempts}×
                        <span className="block text-rose-800">{one.error}</span>
                      </div>
                      <ActionForm action={retryEvent} submit="Retry" submitClassName="btn-secondary btn-sm">
                        <input type="hidden" name="id" value={one.id} />
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {jobs.length > 0 && (
              <section data-shopify-jobs>
                <h3 className="mb-1 font-bold text-stone-900">Updates for Shopify not sent yet</h3>
                <ul className="divide-y divide-stone-100">
                  {jobs.map((one) => (
                    <li key={one.id} className="flex flex-wrap items-start justify-between gap-2 py-2" data-job={one.kind} data-job-status={one.status}>
                      <div className="text-xs">
                        <b>{one.kind === "inventory" ? "Stock" : "Fulfillment"}</b> ·{" "}
                        {one.status === "failed" ? <Badge tone="red">Failed</Badge> : <Badge tone="amber">Waiting</Badge>} · tried {one.attempts}×
                        {one.status === "waiting" && ` · next ${when(one.nextAt)}`}
                        {one.error && <span className="block text-rose-800">{one.error}</span>}
                      </div>
                      {one.status === "failed" && (
                        <ActionForm action={retryJob} submit="Retry" submitClassName="btn-secondary btn-sm">
                          <input type="hidden" name="id" value={one.id} />
                        </ActionForm>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section data-shopify-results>
              <h3 className="mb-1 font-bold text-stone-900">Latest results (dry run: what would have been sent)</h3>
              {recentJobs.length === 0 ? (
                <p className="text-xs text-stone-500">Nothing yet.</p>
              ) : (
                <ul className="divide-y divide-stone-100 text-xs">
                  {recentJobs.map((one) => {
                    const sent = (one.sent ?? {}) as Record<string, unknown>;
                    return (
                      <li key={one.id} className="py-1.5" data-result={one.kind} data-result-status={one.status}>
                        {one.status === "dry_run" ? <Badge tone="purple">Dry run</Badge> : <Badge tone="green">Sent</Badge>}{" "}
                        <b>{one.kind === "inventory" ? String(sent.variant ?? "Stock") : String(sent.order ?? "Fulfillment")}</b>{" "}
                        {one.kind === "inventory"
                          ? sent.skipped
                            ? String(sent.skipped)
                            : `available ${String(sent.available)} at ${String(sent.location ?? "—")}${sent.would ? ` · would ${String(sent.would)}` : sent.changed === false ? " · already so" : ` · was ${String(sent.was)}`}`
                          : sent.skipped
                            ? String(sent.skipped)
                            : `${String(sent.company)} · ${String(sent.number)} · ${String(sent.would ?? sent.did ?? "")}`}
                        <span className="text-stone-500"> · {when(one.doneAt)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </Block>
      </div>
    </>
  );
}
