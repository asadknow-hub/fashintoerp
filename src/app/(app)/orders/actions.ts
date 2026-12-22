"use server";

import { type AnyColumn, and, count, eq, gt, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { pagesChanged } from "@/lib/changed";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import {
  conversations,
  customers,
  deliveryCompanies,
  deliveryReceiptLines,
  deliveryReceipts,
  orderItems,
  orderNotes,
  orders,
  prints,
  products,
  shipperRefClaims,
  users,
  variants,
} from "@/db/schema";
import { audit, orderSubject } from "@/lib/audit";
import { missingCash, noShort, shortAfterCash } from "@/lib/rider-short";
import { riderColours, ridersToChoose } from "@/lib/riders";
import { requireDesk, requireUser } from "@/lib/auth";
import { manages } from "@/lib/roles";
import {
  amount,
  cleanPhone,
  localPhone,
  digitsApart,
  formatDateTime,
  formatDate,
  formatMoney,
  isUuid,
  likeTerm,
  nameLikeness,
  optional,
  orderName,
  phoneCore,
  pieceWords,
  samePhone,
  text,
  upTo,
  variantLabel,
} from "@/lib/format";
import {
  type HeldPiece,
  keptCost,
  paidForPicked,
  pickedAll,
  pickedSaid,
  picksFit,
  piecesOf,
  piecesPicked,
  readPicked,
} from "@/lib/held";
import {
  deliveryFeePaid,
  forgetKept,
  heldPieces,
  markComingBack,
  paidOnFirstOrderIs,
  paidOnThisOrderWillBe,
  releasePieces,
  undoExchange,
} from "@/lib/held-pieces";
import { GIFT_SIZES, giftWords } from "@/lib/gift";
import { printToChoose } from "@/lib/awb";
import { NO_PRINT } from "@/lib/prints-look";
import { type PrintPiece, samePieces } from "@/lib/same-pieces";
import { cancelWhy, isCancelReason } from "@/lib/cancel-words";
import { cancelOpen, inStockOrder, liveExchange, notInExport } from "@/lib/order-close";
import { nextRefNumber } from "@/lib/order-ref";
import { getPrefs } from "@/lib/settings";
import { changeStock, piecesShort, StockError } from "@/lib/stock";
import { pinOf } from "@/lib/pin";
import { type PinAddress, pinAddress } from "@/lib/pin-address";
import type { Tx } from "@/db";

// A pop-up was saved after someone else had changed the order under it.
// "Stop orders at zero" is on for the product: what Staff are told when an
// order asks for more of a size and color than there is.
type Sized = { name: string; size: string | null; color: string | null };
// (Its size and color only: stock is not kept by print.)
const sizeOf = (item: Sized) => `${item.name} · ${variantLabel({ size: item.size, color: item.color })}`;
const outOfStock = (item: Sized, left: number) =>
  `Out of stock: ${sizeOf(item)} has ${left > 0 ? `only ${left}` : "none"} left. ` +
  "Orders for this product stop at zero: lower the quantity, pick another size or color, or ask an Owner.";

class StaleError extends StockError {
  constructor(message?: string) {
    super(
      message ??
        "Someone else changed this order a moment ago. Close this, check the order, and try again.",
    );
  }
}

// The database refuses a second order with the same FO number.
const isDuplicate = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: string }).code === "23505" ||
    (err as { cause?: { code?: string } }).cause?.code === "23505");

// "fo 002" and "FO002" are the same reference.
const cleanRef = (value: string) => value.toUpperCase().replace(/\s+/g, "").slice(0, 40);

// Today's date where the business is, as 2026-11-27.
const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

// A day picked in a form: empty, or a real day that is not in the future.
function readDay(form: FormData, field: string, what: string, timezone: string) {
  const typed = text(form, field);
  if (typed === "") return { date: null };
  const real =
    /^\d{4}-\d{2}-\d{2}$/.test(typed) &&
    new Date(typed + "T00:00:00Z").toISOString().slice(0, 10) === typed;
  if (!real) return { error: `Choose a real ${what}.` };
  if (typed > todayIn(timezone)) return { error: `The ${what} can't be in the future.` };
  return { date: typed };
}

// A date picked for an order: empty, or a real day that is not in the future.
function readOrderDate(form: FormData, timezone: string) {
  const typed = text(form, "orderDate");
  if (typed === "") return { date: null };
  const real =
    /^\d{4}-\d{2}-\d{2}$/.test(typed) &&
    new Date(typed + "T00:00:00Z").toISOString().slice(0, 10) === typed;
  if (!real) return { error: "Choose a real order date." };
  if (typed > todayIn(timezone)) return { error: "The order date can't be in the future." };
  return { date: typed };
}


// An order was recorded as delivered and then "exchanged", but in truth the
// customer never kept it (they sent the parcel back at the door and ordered
// again). The order made as its exchange becomes an order of its own:
// nothing comes back for it from this one any more, and this one is a plain
// delivered order again, ready to be corrected. Pieces already received back
// stay as they were settled. Answers the names of the orders set free.
async function separateExchange(tx: Tx, orderId: string) {
  const next = await tx
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      payment: orders.payment,
      codAmount: orders.codAmount,
      total: orders.total,
    })
    .from(orders)
    .where(and(eq(orders.exchangeOfId, orderId), ne(orders.status, "cancelled")))
    .orderBy(orders.createdAt, orders.id)
    .for("update");
  const freed: { id: string; name: string; cod: string }[] = [];
  for (const one of next) {
    const name = orderName(one.ref, one.number);
    // What happened after it hangs on it being an exchange.
    if (one.status === "returned") {
      throw new StockError(`Order ${name} was returned. Correct that order first.`);
    }
    const again = await liveExchange(tx, one.id);
    if (again) {
      throw new StockError(`Order ${name} was itself exchanged with ${again}. Correct that order first.`);
    }
    await undoExchange(tx, one.id, orderId);
    // What already came back for it stays settled, as pieces of the order
    // they are on and of nothing else.
    await tx
      .update(orderItems)
      .set({ backFor: null, backReturn: false })
      .where(and(eq(orderItems.backFor, one.id), eq(orderItems.backReturn, false)));
    await tx.update(orders).set({ exchangeOfId: null, refundBase: null }).where(eq(orders.id, one.id));
    // A cancelled exchange of it carried what was paid on the first order:
    // from now on that is what is paid on this one.
    await tx
      .update(orders)
      .set({ refundBase: one.payment === "cod" ? one.codAmount : one.total })
      .where(eq(orders.exchangeOfId, one.id));
    freed.push({ id: one.id, name, cod: one.payment === "cod" ? one.codAmount : "0.00" });
  }
  return freed;
}

// An FO number is its number: FO46 and FO046 are the same one, however many
// zeros are typed in front. The orders that already carry `ref`.
const refDigits = (ref: string) => /^FO(\d{1,12})$/.exec(ref)?.[1];
const sameRef = (ref: string) => {
  const digits = refDigits(ref);
  return digits === undefined
    ? sql`upper(${orders.trackingNumber}) = ${ref}`
    : sql`(
        upper(${orders.trackingNumber}) = ${ref}
        or (
          ${orders.trackingNumber} ~* '^FO[0-9]{1,12}$'
          and substring(${orders.trackingNumber} from 3)::numeric = ${digits}::numeric
        )
      )`;
};


// One shipper ref belongs to one order. Taking a lock on the ref first means
// two people saving the same one at the same moment can't both get through.
async function refuseUsedRef(tx: Tx, ref: string, exceptOrderId?: string) {
  const digits = refDigits(ref);
  // The lock is on the number itself, so two spellings of it share one.
  const lockOn = digits === undefined ? ref : `FO${BigInt(digits)}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockOn}))`);
  const [taken] = await tx
    .select({ id: orders.id, ref: orders.trackingNumber })
    .from(orders)
    .where(and(sameRef(ref), exceptOrderId ? ne(orders.id, exceptOrderId) : undefined))
    .limit(1);
  if (taken) {
    const saved = (taken.ref ?? "").toUpperCase();
    throw new StockError(
      `${ref} is already used on another order` + (saved && saved !== ref ? ` (as ${saved}).` : "."),
    );
  }
}

type Line = {
  variantId: string;
  quantity: number;
  unitPrice: string;
  discount: string;
  // The print chosen for it, on a product that is printed to order.
  print: string | null;
};
const lineTotal = (line: Line) =>
  line.quantity * Number(line.unitPrice) - Number(line.discount);

// The product's prices for several pieces as they are when a line is put on
// an order, kept on the line: a return is worked out at these, whatever the
// product costs later. A line with a price typed by hand is outside them.
type PriceList = { price: string; price2: string | null; price3: string | null; price4: string | null };
function pricesThatDay(line: Line, list: PriceList | undefined) {
  const ownPrice = !list || Math.abs(Number(line.unitPrice) - Number(list.price)) > 0.004;
  return {
    ownPrice,
    price2: ownPrice ? null : list.price2,
    price3: ownPrice ? null : list.price3,
    price4: ownPrice ? null : list.price4,
  };
}

function readLines(form: FormData): Line[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text(form, "items"));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const merged = new Map<string, Line>();
  for (const item of raw) {
    const variantId = String(item?.variantId ?? "");
    const quantity = Number(item?.quantity);
    const price = Number(item?.unitPrice);
    if (!isUuid(variantId)) return null;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) return null;
    if (!Number.isFinite(price) || price < 0 || price > 99_999_999) return null;
    // A multi-piece price takes some off the line; never more than the line.
    const discount = Number(item?.discount ?? 0);
    if (!Number.isFinite(discount) || discount < 0 || discount > quantity * price + 0.005) {
      return null;
    }
    const print = upTo(60, String(item?.print ?? "")) || null;
    // The same item twice at the same price is one line; at different
    // prices (one of them a gift, say), or with another print, it stays two.
    const key = `${variantId}|${price.toFixed(2)}|${print ?? ""}`;
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += quantity;
      existing.discount = (Number(existing.discount) + discount).toFixed(2);
    } else {
      merged.set(key, {
        variantId,
        quantity,
        unitPrice: price.toFixed(2),
        discount: discount.toFixed(2),
        print,
      });
    }
  }
  return [...merged.values()];
}

// The prints on the lines, set right against the products and the list of
// prints: a print has to be one that is offered (or, on an order that is
// edited, one that was on it already), and a product that is printed to order
// has to have one.
async function checkPrints(
  tx: Tx,
  lines: Line[],
  found: { id: string; name: string; size: string | null; color: string | null; printed: boolean }[],
  before: { variantId: string; print: string | null }[] | null,
  // "No print" may be chosen: on an order there is, and on an exchange (the
  // piece that comes back may have been sold plain).
  plain = before !== null,
) {
  if (!lines.some((line) => line.print) && !found.some((item) => item.printed)) return;
  const offered = await tx.select({ name: prints.name, active: prints.active }).from(prints);
  const known = new Set([
    ...offered.filter((one) => one.active).map((one) => one.name),
    ...(plain ? [NO_PRINT] : []),
    ...(before ?? []).flatMap((one) => one.print ?? []),
  ]);
  for (const line of lines) {
    const item = found.find((one) => one.id === line.variantId);
    if (!item) continue;
    // A product whose customers no longer choose: a print that was chosen
    // stays, also when the size is changed. None is asked for.
    if (!item.printed) {
      if (line.print && !known.has(line.print)) line.print = null;
      continue;
    }
    if (line.print && !known.has(line.print)) {
      throw new StockError(`The ${line.print} print is no longer offered. Pick another one for ${sizeOf(item)}.`);
    }
    // An order that came in without its print (from the online store) can
    // have its other items changed before the customer has been asked. A
    // print that was there is never dropped by a screen that didn't send it.
    if (!line.print && !before?.some((one) => one.variantId === line.variantId && !one.print)) {
      throw new StockError(`Choose the print for ${sizeOf(item)}.`);
    }
  }
}

// "Add a gift": what it is, and its size when it has one. Nothing when the
// box is not ticked.
function readGift(
  form: FormData,
  ticked = form.get("gift") === "1",
): { note: string | null; size: string | null } | { error: string } {
  if (!ticked) return { note: null, size: null };
  const note = upTo(120, text(form, "giftNote").replace(/\s+/g, " "));
  const size = text(form, "giftSize").toUpperCase();
  if (!note) return { error: "Write what the gift is, or untick \"Add a gift\"." };
  if (size && !(GIFT_SIZES as readonly string[]).includes(size)) return { error: "Choose the gift's size from the list." };
  return { note, size: size || null };
}

