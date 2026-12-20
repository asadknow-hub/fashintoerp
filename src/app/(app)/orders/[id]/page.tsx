import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import {
  ArrowLeft,
  ArrowLeftRight,
  Ticket,
  Ban,
  Bike,
  Check,
  Clock,
  Gift,
  NotebookPen,
  Package,
  ReceiptText,
  Repeat,
  TriangleAlert,
  Truck,
  Undo2,
  UserRound,
  Wallet,
} from "lucide-react";
import { cancelWhy } from "@/lib/cancel-words";
import { giftWords } from "@/lib/gift";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound, redirect } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { PrintMark } from "@/components/prints";
import { Badge, ExchangeInfo, OrderBadge } from "@/components/ui";
import { db } from "@/db";
import {
  auditLog,
  customers,
  deliveryCompanies,
  orderItems,
  orderNotes,
  orders,
  prints,
  productMedia,
  products,
  shopifyOrderLinks,
  variants,
} from "@/db/schema";
import { getDesk, requireUser } from "@/lib/auth";
import { colorDot } from "@/lib/colors";
import { formatDateTime, formatMoney, isUuid, orderName, pieceWords, starWords } from "@/lib/format";
import { offeredPrints } from "@/lib/prints";
import { NO_PRINT } from "@/lib/prints-look";
import { missingCash, paidToOffice, shortDecided, shortWhy } from "@/lib/rider-short";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { stillOpenAfterShopifyCancel } from "@/lib/shopify-cancelled";
import { waitingForStock } from "@/lib/shelf";
import { kindLabel, reasonLabel, statusLabel, ticketName } from "@/lib/ticket-words";
import { ticketsOfOrder } from "@/lib/tickets";
import { addOrderNote } from "../actions";
import { backButtonLook } from "@/components/back-button";
import { EditDeliveryTime } from "../delivery-time-edit";
import { PinLocation } from "../pin-edit";
import { BackToOrders } from "../list-place";
import type { OrderCard } from "../order-actions";
import {
  AskShortAgain,
  type BackItem,
  type EditorProduct,
  EditOrder,
  ItemsBack,
  ItemsEditor,
  OutcomeActions,
  RefundSent,
} from "./order-parts";
import { CorrectJourney } from "./correct-journey";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

