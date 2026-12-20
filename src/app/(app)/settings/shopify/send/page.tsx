import { desc, eq } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Block, PageHeader } from "@/components/ui";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { orders, shopifyExports, shopifyState } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate, formatDateTime, formatMoney, orderName } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { getPrefs } from "@/lib/settings";
import { exportCandidates, mayExport } from "@/lib/shopify/send";
import { retryExport, sendNext, sendOrders, trialLooksRight } from "./actions";
import { Ticks } from "./ticks";

const TRIAL = 3;

// Real, delivered ERP orders that can be created in the store as finished
// sales (dated as taken, paid, fulfilled; the customer is not told and the
// store's stock is not touched). Only an Owner or the System Admin sees it.
export default async function SendOrdersPage() {
  "use cache: private";
  heldPage();
  await requireOwner();
  const { timezone, currency } = await getPrefs();
  const [row] = await db.select().from(shopifyState).where(eq(shopifyState.id, 1));
  const why = await mayExport();
  const [sent, candidates] = await Promise.all([
    db
      .select({
        id: shopifyExports.id,
        orderId: shopifyExports.orderId,
        state: shopifyExports.state,
        attempts: shopifyExports.attempts,
        error: shopifyExports.error,
        shopifyName: shopifyExports.shopifyName,
        sentAt: shopifyExports.sentAt,
        number: orders.number,
        ref: orders.trackingNumber,
      })
      .from(shopifyExports)
      .innerJoin(orders, eq(orders.id, shopifyExports.orderId))
      .orderBy(desc(shopifyExports.createdAt))
      .limit(200),
    exportCandidates(200),
  ]);
  const count = (state: string) => sent.filter((one) => one.state === state).length;
  const trialOpen = !row?.exportsTrialOkAt;
  const readyCount = candidates.filter((one) => one.blocks.length === 0).length;
  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : "—");

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader
        title="Send past orders to Shopify"
        subtitle="Real, delivered orders become finished sales in the online store (for its order history). The customer is not told, and the store's stock is not changed by them."
        back={{ href: "/settings/shopify", label: "Shopify" }}
      />
      <div className="space-y-4" data-shopify-send>
        <Block title="Before you send" subtitle="Each order goes once. Look at the first ones in Shopify before sending more.">
          <div className="space-y-2 px-4 pb-4 text-sm">
            <p data-send-ready={why ? "no" : "yes"} className={why ? "font-semibold text-rose-700" : "text-emerald-700"}>
              {why ?? "The store may be given orders now."}
            </p>
            <p className="text-xs text-stone-600" data-send-counts>
              Sent: {count("sent")} · waiting: {count("waiting") + count("sending")} · failed: {count("failed")}
            </p>
            <p className="text-xs text-stone-600" data-send-trial={trialOpen ? "open" : "done"}>
              {trialOpen
                ? `Trial: send up to ${TRIAL} orders first. Open them in Shopify and check the customer, the address, the items and amounts, that no email went out, and that the stock is unchanged. Then press "The trial orders look right".`
                : `Trial passed on ${when(row?.exportsTrialOkAt ?? null)}: up to 100 orders at a time.`}
            </p>
            <div className="flex flex-wrap gap-2">
              {trialOpen && count("sent") > 0 && (
                <ActionForm action={trialLooksRight} submit="The trial orders look right" submitClassName="btn btn-sm" confirm="Allow bigger batches? Only after you looked at the trial orders in Shopify." />
              )}
              {count("waiting") + count("sending") > 0 && (
                <ActionForm action={sendNext} submit="Send the next ones" submitClassName="btn-secondary btn-sm" working="Sending…" />
              )}
            </div>
          </div>
        </Block>

        {sent.length > 0 && (
          <Block title="Sent and waiting" flush>
            <div className="overflow-x-auto">
              <table className="m-cards w-full text-sm" data-send-list>
                <thead className="border-b border-stone-200">
                  <tr>
                    <th className="th">ERP order</th>
                    <th className="th">State</th>
                    <th className="th">In Shopify</th>
                    <th className="th">Do</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {sent.map((one) => (
                    <tr key={one.id} data-sent-order={orderName(one.ref, one.number)} data-sent-state={one.state}>
                      <td data-label="ERP order" className="td">
                        <Link href={`/orders/${one.orderId}`} className="font-semibold text-brand hover:underline">{orderName(one.ref, one.number)}</Link>
                      </td>
                      <td data-label="State" className="td text-xs">
                        {one.state === "sent" ? <Badge tone="green">Sent</Badge> : one.state === "failed" ? <Badge tone="red">Failed</Badge> : <Badge tone="amber">Waiting</Badge>}
                        {one.error && <span className="block text-rose-800">{one.error}</span>}
                      </td>
                      <td data-label="In Shopify" className="td text-xs">
                        {one.shopifyName ?? "—"} <span className="text-stone-500">{one.sentAt ? when(one.sentAt) : ""}</span>
                      </td>
                      <td data-label="Do" className="td">
                        {one.state === "failed" && (
                          <ActionForm action={retryExport} submit="Retry" submitClassName="btn-secondary btn-sm">
                            <input type="hidden" name="id" value={one.id} />
                          </ActionForm>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Block>
        )}

        <Block title={`Delivered orders you can send (${readyCount} ready of ${candidates.length} newest)`} subtitle="What would be created is on each line. Nothing is sent until you press the button.">
          {candidates.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-stone-500" data-send-none>No delivered ERP orders are left to send.</p>
          ) : (
            <ActionForm
              action={sendOrders}
              submit="Send the ticked orders"
              working="Sending…"
              confirm="Create the ticked orders in the online store as finished sales? The customers are not told."
              className="px-4 pb-4"
            >
              <Ticks first={TRIAL} />
              <div className="overflow-x-auto">
                <table className="m-cards w-full text-sm" data-send-candidates>
                  <thead className="border-b border-stone-200">
                    <tr>
                      <th className="th w-8"></th>
                      <th className="th">Order</th>
                      <th className="th">Customer</th>
                      <th className="th">Items → Shopify</th>
                      <th className="th">Money</th>
                      <th className="th">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {candidates.map((one) => (
                      <tr key={one.orderId} data-send-order={one.ref} data-ready={one.blocks.length === 0}>
                        <td data-label="Send" className="td">
                          <input type="checkbox" name="order" value={one.orderId} disabled={one.blocks.length > 0} aria-label={`Send ${one.ref}`} />
                        </td>
                        <td data-label="Order" className="td">
                          <Link href={`/orders/${one.orderId}`} className="font-semibold text-brand hover:underline">{one.ref}</Link>
                          <span className="block text-xs text-stone-500">{formatDate(new Date(one.createdAt), timezone)}</span>
                        </td>
                        <td data-label="Customer" className="td text-xs">
                          {one.customer}
                          <span className="block text-stone-500">{one.place}</span>
                        </td>
                        <td data-label="Items → Shopify" className="td text-xs">
                          {one.lines.map((line, index) => (
                            <span key={index} className="block">
                              {line.quantity} × {line.title} → {line.shopifyTitle ?? <b className="text-rose-700">not linked</b>}
                            </span>
                          ))}
                        </td>
                        <td data-label="Money" className="td text-xs tabular-nums">
                          {formatMoney(one.total, currency)}
                          <span className="block text-stone-500">{one.payment}</span>
                        </td>
                        <td data-label="Result" className="td text-xs">
                          {one.blocks.length === 0 ? <Badge tone="green">Can be sent</Badge> : <Badge tone="red">Not sent</Badge>}
                          {one.blocks.map((text, index) => (
                            <span key={`b${index}`} className="mt-0.5 block font-semibold text-rose-700" data-send-block>{text}</span>
                          ))}
                          {one.warnings.map((text, index) => (
                            <span key={`w${index}`} className="mt-0.5 block text-amber-800" data-send-warning>{text}</span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ActionForm>
          )}
        </Block>
      </div>
    </>
  );
}