export async function createOrder(
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const gift = readGift(form);
  if ("error" in gift) return { error: gift.error };
  const name = upTo(120, text(form, "name"));
  const phone = localPhone(text(form, "phone")) || null;
  const phone2 = secondPhone(text(form, "phone2")) || null;
  const country = upTo(80, text(form, "country")) || null;
  const city = upTo(80, text(form, "city")) || null;
  const area = upTo(80, text(form, "area")) || null;
  const street = upTo(300, text(form, "street")) || null;
  const shippingFee = amount(form, "shippingFee");
  const codTyped = text(form, "cod");
  const codAmount = amount(form, "cod");
  const conversationId = text(form, "conversationId");
  const lines = readLines(form);
  const shipperRef = cleanRef(text(form, "shipperRef")) || null;
  // Set when this order replaces an earlier one (an exchange).
  const exchangeOf = text(form, "exchangeOf");
  if (exchangeOf && !isUuid(exchangeOf)) return { error: "The order being exchanged was not found." };
  // On an exchange: which pieces of the earlier order the customer sends back.
  const backTyped = exchangeOf ? text(form, "exchangeBack") : "";
  const backPicks = backTyped === "" ? null : readPicked(backTyped);
  if (backTyped !== "" && (!backPicks || backPicks.size === 0)) {
    return { error: "Tick the items the customer is sending back for this exchange." };
  }
  const { timezone } = await getPrefs();
  const picked = readOrderDate(form, timezone);

  if (!name) return { error: "Enter the receiver's name." };
  if (!phone) return { error: "Enter the receiver's mobile number." };
  if (!country || !city || !area) return { error: "Choose the country, city and area." };
  if (!lines) return { error: "Something is wrong with the items. Please re-add them." };
  if (lines.length === 0) return { error: "Add at least one item." };
  if (shippingFee === null) return { error: "Delivery must be a number." };
  if (codTyped === "" || codAmount === null) return { error: "Enter the COD amount (0 if already paid)." };
  // The FO number is how the business knows an order, so every order has one.
  if (!shipperRef) return { error: "Enter the FO number." };
  if (!/^FO\d{1,12}$/.test(shipperRef)) {
    return { error: "The FO number is FO followed by its number." };
  }
  if ("error" in picked) return { error: picked.error };
  // The place the customer sent on WhatsApp, when it was pasted.
  const pin = await pinOf(form.get("pin"));
  if ("error" in pin) return { error: pin.error };
  // An order dated today is saved with this moment; an earlier day keeps
  // the time of day it was typed in.
  const createdAt =
    picked.date && picked.date !== todayIn(timezone)
      ? sql<Date>`((${picked.date}::date + (now() at time zone ${timezone})::time) at time zone ${timezone})`
      : undefined;

  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  const total = subtotal + Number(shippingFee);
  // Nothing to collect on delivery means it was paid already. Not on an
  // exchange though: there the goods were paid for on the first order, and a
  // COD of zero means the business covers the delivery charge.
  const payment = Number(codAmount) > 0 || exchangeOf ? "cod" : "prepaid";
  const where = { country, city, area, address: street };

  let orderId: string;
  // Pieces the order was taken for although they were not in stock.
  const notInStock: string[] = [];
  // On an exchange: the pieces of the earlier order that come back.
  let exchangeBack = "";
  try {
    orderId = await db.transaction(async (tx) => {
      await refuseUsedRef(tx, shipperRef);
      // An exchange goes out with the same delivery company as the order
      // it replaces, unless another one is picked later.
      let exchangeCompany: string | null = null;
      let refundBase: string | null = null;
      // The pieces of the earlier order that come back for this exchange.
      let comingBack: { from: string; held: HeldPiece[] } | null = null;
      if (exchangeOf) {
        const [original] = await tx
          .select({
            id: orders.id,
            status: orders.status,
            number: orders.number,
            ref: orders.trackingNumber,
            companyId: orders.deliveryCompanyId,
            payment: orders.payment,
            codAmount: orders.codAmount,
            total: orders.total,
            exchangeOfId: orders.exchangeOfId,
            refundBase: orders.refundBase,
          })
          .from(orders)
          .where(eq(orders.id, exchangeOf))
          .for("update");
        if (!original) throw new StockError("The order being exchanged was not found.");
        if (original.status !== "delivered") {
          throw new StockError("Only a delivered order can be exchanged.");
        }
        const swapped = await liveExchange(tx, original.id);
        if (swapped) {
          throw new StockError(
            `Order ${orderName(original.ref, original.number)} was already exchanged with ${swapped}. Exchange that order instead.`,
          );
        }
        // The pieces picked come back; the others the customer keeps.
        if (backPicks) {
          const held = await heldPieces(tx, original.id, true);
          if (!picksFit(held, backPicks)) {
            throw new StaleError(
              "The items of the order being exchanged changed meanwhile. Pick what comes back again.",
            );
          }
          comingBack = { from: original.id, held };
          exchangeBack = `${pickedSaid(held, backPicks)} (${piecesPicked(backPicks)} of ${piecesOf(held)} pieces)`;
        }
        exchangeCompany = original.companyId;
        // What the customer paid for the goods, carried along a chain of exchanges.
        refundBase =
          original.refundBase ??
          (original.payment === "cod" || original.exchangeOfId
            ? original.codAmount
            : original.total);
      }
      // Check stock first (and hold it) so a refused order never uses up
      // an order number.
      // How many of each item the order takes, over all its lines.
      const wanted = new Map<string, number>();
      for (const line of lines) {
        wanted.set(line.variantId, (wanted.get(line.variantId) ?? 0) + line.quantity);
      }
      const found = await tx
        .select({
          id: variants.id,
          size: variants.size,
          color: variants.color,
          stock: variants.stock,
          cost: variants.cost,
          price: variants.price,
          price2: products.price2,
          price3: products.price3,
          price4: products.price4,
          name: products.name,
          archived: products.archived,
          stopAtZero: products.stopAtZero,
          printed: products.printed,
        })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(inArray(variants.id, [...wanted.keys()]))
        // Always in the same order, so two orders can't wait on each other.
        .orderBy(variants.id)
        .for("update", { of: variants });
      if (found.length !== wanted.size) {
        throw new StockError("One of the items no longer exists.");
      }
      for (const item of found) {
        if (item.archived) {
          throw new StockError(`${item.name} is no longer on sale. Take it off the order.`);
        }
      }
      await checkPrints(tx, lines, found, null, Boolean(exchangeOf));
      // An order can be taken for pieces that are not in stock: the stock
      // number then goes below zero by what is owed, and the order says so.

      // Reuse the customer if we already know this phone number.
      const existing = phone ? await customerWithPhone(tx, phone) : undefined;
      let customerId = existing?.id;
      if (customerId) {
        // A returning customer's details follow their latest order.
        await tx
          .update(customers)
          .set({ name, ...where, ...(phone2 && { phone2 }) })
          .where(eq(customers.id, customerId));
      } else {
        const [created] = await tx
          .insert(customers)
          .values({ name, phone, phone2, ...where })
          .returning({ id: customers.id });
        customerId = created.id;
      }

      const [order] = await tx
        .insert(orders)
        .values({
          customerId,
          payment,
          source: upTo(40, text(form, "source")) || null,
          shippingAddress: [street, area, city, country].filter(Boolean).join(", "),
          country,
          city,
          area,
          street,
          phone2,
          shippingFee,
          codAmount,
          total: total.toFixed(2),
          instruction: upTo(300, text(form, "instruction")) || null,
          deliveryTime: upTo(80, text(form, "deliveryTime").replace(/\s+/g, " ")) || null,
          ...pin,
          giftNote: gift.note,
          giftSize: gift.size,
          // A description left as written from the items is not kept: the
          // list and the order page write it from the items themselves.
          notes: form.get("notesAuto") === "1" ? null : upTo(2000, text(form, "notes")) || null,
          trackingNumber: shipperRef,
          exchangeOfId: exchangeOf || null,
          refundBase,
          deliveryCompanyId: exchangeCompany,
          createdBy: user.id,
          ...(createdAt && { createdAt }),
        })
        .returning({ id: orders.id, number: orders.number });
      // The pieces picked come back for this exchange; the others the
      // customer keeps.
      if (comingBack && backPicks) {
        await markComingBack(tx, comingBack.from, comingBack.held, backPicks, {
          for: order.id,
          asReturn: false,
        });
      }

      // What each piece cost the business today is kept on the line, so
      // profit can be worked out later whatever stock costs by then.
      const costNow = new Map(found.map((item) => [item.id, item.cost]));
      const listNow = new Map(found.map((item) => [item.id, item]));
      await tx.insert(orderItems).values(
        lines.map((line) => ({
          ...line,
          orderId: order.id,
          unitCost: Number(costNow.get(line.variantId)) > 0 ? costNow.get(line.variantId) : null,
          ...pricesThatDay(line, listNow.get(line.variantId)),
        })),
      );
      for (const line of lines) {
        const after = await changeStock(tx, {
          variantId: line.variantId,
          change: -line.quantity,
          reason: "sale",
          note: `Order ${orderName(shipperRef, order.number)}`,
          orderId: order.id,
          userId: user.id,
          short: true,
        });
        const missing = piecesShort(line.quantity, after);
        if (missing > 0) {
          const item = found.find((one) => one.id === line.variantId)!;
          if (item.stopAtZero && !manages(user.role)) throw new StockError(outOfStock(item, line.quantity - missing));
          notInStock.push(`${missing} × ${item.name} · ${variantLabel({ ...item, print: line.print })}`);
        }
      }

      // Words typed as the order's description are its first note.
      const firstNote = form.get("notesAuto") === "1" ? null : optional(form, "notes");
      if (firstNote) {
        await tx
          .insert(orderNotes)
          .values({ orderId: order.id, body: firstNote.slice(0, 2000), userId: user.id, userName: user.name });
      }

      // This person is done typing; their hold on the ref is no longer needed.
      await tx.delete(shipperRefClaims).where(eq(shipperRefClaims.userId, user.id));

      if (isUuid(conversationId)) {
        await tx
          .update(conversations)
          .set({ customerId })
          .where(eq(conversations.id, conversationId));
      }
      return order.id;
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    if (isDuplicate(err)) return { error: `${shipperRef} is already used on another order.` };
    throw err;
  }

  const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);
  await audit(user, {
    area: "orders",
    action: "order.created",
    subject: `Order ${shipperRef}`,
    summary:
      `Created the order for ${name}: ${pieces} ${pieces === 1 ? "piece" : "pieces"}, COD ${formatMoney(codAmount)}` +
      (exchangeOf ? ` (an exchange${exchangeBack ? `; coming back: ${exchangeBack}` : ""})` : "") +
      (notInStock.length ? `. Not in stock when it was taken: ${notInStock.join(", ")}` : ""),
    orderId,
  });
  // The screen clears its saved draft, then opens the new order.
  // Lists opened before now (and reached again with the Back button) are
  // fetched afresh, so the new order is on them.
  pagesChanged();
  return { go: `/orders/${orderId}` };
}

type Status = (typeof orders.status.enumValues)[number];

// The step dates that go with a status: reaching a step keeps the date it
// was first reached, and going back clears the dates of the steps undone.
const steps: Partial<Record<Status, number>> = {
  new: 0,
  confirmed: 1,
  packed: 1,
  shipped: 2,
  delivered: 3,
};
function stamps(status: Status) {
  const step = steps[status];
  // A cancelled or returned order keeps the dates of what happened before.
  if (step === undefined) return {};
  return {
    portalAt: step >= 1 ? sql`coalesce(${orders.portalAt}, now())` : null,
    dispatchedAt: step >= 2 ? sql`coalesce(${orders.dispatchedAt}, now())` : null,
    deliveredAt: step >= 3 ? sql`coalesce(${orders.deliveredAt}, now())` : null,
  };
}
const closed = ["cancelled", "returned"];
// An order that is not (or no longer) with one of our riders.
const noRider = {
  riderId: null,
  riderName: null,
  riderCash: null,
  ...noShort,
  // (Nor is it part of a trip that rider settled.)
  riderHandoverId: null,
  riderFailedAt: null,
  riderNote: null,
  riderMessagedAt: null,
  riderMessaged2At: null,
  riderScheduledFor: null,
};
// The second mobile: kept as it was typed when it says its country ("+971…",
// "00971…"); one typed without ("551234567") is a number of the Emirates
// and gets its 0, so that WhatsApp does not take 55 for a country.
const secondPhone = (typed: string) => {
  const clean = cleanPhone(typed);
  return /^(\+|00)/.test(clean) ? clean : localPhone(clean);
};
// Nothing to collect on delivery means an order was paid already. Not an
// exchange, and not one that was cash on delivery with nothing to collect
// before this edit too: there the whole COD was given as a discount.
const stillCod = (order: { payment: string; codAmount: string; exchangeOfId: string | null }, cod: string | null) =>
  Number(cod) > 0 || order.exchangeOfId !== null || (order.payment === "cod" && Number(order.codAmount) < 0.005);

// What the customer owes at the door: the COD (nothing when it was paid
// beforehand).
const codDue = (order: { payment: string; codAmount: string; exchangeOfId: string | null }) =>
  order.payment === "cod" || order.exchangeOfId ? order.codAmount : "0.00";

// "Add Note" on the order page. Notes work like the replies on a ticket: each
// one is kept, with who wrote it and when.
export async function addOrderNote(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const body = text(form, "note").slice(0, 2000);
  if (!body) return { error: "Type the note first." };
  const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  // Added under the notes already there: nothing is overwritten.
  await db.insert(orderNotes).values({ orderId, body, userId: user.id, userName: user.name });
  await audit(user, {
    area: "orders",
    action: "order.note",
    subject: await orderSubject(orderId),
    summary: `Added a note: ${body.slice(0, 200)}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Note added." };
}

// The pencil on the order page. Anyone can correct what was typed when the
// order was taken: the date and the FO number, the receiver, the mobiles,
// the address, the COD, the delivery fee and the instruction.
export async function editOrder(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const ref = cleanRef(text(form, "ref"));
  if (!ref) return { error: "An order must have an FO number." };
  if (!/^FO\d{1,12}$/.test(ref)) return { error: "The FO number is FO followed by its number." };
  const { timezone } = await getPrefs();
  const picked = readOrderDate(form, timezone);
  if ("error" in picked) return { error: picked.error };

  // The rest of the details, when the form sends them.
  const full = form.has("name");
  const name = upTo(120, text(form, "name"));
  const phone = localPhone(text(form, "phone")) || null;
  const phone2 = secondPhone(text(form, "phone2")) || null;
  const country = upTo(80, text(form, "country")) || null;
  const city = upTo(80, text(form, "city")) || null;
  const area = upTo(80, text(form, "area")) || null;
  const street = upTo(300, text(form, "street")) || null;
  const codAmount = amount(form, "cod");
  const shippingFee = amount(form, "shippingFee");
  // The gift, when the form has its boxes.
  // (On the Edit Order pop-up an empty box means no gift.)
  const gift = form.has("giftAsked") ? readGift(form, text(form, "giftNote") !== "") : null;
  if (gift && "error" in gift) return { error: gift.error };
  // The pin, when the form has its box.
  const pin = form.get("pinAsked") === "1" ? await pinOf(form.get("pin")) : null;
  if (pin && "error" in pin) return { error: pin.error };
  if (full) {
    if (!name) return { error: "Enter the receiver's name." };
    if (!phone) return { error: "Enter the receiver's mobile number." };
    if (!country || !city || !area) return { error: "Enter the country, city and area." };
    if (text(form, "cod") === "" || codAmount === null) return { error: "The COD must be a number." };
    if (text(form, "shippingFee") === "" || shippingFee === null) {
      return { error: "The delivery fee must be a number." };
    }
  }

  // What was changed, for the activity log: "COD AED 69.00 → AED 75.00".
  const changes: string[] = [];
  const changed = (label: string, before: string | null, after: string | null) => {
    if ((before ?? "") !== (after ?? "")) changes.push(`${label} ${before || "empty"} → ${after || "empty"}`);
  };
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          ref: orders.trackingNumber,
          customerId: orders.customerId,
          exchangeOfId: orders.exchangeOfId,
          createdAt: orders.createdAt,
          phone2: orders.phone2,
          country: orders.country,
          city: orders.city,
          area: orders.area,
          street: orders.street,
          payment: orders.payment,
          codAmount: orders.codAmount,
          shippingFee: orders.shippingFee,
          instruction: orders.instruction,
          deliveryTime: orders.deliveryTime,
          pinLocation: orders.pinLocation,
          giftNote: orders.giftNote,
          giftSize: orders.giftSize,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (ref !== cleanRef(order.ref ?? "")) await refuseUsedRef(tx, ref, orderId);
      changed("FO number", order.ref, ref);
      const dayWas = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(order.createdAt);
      if (picked.date) changed("date", dayWas, picked.date);

      let details = {};
      // What the customer pays for the goods, when that was edited.
      let paidNow: string | null = null;
      if (full) {
        // The order follows the mobile number: if it now belongs to another
        // customer the order moves to them, otherwise this customer is corrected.
        const [other] = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.phone, phone!), ne(customers.id, order.customerId)))
          .limit(1);
        const customerId = other?.id ?? order.customerId;
        const [person] = await tx
          .select({ name: customers.name, phone: customers.phone })
          .from(customers)
          .where(eq(customers.id, order.customerId));
        changed("receiver", person?.name ?? null, name);
        changed("mobile 1", person?.phone ?? null, phone);
        changed("mobile 2", order.phone2, phone2);
        changed("country", order.country, country);
        changed("city", order.city, city);
        changed("area", order.area, area);
        changed("street", order.street, street);
        changed("COD", formatMoney(order.codAmount), formatMoney(codAmount));
        changed("delivery fee", formatMoney(order.shippingFee), formatMoney(shippingFee));
        changed("instruction", order.instruction, upTo(300, text(form, "instruction")) || null);
        // (Only a form that has the box changes it.)
        const timeSaid = form.get("deliveryTimeAsked") === "1";
        const deliveryTime = timeSaid ? upTo(80, text(form, "deliveryTime").replace(/\s+/g, " ")) || null : order.deliveryTime;
        changed("customer's delivery time", order.deliveryTime, deliveryTime);
        if (pin) changed("pin location", order.pinLocation, pin.pinLocation);
        if (gift) {
          changed(
            "gift",
            order.giftNote ? giftWords(order.giftNote, order.giftSize) : null,
            gift.note ? giftWords(gift.note, gift.size) : null,
          );
        }
        await tx
          .update(customers)
          .set({ name, phone, phone2, country, city, area, address: street })
          .where(eq(customers.id, customerId));
        const [items] = await tx
          .select({
            net: sql<string>`coalesce(sum(${orderItems.quantity} * ${orderItems.unitPrice} - ${orderItems.discount}), 0)`,
          })
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId));
        details = {
          customerId,
          phone2,
          country,
          city,
          area,
          street,
          shippingAddress: [street, area, city, country].filter(Boolean).join(", "),
          codAmount,
          payment: stillCod(order, codAmount) ? ("cod" as const) : ("prepaid" as const),
          shippingFee,
          total: (Number(items.net) + Number(shippingFee)).toFixed(2),
          instruction: upTo(300, text(form, "instruction")) || null,
          deliveryTime,
          ...(pin && pin.pinLocation !== order.pinLocation ? pin : {}),
          ...(gift ? { giftNote: gift.note, giftSize: gift.size } : {}),
        };
        paidNow = stillCod(order, codAmount) ? codAmount : (Number(items.net) + Number(shippingFee)).toFixed(2);
      }

      // (An order returned in part: what comes back follows what was paid.)
      if (paidNow !== null) await paidOnThisOrderWillBe(tx, orderId, paidNow);
      await tx
        .update(orders)
        .set({
          ...details,
          trackingNumber: ref,
          // A changed date keeps the order's time of day.
          ...(picked.date && {
            createdAt: sql`((${picked.date}::date + (${orders.createdAt} at time zone ${timezone})::time) at time zone ${timezone})`,
          }),
        })
        .where(eq(orders.id, orderId));
      // What the customer paid here is what a return of the order that
      // replaced it (and of any further exchange) gives back.
      if (paidNow !== null && !order.exchangeOfId) await paidOnFirstOrderIs(tx, orderId, paidNow);
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    if (isDuplicate(err)) return { error: `${ref} is already used on another order.` };
    throw err;
  }
  if (changes.length > 0) {
    await audit(user, {
      area: "orders",
      action: "order.edited",
      subject: `Order ${ref}`,
      summary: `Edited: ${changes.join("; ")}`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// Deletes an order for good. Only a System Admin can. Its pieces that are
// still out (not already put back into stock, and not discarded) go back
// into stock if asked: right for an order entered by mistake, wrong for one
// whose pieces really are with a customer.
export async function deleteOrder(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role === "staff") return { error: "Only an Owner or the System Admin can delete an order." };
  if (!isUuid(orderId)) return { error: "Order not found." };
  const restock = form.get("restock") === "on";
  // The state the pop-up was opened on.
  const was = text(form, "was");

  let gone = { subject: "An order", summary: "Deleted the order" };
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          number: orders.number,
          ref: orders.trackingNumber,
          status: orders.status,
          codAmount: orders.codAmount,
          exchangeOfId: orders.exchangeOfId,
          customer: customers.name,
          riderName: orders.riderName,
          riderCash: orders.riderCash,
        })
        .from(orders)
        .innerJoin(customers, eq(customers.id, orders.customerId))
        .where(eq(orders.id, orderId))
        .for("update", { of: orders });
      if (!order) throw new StockError("Order not found.");
      // Whether to put the pieces back was decided looking at an older state.
      if (was && was !== order.status) {
        throw new StaleError();
      }
      // The cash a rider took for it is counted from the order itself.
      if (order.riderCash !== null && Number(order.riderCash) > 0) {
        throw new StockError(
          `The rider ${order.riderName ?? ""} collected ${formatMoney(order.riderCash)} for this order, so it is kept: their cash has to add up. If it was not really delivered, un-tick Delivered first.`.replace("  ", " "),
        );
      }
      // Its old pieces are still coming back through the order that replaced it.
      const swapped = await liveExchange(tx, orderId);
      if (swapped) {
        throw new StockError(
          `This order was exchanged with ${swapped}. Delete (or cancel) that order first.`,
        );
      }
      gone = {
        subject: `Order ${orderName(order.ref, order.number)}`,
        summary:
          `Deleted the order (${order.customer}, ${order.status}, COD ${formatMoney(order.codAmount)})` +
          (restock ? "; its pieces that were still out went back into stock" : "; stock was not changed"),
      };
      if (restock) {
        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId))
          .for("update");
        for (const item of inStockOrder(items)) {
          // Not what is already back, and not what the customer keeps (or
          // what was marked as never coming back): those are not out there
          // to be put back.
          if (item.backState !== null) continue;
          await changeStock(tx, {
            variantId: item.variantId,
            change: item.quantity,
            reason: "cancelled",
            note: `Order ${orderName(order.ref, order.number)} deleted`,
            orderId,
            userId: user.id,
          });
        }
      }
      // What this order's return or exchange had asked to come back from
      // earlier orders is with the customer again.
      // (A cancelled exchange already did that when it was cancelled: the
      // order it replaced may have a new exchange or a return by now, whose
      // marks are not this order's to wipe.)
      if (order.exchangeOfId && order.status !== "cancelled") {
        await releasePieces(tx, { for: orderId, asReturn: true }, order.exchangeOfId);
        await undoExchange(tx, orderId, order.exchangeOfId);
      }
      // An exchange made for this order stands on its own from now on: it
      // is an order like any other, paid for by its own COD.
      await tx
        .update(orders)
        .set({ exchangeOfId: null, refundBase: null })
        .where(eq(orders.exchangeOfId, orderId));
      await tx.delete(orders).where(eq(orders.id, orderId));
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, { area: "orders", action: "order.deleted", ...gone, orderId });
  // (The list is refreshed by the screen once it has left this order's
  // page: refreshing here would redraw a page whose order is gone.)
  return { go: "/orders" };
}

// The customer a mobile number belongs to. The number as it is saved comes
// first; failing that, the same number written another way (with or without
// its leading 0 or the country code), so a zero left out does not make a
// second customer of the same person.
async function customerWithPhone(tx: Tx | typeof db, phone: string) {
  const [exact] = await tx.select().from(customers).where(eq(customers.phone, phone)).limit(1);
  if (exact) return exact;
  const core = phoneCore(phone);
  if (core.length < 8) return undefined;
  const others = await tx
    .select()
    .from(customers)
    .where(sql`regexp_replace(coalesce(${customers.phone}, ''), '\\D', '', 'g') like ${"%" + core}`)
    .orderBy(sql`${customers.createdAt} desc`)
    .limit(5);
  return others.find((other) => samePhone(other.phone ?? "", phone));
}

// "Find Duplicates" on the orders list and the board: orders that look like
// the same order entered twice. Looked at: orders of the last 90 days that
// are not cancelled, returned or an exchange. A customer is known by their
// mobile number (however it was written), so two customer records with the
// same number count as one person.
//   - "same": the same person and exactly the same pieces, taken within 7
//     days of each other. Almost certainly one order typed twice.
//   - "day": the same person, within a day of each other, with different
//     pieces. Possibly the same order typed with a slip, possibly a second
//     order: worth a look.
// A group someone looked at and called different orders is not shown again.
export type DuplicateGroup = {
  kind: "same" | "day";
  customer: string;
  phone: string | null;
  orders: {
    id: string;
    name: string;
    when: string;
    status: string;
    items: string;
    cod: string;
    by: string | null;
    place: string;
  }[];
};

export async function findDuplicates(): Promise<DuplicateGroup[]> {
  await requireDesk();
  const { timezone, currency } = await getPrefs();
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      createdAt: orders.createdAt,
      payment: orders.payment,
      codAmount: orders.codAmount,
      city: orders.city,
      area: orders.area,
      okAt: orders.notDuplicateAt,
      customerId: orders.customerId,
      customer: customers.name,
      phone: customers.phone,
      by: users.name,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .leftJoin(users, eq(users.id, orders.createdBy))
    .where(
      and(
        inArray(orders.status, ["new", "confirmed", "packed", "shipped", "delivered"]),
        sql`${orders.exchangeOfId} is null`,
        sql`${orders.createdAt} > now() - interval '90 days'`,
      ),
    )
    .orderBy(orders.createdAt, orders.number);
  if (rows.length < 2) return [];
  const lines = await db
    .select({
      orderId: orderItems.orderId,
      variantId: orderItems.variantId,
      quantity: orderItems.quantity,
      print: orderItems.print,
      product: products.name,
      size: variants.size,
      color: variants.color,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(
      and(
        inArray(orders.status, ["new", "confirmed", "packed", "shipped", "delivered"]),
        sql`${orders.exchangeOfId} is null`,
        sql`${orders.createdAt} > now() - interval '90 days'`,
      ),
    )
    .orderBy(products.name, variants.createdAt);
  // What is in each order: its pieces to compare, and to read.
  const inside = new Map<string, { pieces: Map<string, number>; held: PrintPiece[]; said: Map<string, number> }>();
  for (const line of lines) {
    const entry = inside.get(line.orderId) ?? { pieces: new Map(), held: [] as PrintPiece[], said: new Map() };
    entry.pieces.set(line.variantId, (entry.pieces.get(line.variantId) ?? 0) + line.quantity);
    entry.held.push(line);
    const label = `${line.product} ${variantLabel(line)}`.trim();
    entry.said.set(label, (entry.said.get(label) ?? 0) + line.quantity);
    inside.set(line.orderId, entry);
  }
  const signature = (id: string) =>
    [...(inside.get(id)?.pieces ?? [])]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([variant, n]) => `${variant}:${n}`)
      .join(",");

  type Row = (typeof rows)[number];
  const people = new Map<string, Row[]>();
  for (const row of rows) {
    const core = phoneCore(row.phone ?? "");
    const person = core.length >= 7 ? `p:${core}` : `c:${row.customerId}`;
    people.set(person, [...(people.get(person) ?? []), row]);
  }
  // Orders in a row with no more than `gap` between one and the next.
  const runs = (list: Row[], gap: number) => {
    const found: Row[][] = [];
    let run: Row[] = [];
    for (const row of list) {
      const last = run[run.length - 1];
      if (last && row.createdAt.getTime() - last.createdAt.getTime() > gap) {
        if (run.length > 1) found.push(run);
        run = [];
      }
      run.push(row);
    }
    if (run.length > 1) found.push(run);
    return found;
  };
  const DAY = 86_400_000;
  const groups: { kind: "same" | "day"; rows: Row[] }[] = [];
  for (const list of people.values()) {
    if (list.length < 2) continue;
    const same: Row[][] = [];
    const bySignature = new Map<string, Row[]>();
    for (const row of list) {
      const key = signature(row.id);
      if (!key) continue;
      bySignature.set(key, [...(bySignature.get(key) ?? []), row]);
    }
    for (const alike of bySignature.values()) {
      // (The same sizes and colors with another print are other pieces. One
      // whose print is not known yet may be the same as either: it is listed
      // with every order it can be a second time.)
      let groups: Row[][] = [];
      for (const row of alike) {
        const mine = inside.get(row.id)!.held;
        const twins = groups.filter((group) =>
          group.some((one) => row.createdAt.getTime() - one.createdAt.getTime() <= 7 * DAY && samePieces(inside.get(one.id)!.held, mine)),
        );
        groups = [...groups.filter((group) => !twins.includes(group)), [...twins.flat(), row]];
      }
      for (const group of groups) {
        if (group.length > 1) same.push(group.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()));
      }
    }
    for (const run of same) groups.push({ kind: "same", rows: run });
    // The same day, different pieces (a run that is not already listed whole).
    for (const run of runs(list, DAY)) {
      const listed = same.some((group) => run.every((row) => group.includes(row)));
      if (!listed) groups.push({ kind: "day", rows: run });
    }
  }
  return groups
    .filter((group) => group.rows.some((row) => row.okAt === null))
    .sort(
      (a, b) =>
        (a.kind === b.kind ? 0 : a.kind === "same" ? -1 : 1) ||
        b.rows[b.rows.length - 1].createdAt.getTime() - a.rows[a.rows.length - 1].createdAt.getTime(),
    )
    .slice(0, 200)
    .map((group) => ({
      kind: group.kind,
      customer: group.rows[0].customer,
      phone: group.rows[0].phone,
      orders: group.rows.map((row) => ({
        id: row.id,
        name: orderName(row.ref, row.number),
        when: formatDateTime(row.createdAt, timezone),
        status: statusName[row.status],
        items: [...(inside.get(row.id)?.said ?? [])].map(([label, n]) => `${n} × ${label}`).join(", ") || "—",
        cod: row.payment === "cod" ? formatMoney(row.codAmount, currency) : "Paid",
        by: row.by,
        place: [row.area, row.city].filter(Boolean).join(", "),
      })),
    }));
}

// "These are different orders" on a group of possible duplicates: they are
// not shown together again.
export async function notDuplicates(orderIds: string[]): Promise<ActionState> {
  const user = await requireDesk();
  const ids = Array.isArray(orderIds) ? orderIds.map(String).filter(isUuid).slice(0, 50) : [];
  if (ids.length < 2) return { error: "Nothing to mark." };
  const marked = await db
    .update(orders)
    .set({ notDuplicateAt: sql`now()` })
    .where(inArray(orders.id, ids))
    .returning({ number: orders.number, ref: orders.trackingNumber });
  if (marked.length > 0) {
    await audit(user, {
      area: "orders",
      action: "order.not_duplicates",
      subject: `Order ${orderName(marked[0].ref, marked[0].number)}`,
      summary: `Looked at ${marked.map((order) => orderName(order.ref, order.number)).join(", ")} and said they are different orders, not one entered twice`,
    });
  }
  pagesChanged();
  return { ok: "Saved." };
}

// The pencil beside an order's instruction, on the orders list and in the
// board's pop-up: anyone can change what the delivery company is told
// ("Open to Check Allowed", "Call before coming"…), or empty it.
export async function setInstruction(orderId: string, typed: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const instruction = upTo(300, String(typed ?? "").trim().replace(/\s+/g, " ")) || null;
  const [order] = await db
    .select({ number: orders.number, ref: orders.trackingNumber, instruction: orders.instruction })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  if ((order.instruction ?? null) === instruction) return { ok: "Saved." };
  await db.update(orders).set({ instruction }).where(eq(orders.id, orderId));
  await audit(user, {
    area: "orders",
    action: "order.edited",
    subject: `Order ${orderName(order.ref, order.number)}`,
    summary: `Edited: instruction ${order.instruction || "empty"} → ${instruction || "empty"}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// The pencil beside "Customer's delivery time", on the order page and in the
// board's pop-up: when the customer wants the parcel, as it was said
// ("After 6 PM", "Tomorrow morning"), or emptied.
export async function setDeliveryTime(orderId: string, typed: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const deliveryTime = upTo(80, String(typed ?? "").trim().replace(/\s+/g, " ")) || null;
  const [order] = await db
    .select({ number: orders.number, ref: orders.trackingNumber, deliveryTime: orders.deliveryTime })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  if ((order.deliveryTime ?? null) === deliveryTime) return { ok: "Saved." };
  await db.update(orders).set({ deliveryTime }).where(eq(orders.id, orderId));
  await audit(user, {
    area: "orders",
    action: "order.edited",
    subject: `Order ${orderName(order.ref, order.number)}`,
    summary: `Edited: customer's delivery time ${order.deliveryTime || "empty"} → ${deliveryTime || "empty"}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// The pin location of an order: the place the customer sent on WhatsApp, or
// a Google Maps link, pasted on the order page or in the board's pop-up.
// Empty takes it away.
export async function setPinLocation(orderId: string, typed: string): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const read = await pinOf(typed);
  if ("error" in read) return { error: read.error };
  const [order] = await db
    .select({ number: orders.number, ref: orders.trackingNumber, pin: orders.pinLocation })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  if ((order.pin ?? null) === read.pinLocation) return { ok: "Saved." };
  await db.update(orders).set(read).where(eq(orders.id, orderId));
  await audit(user, {
    area: "orders",
    action: "order.edited",
    subject: `Order ${orderName(order.ref, order.number)}`,
    summary: `Edited: pin location ${order.pin || "empty"} → ${read.pinLocation || "empty"}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// The address a pasted pin is at (city, area, street and building), for
// Create Order to fill in what is still empty. Nothing when it can't tell.
export async function findPinAddress(typed: string): Promise<PinAddress | null> {
  await requireDesk();
  if (typeof typed !== "string" || typed.length > 2000) return null;
  return pinAddress(typed);
}

// "Look up an order": by its amount (the total or the COD), or by words of
// its address, description, instruction or delivery time, for when the
// number and the customer are forgotten. Every word typed must be there.
export type FoundOrder = {
  id: string;
  name: string;
  customer: string;
  status: string;
  total: string;
  cod: string;
  place: string;
  date: string;
  // Where it matched: "Total", "Street: Marina Gate 1…".
  matched: string | null;
};
const lookupStatus: Record<string, string> = {
  new: "New",
  confirmed: "Assigned",
  packed: "Packed",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};
// Where to look: everywhere, or only in one of these.
const lookupWhere = ["all", "price", "address", "description", "instruction", "delivery"] as const;
type LookupWhere = (typeof lookupWhere)[number];
export async function lookUpOrders(typed: string, where: string = "all"): Promise<FoundOrder[]> {
  const user = await requireDesk();
  if (user.role === "logistics") return [];
  const field: LookupWhere = (lookupWhere as readonly string[]).includes(where) ? (where as LookupWhere) : "all";
  const q = String(typed ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (q.length < (field === "price" ? 1 : 2)) return [];
  // An amount: "249", "AED 249.50", "1,250".
  const plain = q.replace(/^(aed|dhs?)\s*/i, "").replace(/(?<=\d),(?=\d{3}\b)/g, "");
  const money = /^\d{1,9}(\.\d{1,2})?$/.test(plain) ? plain : null;
  if (field === "price" && !money) return [];
  const words = q.split(" ").filter(Boolean).slice(0, 8);
  // (The description written out from the items is not saved: the items
  // themselves are looked in.)
  const items = sql<string | null>`(select string_agg(concat_ws(' ', p.name, v.color, v.size,
      case when i.print = ${NO_PRINT} then 'no print' else i.print || ' print' end), ', ')
    from order_items i join variants v on v.id = i.variant_id join products p on p.id = v.product_id
    where i.order_id = ${orders.id})`;
  // Each place words are looked in: what it is called, and which field it is part of.
  const places = [
    { label: "Street", column: orders.street, key: "street", in: "address" },
    { label: "Area", column: orders.area, key: "area", in: "address" },
    { label: "City", column: orders.city, key: "city", in: "address" },
    { label: "Address", column: orders.shippingAddress, key: "address", in: "address" },
    { label: "Instruction", column: orders.instruction, key: "instruction", in: "instruction" },
    { label: "Description", column: orders.notes, key: "notes", in: "description" },
    { label: "Items", column: items, key: "items", in: "description" },
    { label: "Delivery time", column: orders.deliveryTime, key: "deliveryTime", in: "delivery" },
    { label: "Gift", column: orders.giftNote, key: "gift", in: "all" },
  ] as const;
  const lookIn = places.filter((place) => field === "all" || place.in === field);
  const text = sql`concat_ws(' ', ${sql.join(
    lookIn.map((place) => place.column),
    sql`, `,
  )})`;
  const everyWord = and(...words.map((word) => sql`${text} ilike ${likeTerm(word)}`));
  const amountIs = money ? or(eq(orders.total, money), eq(orders.codAmount, money)) : undefined;
  const { currency, timezone } = await getPrefs();
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      customer: customers.name,
      total: orders.total,
      cod: orders.codAmount,
      payment: orders.payment,
      createdAt: orders.createdAt,
      street: orders.street,
      area: orders.area,
      city: orders.city,
      address: orders.shippingAddress,
      instruction: orders.instruction,
      notes: orders.notes,
      deliveryTime: orders.deliveryTime,
      gift: orders.giftNote,
      items,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(field === "price" ? amountIs : field === "all" && amountIs ? or(amountIs, everyWord) : everyWord)
    .orderBy(sql`${orders.createdAt} desc`)
    .limit(40);
  const first = words[0].toLowerCase();
  return rows.map((row) => {
    const hit = lookIn.find((place) => row[place.key]?.toLowerCase().includes(first));
    const priced = field === "all" || field === "price";
    const matched =
      priced && money && Number(row.total) === Number(money)
        ? "Total"
        : priced && money && Number(row.cod) === Number(money)
          ? "COD"
          : hit && field !== "price"
            ? `${hit.label}: ${row[hit.key]!.replace(/\s+/g, " ").slice(0, 90)}`
            : null;
    return {
      id: row.id,
      name: orderName(row.ref, row.number),
      customer: row.customer,
      status: lookupStatus[row.status] ?? row.status,
      total: formatMoney(row.total, currency),
      cod: row.payment === "cod" ? formatMoney(row.cod, currency) : "Paid",
      place: [row.street, row.area, row.city].filter(Boolean).join(", "),
      date: formatDate(row.createdAt, timezone),
      matched,
    };
  });
}

// The star in an order's pop-up: the order comes first, on the board and on
// its rider's screen, until the star is taken off.
export async function setOrderStar(orderId: string, on: boolean): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(String(orderId))) return { error: "Order not found." };
  const star = on === true;
  const [order] = await db
    .select({ number: orders.number, ref: orders.trackingNumber, starredAt: orders.starredAt })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  if ((order.starredAt !== null) === star) return { ok: "Saved." };
  await db
    .update(orders)
    .set({ starredAt: star ? sql`now()` : null, starredByName: star ? user.name : null })
    .where(eq(orders.id, orderId));
  await audit(user, {
    area: "orders",
    action: star ? "order.starred" : "order.unstarred",
    subject: `Order ${orderName(order.ref, order.number)}`,
    summary: star ? "Starred: highest priority" : "Took the star off",
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Asked just before an order is created: did this customer already get an
// order with exactly these pieces in the last three days (one that was not
// cancelled)? Then it is probably the same order being entered twice, and
// the delivery company would deliver, and charge for, both. Says which
// order that is, or nothing.
export async function sameOrderLately(phoneTyped: string, itemsTyped: string) {
  await requireUser();
  const phone = localPhone(String(phoneTyped ?? "")).slice(0, 40);
  if (phone.replace("+", "").length < 6) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(String(itemsTyped ?? "").slice(0, 100_000));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const typed: PrintPiece[] = [];
  for (const item of raw) {
    const variantId = String(item?.variantId ?? "");
    const quantity = Number(item?.quantity);
    if (!isUuid(variantId) || !Number.isInteger(quantity) || quantity < 1) return null;
    typed.push({ variantId, print: upTo(60, String(item?.print ?? "")) || null, quantity });
  }
  if (typed.length === 0) return null;
  const customer = await customerWithPhone(db, phone);
  if (!customer) return null;
  const { timezone } = await getPrefs();
  const lately = await db
    .select({
      number: orders.number,
      ref: orders.trackingNumber,
      createdAt: orders.createdAt,
      by: users.name,
      held: sql<PrintPiece[]>`(
        select coalesce(json_agg(json_build_object('variantId', i.variant_id, 'print', i.print, 'quantity', i.quantity)), '[]'::json)
        from order_items i where i.order_id = ${orders.id}
      )`,
    })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.createdBy))
    .where(
      and(
        eq(orders.customerId, customer.id),
        ne(orders.status, "cancelled"),
        sql`${orders.exchangeOfId} is null`,
        sql`${orders.createdAt} > now() - interval '3 days'`,
      ),
    )
    .orderBy(sql`${orders.createdAt} desc`);
  const same = lately.find((one) => samePieces(one.held, typed));
  if (!same) return null;
  return {
    name: orderName(same.ref, same.number),
    when: formatDateTime(same.createdAt, timezone),
    by: same.by,
  };
}

// Looks up a returning customer by phone so their details can be filled in.
export async function lookupCustomer(phoneTyped: string) {
  await requireUser();
  const phone = cleanPhone(String(phoneTyped ?? "")).slice(0, 40);
  if (phone.replace("+", "").length < 6) return null;
  const customer = await customerWithPhone(db, phone);
  if (!customer) return null;
  const { timezone } = await getPrefs();
  const [[{ total }], recent] = await Promise.all([
    db.select({ total: count() }).from(orders).where(eq(orders.customerId, customer.id)),
    // Their latest orders, so an order entered twice is easy to spot.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        createdAt: orders.createdAt,
        by: users.name,
        // Taken today, by the business's own calendar.
        today: sql<boolean>`(${orders.createdAt} at time zone ${timezone})::date = (now() at time zone ${timezone})::date`,
      })
      .from(orders)
      .leftJoin(users, eq(users.id, orders.createdBy))
      .where(eq(orders.customerId, customer.id))
      .orderBy(sql`${orders.createdAt} desc`)
      .limit(3),
  ]);
  return {
    name: customer.name,
    phone: customer.phone ?? phone,
    phone2: customer.phone2 ?? "",
    country: customer.country ?? "",
    city: customer.city ?? "",
    area: customer.area ?? "",
    street: customer.address ?? "",
    orders: total,
    recent: recent.map((order) => ({
      id: order.id,
      name: orderName(order.ref, order.number),
      status: statusName[order.status],
      when: formatDateTime(order.createdAt, timezone),
      by: order.by,
      today: order.today,
    })),
  };
}

// Customers who already carry the name being typed on the Create Order
// screen (whatever the capitals). A softer hint than a matching mobile
// number: two people can share a name.
//
// The match is loose on purpose: a name spelled a little differently
// ("Mohamed" / "Mohammed"), and a mobile number that is one slip away from
// the one typed (a digit dropped, added or mistyped) are both found.
export async function lookupName(nameTyped: string, phoneTyped = "") {
  await requireUser();
  const name = String(nameTyped ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const core = phoneCore(String(phoneTyped ?? "").slice(0, 40));
  // Names are looked for by the start of each of their words, numbers by
  // their first or last digits; the real comparing is done on what comes back.
  const starts = name
    .toLowerCase()
    .split(" ")
    .filter((word) => word.length >= 3)
    .slice(0, 4)
    .map((word) => `%${word.slice(0, 3).replace(/[\\%_]/g, "\\$&")}%`);
  const digits = sql`regexp_replace(coalesce(${customers.phone}, ''), '\\D', '', 'g')`;
  const near =
    core.length >= 8
      ? [sql`${digits} like ${"%" + core.slice(-5)}`, sql`${digits} like ${"%" + core.slice(0, 5) + "%"}`]
      : [];
  if (name.length < 3 && near.length === 0) return [];
  const loose = [...starts.map((start) => sql`lower(${customers.name}) like ${start}`), ...near];
  if (loose.length === 0) return [];
  const rows = await db
    .select({
      id: customers.id,
      name: customers.name,
      phone: customers.phone,
      city: customers.city,
      area: customers.area,
      orders: sql<number>`count(${orders.id})::int`,
      latest: sql<Date | null>`max(${orders.createdAt})`,
    })
    .from(customers)
    .leftJoin(orders, eq(orders.customerId, customers.id))
    .where(or(...loose))
    .groupBy(customers.id)
    .orderBy(sql`max(${orders.createdAt}) desc nulls last`)
    .limit(400);
  return rows
    .map((row) => {
      const likeness = name.length >= 3 ? nameLikeness(name, row.name) : 0;
      const theirs = phoneCore(row.phone ?? "");
      // The same number written another way is the strong match the screen
      // already shows; here it is the numbers one slip away.
      const slips =
        core.length >= 8 && theirs.length >= 7 && !samePhone(core, theirs)
          ? digitsApart(core, theirs, 1)
          : 9;
      return { row, likeness, slips };
    })
    .filter((found) => found.likeness >= 0.72 || found.slips <= 1)
    .sort(
      (a, b) =>
        Math.min(b.likeness, 1) + (b.slips <= 1 ? 0.5 : 0) - (Math.min(a.likeness, 1) + (a.slips <= 1 ? 0.5 : 0)),
    )
    .slice(0, 4)
    .map(({ row, likeness, slips }) => ({
      id: row.id,
      name: row.name,
      phone: row.phone ?? "",
      place: [row.area, row.city].filter(Boolean).join(", "),
      orders: row.orders,
      // Why it is shown: the name is the same, nearly the same, or it is
      // the number that is nearly the same.
      why: (likeness === 1 ? "name" : slips <= 1 ? "number" : "spelling") as "name" | "number" | "spelling",
    }));
}

// Called by the Create Order screen while a shipper ref is in the box. It
// notes that this person is working on that ref, and answers two questions:
// is the ref already on an order, and is anyone else typing the same one
// right now?
export async function watchShipperRef(typed: string, who?: { phone?: string; name?: string }) {
  const user = await requireUser();
  const ref = cleanRef(String(typed ?? ""));
  if (!/^FO\d{1,12}$/.test(ref)) return null;
  // Who the order is for, as far as it has been typed: kept with the hold so
  // that two people entering the same customer's order can be told.
  const phoneTyped = cleanPhone(String(who?.phone ?? "")).slice(0, 30);
  const phone = phoneTyped.replace("+", "").length >= 6 ? phoneTyped : null;
  const nameTyped = String(who?.name ?? "").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 120);
  const name = nameTyped.length >= 3 ? nameTyped : null;

  // One person works on one order at a time: drop their older holds, and
  // anything left behind from long ago.
  await db
    .delete(shipperRefClaims)
    .where(
      sql`(${shipperRefClaims.userId} = ${user.id} and ${shipperRefClaims.ref} <> ${ref})
        or ${shipperRefClaims.seenAt} < now() - interval '1 day'`,
    );
  await db
    .insert(shipperRefClaims)
    .values({ ref, userId: user.id, phone, name })
    .onConflictDoUpdate({
      target: [shipperRefClaims.ref, shipperRefClaims.userId],
      set: { seenAt: sql`now()`, phone, name },
    });

  const [[usedBy], others, alike] = await Promise.all([
    db
      .select({ id: orders.id })
      .from(orders)
      .where(sameRef(ref))
      .limit(1),
    db
      .select({ name: users.name })
      .from(shipperRefClaims)
      .innerJoin(users, eq(users.id, shipperRefClaims.userId))
      .where(
        and(
          eq(shipperRefClaims.ref, ref),
          ne(shipperRefClaims.userId, user.id),
          // Their screen checks in every 15 seconds while it is open.
          gt(shipperRefClaims.seenAt, sql`now() - interval '40 seconds'`),
        ),
      ),
    // Anyone else entering an order for the same mobile number, or for a
    // customer of the same name, right now.
    phone || name
      ? db
          .select({
            who: users.name,
            samePhone: phone ? sql<boolean>`${shipperRefClaims.phone} = ${phone}` : sql<boolean>`false`,
          })
          .from(shipperRefClaims)
          .innerJoin(users, eq(users.id, shipperRefClaims.userId))
          .where(
            and(
              ne(shipperRefClaims.userId, user.id),
              gt(shipperRefClaims.seenAt, sql`now() - interval '40 seconds'`),
              or(
                phone ? eq(shipperRefClaims.phone, phone) : undefined,
                name ? eq(shipperRefClaims.name, name) : undefined,
              ),
            ),
          )
      : Promise.resolve([]),
  ]);
  return {
    ref,
    usedBy: usedBy ?? null,
    others: others.map((other) => other.name),
    // "mobile" is the strong sign that it is the same order; a shared name
    // alone may be a coincidence.
    alike: alike.map((other) => ({
      who: other.who,
      same: other.samePhone ? ("mobile" as const) : ("name" as const),
    })),
    // Only needed when this one is taken: the number to move on to.
    next: usedBy ? await nextRefNumber(user.id) : null,
  };
}

// The ref was cleared or the order was abandoned.
export async function releaseShipperRef() {
  const user = await requireUser();
  await db.delete(shipperRefClaims).where(eq(shipperRefClaims.userId, user.id));
}

// The ticks in the Actions pop-up of the orders list: entered in the delivery
// company's portal (and with which company), dispatched, delivered. Marking
// an order delivered also records what the company charged for it.
export async function setOrderProgress(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(orderId)) return { error: "Order not found." };
  // A later step means the earlier ones happened too.
  const delivered = form.get("delivered") === "on";
  const dispatched = delivered || form.get("dispatched") === "on";
  // The first step goes one of two ways: into a delivery company's portal,
  // or to one of our own riders.
  const withRider = form.get("rider") === "on";
  if (withRider && form.get("portal") === "on") {
    return { error: "Choose one way out: the delivery portal, or a private rider." };
  }
  const portal = dispatched || withRider || form.get("portal") === "on";
  // Who it is with may be left for later while it waits in "Assigned to
  // Riders" (or to Delivery Companies); it can't go out without one.
  const companyId = text(form, "companyId");
  const riderId = text(form, "riderId");
  if (withRider) {
    if (riderId !== "" && !isUuid(riderId)) return { error: "Choose the rider." };
    if (dispatched && riderId === "") return { error: "Choose the rider before it is picked up." };
  } else if (portal) {
    if (companyId !== "" && !isUuid(companyId)) return { error: "Choose the delivery company." };
    if (dispatched && companyId === "") return { error: "Choose the delivery company before it is handed over." };
  }
  const charge = delivered ? amount(form, "deliveryCharge") : null;
  if (delivered && (text(form, "deliveryCharge") === "" || charge === null)) {
    return { error: withRider ? "Confirm what this delivery costs with the rider (0 if nothing)." : "Confirm the delivery charge for this order." };
  }
  // The cash the rider took at the door, when it is said here.
  const cashTyped = withRider && delivered ? text(form, "riderCash") : "";
  const cashSaid = cashTyped === "" ? null : amount(form, "riderCash");
  if (cashTyped !== "" && cashSaid === null) {
    return { error: "The cash the rider collected must be a number, 0 or more." };
  }
  // The state the pop-up was opened on.
  const was = text(form, "was");
  // Packing (only a pop-up that shows these ticks sends them): packed, or
  // its packing on hold. A parcel that went out is no longer on hold.
  const packingSaid = form.get("packing") === "1";
  const packedSaid = form.get("packed") === "on";
  if (packingSaid && packedSaid && form.get("packHold") === "on") {
    return { error: "Choose one: packed, or on hold for packing." };
  }
  const holdSaid = !dispatched && form.get("packHold") === "on";
  // What the pop-up showed when it was opened, when it says so: a tick
  // nobody touched changes nothing, so that what a packer scanned meanwhile
  // is not undone by a pop-up that did not know of it.
  const shownPacked = form.get("wasPacked");
  const shownHold = form.get("wasHold");
  const packedTouched = packingSaid && (shownPacked === null || packedSaid !== (shownPacked === "1"));
  const holdTouched = packingSaid && (shownHold === null || holdSaid !== (shownHold === "1"));
  const shownCarrier = form.get("wasCarrier");

  let moved: {
    from: Status;
    to: Status;
    company: string | null;
    rider: string | null;
    newRider: boolean;
    way: "rider" | "company" | null;
    cash: string | null;
    // Newly ticked (true), newly unticked (false), or as it was (null).
    packed: boolean | null;
    hold: boolean | null;
  } | null = null;
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          status: orders.status,
          riderId: orders.riderId,
          riderCash: orders.riderCash,
          payment: orders.payment,
          codAmount: orders.codAmount,
          exchangeOfId: orders.exchangeOfId,
          riderShortDecision: orders.riderShortDecision,
          riderShortAmount: orders.riderShortAmount,
          packedAt: orders.packedAt,
          packHoldAt: orders.packHoldAt,
          companyId: orders.deliveryCompanyId,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (closed.includes(order.status)) {
        throw new StockError(`This order is ${order.status}, so its steps can't be changed.`);
      }
      // Someone else moved the order while this pop-up was open: saving
      // these ticks would undo what they did.
      if (was && was !== order.status) {
        throw new StaleError();
      }
      // The same when it was given to another rider or company meanwhile.
      if (typeof shownCarrier === "string" && shownCarrier !== `${order.companyId ?? ""}|${order.riderId ?? ""}`) {
        throw new StaleError();
      }
      // A delivered order that was exchanged, or whose pieces have started
      // coming back, can't be un-delivered: its money and stock are settled.
      if (order.status === "delivered" && !delivered) {
        const swapped = await liveExchange(tx, orderId);
        const [settledItem] = await tx
          .select({ id: orderItems.id })
          .from(orderItems)
          .where(
            and(eq(orderItems.orderId, orderId), inArray(orderItems.backState, ["stock", "discarded"])),
          )
          .limit(1);
        if (swapped || settledItem) {
          throw new StockError(
            swapped
              ? `This order was exchanged with ${swapped}, so it has to stay delivered.`
              : "Pieces of this order have already come back, so it has to stay delivered.",
          );
        }
        // The delivery company already paid for it on an accepted statement.
        const [paid] = await tx
          .select({ invoiceNo: deliveryReceipts.invoiceNo })
          .from(deliveryReceiptLines)
          .innerJoin(deliveryReceipts, eq(deliveryReceipts.id, deliveryReceiptLines.receiptId))
          .where(and(eq(deliveryReceiptLines.orderId, orderId), isNotNull(deliveryReceipts.acceptedAt)))
          .limit(1);
        if (paid) {
          throw new StockError(
            `This order is settled on the accepted statement ${paid.invoiceNo}, so it has to stay delivered.`,
          );
        }
      }
      let companyName: string | null = null;
      let riderName: string | null = null;
      if (withRider && riderId) {
        const rider = (await ridersToChoose(tx, order.riderId)).find((one) => one.id === riderId);
        if (!rider) throw new StockError("That rider can no longer be chosen.");
        riderName = rider.name;
      } else if (portal && !withRider && companyId) {
        const [company] = await tx
          .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
          .from(deliveryCompanies)
          .where(eq(deliveryCompanies.id, companyId));
        if (!company) throw new StockError("That delivery company no longer exists.");
        companyName = company.name;
      }
      const status = delivered ? "delivered" : dispatched ? "shipped" : portal ? "confirmed" : "new";
      // Back on its way: nothing of it is "not coming back" any more.
      if (order.status === "delivered" && !delivered) {
        await forgetKept(tx, orderId);
      }
      // With a rider and delivered: the cash is with the rider. What was
      // typed, else what the rider said, else what the customer owed.
      const cash =
        withRider && delivered ? (cashSaid ?? order.riderCash ?? codDue(order)) : null;
      const sameRider = withRider && !!riderId && order.riderId === riderId;
      const wasPacked = order.packedAt !== null;
      const wasHeld = order.packHoldAt !== null;
      // (Never both: the one that was ticked here wins over the other.)
      const packedNow = packedTouched ? packedSaid : wasPacked && !(holdTouched && holdSaid);
      const heldNow = holdTouched ? holdSaid : wasHeld && !dispatched && !(packedTouched && packedSaid);
      // As with "Scan to pack": what is to be printed has to be known first.
      if (packedNow && !wasPacked && (await printToChoose(tx, [orderId])).has(orderId)) {
        throw new StockError("The print is not chosen yet, so it can't be packed. Ask the customer, then set it on the order with Edit items.");
      }
      moved = {
        from: order.status,
        to: status,
        company: companyName,
        rider: riderName,
        newRider: withRider && !!riderId && !sameRider,
        way: withRider ? "rider" : portal ? "company" : null,
        cash: cash !== null && (order.riderCash === null || Number(order.riderCash) !== Number(cash)) ? cash : null,
        packed: packedNow === wasPacked ? null : packedNow,
        hold: heldNow === wasHeld ? null : heldNow,
      };
      await tx
        .update(orders)
        .set({
          status,
          ...stamps(status),
          deliveryCompanyId: portal && !withRider && companyId ? companyId : null,
          riderId: withRider && riderId ? riderId : null,
          riderName,
          outWay: withRider ? "rider" : portal ? "company" : null,
          riderCash: cash,
          // Why a rider took less than the COD, and what an Owner said to it,
          // are about that delivery and that cash.
          ...(!sameRider || order.status !== "delivered" || cash === null
            ? noShort
            : Number(order.riderCash ?? NaN) !== Number(cash)
              ? shortAfterCash(order, cash)
              : {}),
          // What a rider reported about a try that failed is past once the
          // order is delivered, goes another way, or goes back a step.
          ...(sameRider && status === "shipped" ? {} : { riderFailedAt: null, riderNote: null }),
          // Whom the rider wrote to and the day they planned it for are that
          // rider's own: gone with another rider (or none), and the day
          // also once it is delivered.
          ...(sameRider ? {} : { riderMessagedAt: null, riderMessaged2At: null }),
          // A trip the rider before settled is not this one's: with the old
          // link kept, a delivery by the new rider would never reach their
          // own trip, and they would not be credited its pay.
          ...(sameRider ? {} : { riderHandoverId: null }),
          ...(sameRider && status !== "delivered" ? {} : { riderScheduledFor: null }),
          deliveryCharge: charge,
          // Moved on by hand: it no longer waits in an AWB export.
          ...(status === "new" ? {} : notInExport),
          ...(packedNow === wasPacked
            ? {}
            : { packedAt: packedNow ? sql`now()` : null, packedByName: packedNow ? user.name : null }),
          ...(heldNow === wasHeld
            ? {}
            : { packHoldAt: heldNow ? sql`now()` : null, packHoldByName: heldNow ? user.name : null }),
        })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  // One line per step that was newly reached, so each has its own "by whom".
  const change = moved as {
    from: Status;
    to: Status;
    company: string | null;
    rider: string | null;
    newRider: boolean;
    way: "rider" | "company" | null;
    cash: string | null;
    packed: boolean | null;
    hold: boolean | null;
  } | null;
  if (change) {
    const subject = await orderSubject(orderId);
    const before = steps[change.from] ?? 0;
    const after = steps[change.to] ?? 0;
    const names = ["New", "In portal", "Dispatched", "Delivered"];
    const line = (action: string, summary: string) =>
      audit(user, { area: "orders", action, subject, summary, orderId });
    if (change.packed !== null) {
      await line("order.packed", change.packed ? "Marked as packed" : "No longer marked as packed");
    }
    // (A hold that ended because the parcel went out needs no line of its own.)
    if (change.hold !== null && (change.hold || after < 2)) {
      await line("order.pack_hold", change.hold ? "Put on hold for packing" : "Taken off hold for packing");
    }
    const collected = change.cash !== null ? `; the rider collected ${formatMoney(change.cash)}` : "";
    if (after > before) {
      if (before < 1) {
        if (change.rider) await line("order.rider_assigned", `Assigned to the rider ${change.rider}`);
        else if (change.way === "rider") await line("order.rider_assigned", "Moved to Assigned to Riders, no rider chosen yet");
        else await line("order.portal", `Created in the delivery portal${change.company ? ` (${change.company})` : ", no company chosen yet"}`);
      } else if (change.newRider) {
        await line("order.rider_assigned", `Assigned to the rider ${change.rider}`);
      }
      if (before < 2 && after >= 2) await line("order.dispatched", "Marked as dispatched");
      if (after >= 3) {
        await line("order.delivered", `Marked as delivered, delivery charge ${formatMoney(charge)}${collected}`);
      }
    } else if (after < before) {
      await line("order.steps_undone", `Moved back from ${names[before]} to ${names[after]}`);
    } else if (change.newRider) {
      await line("order.rider_assigned", `Assigned to the rider ${change.rider}`);
    } else {
      await line(
        "order.delivery_updated",
        "Updated the delivery details" +
          (change.company ? `: ${change.company}` : change.rider ? `: rider ${change.rider}` : "") +
          (charge !== null ? `, delivery charge ${formatMoney(charge)}` : "") +
          collected,
      );
    }
  }
  pagesChanged();
  return { ok: "Saved." };
}

// The riders an order can be given to, for the "Actions" pop-up.
export async function ridersForOrders() {
  await requireDesk();
  // Each with their colour (the one they have on the Riders page's map).
  const [list, colours] = await Promise.all([ridersToChoose(), riderColours()]);
  return list.map((rider) => ({ ...rider, colour: colours.get(rider.id) ?? null }));
}

// The dates set while an order is on its way: is the parcel out of the
// building (handed to the delivery company)?
const isOut = (order: { dispatchedAt: Date | null }) => order.dispatchedAt !== null;

// "Cancel Order". Before the parcel was handed over, its pieces never left
// and go straight back into stock. After that it is on its way back with the
// driver: each piece is put back (or thrown away) on the order page once it
// has arrived. The delivery company bills a cancellation only when the
// customer opened the parcel first; that amount comes off the payout.
export async function cancelOrder(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireDesk();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const opened = form.get("opened") === "on";
  const fee = opened ? amount(form, "cancelFee") : null;
  if (opened && (text(form, "cancelFee") === "" || fee === null)) {
    return { error: "Enter what the delivery company charges for the opened parcel." };
  }
  // Why: one of the presets, or "Other" with a few words.
  const reason = text(form, "reason");
  if (!isCancelReason(reason)) return { error: "Choose why it is cancelled." };
  const note = reason === "other" ? text(form, "note").slice(0, 200) : "";
  if (reason === "other" && note === "") return { error: "Write why it is cancelled." };

  let wasOut = false;
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          status: orders.status,
          number: orders.number,
          ref: orders.trackingNumber,
          dispatchedAt: orders.dispatchedAt,
          exchangeOfId: orders.exchangeOfId,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (closed.includes(order.status)) throw new StockError(`This order is already ${order.status}.`);
      if (order.status === "delivered") {
        throw new StockError("This order was delivered. Create a return or an exchange instead.");
      }
      if (opened && !isOut(order)) {
        throw new StockError("The parcel has not been dispatched, so it can't have been opened.");
      }
      wasOut = await cancelOpen(tx, user.id, orderId, order, fee);
      await tx
        .update(orders)
        .set({ cancelReason: reason, cancelNote: note || null })
        .where(eq(orders.id, orderId));
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "orders",
    action: "order.cancelled",
    subject: await orderSubject(orderId),
    summary:
      `Cancelled the order (${cancelWhy(reason, note)})` +
      (opened ? ` after the customer opened the parcel, ${formatMoney(fee)} charged` : "") +
      (wasOut ? "; its pieces are on their way back" : "; its pieces went back into stock"),
    orderId,
  });
  pagesChanged();
  return { ok: "Order cancelled." };
}

// "Create Return" on a delivered order. The delivery company collects the
// parcel and charges for the trip; that comes off the payout. The customer
// is paid back by bank transfer, less the part of that delivery cost they
// agreed to cover: normally all of it, less if they argued, nothing if they
// insisted on everything back. The pieces go back into stock one by one on
// the order page, once they have arrived.
export async function createReturn(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const fee = amount(form, "returnFee");
  if (text(form, "returnFee") === "" || fee === null) {
    return { error: "Enter how much of the delivery cost the customer covers (0 if none)." };
  }
  const charge = amount(form, "returnCharge");
  if (text(form, "returnCharge") === "" || charge === null) {
    return { error: "Enter what the delivery company charges for collecting the return." };
  }

  // Which pieces come back (and how many of each). Left out: all of them.
  const picksTyped = text(form, "pieces");
  const picks = picksTyped === "" ? null : readPicked(picksTyped);
  if (picksTyped !== "" && (!picks || picks.size === 0)) {
    return { error: "Tick the items the customer is returning." };
  }

  let refund = 0;
  let back = "";
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          status: orders.status,
          payment: orders.payment,
          codAmount: orders.codAmount,
          total: orders.total,
          exchangeOfId: orders.exchangeOfId,
          refundBase: orders.refundBase,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (closed.includes(order.status)) throw new StockError(`This order is already ${order.status}.`);
      if (order.status !== "delivered") {
        throw new StockError("Only a delivered order can be returned. Cancel this one instead.");
      }
      // The customer now holds the pieces of the order that replaced this one.
      const swapped = await liveExchange(tx, orderId);
      if (swapped) {
        throw new StockError(
          `This order was exchanged with ${swapped}. Create the return on that order instead.`,
        );
      }
      const paid = Number(
        order.refundBase ??
          (order.payment === "cod" || order.exchangeOfId ? order.codAmount : order.total),
      );
      // What the customer holds, and which of it comes back.
      const held = await heldPieces(tx, orderId, true);
      const picked = picks ?? new Map(held.map((piece) => [piece.id, piece.quantity]));
      if (!picksFit(held, picked)) {
        throw new StaleError("The items of this order changed meanwhile. Pick what is returned again.");
      }
      const everything = pickedAll(held, picked);
      // What comes back to them for the pieces sent back: all they paid, or
      // what they paid less the price of the pieces they keep (the product's
      // own price for that many pieces).
      const paidForThese = paidForPicked(paid, held, picked, await deliveryFeePaid(tx, orderId));
      const keeps = everything ? 0 : keptCost(held, picked);
      if (Number(fee) > paidForThese + 0.005) {
        throw new StockError(
          everything
            ? "The customer can't cover more than they paid for the order."
            : "The customer can't cover more than comes back to them for the items they return.",
        );
      }
      refund = Math.max(paidForThese - Number(fee), 0);
      back = everything
        ? ""
        : `${pickedSaid(held, picked)} (${piecesPicked(picked)} of ${piecesOf(held)} pieces; the customer keeps the rest, which costs ${formatMoney(keeps)} at the price for that many on the day of the order)`;
      await tx
        .update(orders)
        .set({
          status: "returned",
          returnedAt: sql`now()`,
          returnFee: fee,
          returnCharge: charge,
          returnAmount: everything ? null : paidForThese.toFixed(2),
          refundSentAt: null,
        })
        .where(eq(orders.id, orderId));
      // The picked pieces are on their way back; the others stay with the
      // customer.
      await markComingBack(tx, orderId, held, picked, { for: orderId, asReturn: true });
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  await audit(user, {
    area: "orders",
    action: "order.returned",
    subject: await orderSubject(orderId),
    summary:
      `Created a return${back ? ` of ${back}` : ""}: the customer covers ${formatMoney(fee)} of the delivery, return charge ${formatMoney(charge)}, refund ${formatMoney(refund)}`,
    orderId,
  });
  pagesChanged();
  return { ok: "Return created." };
}

// For the return pop-up and the exchange screen: the pieces the customer of
// a delivered order holds, and what they paid for them.
export async function customerHolds(
  orderId: string,
): Promise<{ error: string } | { paid: number; deliveryFee: number; pieces: HeldPiece[] }> {
  await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const [order] = await db
    .select({
      status: orders.status,
      payment: orders.payment,
      codAmount: orders.codAmount,
      total: orders.total,
      exchangeOfId: orders.exchangeOfId,
      refundBase: orders.refundBase,
    })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) return { error: "Order not found." };
  if (order.status !== "delivered") return { error: "Only a delivered order can be returned or exchanged." };
  const paid = Number(
    order.refundBase ??
      (order.payment === "cod" || order.exchangeOfId ? order.codAmount : order.total),
  );
  return {
    paid,
    // The delivery fee they were charged for the goods, which they still owe
    // when they keep some of the pieces.
    deliveryFee: await deliveryFeePaid(db, orderId),
    pieces: await heldPieces(db, orderId),
  };
}

// Ticked on a returned order once the customer's money has been sent back
// by bank transfer (and unticked if that was a mistake).
export async function markRefund(orderId: string, sent: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const refused = await db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        payment: orders.payment,
        exchangeOfId: orders.exchangeOfId,
        refundBase: orders.refundBase,
        codAmount: orders.codAmount,
        riderCash: orders.riderCash,
        riderShortDecision: orders.riderShortDecision,
        riderShortAmount: orders.riderShortAmount,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.status, "returned")))
      .for("update");
    if (!order) return "Only a returned order has a refund.";
    // The rider took less than the COD: what the customer really paid must be
    // known first. (An exchange gives back what was paid on the first order.)
    if (sent && order.refundBase === null && missingCash(order) >= 0.01) {
      return `The rider collected ${formatMoney(order.riderCash)} of ${formatMoney(order.codAmount)}. An Owner says on Riders, under Cash missing, what the rest is first.`;
    }
    await tx
      .update(orders)
      .set({
        refundSentAt: sent ? sql`now()` : null,
        // (What had been sent back is kept on an order whose COD was lowered
        // afterwards. Not sent after all: it follows the COD again.)
        ...(!sent && order.exchangeOfId === null ? { refundBase: null } : {}),
      })
      .where(eq(orders.id, orderId));
    return null;
  });
  if (refused) {
    pagesChanged();
    return { error: refused };
  }
  await audit(user, {
    area: "orders",
    action: "order.refund",
    subject: await orderSubject(orderId),
    summary: sent ? "Marked the refund as sent to the customer" : "Marked the refund as not sent yet",
    orderId,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// What happened to a piece that was on its way back, picked on the order
// page once it arrived: put back into stock, thrown away, or not coming back
// after all. "Back into stock" and "thrown away" stay as they are for
// staff, so a piece can never be counted in twice.
//
// An Owner or the System Admin can put a wrong choice right afterwards
// (`was`: what the piece is marked as on their screen). Stock follows what
// is true now: a piece that was counted back in and is not in stock after
// all is taken out again, one that was thrown away by mistake is counted
// in. If the piece is no longer marked as their screen showed, nothing is
// changed.
export async function settleItem(
  itemId: string,
  state: "stock" | "discarded" | "none" | "waiting",
  was?: "stock" | "discarded",
): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(itemId)) return { error: "That item was not found." };
  if (!["stock", "discarded", "none", "waiting"].includes(state)) {
    return { error: "Choose what happened to the item." };
  }
  if (was !== undefined && was !== "stock" && was !== "discarded") {
    return { error: "Choose what happened to the item." };
  }
  if (was !== undefined && user.role === "staff") {
    return { error: "Only an Owner or the System Admin can change a piece that was already settled." };
  }
  if (was !== undefined && was === state) return { ok: "Saved." };
  let settled: { orderId: string; subject: string; piece: string; short: number } | null = null;

  try {
    await db.transaction(async (tx) => {
      // The order is locked before its item, the same way round as
      // everywhere else, so two people can't block each other.
      const [which] = await tx
        .select({ orderId: orderItems.orderId })
        .from(orderItems)
        .where(eq(orderItems.id, itemId));
      if (!which) throw new StockError("That item was not found.");
      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          number: orders.number,
          ref: orders.trackingNumber,
          dispatchedAt: orders.dispatchedAt,
        })
        .from(orders)
        .where(eq(orders.id, which.orderId))
        .for("update");
      const [item] = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.id, itemId))
        .for("update");
      if (!order || !item) throw new StockError("That item was not found.");
      // Only an exchange that was not cancelled brings the old pieces back.
      const exchange = (await liveExchange(tx, order.id)) ?? undefined;
      // Pieces only come back from a return, a parcel refused after it was
      // sent out, or an order that was exchanged.
      const comingBack =
        order.status === "returned" ||
        (order.status === "cancelled" && isOut(order)) ||
        exchange !== undefined;
      if (!comingBack) throw new StockError("Nothing is coming back from this order.");
      // A piece the customer keeps was never on its way back.
      if (item.backState === "kept") {
        throw new StockError("The customer keeps this item: it is not part of what comes back.");
      }
      if (was !== undefined && item.backState !== was) {
        // Someone else changed it in the meantime: the screen is brought up to date.
        throw new StaleError(
          "This item was changed by someone else in the meantime. Nothing was changed: look at it again.",
        );
      }
      if (was === undefined && (item.backState === "stock" || item.backState === "discarded")) {
        throw new StockError(
          item.backState === "stock"
            ? "This item was already put back into stock."
            : "This item was already marked as discarded.",
        );
      }
      const reason = order.status === "cancelled" ? "cancelled" : "return";
      let short = 0;
      if (was === "stock") {
        // It was counted back in, and is not in stock after all: taken out
        // again, under the same heading it came in by, so the two cancel
        // out. If the piece was sold on in the meantime the stock goes
        // below zero, which is the truth: an order is owed a piece.
        const after = await changeStock(tx, {
          variantId: item.variantId,
          change: -item.quantity,
          reason,
          note: `Order ${orderName(order.ref, order.number)}: not back in stock after all (corrected)`,
          orderId: order.id,
          userId: user.id,
          short: true,
        });
        short = piecesShort(item.quantity, after);
      }
      if (state === "stock") {
        await changeStock(tx, {
          variantId: item.variantId,
          change: item.quantity,
          reason,
          note: `Order ${orderName(order.ref, order.number)}: received back${was ? " (corrected)" : ""}`,
          orderId: order.id,
          userId: user.id,
        });
      }
      await tx
        .update(orderItems)
        .set({
          backState: state === "waiting" ? null : state,
          backAt: state === "waiting" ? null : sql`now()`,
        })
        .where(eq(orderItems.id, itemId));
      const [piece] = await tx
        .select({ size: variants.size, color: variants.color })
        .from(variants)
        .where(eq(variants.id, item.variantId));
      settled = {
        orderId: order.id,
        subject: `Order ${orderName(order.ref, order.number)}`,
        piece: `${item.quantity} × ${piece ? pieceWords({ ...piece, print: item.print }) : ""}`,
        short,
      };
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  const done = settled as { orderId: string; subject: string; piece: string; short: number } | null;
  if (done) {
    await audit(user, {
      area: "orders",
      action: "order.item_" + state,
      subject: done.subject,
      summary:
        done.piece +
        (state === "stock"
          ? " received back into stock"
          : state === "discarded"
            ? " received and discarded"
            : state === "none"
              ? " marked as not coming back"
              : " marked as awaited again") +
        (was ? ` (corrected: it was marked as ${was === "stock" ? "back in stock" : "discarded"})` : ""),
      orderId: done.orderId,
    });
  }
  pagesChanged();
  return {
    ok:
      done && done.short > 0
        ? `Saved. That size is now ${done.short} ${done.short === 1 ? "piece" : "pieces"} short: it was sold on while it counted as in stock.`
        : "Saved.",
  };
}

