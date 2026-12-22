import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  Boxes,
  CalendarCheck,
  CircleCheck,
  Coins,
  FileText,
  HandCoins,
  Layers,
  PackageX,
  RefreshCw,
  Truck,
  Upload,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge } from "@/components/ui";
import { db } from "@/db";
import { customers, deliveryCompanies, deliveryReceipts, orders } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate, formatDateTime, formatMoney, isUuid, orderName } from "@/lib/format";
import { mediaMode } from "@/lib/media";
import { courierCharges, courierCollected } from "@/lib/order-amount";
import { NO_PRINT } from "@/lib/prints-look";
import {
  eventAt,
  expected,
  LATE_MONEY_DAYS,
  LATE_PARCEL_DAYS,
  owedWhere,
  parcelsNotBack,
  settled,
} from "@/lib/receipts";
import { getPrefs } from "@/lib/settings";
import { moneyHolders } from "@/lib/in-hand";
import type { OrderCard } from "../../orders/order-actions";
import { methodLabel as methodName } from "@/lib/salary";
import { StatementActions, UploadStatement } from "./receipt-controls";
import { type SettleRow, SettleTable } from "./settle-table";
import { type BoardColumn, UpdateBoard } from "./update-board";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

// At most this many orders are listed as owed at once; a date range narrows it.
const OWED_LIMIT = 1000;
// At most this many orders are listed in one column of the update board.
const BOARD_LIMIT = 40;