// Pieces of earlier orders that come back for this order's return or
// exchange (a piece the customer kept from an order further up a chain of
// exchanges), other than those of the orders already listed on the page.
function earlierPiecesBackFor(orderId: string, listed: string[]) {
  return db
    .select({
      id: orderItems.id,
      quantity: orderItems.quantity,
      backState: orderItems.backState,
      backAt: orderItems.backAt,
      name: products.name,
      sku: variants.sku,
      size: variants.size,
      color: variants.color,
      print: orderItems.print,
      number: orders.number,
      ref: orders.trackingNumber,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(and(eq(orderItems.backFor, orderId), notInArray(orderItems.orderId, listed)))
    .orderBy(asc(orders.number), asc(products.name), asc(variants.createdAt));
}

// Everything about the lines of an order that this page shows.
function itemsOf(orderId: string) {
  return db
    .select({
      id: orderItems.id,
      quantity: orderItems.quantity,
      // The print that goes on it, for a product that is printed to order.
      print: orderItems.print,
      printed: products.printed,
      printUrl: sql<string | null>`(select ${prints.url} from ${prints} where ${prints.name} = ${orderItems.print})`,
      unitPrice: orderItems.unitPrice,
      discount: orderItems.discount,
      backState: orderItems.backState,
      backAt: orderItems.backAt,
      variantId: orderItems.variantId,
      price2: orderItems.price2,
      price3: orderItems.price3,
      price4: orderItems.price4,
      ownPrice: orderItems.ownPrice,
      listPrice: variants.price,
      name: products.name,
      productId: products.id,
      sku: variants.sku,
      size: variants.size,
      color: variants.color,
      photo: sql<string | null>`(
        select coalesce(${productMedia.thumbUrl}, ${productMedia.url}) from ${productMedia}
        where ${productMedia.productId} = ${products.id}
          and (${productMedia.kind} = 'image' or ${productMedia.thumbUrl} is not null)
        order by (${productMedia.tag} = 'Main photo') desc,
          (${productMedia.kind} = 'image') desc, ${productMedia.createdAt}
        limit 1
      )`,
    })
    .from(orderItems)
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(products.name), asc(variants.createdAt));
}

const dayIn = (date: Date, timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

export default async function OrderPage({ params }: PageProps<"/orders/[id]">) {
  "use cache: private";
  heldPage();
  const desk = await getDesk();
  const { id } = await params;
  // The full order is not the Logistics Manager's: a link to one (from the
  // riders, the delivery status, a list of the board's tools) shows them
  // that order on the board instead.
  if (desk?.role === "logistics") {
    const [found] = isUuid(id)
      ? await db.select({ ref: orders.trackingNumber, number: orders.number }).from(orders).where(eq(orders.id, id))
      : [];
    redirect("/orders?" + new URLSearchParams({ view: "board", ...(found && { q: found.ref ?? String(found.number) }) }));
  }
  const user = await requireUser();
  if (!isUuid(id)) notFound();

  const [row] = await db
    .select({ order: orders, customer: customers, company: deliveryCompanies })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
    .where(eq(orders.id, id));
  if (!row) notFound();
  const { order, customer, company } = row;

  const [{ currency, timezone }, tickets, items, companies, [replaces], replacedBy, logs, notes, sellable, [shopified]] =
    await Promise.all([
      getPrefs(),
      // Its tickets (a piece that is not there, a complaint), the newest first.
      ticketsOfOrder(id),
      itemsOf(id),
      db.select().from(deliveryCompanies).orderBy(asc(deliveryCompanies.name)),
      // The order this one replaces, and any orders made to replace this one.
      order.exchangeOfId
        ? db
            .select({ id: orders.id, number: orders.number, ref: orders.trackingNumber })
            .from(orders)
            .where(eq(orders.id, order.exchangeOfId))
        : Promise.resolve([]),
      db
        .select({
          id: orders.id,
          number: orders.number,
          ref: orders.trackingNumber,
          status: orders.status,
          codAmount: orders.codAmount,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .where(eq(orders.exchangeOfId, order.id)),
      // Who did what on this order.
      db.select().from(auditLog).where(eq(auditLog.orderId, id)).orderBy(asc(auditLog.at)),
      // Its notes, oldest first.
      db
        .select()
        .from(orderNotes)
        .where(eq(orderNotes.orderId, id))
        .orderBy(asc(orderNotes.createdAt)),
      // Everything that can be put on an order, for the item editor:
      // products on sale, plus what this order already holds.
      db
        .select({
          id: variants.id,
          productId: products.id,
          name: products.name,
          price2: products.price2,
          price3: products.price3,
          price4: products.price4,
          printed: products.printed,
          size: variants.size,
          color: variants.color,
          price: variants.price,
          stock: variants.stock,
        })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(
          sql`${products.archived} = false or ${variants.id} in (
            select variant_id from order_items where order_id = ${id}
          )`,
        )
        .orderBy(asc(products.name), asc(variants.createdAt)),
      // The Shopify order this one came from: the number the customer was given.
      db
        .select({ name: shopifyOrderLinks.name, cancelledAt: shopifyOrderLinks.cancelledAt })
        .from(shopifyOrderLinks)
        .where(eq(shopifyOrderLinks.orderId, id))
        .limit(1),
    ]);
  const catalog: EditorProduct[] = [];
  for (const row of sellable) {
    let product = catalog.find((entry) => entry.id === row.productId);
    if (!product) {
      const num = (value: string | null) => (value === null ? null : Number(value));
      product = {
        id: row.productId,
        name: row.name,
        price2: num(row.price2),
        price3: num(row.price3),
        price4: num(row.price4),
        printed: row.printed,
        variants: [],
      };
      catalog.push(product);
    }
    product.variants.push({
      id: row.id,
      size: row.size,
      color: row.color,
      price: Number(row.price),
      stock: row.stock,
    });
  }
  // Orders made to replace this one that were not cancelled: only those
  // count as an exchange having happened.
  const liveSwaps = replacedBy.filter((next) => next.status !== "cancelled");
  const swappedWith = liveSwaps.at(0);
  // On an exchange: the pieces of the first order, which come back.
  const oldItems = replaces ? await itemsOf(replaces.id) : [];
  // In a longer chain: pieces kept from orders before that one, sent back now.
  const earlierItems = replaces
    ? await earlierPiecesBackFor(order.id, [order.id, replaces.id])
    : [];

  // Pieces of this order that are not in stock (it was taken anyway).
  const waiting = (await waitingForStock()).get(order.id) ?? [];
  const missingOf = (itemId: string) =>
    waiting.find((one) => one.itemId === itemId)?.missing ?? 0;
  const missing = waiting.reduce((sum, one) => sum + one.missing, 0);

  const name = orderName(order.trackingNumber, order.number);
  const money = (value: string | number | null) => formatMoney(value, currency);
  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : null);

  /* ---------- Money ---------- */

  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);
  // Pieces to be printed for which nobody knows the print yet. (Once the
  // parcel is out, or the order is closed, there is nothing left to ask.)
  const printsSettled = order.dispatchedAt !== null || !["new", "confirmed", "packed"].includes(order.status);
  const what = (item: Parameters<typeof pieceWords>[0]) => pieceWords({ ...item, printed: item.printed && !printsSettled });
  const noPrint = printsSettled
    ? 0
    : items.reduce((sum, item) => sum + (item.printed && !item.print ? item.quantity : 0), 0);
  const subtotal = items.reduce((sum, item) => sum + item.quantity * Number(item.unitPrice), 0);
  const delivery = Number(order.shippingFee);
  const cod = Number(order.codAmount);
  // Paid beforehand means nothing is collected on delivery. An exchange is
  // never that: its goods were paid for on the order it replaces.
  const prepaid = order.payment !== "cod" && order.exchangeOfId === null;
  // What came off the listed prices to arrive at what the customer pays.
  const discount = subtotal + delivery - (prepaid ? Number(order.total) : cod);
  // The money that comes in for this order itself: its COD, or its value
  // when it was paid beforehand.
  const paidHere = prepaid ? Number(order.total) : cod;
  // What the customer paid for the goods: on an exchange, what they paid on
  // the order it replaces. This is what a return gives back.
  const paid = order.refundBase === null ? paidHere : Number(order.refundBase);

  // The delivery company's side: what it collected and what it keeps.
  const wasDelivered =
    order.deliveredAt !== null && (order.status === "delivered" || order.status === "returned");
  const payoutLines: { label: string; value: number }[] = [];
  // (With one of our own riders, the cash they took at the door.)
  const byRider = order.riderId !== null || order.riderName !== null;
  if (wasDelivered) {
    payoutLines.push(
      byRider
        ? { label: "Cash the rider collected", value: Number(order.riderCash ?? 0) }
        : { label: "COD collected", value: cod },
    );
    payoutLines.push({
      label: byRider ? "Paid to the rider for the delivery" : "Delivery charge",
      value: -Number(order.deliveryCharge ?? 0),
    });
  }
  if (order.status === "returned") {
    payoutLines.push({ label: "Return charge", value: -Number(order.returnCharge ?? 0) });
  }
  if (order.status === "cancelled" && order.cancelFee !== null) {
    payoutLines.push({ label: "Opened-parcel charge", value: -Number(order.cancelFee) });
  }
  // Cancelled at the door: what our rider was paid for bringing it back.
  if (order.status === "cancelled" && order.riderCancelPay !== null) {
    payoutLines.push({ label: "Paid to the rider (cancelled at the door)", value: -Number(order.riderCancelPay) });
  }
  // The rider took less than the COD: how much is missing and why, or what
  // an Owner said it is.
  const missingNow = wasDelivered && byRider ? missingCash(order) : 0;
  const shortNote = !wasDelivered || !byRider
    ? null
    : missingNow >= 0.01
      ? `${money(missingNow)} less than the COD${order.riderShortReason ? `: ${shortWhy(order.riderShortReason, order.riderShortNote)}` : ""}. An Owner says on Riders what it is.`
      : shortDecided(order.riderShortDecision, order.riderShortAmount, currency);
  const payout = payoutLines.reduce((sum, line) => sum + line.value, 0);

  // A return: the customer gets back what they paid, less the part of the
  // delivery cost they cover. The order then ends as a loss of both delivery
  // trips, less what the customer covered.
  const isReturn = order.status === "returned" && wasDelivered;
  const covered = Number(order.returnFee ?? 0);
  // A return of only some pieces: the customer pays the product's price for
  // the pieces they keep, and gets back the rest of what they paid.
  const partReturn = isReturn && order.returnAmount !== null;
  const paidBack = partReturn ? Number(order.returnAmount) : paid;
  const refund = Math.max(paidBack - covered, 0);
  const firstTrip = Number(order.deliveryCharge ?? 0);
  const tripBack = Number(order.returnCharge ?? 0);
  // The same sum Reports makes for this order. (Cash that is missing, and
  // nobody said yet what it is, is taken off there too.)
  const result = paidHere - missingNow - firstTrip - tripBack - refund;
  // The refund is what was to be paid. When the rider took less, what the
  // customer really paid is looked at before it is sent. (On an exchange the
  // refund comes from the first order.)
  const refundNote =
    isReturn && order.refundBase === null && order.refundSentAt === null
      ? missingNow >= 0.01
        ? `The rider took ${money(order.riderCash)} of ${money(cod)} from the customer. An Owner says on Riders what the rest is, then the refund can be sent.`
        : order.riderShortDecision === "owes" && shortNote
          ? `${shortNote}. Check what the customer really paid before you send the refund.`
          : null
      : null;

  /* ---------- Steps ---------- */

  const stage: OrderCard["stage"] =
    order.status === "new"
      ? "new"
      : order.status === "confirmed" || order.status === "packed"
        ? "portal"
        : order.status === "shipped"
          ? "dispatched"
          : order.status === "delivered"
            ? "delivered"
            : "closed";
  const card: OrderCard = {
    id: order.id,
    number: order.number,
    name,
    customer: customer.name,
    phone: customer.phone,
    stage,
    status: order.status,
    exchangedWith: swappedWith ? orderName(swappedWith.ref, swappedWith.number) : null,
    place: [order.city, order.area].filter(Boolean).join(" · "),
    contents: items.map((item) => `${item.quantity} ${what(item)}`).join(", "),
    cod: prepaid ? "Paid" : money(cod),
    paid,
    exchangeOf: replaces ? orderName(replaces.ref, replaces.number) : null,
    missing,
    company: company?.name ?? (order.riderName ? `Rider · ${order.riderName}` : null),
    companyId: order.deliveryCompanyId,
    riderId: order.riderId,
    rider: order.riderName,
    riderCash: order.riderCash === null ? null : Number(order.riderCash),
    riderNote: order.riderFailedAt ? order.riderNote || "no reason given" : null,
    codDue: prepaid ? 0 : cod,
    paidToOffice: paidToOffice(order),
    portalAt: when(order.portalAt),
    dispatchedAt: when(order.dispatchedAt),
    deliveredAt: when(order.deliveredAt),
    deliveryCharge: order.deliveryCharge === null ? null : Number(order.deliveryCharge),
    gift: order.giftNote ? giftWords(order.giftNote, order.giftSize) : null,
    star: starWords(when(order.starredAt), order.starredByName),
    packing: {
      packedAt: order.packedAt
        ? `${when(order.packedAt)}${order.packedByName ? ` by ${order.packedByName}` : ""}`
        : null,
      holdAt: order.packHoldAt
        ? `since ${when(order.packHoldAt)}${order.packHoldByName ? ` by ${order.packHoldByName}` : ""}`
        : null,
    },
  };

  // The last stop on the road: how the order ended, if it has.
  const ending =
    order.status === "returned"
      ? { label: "Returned", note: when(order.returnedAt) ?? "", tone: "rose" as const, icon: Undo2 }
      : order.status === "cancelled"
        ? {
            label: "Cancelled",
            note: when(order.cancelledAt) ?? "",
            why: cancelWhy(order.cancelReason, order.cancelNote),
            tone: "rose" as const,
            icon: Ban,
          }
        : liveSwaps.length > 0
          ? {
              label: "Exchanged",
              note: `with ${liveSwaps.map((next) => orderName(next.ref, next.number)).join(", ")}`,
              tone: "brand" as const,
              icon: Repeat,
            }
          : { label: "Return / Exchange", note: "Not initiated", tone: null, icon: ArrowLeftRight };
  const road = [
    { label: "Created in delivery system", at: order.portalAt },
    { label: "Dispatched", at: order.dispatchedAt },
    { label: "Delivered", at: order.deliveredAt },
  ];

  /* ---------- Pieces coming back ---------- */

  const asBack = (list: typeof items): BackItem[] =>
    list.map((item) => ({
      id: item.id,
      label: `${item.name} · ${what(item)}`,
      sku: item.sku,
      quantity: item.quantity,
      state: (item.backState as BackItem["state"]) ?? null,
      when: when(item.backAt),
    }));
  // This order's own pieces come back when it was returned, refused after it
  // was sent out, or exchanged for another order.
  const ownComeBack =
    order.status === "returned" ||
    (order.status === "cancelled" && order.dispatchedAt !== null) ||
    swappedWith !== undefined;

  /* ---------- What happened, in order ---------- */

  // Who did a step: the latest line of the log for that kind of change.
  const doer = (action: string) =>
    [...logs].reverse().find((line) => line.action === action)?.userName ?? null;
  const stepAction: Record<string, string> = {
    "Created in delivery system": "order.portal",
    Dispatched: "order.dispatched",
    Delivered: "order.delivered",
  };
  // Changes that are not steps (notes, edits, refunds, pieces coming back)
  // are listed as the log has them.
  const loggedPieces = logs.some((line) => line.action.startsWith("order.item_"));
  const extras = logs.filter(
    (line) =>
      [
        "order.edited",
        "order.items",
        "order.refund",
        "order.steps_undone",
        "order.delivery_updated",
        "order.corrected",
        // (Its tickets: made, done, opened again.)
        "ticket.created",
        "ticket.solved",
        "ticket.reopened",
      ].includes(line.action) || line.action.startsWith("order.item_"),
  );
  const events: { label: string; at: Date; by: string | null }[] = [
    { label: "Order taken", at: order.createdAt, by: doer("order.created") },
    ...road
      .filter((step) => step.at !== null)
      .map((step) => ({ label: step.label, at: step.at!, by: doer(stepAction[step.label]) })),
    ...(order.returnedAt
      ? [{ label: "Return created", at: order.returnedAt, by: doer("order.returned") }]
      : []),
    ...(order.cancelledAt
      ? [{ label: "Cancelled", at: order.cancelledAt, by: doer("order.cancelled") }]
      : []),
    ...replacedBy.map((next) => ({
      label: `Exchange created: ${orderName(next.ref, next.number)}`,
      at: next.createdAt,
      by: null,
    })),
    // Pieces that came back before the log existed are worked out from the items.
    ...(loggedPieces
      ? []
      : items
          .filter((item) => item.backAt && item.backState && item.backState !== "none")
          .map((item) => ({
            label: `${item.quantity} × ${what(item)} ${item.backState === "stock" ? "received back into stock" : "received and discarded"}`,
            at: item.backAt!,
            by: null,
          }))),
    ...extras.map((line) => ({ label: line.summary, at: line.at, by: line.userName })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  // The edit pop-up, opened by the pencil beside the date and by the one on
  // the customer card. Deleting the order from it is not for staff.
  const editing = {
    orderId: order.id,
    name,
    date: dayIn(order.createdAt, timezone),
    canDelete: user.role !== "staff",
    details: {
      name: customer.name,
      phone: customer.phone ?? "",
      phone2: order.phone2 ?? "",
      country: order.country ?? "",
      city: order.city ?? "",
      area: order.area ?? "",
      street: order.street ?? "",
      cod: cod.toFixed(2),
      shippingFee: delivery.toFixed(2),
      instruction: order.instruction ?? "",
      deliveryTime: order.deliveryTime ?? "",
      pin: order.pinLocation ?? "",
      giftNote: order.giftNote ?? "",
      giftSize: order.giftSize ?? "",
    },
    // Pieces a delete could put back: those still out there for this order
    // (not what is already back, what the customer keeps, or what was
    // marked as never coming back).
    piecesOut: items
      .filter((item) => item.backState === null)
      .reduce((sum, item) => sum + item.quantity, 0),
    // Sensible only while the parcel has not left: after that the pieces are
    // with the driver or the customer.
    restockByDefault: stage === "new" || stage === "portal",
    status: order.status,
  };
  // Items can be changed until the order is closed (cancelled or returned).
  // That includes an order that was exchanged: its pieces are the ones that
  // come back, and each keeps how it was settled.
  const itemsEditable = stage !== "closed";

  const cardHead = "flex items-center gap-2.5 px-4 pt-4 pb-3";
  const detail = "grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 py-1.5 text-sm";

  return (
    <div className="space-y-4" data-order-page>
      <Fresh at={builtAt()} />
      {/* ---------- Title ---------- */}
      <div className="flex items-start gap-3">
        <BackToOrders
          back
          aria-label="Back to orders"
          title="Back to orders"
          data-back
          className={backButtonLook + " mt-1"}
        >
          <ArrowLeft className="size-5" />
        </BackToOrders>
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-3 text-2xl leading-tight font-extrabold tracking-tight">
            Order {name}
            <span className="flex items-center text-base">
              <OrderBadge
                status={order.status}
                exchanged={swappedWith !== undefined}
              />
              {replaces && <ExchangeInfo of={orderName(replaces.ref, replaces.number)} />}
              {missing > 0 && (
                <span className="ml-2" data-waiting-stock>
                  <Badge tone="amber">Waiting for stock</Badge>
                </span>
              )}
              {shopified && (
                <span
                  className="ml-2"
                  data-shopify-name
                  title="The number the customer was given in the Shopify store"
                >
                  <Badge>Shopify {shopified.name}</Badge>
                </span>
              )}
              {shopified && stillOpenAfterShopifyCancel(shopified.cancelledAt, order.status) && (
                <span
                  className="ml-2"
                  data-shopify-cancelled
                  title="The store cancelled it. Cancel it here too, or leave it if it should still go out."
                >
                  <Badge tone="red">Cancelled in Shopify</Badge>
                </span>
              )}
            </span>
          </h1>
          <p className="flex items-center text-sm text-stone-500">
            {formatDateTime(order.createdAt, timezone)}
            <EditOrder {...editing} />
            {/* Something about it to sort out: a piece that is not there, a complaint. */}
            <Link
              href={`/tickets?new=${order.id}&kind=${["delivered", "returned"].includes(order.status) ? "complaint" : "stock"}`}
              data-order-ticket-new
              className="ml-3 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
            >
              <Ticket className="size-3.5" /> Make a ticket
            </Link>
          </p>
        </div>
        {/* An Owner or the System Admin can delete the order; only the
            System Admin can set its journey straight. */}
        {editing.canDelete && (
          <div className="mt-1.5 ml-auto flex flex-wrap items-center justify-end gap-2">
            <EditOrder {...editing} only="delete" />
            {user.role === "admin" && (
            <CorrectJourney
              orderId={order.id}
              name={name}
              status={order.status}
              current={stage === "closed" ? (order.status === "returned" ? "returned" : "cancelled") : stage}
              companies={companies
                .filter((option) => option.active || option.id === order.deliveryCompanyId)
                .map((option) => ({
                  id: option.id,
                  name: option.name,
                  rate: Number(option.rate),
                  openedFee: Number(option.openedFee),
                }))}
              companyId={order.deliveryCompanyId}
              rider={order.riderId ? (order.riderName ?? "the rider") : null}
              deliveryCharge={order.deliveryCharge === null ? null : Number(order.deliveryCharge)}
              returnFee={order.returnFee === null ? null : Number(order.returnFee)}
              returnCharge={order.returnCharge === null ? null : Number(order.returnCharge)}
              cancelFee={order.cancelFee === null ? null : Number(order.cancelFee)}
              sentOut={order.dispatchedAt !== null}
              paid={paidBack}
              piecesBack={items
                .filter((item) => item.backState === "stock")
                .reduce((sum, item) => sum + item.quantity, 0)}
              exchangedWith={swappedWith ? orderName(swappedWith.ref, swappedWith.number) : null}
              exchangedId={swappedWith?.id ?? null}
              exchangedCod={swappedWith ? Number(swappedWith.codAmount) : null}
              currency={currency}
              days={{
                delivered: order.deliveredAt ? dayIn(order.deliveredAt, timezone) : "",
                returned: order.returnedAt ? dayIn(order.returnedAt, timezone) : "",
                cancelled: order.cancelledAt ? dayIn(order.cancelledAt, timezone) : "",
                today: dayIn(new Date(), timezone),
              }}
            />
            )}
          </div>
        )}
      </div>

      {replaces && (
        <p
          data-order-exchange
          className="card flex flex-wrap items-center gap-2 border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900"
        >
          <Repeat className="size-4 shrink-0" />
          This order is an exchange for{" "}
          <Link href={`/orders/${replaces.id}`} className="font-semibold underline">
            Order {orderName(replaces.ref, replaces.number)}
          </Link>
          . The customer pays the delivery charge as its COD; that stays with the delivery company.
        </p>
      )}
      {liveSwaps.length > 0 && (
        <p
          data-order-exchange
          className="card flex flex-wrap items-center gap-2 border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900"
        >
          <Repeat className="size-4 shrink-0" />
          Exchanged with{" "}
          {liveSwaps.map((next) => (
            <Link key={next.id} href={`/orders/${next.id}`} className="font-semibold underline">
              Order {orderName(next.ref, next.number)}
            </Link>
          ))}
        </p>
      )}

      {tickets.length > 0 && (
        <div className="card flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 text-sm" data-order-tickets>
          <b className="flex items-center gap-1.5">
            <Ticket className="size-4 text-brand" /> Tickets
          </b>
          {tickets.map((ticket) => (
            <Link
              key={ticket.id}
              href={`/tickets?open=${ticket.id}`}
              data-order-ticket={ticketName(ticket.number)}
              title={ticket.problem}
              className={
                "rounded px-2 py-0.5 text-xs font-semibold hover:brightness-95 " +
                (ticket.status === "solved" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900")
              }
            >
              {ticketName(ticket.number)} · {kindLabel[ticket.kind]}
              {ticket.reason ? `: ${reasonLabel[ticket.reason]}` : ""} · {statusLabel[ticket.status]}
              {ticket.assignedToName && ticket.status !== "solved" ? ` · ${ticket.assignedToName}` : ""}
            </Link>
          ))}
        </div>
      )}

      {order.status === "cancelled" && prepaid && Number(order.total) > 0 && (
        <p className="card border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          This order was paid beforehand and then cancelled: send {money(order.total)} back to the
          customer.
        </p>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="min-w-0 space-y-4">
          {/* ---------- The road ---------- */}
          <section className="card px-2 py-5" data-order-road>
            <ol className="grid grid-cols-4">
              {road.map((step, index) => {
                const done = step.at !== null;
                const nextDone = index < 2 ? road[index + 1].at !== null : ending.tone !== null;
                return (
                  <li key={step.label} className="relative px-1 text-center" data-step={done ? "done" : "todo"}>
                    <span
                      className={
                        "absolute top-4 left-1/2 h-0.5 w-full " +
                        (nextDone ? "bg-brand" : "border-t-2 border-dashed border-stone-300")
                      }
                    />
                    <span
                      className={
                        "relative mx-auto flex size-9 items-center justify-center rounded-full " +
                        (done
                          ? "bg-brand text-white"
                          : "border-2 border-stone-300 bg-white text-stone-400")
                      }
                    >
                      <Check className="size-4" strokeWidth={3} />
                    </span>
                    <span
                      className={
                        "mt-2 block text-sm leading-tight font-bold " +
                        (done ? "" : "text-stone-500")
                      }
                    >
                      {step.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-stone-500">
                      {when(step.at) ?? "Not yet"}
                    </span>
                  </li>
                );
              })}
              <li className="relative px-1 text-center" data-step={ending.tone ? "done" : "todo"}>
                <span
                  className={
                    "relative mx-auto flex size-9 items-center justify-center rounded-full " +
                    (ending.tone === "rose"
                      ? "bg-rose-600 text-white"
                      : ending.tone === "brand"
                        ? "bg-brand text-white"
                        : "border-2 border-stone-300 bg-white text-stone-400")
                  }
                >
                  <ending.icon className="size-4" />
                </span>
                <span
                  className={
                    "mt-2 block text-sm leading-tight font-bold " +
                    (ending.tone ? "" : "text-stone-500")
                  }
                >
                  {ending.label}
                </span>
                <span className="mt-0.5 block text-xs text-stone-500">{ending.note}</span>
                {"why" in ending && ending.why && (
                  <span className="mt-0.5 block text-xs font-semibold text-rose-700" data-cancel-why>
                    {ending.why}
                  </span>
                )}
              </li>
            </ol>
          </section>

          {/* ---------- Items ---------- */}
          <section className="card" data-order-items>
            <header className={cardHead}>
              <Package className="size-5 text-brand" />
              <h2 className="text-base font-bold">Order Items ({pieces})</h2>
              {itemsEditable && (
                <ItemsEditor
                  orderId={order.id}
                  name={name}
                  currency={currency}
                  cod={cod}
                  products={catalog}
                  prints={await offeredPrints()}
                  missing={Object.fromEntries(
                    [...new Set(waiting.map((one) => one.variantId))].map((variantId) => [
                      variantId,
                      waiting
                        .filter((one) => one.variantId === variantId)
                        .reduce((sum, one) => sum + one.missing, 0),
                    ]),
                  )}
                  sentOut={order.dispatchedAt !== null}
                  exchangedWith={swappedWith ? orderName(swappedWith.ref, swappedWith.number) : null}
                  lines={items.map((item) => ({
                    variantId: item.variantId,
                    quantity: item.quantity,
                    print: item.print,
                    // The product's own price keeps following its multi-piece
                    // prices: those of the day the order was taken.
                    unitPrice: item.ownPrice ? Number(item.unitPrice) : null,
                    ...(!item.ownPrice && {
                      was: {
                        variantId: item.variantId,
                        price: Number(item.unitPrice),
                        price2: item.price2 === null ? null : Number(item.price2),
                        price3: item.price3 === null ? null : Number(item.price3),
                        price4: item.price4 === null ? null : Number(item.price4),
                      },
                    }),
                  }))}
                />
              )}
            </header>
            {noPrint > 0 && (
              <p
                role="alert"
                data-no-print
                className="mx-4 mb-3 flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                <span>
                  <b>
                    The print is not chosen for {noPrint} {noPrint === 1 ? "piece" : "pieces"} of this order.
                  </b>{" "}
                  Ask the customer which one they want, then set it with Edit items.
                </span>
              </p>
            )}
            {missing > 0 && (
              <p
                role="alert"
                data-not-in-stock
                className="mx-4 mb-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                <span>
                  <b>
                    {missing} {missing === 1 ? "piece of this order is" : "pieces of this order are"}{" "}
                    not in stock.
                  </b>{" "}
                  The order was taken anyway. Send it out once the stock has come in and is added
                  to the product.
                </span>
              </p>
            )}
            <div className="overflow-x-auto px-4 pb-4">
              <table className="m-cards max-md:min-w-0 w-full min-w-[34rem] text-sm tabular-nums">
                <thead>
                  <tr>
                    <th className="th rounded-l-lg">Product</th>
                    <th className="th">Color</th>
                    <th className="th">Size</th>
                    <th className="th text-center">Qty</th>
                    <th className="th text-right">Unit Price</th>
                    <th className="th rounded-r-lg text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td data-main className="td">
                        <span className="flex items-center gap-3">
                          <span className="size-11 shrink-0 overflow-hidden rounded-lg border border-stone-200 bg-stone-100">
                            {item.photo && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={item.photo} alt="" className="size-full object-cover" />
                            )}
                          </span>
                          <span className="min-w-0">
                            <Link
                              href={`/inventory/${item.productId}`}
                              className="block font-semibold hover:text-brand hover:underline"
                            >
                              {item.name}
                            </Link>
                            <span className="block text-xs text-stone-500">{item.sku}</span>
                            {item.print ? (
                              <span data-item-print className="mt-1 flex items-center gap-1.5 text-xs font-bold">
                                {item.printUrl && (
                                  <PrintMark url={item.printUrl} color={item.color} className="h-9 w-8" />
                                )}
                                {item.print === NO_PRINT ? "No print" : `Print: ${item.print}`}
                              </span>
                            ) : (
                              item.printed &&
                              !printsSettled && (
                                <span
                                  data-item-no-print
                                  className="mt-0.5 inline-block rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-semibold text-rose-800"
                                >
                                  Print not chosen
                                </span>
                              )
                            )}
                            {missingOf(item.id) > 0 && (
                              <span
                                data-item-missing
                                className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900"
                              >
                                {missingOf(item.id) === item.quantity
                                  ? "Not in stock"
                                  : `${missingOf(item.id)} of ${item.quantity} not in stock`}
                              </span>
                            )}
                          </span>
                        </span>
                      </td>
                      <td data-label="Color" className="td whitespace-nowrap">
                        <span className="flex items-center gap-2">
                          <span
                            className="size-3.5 shrink-0 rounded-full border border-stone-300"
                            style={{ backgroundColor: colorDot(item.color) }}
                          />
                          {item.color ?? "—"}
                        </span>
                      </td>
                      <td data-label="Size" className="td">{item.size ?? "—"}</td>
                      <td data-label="Qty" className="td text-center">{item.quantity}</td>
                      <td data-label="Unit Price" className="td text-right">{money(item.unitPrice)}</td>
                      <td data-label="Total" className="td text-right font-bold">
                        {money(item.quantity * Number(item.unitPrice))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {ownComeBack && (
            <ItemsBack
              canFix={user.role !== "staff"}
              title="Items coming back"
              subtitle="Mark each piece once it is back in your hands. Stock only changes then."
              items={asBack(items)}
            />
          )}
          {replaces && oldItems.length > 0 && (
            <ItemsBack
              canFix={user.role !== "staff"}
              title={`Old items from Order ${orderName(replaces.ref, replaces.number)}`}
              subtitle="The pieces the customer hands back to the driver. Mark each one once it reaches you."
              items={asBack(oldItems.map((item) => ({ ...item, printed: false })))}
            />
          )}
          {earlierItems.length > 0 && (
            <ItemsBack
              canFix={user.role !== "staff"}
              title="Items coming back from earlier orders"
              subtitle="Pieces the customer had kept from the orders before, sent back now. Mark each one once it reaches you."
              items={earlierItems.map((item) => ({
                id: item.id,
                label: `${item.name} · ${what({ ...item, printed: false })} (Order ${orderName(item.ref, item.number)})`,
                sku: item.sku,
                quantity: item.quantity,
                state: (item.backState as BackItem["state"]) ?? null,
                when: when(item.backAt),
              }))}
            />
          )}

          <div className="grid items-start gap-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            {/* ---------- Timeline ---------- */}
            <section className="card" data-order-timeline>
              <header className={cardHead}>
                <Clock className="size-5 text-brand" />
                <h2 className="text-base font-bold">Activity Timeline</h2>
              </header>
              <ol className="px-4 pb-4">
                {events.map((event, index) => (
                  <li key={index} className="relative flex gap-3 pb-4 last:pb-0">
                    {index < events.length - 1 && (
                      <span className="absolute top-5 left-[9px] h-full w-0.5 bg-brand-200" />
                    )}
                    <span className="relative mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-white">
                      <Check className="size-3" strokeWidth={3.5} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm leading-tight font-bold">{event.label}</span>
                      <span className="block text-xs text-stone-500">
                        {formatDateTime(event.at, timezone)}
                        {event.by && <span data-by> · by {event.by}</span>}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </section>

            {/* ---------- Notes ---------- */}
            <section className="card" data-order-notes>
              <header className={cardHead}>
                <NotebookPen className="size-5 text-brand" />
                <h2 className="text-base font-bold">Update Order / Notes</h2>
              </header>
              {/* Like the replies on a ticket: every note stays, oldest
                  first, with who wrote it and when. */}
              {notes.length > 0 && (
                <ol className="space-y-2 px-4 pb-3" data-note-list>
                  {notes.map((note) => (
                    <li key={note.id} className="rounded-lg bg-stone-50 px-3 py-2 text-sm">
                      <p className="break-words whitespace-pre-wrap">{note.body}</p>
                      <p className="mt-1 text-xs text-stone-500" data-note-by>
                        <b className="font-semibold text-stone-700">{note.userName}</b> ·{" "}
                        {formatDateTime(note.createdAt, timezone)}
                        {note.forRider && (
                          <span className="ml-1.5 rounded bg-orange-100 px-1.5 py-px text-[0.65rem] font-semibold text-orange-800">
                            With the rider
                          </span>
                        )}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
              <ActionForm
                action={addOrderNote.bind(null, order.id)}
                submit="Add Note"
                working="Adding…"
                className="space-y-3 px-4 pb-4"
                submitClassName="btn-secondary border-brand-200 bg-brand-100 text-brand"
              >
                <textarea
                  name="note"
                  rows={2}
                  required
                  aria-label="Note"
                  placeholder="Add a note, update, or internal remark…"
                  className="input resize-y"
                />
              </ActionForm>
            </section>
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          {/* ---------- Who delivers it ---------- */}
          {(() => {
            const rider = !company && order.riderName ? order.riderName : null;
            const waiting = ["new", "confirmed", "packed"].includes(order.status);
            if (!company && !rider && !waiting) return null;
            const tone = company
              ? "border-sky-200 bg-sky-100 text-sky-950"
              : rider
                ? "border-violet-200 bg-violet-100 text-violet-950"
                : "border-amber-200 bg-amber-50 text-amber-950";
            const Icon = rider ? Bike : Truck;
            return (
              <section
                data-delivery-with={company ? "company" : rider ? "rider" : "none"}
                className={"flex items-center gap-3 rounded-xl border px-4 py-3 shadow-sm " + tone}
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white/70">
                  <Icon className="size-5" />
                </span>
                <p className="min-w-0 text-sm leading-tight">
                  <span className="block text-xs font-semibold uppercase opacity-70">Delivery with</span>
                  <b className="block truncate text-base">
                    {company ? company.name : rider ? `Rider · ${rider}` : "Not assigned yet"}
                  </b>
                </p>
              </section>
            );
          })()}
          <OutcomeActions
            order={card}
            currency={currency}
            companies={companies
              .filter((option) => option.active || option.id === order.deliveryCompanyId)
              .map((option) => ({
                id: option.id,
                name: option.name,
                rate: Number(option.rate),
                openedFee: Number(option.openedFee),
              }))}
          />

          {/* ---------- Customer ---------- */}
          <section className="card" data-order-side>
            <header className={cardHead}>
              <UserRound className="size-5 text-brand" />
              <h2 className="text-base font-bold">Customer &amp; Shipping Details</h2>
              <span className="ml-auto">
                <EditOrder {...editing} label="Edit customer and shipping details" />
              </span>
            </header>
            <dl className="px-4 pb-4">
              <div className={detail}>
                <dt className="text-stone-500">Receiver</dt>
                <dd className="font-bold">{customer.name}</dd>
              </div>
              <div className={detail}>
                <dt className="text-stone-500">Mobile</dt>
                <dd>
                  {customer.phone ?? "—"}
                  {order.phone2 && <span className="block text-stone-600">{order.phone2}</span>}
                </dd>
              </div>
              <div className={detail}>
                <dt className="text-stone-500">Address</dt>
                <dd>
                  {[order.street, order.area, order.city, order.country]
                    .filter(Boolean)
                    .join(", ") ||
                    order.shippingAddress ||
                    "—"}
                </dd>
              </div>
              <div className={detail}>
                <dt className="text-stone-500">Shipper Ref</dt>
                <dd>{order.trackingNumber ?? "—"}</dd>
              </div>
              <div className={detail}>
                <dt className="text-stone-500">COD</dt>
                <dd>{prepaid ? "Already paid — nothing to collect" : money(cod)}</dd>
              </div>
              {order.instruction && (
                <div className={detail}>
                  <dt className="text-stone-500">Instruction</dt>
                  <dd>{order.instruction}</dd>
                </div>
              )}
              {/* When the customer wants it: always there, so it can be typed here. */}
              <div className={detail} data-order-delivery-time>
                <dt className="text-stone-500">Customer&apos;s delivery time</dt>
                <dd>
                  {order.deliveryTime ? (
                    <span className="font-semibold">{order.deliveryTime}</span>
                  ) : (
                    <span className="text-stone-400">—</span>
                  )}
                  <EditDeliveryTime orderId={order.id} name={name} deliveryTime={order.deliveryTime} />
                </dd>
              </div>
              {/* The place the customer sent on WhatsApp: always there, so it can be pasted here. */}
              <div className={detail} data-order-pin>
                <dt className="text-stone-500">Pin location</dt>
                <dd>
                  <PinLocation
                    orderId={order.id}
                    name={name}
                    pin={order.pinLocation}
                    exact={order.pinLat !== null && order.pinLon !== null ? { lat: order.pinLat, lon: order.pinLon } : null}
                  />
                </dd>
              </div>
              {order.giftNote && (
                <div className={detail} data-order-gift>
                  <dt className="text-stone-500">Gift</dt>
                  <dd className="flex items-center gap-1.5 font-semibold text-pink-700">
                    <Gift className="size-4 shrink-0" /> {giftWords(order.giftNote, order.giftSize)}
                  </dd>
                </div>
              )}
              {company && (
                <div className={detail}>
                  <dt className="text-stone-500">Delivery by</dt>
                  <dd>{company.name}</dd>
                </div>
              )}
              {(order.ownAwbAt || (order.riderId && ["new", "confirmed", "packed", "shipped"].includes(order.status))) && (
                <div className={detail} data-order-own-awb={order.ownAwbAt ? "printed" : "missing"}>
                  <dt className="text-stone-500">Our AWB</dt>
                  <dd>
                    {order.ownAwbAt ? (
                      <>
                        <span className="font-semibold text-emerald-700">Printed</span> {when(order.ownAwbAt)}
                        {order.ownAwbByName ? ` by ${order.ownAwbByName}` : ""}
                      </>
                    ) : (
                      <span className="text-stone-600">Not printed yet</span>
                    )}
                  </dd>
                </div>
              )}
              {(order.packedAt || (order.packHoldAt && !order.dispatchedAt)) && (
                <div className={detail} data-order-packing={order.packedAt ? "packed" : "hold"}>
                  <dt className="text-stone-500">Packing</dt>
                  <dd>
                    {order.packedAt ? (
                      <>
                        <span className="font-semibold text-emerald-700">Packed</span> {card.packing?.packedAt}
                      </>
                    ) : (
                      <>
                        <span className="font-semibold text-amber-700">On hold for packing</span>{" "}
                        {card.packing?.holdAt}
                      </>
                    )}
                  </dd>
                </div>
              )}
              {!company && order.riderName && (
                <div className={detail} data-order-rider>
                  <dt className="text-stone-500">Delivery by</dt>
                  <dd>
                    Rider · {order.riderName}
                    {order.riderFailedAt && (
                      <span className="mt-0.5 block text-xs font-semibold text-rose-700">
                        Could not deliver ({when(order.riderFailedAt)}): {order.riderNote || "no reason given"}
                      </span>
                    )}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {/* ---------- Summary ---------- */}
          <section className="card" data-order-summary>
            <header className={cardHead}>
              <ReceiptText className="size-5 text-brand" />
              <h2 className="text-base font-bold">Order Summary</h2>
            </header>
            <dl className="px-4 pb-4 text-sm tabular-nums">
              <div className="flex justify-between border-b border-stone-100 py-2">
                <dt>
                  Subtotal ({pieces} {pieces === 1 ? "item" : "items"})
                </dt>
                <dd>{money(subtotal)}</dd>
              </div>
              <div className="flex justify-between border-b border-stone-100 py-2">
                <dt>Delivery</dt>
                <dd>{money(delivery)}</dd>
              </div>
              {prepaid ? (
                <>
                  {discount > 0.004 && (
                    <div className="flex justify-between border-b border-stone-100 py-2">
                      <dt>Discount</dt>
                      <dd className="font-semibold text-emerald-700">− {money(discount)}</dd>
                    </div>
                  )}
                  <div className="flex justify-between py-2">
                    <dt>Paid before delivery</dt>
                    <dd className="font-semibold text-emerald-700">− {money(order.total)}</dd>
                  </div>
                </>
              ) : replaces && discount > 0.004 ? (
                // On an exchange the pieces were paid for on the first order;
                // only the delivery charge is collected this time.
                <div className="flex justify-between gap-3 py-2" data-paid-before>
                  <dt>
                    Collected on original order{" "}
                    <Link href={`/orders/${replaces.id}`} className="font-semibold text-brand underline">
                      {orderName(replaces.ref, replaces.number)}
                    </Link>
                    {/* The pieces at today's prices come off here; what the
                        customer really paid back then can differ. */}
                    {order.refundBase !== null &&
                      Math.abs(Number(order.refundBase) - discount) > 0.004 && (
                        <span className="block text-xs text-stone-500">
                          The customer paid {money(order.refundBase)} there.
                        </span>
                      )}
                  </dt>
                  <dd className="shrink-0 font-semibold text-emerald-700">− {money(discount)}</dd>
                </div>
              ) : discount > 0.004 ? (
                <div className="flex justify-between py-2">
                  <dt>Discount</dt>
                  <dd className="font-semibold text-emerald-700">− {money(discount)}</dd>
                </div>
              ) : discount < -0.004 ? (
                <div className="flex justify-between py-2">
                  <dt>Extra</dt>
                  <dd className="font-semibold">+ {money(-discount)}</dd>
                </div>
              ) : null}
              <div className="mt-1 flex items-center justify-between rounded-lg bg-brand-100 px-3 py-2.5 text-base font-extrabold text-brand-700">
                <dt>
                  Total (COD)
                  {replaces && (
                    <span className="block text-xs font-semibold">delivery charge only</span>
                  )}
                </dt>
                <dd>{money(cod)}</dd>
              </div>
            </dl>
          </section>

          {/* ---------- Payout ---------- */}
          {payoutLines.length > 0 && (
            <section className="card" data-order-payout>
              <header className={cardHead}>
                <Wallet className="size-5 text-brand" />
                <div>
                  <h2 className="text-base font-bold">{byRider ? "Rider Cash" : "Delivery Company Payout"}</h2>
                  <p className="text-xs text-stone-600">
                    {byRider
                      ? `${order.riderName ?? "The rider"} collects the cash and hands it over to the office.`
                      : `${company?.name ?? "The delivery company"} collects the money and keeps its charges.`}
                  </p>
                </div>
              </header>
              <dl className="px-4 pb-4 text-sm tabular-nums">
                {payoutLines.map((line) => (
                  <div key={line.label} className="flex justify-between border-b border-stone-100 py-2">
                    <dt>{line.label}</dt>
                    <dd>
                      {line.value < 0 ? "− " : ""}
                      {money(Math.abs(line.value))}
                    </dd>
                  </div>
                ))}
                <div
                  className={
                    "mt-1 flex items-center justify-between rounded-lg px-3 py-2.5 text-base font-extrabold " +
                    (payout < -0.004
                      ? "bg-rose-100 text-rose-700"
                      : "bg-emerald-100 text-emerald-700")
                  }
                >
                  <dt>{payout < -0.004 ? "Comes off your payout" : "You receive"}</dt>
                  <dd>{money(Math.abs(payout))}</dd>
                </div>
              </dl>
              {shortNote && (
                <div className={"-mt-2 px-4 pb-4 text-xs " + (missingNow >= 0.01 ? "font-semibold text-rose-700" : "text-stone-600")}>
                  <span data-order-short>{shortNote}</span>
                  {manages(user.role) &&
                    missingNow < 0.01 &&
                    (order.riderShortDecision === "paid" || order.riderShortDecision === "owes") && (
                      <AskShortAgain
                        orderId={order.id}
                        name={name}
                        rider={order.riderName ?? "The rider"}
                        amount={money(order.riderShortAmount)}
                        was={order.riderShortDecision}
                      />
                    )}
                </div>
              )}
            </section>
          )}

          {/* ---------- Return: the refund and what it cost ---------- */}
          {isReturn && (
            <section className="card" data-order-return>
              <header className={cardHead}>
                <Undo2 className="size-5 text-brand" />
                <div>
                  <h2 className="text-base font-bold">Return Settlement</h2>
                  <p className="text-xs text-stone-600">
                    What goes back to the customer, and what this return cost you.
                  </p>
                </div>
              </header>
              <dl className="px-4 pb-4 text-sm tabular-nums">
                <p className="pb-1 text-xs font-bold text-stone-500 uppercase">Customer refund</p>
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>
                    Customer paid
                    {replaces && order.refundBase !== null && (
                      <span className="block text-xs text-stone-500">
                        on Order {orderName(replaces.ref, replaces.number)}
                      </span>
                    )}
                  </dt>
                  <dd>{money(paid)}</dd>
                </div>
                {partReturn && (
                  <div
                    data-return-part
                    className="flex justify-between border-b border-stone-100 py-2"
                  >
                    <dt>
                      What they keep
                      <span className="block text-xs text-stone-500">
                        the items kept, at the price for that many pieces on the day of the order
                        {delivery > 0 ? `, and the ${money(delivery)} delivery they were charged` : ""}
                      </span>
                    </dt>
                    <dd className="shrink-0 pl-3 whitespace-nowrap">− {money(paid - paidBack)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>
                    Delivery cost they cover
                    <span className="block text-xs text-stone-500">
                      {tripBack - covered > 0.004
                        ? `of the ${money(tripBack)} return charge; you pay the other ${money(tripBack - covered)}`
                        : `the whole ${money(tripBack)} return charge`}
                    </span>
                  </dt>
                  <dd className="shrink-0 pl-3 whitespace-nowrap">− {money(covered)}</dd>
                </div>
                {refundNote && (
                  <p className="pt-2 text-xs font-semibold text-rose-700" data-refund-short>
                    {refundNote}
                  </p>
                )}
                <div className="mt-1 rounded-lg bg-brand-100 px-3 py-2.5 text-brand-700">
                  <div className="flex items-center justify-between text-base font-extrabold">
                    <dt>Refund by bank transfer</dt>
                    <dd data-refund>{money(refund)}</dd>
                  </div>
                  <RefundSent
                    orderId={order.id}
                    sentAt={when(order.refundSentAt)}
                    amount={money(refund)}
                  />
                </div>

                <p className="pt-4 pb-1 text-xs font-bold text-stone-500 uppercase">
                  What this order came to
                </p>
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>{prepaid ? "Paid before delivery" : "COD collected"}</dt>
                  <dd>+ {money(paidHere)}</dd>
                </div>
                {missingNow >= 0.01 && (
                  <div className="flex justify-between border-b border-stone-100 py-2" data-result-missing>
                    <dt>Cash missing, not decided yet</dt>
                    <dd>− {money(missingNow)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>Delivery charge (to the customer)</dt>
                  <dd>− {money(firstTrip)}</dd>
                </div>
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>Return charge (back to you)</dt>
                  <dd>− {money(tripBack)}</dd>
                </div>
                <div className="flex justify-between border-b border-stone-100 py-2">
                  <dt>Refund to the customer</dt>
                  <dd>− {money(refund)}</dd>
                </div>
                <div
                  data-order-result
                  className={
                    "mt-1 flex items-center justify-between rounded-lg px-3 py-2.5 text-base font-extrabold " +
                    (result < -0.004 ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700")
                  }
                >
                  <dt>{result < -0.004 ? "Loss on this order" : "Result of this order"}</dt>
                  <dd>{money(Math.abs(result))}</dd>
                </div>
                <p className="mt-2 text-xs text-stone-500">
                  This is the figure Reports counts for this order.
                  {replaces &&
                    ` The goods were paid for on Order ${orderName(replaces.ref, replaces.number)}, which keeps that money.`}
                </p>
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