// "Correct journey" on the order page, for the System Admin only: when an
// audit shows an order was marked wrongly (delivered when it was really
// cancelled, returned when it was really delivered, and so on), set what
// really happened in one go. Any state can be reached from any other.
//
// Stock follows what is physically true:
//   - an order that is (back) on its way or with the customer has its pieces
//     out, so pieces that were put back into stock for it are taken out again;
//   - cancelled before the parcel was sent out: its pieces go back now;
//   - cancelled after it was sent out, or returned: the pieces are on their
//     way back and are settled one by one on the order page, as always.
const journeyTargets = ["new", "portal", "dispatched", "delivered", "cancelled", "returned"] as const;
type JourneyTarget = (typeof journeyTargets)[number];
const journeyStatus: Record<JourneyTarget, Status> = {
  new: "new",
  portal: "confirmed",
  dispatched: "shipped",
  delivered: "delivered",
  cancelled: "cancelled",
  returned: "returned",
};
const statusName: Record<Status, string> = {
  new: "New",
  confirmed: "In portal",
  packed: "In portal",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

export async function correctJourney(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (user.role !== "admin") {
    return { error: "Only the System Admin can correct an order's journey." };
  }
  if (!isUuid(orderId)) return { error: "Order not found." };
  const target = journeyTargets.find((one) => one === text(form, "target"));
  if (!target) return { error: "Choose what really happened to the order." };
  // The state the pop-up was opened on.
  const was = text(form, "was");
  // An order that was exchanged: "it was cancelled in truth, and the order
  // made as its exchange is an order of its own".
  const separate = target === "cancelled" && form.get("separate") === "on";

  // Did the parcel leave the building? Always for a dispatched, delivered or
  // returned order; for a cancelled one it is asked.
  const sentOut =
    target === "cancelled"
      ? form.get("sentOut") === "on"
      : target === "dispatched" || target === "delivered" || target === "returned";
  const withCompany = target === "portal" || sentOut;
  const companyId = text(form, "companyId");
  // An order that is with one of our riders can stay with them.
  const keepRider = withCompany && companyId === "rider";
  if (withCompany && !keepRider && !isUuid(companyId)) return { error: "Choose the delivery company." };
  const reached = target === "delivered" || target === "returned";
  const charge = reached ? amount(form, "deliveryCharge") : null;
  if (reached && (text(form, "deliveryCharge") === "" || charge === null)) {
    return { error: "Enter the delivery charge of this order." };
  }
  const opened = target === "cancelled" && form.get("opened") === "on";
  if (opened && !sentOut) {
    return { error: "A parcel that was not sent out can't have been opened by the customer." };
  }
  const cancelFee = opened ? amount(form, "cancelFee") : null;
  if (opened && (text(form, "cancelFee") === "" || cancelFee === null)) {
    return { error: "Enter what the delivery company charges for the opened parcel." };
  }
  const returnFee = target === "returned" ? amount(form, "returnFee") : null;
  const returnCharge = target === "returned" ? amount(form, "returnCharge") : null;
  if (target === "returned") {
    if (text(form, "returnFee") === "" || returnFee === null) {
      return { error: "Enter how much of the delivery cost the customer covers (0 if none)." };
    }
    if (text(form, "returnCharge") === "" || returnCharge === null) {
      return { error: "Enter what the delivery company charges for collecting the return." };
    }
  }

  // The real day of each step can be given; left alone, a step keeps the
  // date it has, and a new step is dated now.
  const { timezone } = await getPrefs();
  const days: Record<"deliveredOn" | "returnedOn" | "cancelledOn", string | null> = {
    deliveredOn: null,
    returnedOn: null,
    cancelledOn: null,
  };
  for (const [field, what, used] of [
    ["deliveredOn", "delivery date", reached],
    ["returnedOn", "return date", target === "returned"],
    ["cancelledOn", "cancellation date", target === "cancelled"],
  ] as const) {
    if (!used) continue;
    const picked = readDay(form, field, what, timezone);
    if ("error" in picked) return { error: picked.error };
    days[field] = picked.date;
  }
  if (days.deliveredOn && days.returnedOn && days.returnedOn < days.deliveredOn) {
    return { error: "The return date can't be before the delivery date." };
  }

  let log: { subject: string; from: Status; pieces: string } | null = null;
  // The orders that stopped being this one's exchange.
  let freed: { id: string; name: string; cod: string }[] = [];
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          status: orders.status,
          number: orders.number,
          ref: orders.trackingNumber,
          dispatchedAt: orders.dispatchedAt,
          payment: orders.payment,
          codAmount: orders.codAmount,
          total: orders.total,
          exchangeOfId: orders.exchangeOfId,
          refundBase: orders.refundBase,
          returnAmount: orders.returnAmount,
          riderId: orders.riderId,
          riderCash: orders.riderCash,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (was && was !== order.status) {
        throw new StaleError();
      }
      if (keepRider && !order.riderId) throw new StockError("This order is not with a rider. Choose the delivery company.");
      const name = orderName(order.ref, order.number);
      // What happened next is on the order that replaced this one.
      const swapped = await liveExchange(tx, orderId);
      if (swapped) {
        if (!separate) {
          throw new StockError(
            `This order was exchanged with ${swapped}. Correct (or cancel) that order first.`,
          );
        }
        freed = await separateExchange(tx, orderId);
      }
      // A cancelled exchange can only come back while the order it replaces
      // is still delivered and was not exchanged again.
      if (order.exchangeOfId && order.status === "cancelled" && target !== "cancelled") {
        const [original] = await tx
          .select({ status: orders.status, exchangeOfId: orders.exchangeOfId })
          .from(orders)
          .where(eq(orders.id, order.exchangeOfId))
          // Held still, so it can't be returned or reopened at this very moment.
          .for("update");
        const again = await liveExchange(tx, order.exchangeOfId);
        if (!original || original.status !== "delivered" || again) {
          throw new StockError(
            again
              ? `The order this one replaces was exchanged again with ${again}, so this exchange has to stay cancelled.`
              : "The order this one replaces is no longer delivered, so this exchange has to stay cancelled.",
          );
        }
        // Cancelling it let go of which pieces of that order come back and
        // which the customer keeps. With one piece there is nothing to
        // choose; with more, opening it again would take every piece as
        // coming back, and a later return would pay back too much.
        const [{ pieces }] = await tx
          .select({ pieces: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
          .from(orderItems)
          .where(eq(orderItems.orderId, order.exchangeOfId));
        if (pieces > 1 || original.exchangeOfId) {
          throw new StockError(
            "This exchange was cancelled, and with that it was let go which pieces of the order it replaces come back. Make the exchange again from that order instead, so the pieces can be picked.",
          );
        }
      }
      if (withCompany && !keepRider) {
        const [company] = await tx
          .select({ id: deliveryCompanies.id })
          .from(deliveryCompanies)
          .where(eq(deliveryCompanies.id, companyId));
        if (!company) throw new StockError("That delivery company no longer exists.");
      }
      // An order that stays returned keeps which pieces came back (and so
      // what is refunded for them); one that becomes returned here is a
      // return of everything.
      const staysReturned = target === "returned" && order.status === "returned";
      if (target === "returned") {
        const paid = Number(
          (staysReturned ? order.returnAmount : null) ??
            order.refundBase ??
            (order.payment === "cod" || order.exchangeOfId ? order.codAmount : order.total),
        );
        if (Number(returnFee) > paid + 0.005) {
          throw new StockError("The customer can't cover more than they paid for the order.");
        }
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId))
        .for("update");
      const wasClosed = closed.includes(order.status);
      const open = target !== "cancelled" && target !== "returned";
      let takenOut = 0;
      let putBack = 0;
      // Of the pieces taken out again, how many were not in stock.
      let notThere = 0;
      if (open && (wasClosed || target !== "delivered")) {
        // The pieces are out with the order again.
        for (const item of inStockOrder(items)) {
          if (item.backState !== "stock") continue;
          // Like a new order, it may be for pieces that are no longer (or
          // never were) there: the stock then goes below zero by those.
          const after = await changeStock(tx, {
            variantId: item.variantId,
            change: -item.quantity,
            reason: "sale",
            note: `Order ${name}: journey corrected`,
            orderId,
            userId: user.id,
            short: true,
          });
          notThere += piecesShort(item.quantity, after);
          takenOut += item.quantity;
        }
        await tx
          .update(orderItems)
          .set({ backState: null, backAt: null, backFor: null, backReturn: false })
          .where(eq(orderItems.orderId, orderId));
        // A return that is undone: the pieces it had asked back from the
        // earlier orders of an exchange are with the customer again too,
        // and those already put back into stock for it come out again.
        if (order.status === "returned") {
          await releasePieces(tx, { for: orderId, asReturn: true }, orderId, async (line) => {
            const after = await changeStock(tx, {
              variantId: line.variantId,
              change: -line.quantity,
              reason: "sale",
              note: `Order ${name}: journey corrected`,
              orderId: line.orderId,
              userId: user.id,
              short: true,
            });
            notThere += piecesShort(line.quantity, after);
            takenOut += line.quantity;
          });
        }
      } else if (!open && sentOut && order.dispatchedAt === null) {
        // It was recorded as never sent out, so its pieces were put straight
        // back into stock; in truth the parcel left. They come out again and
        // are awaited back like any other parcel on its way home.
        for (const item of inStockOrder(items)) {
          if (item.backState !== "stock") continue;
          // Like a new order, it may be for pieces that are no longer (or
          // never were) there: the stock then goes below zero by those.
          const after = await changeStock(tx, {
            variantId: item.variantId,
            change: -item.quantity,
            reason: "sale",
            note: `Order ${name}: journey corrected`,
            orderId,
            userId: user.id,
            short: true,
          });
          notThere += piecesShort(item.quantity, after);
          takenOut += item.quantity;
          await tx
            .update(orderItems)
            .set({ backState: null, backAt: null })
            .where(eq(orderItems.id, item.id));
        }
      } else if (!open && !sentOut) {
        // Cancelled before it left: the pieces never went anywhere.
        for (const item of inStockOrder(items)) {
          if (item.backState === "stock" || item.backState === "discarded") continue;
          await changeStock(tx, {
            variantId: item.variantId,
            change: item.quantity,
            reason: "cancelled",
            note: `Order ${name}: journey corrected`,
            orderId,
            userId: user.id,
          });
          await tx
            .update(orderItems)
            .set({ backState: "stock", backAt: sql`now()` })
            .where(eq(orderItems.id, item.id));
          putBack += item.quantity;
        }
      }
      if (!open && !staysReturned) {
        if (target === "returned") {
          // A return of everything the customer holds: this order's pieces,
          // and those kept from the earlier orders of an exchange.
          const held = await heldPieces(tx, orderId, true);
          await markComingBack(
            tx,
            orderId,
            held,
            new Map(held.map((piece) => [piece.id, piece.quantity])),
            { for: orderId, asReturn: true },
          );
        } else {
          // Cancelled: nothing of it is "kept by the customer" any more.
          await forgetKept(tx, orderId);
          if (order.exchangeOfId && order.status !== "cancelled") {
            // What its return had asked back from earlier orders, and what
            // it brought back as an exchange, is with the customer again.
            if (order.status === "returned") {
              await releasePieces(tx, { for: orderId, asReturn: true }, order.exchangeOfId);
            }
            await undoExchange(tx, orderId, order.exchangeOfId);
          }
        }
      }

      // A step that already has its date keeps it; a new one is dated now.
      const kept = (column: AnyColumn) => sql`coalesce(${column}, now())`;
      // With a day given: that day (at noon, in the business's time zone),
      // unless the step already has a time on that very day.
      const dated = (column: AnyColumn, day: string | null) =>
        day === null
          ? kept(column)
          : sql`case
              when (${column} at time zone ${timezone})::date = ${day}::date then ${column}
              else ((${day}::date + time '12:00') at time zone ${timezone})
            end`;
      await tx
        .update(orders)
        .set({
          status: journeyStatus[target],
          ...notInExport,
          // Cancelled before it was sent out: whether it had reached the
          // portal stays as it was recorded.
          ...(target === "cancelled" && !sentOut
            ? {}
            : { portalAt: withCompany ? kept(orders.portalAt) : null }),
          dispatchedAt: sentOut ? kept(orders.dispatchedAt) : null,
          deliveredAt: reached ? dated(orders.deliveredAt, days.deliveredOn) : null,
          // Who carries it: the company chosen, or the rider it is with. The
          // rider holds its cash only while it counts as delivered to the
          // customer (delivered, or delivered and then returned).
          ...(withCompany
            ? keepRider
              ? {
                  deliveryCompanyId: null,
                  riderCash: reached ? (order.riderCash ?? codDue(order)) : null,
                  ...(reached ? {} : noShort),
                  ...(target === "dispatched" ? {} : { riderFailedAt: null, riderNote: null }),
                  ...(reached ? { riderScheduledFor: null } : {}),
                }
              : { deliveryCompanyId: companyId, ...noRider }
            : target === "new"
              ? { deliveryCompanyId: null, ...noRider }
              : { riderCash: null, ...noShort }),
          deliveryCharge: charge,
          returnedAt: target === "returned" ? dated(orders.returnedAt, days.returnedOn) : null,
          returnFee,
          returnCharge,
          ...(staysReturned ? {} : { returnAmount: null }),
          // A refund already sent stays sent while the order stays returned.
          ...(target === "returned" && order.status === "returned"
            ? {}
            : { refundSentAt: null, ...(order.exchangeOfId === null ? { refundBase: null } : {}) }),
          cancelledAt: target === "cancelled" ? dated(orders.cancelledAt, days.cancelledOn) : null,
          cancelFee,
          // (An order that is no longer cancelled has no reason for it.)
          ...(target === "cancelled" ? {} : { cancelReason: null, cancelNote: null }),
          // Opened again after it was cancelled: its parcel was taken apart
          // when its pieces went back on the shelf, so it is not "packed"
          // (nor on hold) from before. It is packed anew.
          ...(order.status === "cancelled" && target !== "cancelled"
            ? { packedAt: null, packedByName: null, packHoldAt: null, packHoldByName: null }
            : {}),
        })
        .where(eq(orders.id, orderId));

      const count = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;
      log = {
        subject: `Order ${name}`,
        from: order.status,
        pieces:
          takenOut > 0
            ? `; ${count(takenOut)} taken out of stock again` +
              (notThere > 0 ? ` (${notThere} of them not in stock)` : "")
            : putBack > 0
              ? `; ${count(putBack)} put back into stock`
              : "",
      };
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  const entry = log as { subject: string; from: Status; pieces: string } | null;
  if (entry) {
    const to = journeyStatus[target];
    const numbers = [
      charge !== null ? `delivery charge ${formatMoney(charge)}` : "",
      target === "returned"
        ? `the customer covers ${formatMoney(returnFee)} of the delivery, return charge ${formatMoney(returnCharge)}`
        : "",
      target === "cancelled"
        ? sentOut
          ? opened
            ? `the parcel was sent out and opened, ${formatMoney(cancelFee)} charged`
            : "the parcel was sent out"
          : "the parcel was never sent out"
        : "",
    ]
      .filter(Boolean)
      .join(", ");
    await audit(user, {
      area: "orders",
      action: "order.corrected",
      subject: entry.subject,
      summary:
        (entry.from === to
          ? `Corrected the journey details (${statusName[to]})`
          : `Corrected the journey: ${statusName[entry.from]} → ${statusName[to]}`) +
        (numbers ? `: ${numbers}` : "") +
        entry.pieces +
        (freed.length > 0
          ? `; ${freed.map((one) => `Order ${one.name}`).join(", ")}, made as its exchange, is now an order of its own`
          : ""),
      orderId,
    });
    for (const one of freed) {
      await audit(user, {
        area: "orders",
        action: "order.exchange_separated",
        subject: `Order ${one.name}`,
        summary: `No longer an exchange of ${entry.subject} (that order was cancelled in truth): it is an order of its own, with its COD of ${formatMoney(one.cod)}`,
        orderId: one.id,
      });
    }
  }
  pagesChanged();
  return { ok: "Journey corrected." };
}

// "Edit items" on the order page: change what is in an order. Lines can be added, removed, and have their quantity and price
// changed. Stock follows: pieces added are taken out of stock, pieces removed
// go back. Not allowed once the order is closed, was exchanged, or has pieces
// that already came back, since its stock and money are settled then.
export async function editOrderItems(
  orderId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (!isUuid(orderId)) return { error: "Order not found." };
  const lines = readLines(form);
  if (!lines) return { error: "Something is wrong with the items. Please check them." };
  if (lines.length === 0) return { error: "An order needs at least one item. Delete the order instead." };
  const codTyped = text(form, "cod");
  const codAmount = amount(form, "cod");
  if (codTyped === "" || codAmount === null) return { error: "The COD must be a number." };

  let log: { subject: string; before: string; after: string; cod: string } | null = null;
  // Pieces added although they were not in stock.
  const notThere: string[] = [];
  try {
    await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          status: orders.status,
          number: orders.number,
          ref: orders.trackingNumber,
          shippingFee: orders.shippingFee,
          payment: orders.payment,
          codAmount: orders.codAmount,
          exchangeOfId: orders.exchangeOfId,
        })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for("update");
      if (!order) throw new StockError("Order not found.");
      if (closed.includes(order.status)) {
        throw new StockError(`This order is ${order.status}, so its items can't be changed.`);
      }
      const before = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId))
        .for("update");
      // An order that was exchanged can be put right too. Its pieces are the
      // ones that come back, and some may already be settled (put back into
      // stock, discarded, not coming back). A size and color that stays on
      // the order keeps how it was settled; one that is added is awaited
      // back like the rest.
      const settledAs = new Map<
        string,
        { state: (typeof before)[number]["backState"]; at: Date | null; backFor: string | null; backReturn: boolean }
      >();
      for (const item of before) {
        const known = settledAs.get(item.variantId);
        if (known && known.state !== item.backState) {
          throw new StockError(
            "The same item is on this order twice, settled in two different ways. Its items can't be changed here.",
          );
        }
        settledAs.set(item.variantId, {
          state: item.backState,
          at: item.backAt,
          backFor: known?.backFor ?? item.backFor,
          backReturn: known?.backReturn ?? item.backReturn,
        });
      }

      // How many of each item the order takes now, against what it took.
      const had = new Map<string, number>();
      for (const item of before) had.set(item.variantId, (had.get(item.variantId) ?? 0) + item.quantity);
      const wants = new Map<string, number>();
      for (const line of lines) wants.set(line.variantId, (wants.get(line.variantId) ?? 0) + line.quantity);
      const touched = [...new Set([...had.keys(), ...wants.keys()])];
      const found = await tx
        .select({
          id: variants.id,
          size: variants.size,
          color: variants.color,
          stock: variants.stock,
          cost: variants.cost,
          price: variants.price,
          price2: products.price2,
          price3: products.price3,
          price4: products.price4,
          name: products.name,
          stopAtZero: products.stopAtZero,
          printed: products.printed,
        })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(inArray(variants.id, touched))
        // Always in the same order, so two changes can't wait on each other.
        .orderBy(variants.id)
        .for("update", { of: variants });
      if (found.length !== touched.length) throw new StockError("One of the items no longer exists.");
      await checkPrints(tx, lines, found, before);
      const name = orderName(order.ref, order.number);
      for (const item of found) {
        // Pieces that came back into stock are no longer out with the
        // order: changing them moves no stock (they left and returned).
        const back = settledAs.get(item.id)?.state === "stock";
        const more = back ? 0 : (wants.get(item.id) ?? 0) - (had.get(item.id) ?? 0);
        // Counted as part of the sale either way, so "units sold" stays right.
        // Pieces added may be more than there are: the order is then short.
        const after = await changeStock(tx, {
          variantId: item.id,
          change: -more,
          reason: "sale",
          note: `Order ${name} edited`,
          orderId,
          userId: user.id,
          short: true,
        });
        const lacking = more > 0 ? piecesShort(more, after) : 0;
        if (lacking > 0 && item.stopAtZero && !manages(user.role)) {
          throw new StockError(outOfStock(item, more - lacking));
        }
        if (lacking > 0) notThere.push(`${lacking} × ${sizeOf(item)}`);
      }

      await tx.delete(orderItems).where(eq(orderItems.orderId, orderId));
      // A piece that was already on the order keeps the cost it had then; a
      // newly added one takes today's.
      const costWas = new Map(before.map((item) => [item.variantId, item.unitCost]));
      const costNow = new Map(found.map((item) => [item.id, item.cost]));
      // The same goes for the product's prices for several pieces: a piece
      // that stays keeps the prices of the day the order was taken.
      const listWas = new Map(before.map((item) => [item.variantId, item]));
      const listNow = new Map(found.map((item) => [item.id, item]));
      const pricesOf = (line: Line) => {
        const was =
          before.find((item) => item.variantId === line.variantId && item.print === line.print) ??
          listWas.get(line.variantId);
        if (!was) return pricesThatDay(line, listNow.get(line.variantId));
        // Its price was changed by hand in this edit: it is outside them now.
        const retyped = Math.abs(Number(line.unitPrice) - Number(was.unitPrice)) > 0.004;
        return retyped
          ? { ownPrice: true, price2: null, price3: null, price4: null }
          : { ownPrice: was.ownPrice, price2: was.price2, price3: was.price3, price4: was.price4 };
      };
      await tx.insert(orderItems).values(
        lines.map((line) => ({
          ...line,
          orderId,
          ...pricesOf(line),
          backState: settledAs.get(line.variantId)?.state ?? null,
          backAt: settledAs.get(line.variantId)?.at ?? null,
          backFor: settledAs.get(line.variantId)?.backFor ?? null,
          backReturn: settledAs.get(line.variantId)?.backReturn ?? false,
          unitCost: costWas.has(line.variantId)
            ? costWas.get(line.variantId)
            : Number(costNow.get(line.variantId)) > 0
              ? costNow.get(line.variantId)
              : null,
        })),
      );
      const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0);
      await tx
        .update(orders)
        .set({
          total: (subtotal + Number(order.shippingFee)).toFixed(2),
          codAmount,
          payment: stillCod(order, codAmount) ? "cod" : "prepaid",
        })
        .where(eq(orders.id, orderId));
      // What the customer paid here is what a return of the order that
      // replaced it (and of any further exchange) gives back.
      if (!order.exchangeOfId) {
        const paid = stillCod(order, codAmount) ? codAmount : (subtotal + Number(order.shippingFee)).toFixed(2);
        await paidOnFirstOrderIs(tx, orderId, paid);
      }

      // In the order the lines were on the order, not the order the database
      // happened to return them.
      const byId = new Map(found.map((item) => [item.id, item]));
      const said = (list: { variantId: string; quantity: number; print: string | null }[]) => {
        const pieces = new Map<string, { what: string; quantity: number }>();
        for (const line of list) {
          const item = byId.get(line.variantId);
          const key = `${line.variantId} ${line.print ?? ""}`;
          const piece = pieces.get(key) ?? {
            what: item ? pieceWords({ size: item.size, color: item.color, print: line.print }) : "",
            quantity: 0,
          };
          piece.quantity += line.quantity;
          pieces.set(key, piece);
        }
        return [...pieces.values()].map((piece) => `${piece.quantity} ${piece.what}`).join(", ");
      };
      log = {
        subject: `Order ${name}`,
        before: said(before),
        after: said(lines),
        cod:
          (Number(order.codAmount) === Number(codAmount)
            ? ""
            : `; COD ${formatMoney(order.codAmount)} → ${formatMoney(codAmount)}`) +
          (notThere.length ? `. Not in stock when they were added: ${notThere.join(", ")}` : ""),
      };
    });
  } catch (err) {
    // The screen was behind: it is brought up to date, so a second try
    // starts from what the order really is now.
    if (err instanceof StaleError) pagesChanged();
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
  const entry = log as { subject: string; before: string; after: string; cod: string } | null;
  if (entry) {
    await audit(user, {
      area: "orders",
      action: "order.items",
      subject: entry.subject,
      summary: `Changed the items from "${entry.before}" to "${entry.after}"${entry.cod}`,
      orderId,
    });
  }
  pagesChanged();
  return { ok: "Items saved." };
}
