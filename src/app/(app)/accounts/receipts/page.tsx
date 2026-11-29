import { and, asc, desc, eq, sql } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { customers, deliveryCompanies, deliveryReceipts, orders } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate, formatMoney, isUuid, orderName } from "@/lib/format";
import { courierCharges, courierCollected } from "@/lib/order-amount";
import { eventAt, expected, owedWhere, settled } from "@/lib/receipts";
import { getPrefs } from "@/lib/settings";
import { UploadStatement } from "./receipt-controls";
import { type SettleRow, SettleTable } from "./settle-table";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

// At most this many orders are listed as owed at once; a date range narrows it.
const OWED_LIMIT = 1000;

const stateName: Record<string, string> = {
  delivered: "Delivered",
  returned: "Returned",
  cancelled: "Cancelled, parcel opened",
};
const realDay = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value
    ? value
    : "";
const dayText = (day: string | null) =>
  day
    ? new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

// Delivery Receipts: the money the delivery companies owe, and the
// statements they send for it.
//
//   - A statement (their PDF) is uploaded, checked line by line against the
//     orders, and accepted.
//   - "What they owe us" is every order a company handled whose money no
//     accepted statement has covered yet, laid out like their statement.
//     Pick dates, untick rows: the totals follow.
//
// Only Owners and the System Admin can see it.
export default async function ReceiptsPage({ searchParams }: PageProps<"/accounts/receipts">) {
  "use cache: private";
  heldPage();
  const [, params, { currency, timezone }] = await Promise.all([
    requireOwner(),
    searchParams,
    getPrefs(),
  ]);
  const companies = await db
    .select({ id: deliveryCompanies.id, name: deliveryCompanies.name, active: deliveryCompanies.active })
    .from(deliveryCompanies)
    .orderBy(asc(deliveryCompanies.name));
  const companyId =
    typeof params.company === "string" && isUuid(params.company) ? params.company : null;
  const from = realDay(params.from);
  const to = realDay(params.to);
  // The day the delivery, return or cancellation happened, by the business's calendar.
  const eventDay = sql`(${eventAt} at time zone ${timezone})::date`;

  const [receipts, owed] = await Promise.all([
    db
      .select({
        id: deliveryReceipts.id,
        invoiceNo: deliveryReceipts.invoiceNo,
        invoiceDate: deliveryReceipts.invoiceDate,
        periodFrom: deliveryReceipts.periodFrom,
        periodTo: deliveryReceipts.periodTo,
        statedTotal: deliveryReceipts.statedTotal,
        acceptedAt: deliveryReceipts.acceptedAt,
        receivedAt: deliveryReceipts.receivedAt,
        uploadedByName: deliveryReceipts.uploadedByName,
        company: deliveryCompanies.name,
        lines: sql<number>`(select count(*)::int from delivery_receipt_lines l where l.receipt_id = ${deliveryReceipts.id})`,
        open: sql<number>`(select count(*)::int from delivery_receipt_lines l where l.receipt_id = ${deliveryReceipts.id} and l.outcome in ('check', 'missing'))`,
      })
      .from(deliveryReceipts)
      .innerJoin(deliveryCompanies, eq(deliveryCompanies.id, deliveryReceipts.companyId))
      .orderBy(desc(deliveryReceipts.createdAt))
      .limit(100),
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        customer: customers.name,
        at: eventAt,
        collected: courierCollected,
        charges: courierCharges,
        expected,
        settled,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(
        and(
          owedWhere(companyId),
          from ? sql`${eventDay} >= ${from}::date` : undefined,
          to ? sql`${eventDay} <= ${to}::date` : undefined,
        ),
      )
      .orderBy(asc(eventAt), asc(orders.number))
      .limit(OWED_LIMIT + 1),
  ]);

  const rows: SettleRow[] = owed.slice(0, OWED_LIMIT).map((order) => {
    const paidBefore = Number(order.settled);
    return {
      key: order.id,
      ref: orderName(order.ref, order.number),
      href: `/orders/${order.id}`,
      who: order.customer,
      day: order.at ? formatDate(new Date(order.at), timezone) : "—",
      status:
        (stateName[order.status] ?? order.status) +
        // A statement already paid part of it (a delivery that was later returned).
        (Math.abs(paidBefore) >= 0.005 ? ` · ${formatMoney(paidBefore, currency)} already settled` : ""),
      cod: Number(order.collected),
      charges: Number(order.charges),
      settle: Number(order.expected) - paidBefore,
    };
  });
  const filtered = !!(companyId || from || to);

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader
        title="Delivery Receipts"
        subtitle="What the delivery companies owe you, and the statements they send for it."
      />

      <section className="mb-5" data-statements>
        <h2 className="mb-2 text-sm font-bold">Check a statement</h2>
        <UploadStatement
          companies={companies.filter((company) => company.active).map(({ id, name }) => ({ id, name }))}
        />
        <p className="mt-1.5 text-xs text-stone-500">
          Upload the PDF exactly as they sent it. It is read line by line and set against your
          orders; nothing changes until you accept it.
        </p>

        {receipts.length > 0 && (
          <div className="card mt-3 overflow-x-auto" data-receipt-list>
            <table className="m-cards w-full text-sm tabular-nums">
              <thead className="border-b border-stone-200">
                <tr>
                  <th className="th">Statement</th>
                  <th className="th">From</th>
                  <th className="th">Date</th>
                  <th className="th">Period</th>
                  <th className="th text-center">Shipments</th>
                  <th className="th text-right">Net total</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {receipts.map((receipt) => (
                  <tr key={receipt.id} className="hover:bg-stone-50">
                    <td data-main className="td font-bold">
                      <Link
                        href={`/accounts/receipts/${receipt.id}`}
                        className="text-brand hover:underline"
                      >
                        {receipt.invoiceNo}
                      </Link>
                    </td>
                    <td data-label="From" className="td">{receipt.company}</td>
                    <td data-label="Date" className="td whitespace-nowrap text-stone-600">
                      {dayText(receipt.invoiceDate)}
                    </td>
                    <td data-label="Period" className="td whitespace-nowrap text-stone-600">
                      {receipt.periodFrom && receipt.periodTo
                        ? `${dayText(receipt.periodFrom)} – ${dayText(receipt.periodTo)}`
                        : "—"}
                    </td>
                    <td data-label="Shipments" className="td text-center">{receipt.lines}</td>
                    <td data-label="Net total" className="td text-right font-bold">
                      {formatMoney(receipt.statedTotal, currency)}
                    </td>
                    <td data-label="Status" className="td">
                      <span className="flex flex-wrap items-center gap-1.5">
                        {!receipt.acceptedAt ? (
                          <Badge tone="amber">To check</Badge>
                        ) : receipt.receivedAt ? (
                          <Badge tone="green">Money received</Badge>
                        ) : (
                          <Badge tone="blue">Accepted · money not in yet</Badge>
                        )}
                        {receipt.acceptedAt && receipt.open > 0 && (
                          <Badge tone="red">
                            {receipt.open} to check
                          </Badge>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section data-owed>
        <div className="mb-2 flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-bold">What they owe us</h2>
            <p className="text-xs text-stone-500">
              Orders they delivered, returned or charged for that no accepted statement has covered
              yet. Untick rows to add up any part of it.
            </p>
          </div>
          <form className="flex flex-wrap items-end gap-2">
            {companies.length > 1 && (
              <label className="block">
                <span className="label">Company</span>
                <select name="company" defaultValue={companyId ?? ""} className="input">
                  <option value="">All</option>
                  {companies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              <span className="label">From</span>
              <input type="date" name="from" defaultValue={from} className="input" />
            </label>
            <label className="block">
              <span className="label">To</span>
              <input type="date" name="to" defaultValue={to} className="input" />
            </label>
            <button className="btn-secondary">Show</button>
            {filtered && (
              <Link href="/accounts/receipts" className="btn-secondary">
                All
              </Link>
            )}
          </form>
        </div>

        {owed.length > OWED_LIMIT && (
          <p className="card mb-2 border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            More than {OWED_LIMIT} orders are waiting; the oldest {OWED_LIMIT} are shown. Pick dates
            to see a shorter stretch.
          </p>
        )}
        {rows.length === 0 ? (
          <p className="card px-3 py-6 text-center text-sm text-stone-500" data-owed-none>
            {filtered
              ? "Nothing is owed for what you picked."
              : "Nothing is owed: every order they handled is covered by an accepted statement."}
          </p>
        ) : (
          // A fresh table whenever the list changes, so old ticks don't linger.
          <SettleTable key={`${companyId}|${from}|${to}|${rows.length}`} rows={rows} currency={currency} />
        )}
      </section>
    </>
  );
}