// An order as the update board (and the pop-up it opens) needs it.
const boardOrder = {
  id: orders.id,
  number: orders.number,
  ref: orders.trackingNumber,
  status: orders.status,
  payment: orders.payment,
  codAmount: orders.codAmount,
  total: orders.total,
  exchangeOfId: orders.exchangeOfId,
  refundBase: orders.refundBase,
  city: orders.city,
  area: orders.area,
  companyId: orders.deliveryCompanyId,
  company: deliveryCompanies.name,
  portalAt: orders.portalAt,
  dispatchedAt: orders.dispatchedAt,
  deliveredAt: orders.deliveredAt,
  deliveryCharge: orders.deliveryCharge,
  customer: customers.name,
  phone: customers.phone,
  exchangeOf: sql<string | null>`(
    select coalesce(x.tracking_number, '#' || x.number) from orders x
    where x.id = ${orders.exchangeOfId}
  )`,
  exchangedWith: sql<string | null>`(
    select coalesce(x.tracking_number, '#' || x.number) from orders x
    where x.exchange_of_id = ${orders.id} and x.status <> 'cancelled' limit 1
  )`,
  contents: sql<string>`coalesce((
    select string_agg(i.quantity || ' ' || concat_ws(' ', v.size, v.color, case when i.print = ${NO_PRINT} then '(no print)' else '(' || i.print || ' print)' end), ', ' order by i.id)
    from order_items i join variants v on v.id = i.variant_id
    where i.order_id = ${orders.id}
  ), '')`,
};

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
//   - Four figures at the top: statements whose money is not in yet, the
//     money that came in, the orders still on their way, and every order
//     delivered so far.
//   - The update board shows the orders the companies have in hand, by the
//     step they are at, and every order delivered so far (an accepted
//     statement moves its orders there); the delivered ones no statement
//     has paid for yet come first and are marked. A row opens the pop-up
//     that moves the order on.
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
  const people = await moneyHolders();
  const companies = await db
    .select({
      id: deliveryCompanies.id,
      name: deliveryCompanies.name,
      active: deliveryCompanies.active,
      rate: deliveryCompanies.rate,
      openedFee: deliveryCompanies.openedFee,
    })
    .from(deliveryCompanies)
    .orderBy(asc(deliveryCompanies.name));
  const companyId =
    typeof params.company === "string" && isUuid(params.company) ? params.company : null;
  const from = realDay(params.from);
  const to = realDay(params.to);
  // The day the delivery, return or cancellation happened, by the business's calendar.
  const eventDay = sql`(${eventAt} at time zone ${timezone})::date`;

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  // A delivered order no accepted statement has paid for yet.
  const unpaidDelivered = and(
    owedWhere(null),
    eq(orders.status, "delivered"),
    sql`abs(${expected} - ${settled}) >= 0.005`,
  );

  const [receipts, owed, [figures], onTheWay, deliveredRows, unsettledRows, notBack] = await Promise.all([
    db
      .select({
        id: deliveryReceipts.id,
        invoiceNo: deliveryReceipts.invoiceNo,
        invoiceDate: deliveryReceipts.invoiceDate,
        periodFrom: deliveryReceipts.periodFrom,
        periodTo: deliveryReceipts.periodTo,
        statedTotal: deliveryReceipts.statedTotal,
        acceptedAt: deliveryReceipts.acceptedAt,
        // Days since it was accepted, while its money is still not in.
        waiting: sql<number | null>`case when ${deliveryReceipts.acceptedAt} is not null and ${deliveryReceipts.receivedAt} is null then extract(day from now() - ${deliveryReceipts.acceptedAt})::int end`,
        receivedAt: deliveryReceipts.receivedAt,
        receivedOn: deliveryReceipts.receivedOn,
        paymentMethod: deliveryReceipts.paymentMethod,
        proofUrl: deliveryReceipts.proofUrl,
        receivedAmount: deliveryReceipts.receivedAmount,
        holderId: deliveryReceipts.heldById,
        holder: deliveryReceipts.heldByName,
        // What its open lines leave to ask the company for.
        claim: sql<string>`(select coalesce(sum(l.claim), 0) from delivery_receipt_lines l where l.receipt_id = ${deliveryReceipts.id} and l.outcome in ('check', 'missing') and l.sorted_at is null)`,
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
        days: sql<number | null>`extract(day from now() - ${eventAt})::int`,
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
    // The figures at the top.
    db
      .select({
        pending: sql<number>`(select count(*)::int from delivery_receipts where received_at is null)`,
        received: sql<string>`(select coalesce(sum(coalesce(received_amount, stated_total)), 0) from delivery_receipts where received_at is not null)`,
        delivered: sql<number>`(count(*) filter (where ${unpaidDelivered}))::int`,
        // (This page is about the delivery companies: an order that went
        // out with one of our own riders is not on it.)
        deliveredAll: sql<number>`(count(*) filter (where ${orders.status} = 'delivered' and ${orders.riderId} is null))::int`,
      })
      .from(orders),
    // The orders the companies have in hand and have not delivered yet.
    db
      .select(boardOrder)
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(and(inArray(orders.status, ["confirmed", "packed", "shipped"]), isNull(orders.riderId)))
      .orderBy(asc(orders.createdAt)),
    // Delivered, as the statements say: the delivered orders an accepted
    // statement has covered, the latest first.
    db
      .select(boardOrder)
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(
        and(
          eq(orders.status, "delivered"),
          isNull(orders.riderId),
          sql`not coalesce(${unpaidDelivered}, false)`,
        ),
      )
      .orderBy(sql`${orders.deliveredAt} desc nulls last`)
      .limit(BOARD_LIMIT),
    // Marked delivered here, but no statement says so yet: on this board
    // they stay with the dispatched ones until a statement covers them.
    db
      .select(boardOrder)
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(unpaidDelivered)
      .orderBy(sql`${orders.deliveredAt} asc nulls last`)
      .limit(BOARD_LIMIT),
    // Parcels sent back long ago that have still not arrived.
    parcelsNotBack(),
  ]);

  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : null);
  const card = (row: (typeof onTheWay)[number]): OrderCard => ({
    id: row.id,
    number: row.number,
    name: orderName(row.ref, row.number),
    customer: row.customer,
    phone: row.phone,
    stage: row.status === "shipped" ? "dispatched" : row.status === "delivered" ? "delivered" : "portal",
    status: row.status,
    exchangedWith: row.exchangedWith,
    place: [row.city, row.area].filter(Boolean).join(" · "),
    contents: row.contents,
    cod: row.payment === "cod" || row.exchangeOfId ? formatMoney(row.codAmount, currency) : "Paid",
    paid: Number(
      row.refundBase ?? (row.payment === "cod" || row.exchangeOfId ? row.codAmount : row.total),
    ),
    exchangeOf: row.exchangeOf,
    missing: 0,
    company: row.company,
    companyId: row.companyId,
    portalAt: when(row.portalAt),
    dispatchedAt: when(row.dispatchedAt),
    deliveredAt: when(row.deliveredAt),
    deliveryCharge: row.deliveryCharge === null ? null : Number(row.deliveryCharge),
  });
  // Delivered orders an accepted statement has covered.
  const settledCount = figures.deliveredAll - figures.delivered;
  const inPortal = onTheWay.filter((row) => row.status !== "shipped");
  const dispatched = onTheWay.filter((row) => row.status === "shipped");
  const columns: BoardColumn[] = [
    { key: "portal", count: inPortal.length, orders: inPortal.slice(0, BOARD_LIMIT).map(card) },
    {
      key: "dispatched",
      count: dispatched.length + figures.delivered,
      orders: [...unsettledRows, ...dispatched].slice(0, BOARD_LIMIT).map(card),
      waiting: { count: figures.delivered, ids: unsettledRows.map((row) => row.id) },
    },
    { key: "delivered", count: settledCount, orders: deliveredRows.map(card) },
  ];
  // The companies the pop-up can choose from: those in use, and whichever
  // one an order on the board went with.
  const used = new Set([...onTheWay, ...deliveredRows, ...unsettledRows].map((row) => row.companyId));
  const boardCompanies = companies
    .filter((company) => company.active || used.has(company.id))
    .map((company) => ({
      id: company.id,
      name: company.name,
      rate: Number(company.rate),
      openedFee: Number(company.openedFee),
    }));
  const mode = mediaMode();
  const cardHead = "flex items-center gap-2.5 px-4 pt-4 pb-3";
  const tiles = [
    {
      key: "pending",
      label: "Pending Statements",
      value: String(figures.pending),
      note: "Money not in yet",
      icon: FileText,
      tone: "bg-brand-50 text-brand",
    },
    {
      key: "received",
      label: "Amount Received",
      value: formatMoney(figures.received, currency),
      note: "On statements, so far",
      icon: Coins,
      tone: "bg-emerald-50 text-emerald-600",
    },
    {
      key: "awaiting",
      label: "Awaiting Update",
      value: String(onTheWay.length + figures.delivered),
      note: `${onTheWay.length} not delivered yet, ${figures.delivered} delivered but on no statement`,
      icon: RefreshCw,
      tone: "bg-amber-50 text-amber-600",
    },
    {
      key: "delivered",
      label: "Delivered Orders",
      value: String(settledCount),
      note: "With no statement money left to ask for",
      icon: CircleCheck,
      tone: "bg-emerald-50 text-emerald-600",
    },
  ];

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
      // Money that has waited too long is pointed out.
      late: order.days !== null && order.days >= LATE_MONEY_DAYS ? `${order.days} days` : undefined,
      cod: Number(order.collected),
      charges: Number(order.charges),
      settle: Number(order.expected) - paidBefore,
    };
  });
  const filtered = !!(companyId || from || to);
  const lateRows = rows.filter((row) => row.late);
  const lateSum = lateRows.reduce((sum, row) => sum + row.settle, 0);

  return (
    <>
      <Fresh at={builtAt()} />
      {/* ---------- Title ---------- */}
      <div className="mb-3 flex items-center gap-3.5">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand">
          <Truck className="size-6" strokeWidth={1.9} />
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Delivery Receipts</h1>
          <p className="text-sm text-stone-600">
            This section tracks delivery company statements, settlements, and receipt proofs.
          </p>
        </div>
      </div>

      {/* ---------- The figures ---------- */}
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4" data-receipt-tiles>
        {tiles.map((tile) => (
          <div
            key={tile.key}
            data-tile={tile.key}
            className="card flex items-center gap-3.5 px-4 py-3 max-sm:gap-2.5 max-sm:px-3"
          >
            <span className={"flex size-11 shrink-0 items-center justify-center rounded-xl " + tile.tone}>
              <tile.icon className="size-5" strokeWidth={1.9} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold text-stone-600 max-sm:leading-tight max-sm:whitespace-normal">
                {tile.label}
              </span>
              <b className="block truncate text-lg leading-tight font-extrabold tabular-nums max-sm:text-[15px] max-sm:whitespace-normal">
                {tile.value}
              </b>
              <span className="block text-[11px] leading-snug text-stone-500">{tile.note}</span>
            </span>
          </div>
        ))}
      </div>

      {/* ---------- Upload a statement ---------- */}
      <section className="card mb-3" data-statements>
        <header className={cardHead}>
          <Upload className="size-5 text-brand" />
          <h2 className="text-base font-bold">Upload a Statement</h2>
        </header>
        <div className="px-4 pb-4">
          <UploadStatement
            companies={companies.filter((company) => company.active).map(({ id, name }) => ({ id, name }))}
          />
        </div>
      </section>

      {/* ---------- The statements ---------- */}
      <section className="card mb-3" data-receipt-list>
        <header className={cardHead}>
          <Layers className="size-5 text-brand" />
          <h2 className="text-base font-bold">Statements</h2>
        </header>
        {receipts.length === 0 ? (
          <p className="px-4 pb-5 text-sm text-stone-500" data-no-statements>
            No statements yet. Upload the first one above.
          </p>
        ) : (
          <div className="overflow-x-auto px-4 pb-3">
            <table className="m-cards w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs font-semibold text-stone-600">
                  <th className="rounded-l-lg bg-stone-100 px-3 py-2 font-semibold">Statement ID</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">From</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Statement Date</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Period</th>
                  <th className="bg-stone-100 px-3 py-2 text-center font-semibold">Shipments</th>
                  <th className="bg-stone-100 px-3 py-2 text-right font-semibold">Net Total</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Money Received Date</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Payment Method</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Receipt Proof</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Status</th>
                  <th className="rounded-r-lg bg-stone-100 px-3 py-2 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {receipts.map((receipt) => {
                  const paid = receipt.receivedAt !== null;
                  const day = receipt.receivedOn ?? (receipt.receivedAt ? formatDate(receipt.receivedAt, timezone) : null);
                  return (
                    <tr key={receipt.id} data-statement={receipt.invoiceNo} className="hover:bg-stone-50">
                      <td data-main className="td font-bold whitespace-nowrap">
                        <Link
                          href={`/accounts/receipts/${receipt.id}`}
                          className="text-brand hover:underline"
                        >
                          {receipt.invoiceNo}
                        </Link>
                      </td>
                      <td data-label="From" className="td">{receipt.company}</td>
                      <td data-label="Statement Date" className="td whitespace-nowrap">
                        {dayText(receipt.invoiceDate)}
                      </td>
                      <td data-label="Period" className="td whitespace-nowrap">
                        {receipt.periodFrom && receipt.periodTo
                          ? `${dayText(receipt.periodFrom)} – ${dayText(receipt.periodTo)}`
                          : "—"}
                      </td>
                      <td data-label="Shipments" className="td text-center">{receipt.lines}</td>
                      <td data-label="Net Total" className="td text-right font-bold whitespace-nowrap">
                        {formatMoney(receipt.statedTotal, currency)}
                      </td>
                      <td data-label="Money Received Date" className="td whitespace-nowrap">
                        {paid ? (
                          <span
                            data-received-day
                            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800"
                          >
                            <CalendarCheck className="size-3.5" />
                            {receipt.receivedOn ? dayText(receipt.receivedOn) : day}
                          </span>
                        ) : (
                          <span className="inline-block min-w-16 rounded-md bg-stone-100 px-2 py-1 text-xs text-stone-500">
                            –
                          </span>
                        )}
                      </td>
                      <td data-label="Payment Method" className="td whitespace-nowrap">
                        {paid && receipt.paymentMethod ? (
                          <span
                            data-method
                            className="inline-block rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700"
                          >
                            {methodName[receipt.paymentMethod]}
                          </span>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                      <td data-label="Receipt Proof" className="td">
                        {receipt.proofUrl ? (
                          <a
                            href={receipt.proofUrl}
                            target="_blank"
                            rel="noreferrer"
                            data-proof
                            title="Open the receipt proof"
                            className="inline-block"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={receipt.proofUrl}
                              alt="Receipt proof"
                              loading="lazy"
                              className="size-9 rounded-md border border-stone-200 object-cover"
                            />
                          </a>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                      <td data-label="Status" className="td">
                        <span className="flex flex-wrap items-center gap-1.5">
                          {!receipt.acceptedAt ? (
                            <Badge tone="amber">To Check</Badge>
                          ) : paid ? (
                            <Badge tone="green">Money Received</Badge>
                          ) : (
                            <Badge tone="blue">Accepted · money not in yet</Badge>
                          )}
                          {receipt.acceptedAt && receipt.open > 0 && (
                            <Badge tone="red">{receipt.open} to check</Badge>
                          )}
                          {receipt.acceptedAt && Number(receipt.claim) > 0 && (
                            <span data-statement-claim>
                              <Badge tone="red">To claim {formatMoney(receipt.claim, currency)}</Badge>
                            </span>
                          )}
                          {paid &&
                            receipt.receivedAmount !== null &&
                            Number(receipt.statedTotal) - Number(receipt.receivedAmount) > 0.005 && (
                              <span data-statement-short>
                                <Badge tone="red">
                                  Short by{" "}
                                  {formatMoney(
                                    Number(receipt.statedTotal) - Number(receipt.receivedAmount),
                                    currency,
                                  )}
                                </Badge>
                              </span>
                            )}
                          {receipt.waiting !== null && receipt.waiting >= LATE_MONEY_DAYS && (
                            <span data-statement-late>
                              <Badge tone="red">Money late: {receipt.waiting} days</Badge>
                            </span>
                          )}
                        </span>
                      </td>
                      <td data-label="Actions" className="td text-right">
                        <StatementActions
                          id={receipt.id}
                          invoiceNo={receipt.invoiceNo}
                          total={formatMoney(receipt.statedTotal, currency)}
                          accepted={receipt.acceptedAt !== null}
                          payment={
                            paid
                              ? {
                                  day: receipt.receivedOn,
                                  method: receipt.paymentMethod,
                                  proofUrl: receipt.proofUrl,
                                  amount: receipt.receivedAmount,
                                  holderId: receipt.holderId,
                                  holder: receipt.holder,
                                }
                              : null
                          }
                          people={people}
                          today={today}
                          mode={mode}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---------- The update board ---------- */}
      <section className="card mb-3" data-board>
        <header className={cardHead}>
          <Boxes className="size-5 shrink-0 text-brand" />
          <div className="min-w-0">
            <h2 className="text-base font-bold">Delivery Update Board</h2>
            <p className="text-xs text-stone-600">
              Orders need to move across stages from creation to dispatch and delivery. Keep the
              status up to date to ensure accurate settlements. Click an order to update it.
            </p>
          </div>
        </header>
        <UpdateBoard columns={columns} companies={boardCompanies} currency={currency} />
      </section>

      <section className="card p-4" data-owed>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <HandCoins className="mt-0.5 size-5 shrink-0 text-brand" />
            <div className="min-w-0">
            <h2 className="text-base font-bold">What they owe us</h2>
            <p className="text-xs text-stone-600">
              Orders they delivered, returned or charged for that no accepted statement has covered
              yet. Untick rows to add up any part of it.
            </p>
            </div>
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
        {lateRows.length > 0 && (
          <p
            data-owed-late
            className="card mb-2 border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900"
          >
            {lateRows.length} {lateRows.length === 1 ? "order has" : "orders have"} waited over{" "}
            {LATE_MONEY_DAYS} days for {lateRows.length === 1 ? "its" : "their"} money:{" "}
            {formatMoney(lateSum, currency)}. Ask the delivery company for a statement that covers{" "}
            {lateRows.length === 1 ? "it" : "them"}.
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

      {notBack.length > 0 && (
        <section className="card mt-3 border-rose-300 p-4" data-not-back>
          <div className="mb-2 flex items-start gap-2.5">
            <PackageX className="mt-0.5 size-5 shrink-0 text-rose-600" />
            <div className="min-w-0">
              <h2 className="text-base font-bold">Parcels not back yet</h2>
              <p className="text-xs text-stone-600">
                Sent back over {LATE_PARCEL_DAYS} days ago, and their pieces have still not been
                marked as received. Ask the delivery company or the rider where they are; if they did arrive,
                mark them received on the order.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs font-semibold text-stone-600">
                  <th className="rounded-l-lg bg-stone-100 px-3 py-2 font-semibold">Order</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Customer</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Why it comes back</th>
                  <th className="bg-stone-100 px-3 py-2 font-semibold">Who has it</th>
                  <th className="bg-stone-100 px-3 py-2 text-center font-semibold">Pieces</th>
                  <th className="rounded-r-lg bg-stone-100 px-3 py-2 text-right font-semibold">Waiting</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {notBack.map((parcel) => (
                  <tr key={parcel.id} data-parcel={orderName(parcel.ref, parcel.number)}>
                    <td data-main className="td font-bold whitespace-nowrap">
                      <Link href={`/orders/${parcel.id}`} className="text-brand hover:underline">
                        {orderName(parcel.ref, parcel.number)}
                      </Link>
                    </td>
                    <td data-label="Customer" className="td">{parcel.customer}</td>
                    <td data-label="Why it comes back" className="td">{parcel.kind}</td>
                    <td data-label="Who has it" className="td">{parcel.company ?? "—"}</td>
                    <td data-label="Pieces" className="td text-center">{parcel.pieces}</td>
                    <td data-label="Waiting" className="td text-right font-bold whitespace-nowrap text-rose-700">
                      {parcel.days} days
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
