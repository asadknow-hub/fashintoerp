import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { customers, deliveryCompanies, orderItems, orders, products, variants } from "@/db/schema";
import { writeCsv } from "@/lib/csv-write";
import { formatMoney, orderName, phoneCore, pieceWords } from "@/lib/format";
import { DEFAULT_COUNTRY } from "@/lib/locations";
import { type Cell, writeXlsx } from "@/lib/xlsx-write";

// "Export for AWB" on the Order Board: the New orders written into the file
// the delivery company's system takes in one upload, so their airway bills
// are made in one go instead of being typed there one by one.
//
// Each delivery company has its own file. Which one a company takes is told
// from its name: RideNow has its own (a CSV), every other company gets the
// Excel sheet (Turbo Dash's).
export type AwbFormat = "turbodash" | "ridenow";
export const awbFormatOf = (company: string | null | undefined): AwbFormat =>
  /ride[^a-z0-9]*now/i.test(company ?? "") ? "ridenow" : "turbodash";

// The Excel sheet is theirs: one called "Orders", with these columns in
// this order. A row is one order.
export const AWB_COLUMNS = [
  "ReceiverName",
  "COD",
  "MobileNumber",
  "MobileNumber2",
  "ShipperRef",
  "CityCode",
  "Area",
  "Address",
  "Instructions",
  "Description",
  "IsExchange",
  "Weight",
] as const;

// Their code for each city, as the delivery company gave them. (They write
// "Ras Al Kaimah"; both spellings are known.) "Remote Area" is their own
// name for places outside the cities.
const CITY_CODES: Record<string, string> = {
  "abu dhabi": "AUH",
  dubai: "DXB",
  sharjah: "SHJ",
  ajman: "AJM",
  "al ain": "ALN",
  fujairah: "FUJ",
  "umm al quwain": "UMQ",
  "ras al khaimah": "RAK",
  "ras al kaimah": "RAK",
  "remote area": "REA",
};
export function awbCity(city: string | null | undefined) {
  const name = (city ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!name) return null;
  if (CITY_CODES[name]) return CITY_CODES[name];
  // A city already written as its code.
  const code = name.toUpperCase();
  return Object.values(CITY_CODES).includes(code) ? code : null;
}

// RideNow's bulk upload: a CSV with these columns in this order, as their
// template has them. A row is one order.
export const RIDENOW_COLUMNS = [
  "sellerReferenceNumber",
  "recipientName",
  "recipientPhone",
  "recipientPhone2",
  "recipientBuilding",
  "recipientStreet",
  "recipientLandmark",
  "recipientFlat",
  "recipientAddress",
  "recipientCity",
  "recipientLocationUrl",
  "description",
  "deliveryInstructions",
  "weightKg",
  "packageCount",
  "codAmount",
  "serviceType",
] as const;

// A city as RideNow writes it: its plain name.
const CITY_NAMES: Record<string, string> = {
  AUH: "Abu Dhabi",
  DXB: "Dubai",
  SHJ: "Sharjah",
  AJM: "Ajman",
  ALN: "Al Ain",
  FUJ: "Fujairah",
  UMQ: "Umm Al Quwain",
  RAK: "Ras Al Khaimah",
};
// A mobile number as RideNow writes it: "+971551234567". (A number of
// another country is left as it is.)
function fullPhone(phone: string | null | undefined) {
  const typed = (phone ?? "").trim();
  if (!typed) return "";
  const abroad =
    (typed.startsWith("+") && !typed.startsWith("+971")) || (typed.startsWith("00") && !typed.startsWith("00971"));
  const core = phoneCore(typed);
  return abroad || !core ? typed : "+971" + core;
}
// Words for one cell of a CSV: on one line, and never read as a formula by
// a spreadsheet that opens the file.
function words(text: string | null | undefined) {
  const plain = (text ?? "").replace(/\s+/g, " ").trim();
  return /^[=+\-@]/.test(plain) ? "'" + plain : plain;
}

// What is inside each of some orders, in one line as the delivery company
// reads it: "Mens Trouser Wideleg - 1 S Black, 1 S Grey; Nike Hoodie - 1 M
// Black".
export async function itemsInside(tx: Tx | typeof db, orderIds: string[]) {
  const said = new Map<string, string>();
  if (orderIds.length === 0) return said;
  const lines = await tx
    .select({
      orderId: orderItems.orderId,
      quantity: orderItems.quantity,
      product: products.name,
      size: variants.size,
      color: variants.color,
      print: orderItems.print,
    })
    .from(orderItems)
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(products.name), asc(variants.createdAt));
  const inside = new Map<string, Map<string, Map<string, number>>>();
  for (const line of lines) {
    const byProduct = inside.get(line.orderId) ?? new Map<string, Map<string, number>>();
    const pieces = byProduct.get(line.product) ?? new Map<string, number>();
    // "S Black", as the orders list writes it.
    const label = pieceWords(line);
    pieces.set(label, (pieces.get(label) ?? 0) + line.quantity);
    byProduct.set(line.product, pieces);
    inside.set(line.orderId, byProduct);
  }
  for (const [orderId, byProduct] of inside) {
    said.set(
      orderId,
      [...byProduct]
        .map(([product, pieces]) => `${product} - ${[...pieces].map(([label, n]) => `${n} ${label}`.trim()).join(", ")}`)
        .join("; "),
    );
  }
  return said;
}

// Which of these orders hold a piece that is printed to order and nobody
// knows its print yet: such a parcel can't be packed.
export async function printToChoose(tx: Tx | typeof db, orderIds: string[]) {
  if (orderIds.length === 0) return new Set<string>();
  const rows = await tx
    .selectDistinct({ orderId: orderItems.orderId })
    .from(orderItems)
    .innerJoin(variants, eq(variants.id, orderItems.variantId))
    .innerJoin(products, eq(products.id, variants.productId))
    .where(
      and(
        inArray(orderItems.orderId, orderIds),
        eq(products.printed, true),
        sql`${orderItems.print} is null`,
        sql`${orderItems.backState} is null`,
      ),
    );
  return new Set(rows.map((row) => row.orderId));
}

export type AwbOrder = {
  id: string;
  name: string;
  customer: string;
  city: string;
  area: string;
  cod: string;
  items: string;
  // Its packing is on hold (it is in the board's "On hold for packing").
  held: boolean;
  // Why it can't go into each company's file, when it can't.
  problems: Record<AwbFormat, string | null>;
  // The line of each file it becomes.
  rows: Record<AwbFormat, Cell[]>;
  exportedAt: Date | null;
  exportedBy: string | null;
  companyId: string | null;
};

// The orders that are still New, oldest first, each written out as its line
// of the sheet. `ids` narrows it to some of them; `lock` holds them still.
export async function newOrders(tx: Tx | typeof db, options: { ids?: string[]; lock?: boolean } = {}) {
  if (options.ids && options.ids.length === 0) return [];
  const query = tx
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      payment: orders.payment,
      codAmount: orders.codAmount,
      exchangeOfId: orders.exchangeOfId,
      country: orders.country,
      city: orders.city,
      area: orders.area,
      street: orders.street,
      shippingAddress: orders.shippingAddress,
      phone2: orders.phone2,
      instruction: orders.instruction,
      holdAt: orders.packHoldAt,
      exportedAt: orders.awbExportedAt,
      exportedBy: orders.awbExportedByName,
      companyId: orders.awbCompanyId,
      customer: customers.name,
      phone: customers.phone,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(and(eq(orders.status, "new"), options.ids ? inArray(orders.id, options.ids) : undefined))
    .orderBy(asc(orders.createdAt), asc(orders.number));
  // Held still while they are exported or confirmed, so two people can't
  // do it to the same orders at once.
  const found = await (options.lock ? query.for("update", { of: orders }) : query);
  if (found.length === 0) return [];
  const ids = found.map((order) => order.id);
  const inside = await itemsInside(tx, ids);
  const unprinted = await printToChoose(tx, ids);
  return found.map((order): AwbOrder => {
    const name = orderName(order.ref, order.number);
    const items = inside.get(order.id) ?? "";
    const code = awbCity(order.city);
    const address = (order.street || order.shippingAddress || order.area || "").trim();
    const cod = order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;
    const abroad = !!order.country && order.country !== DEFAULT_COUNTRY;
    // What keeps it out of any company's file.
    const never = order.exchangeOfId
      ? "An exchange: create this one in their system by hand, as before."
      : !order.ref
        ? "It has no FO number."
        : abroad
          ? `It goes to ${order.country}, outside the UAE.`
          : !order.phone
            ? "It has no mobile number."
            : unprinted.has(order.id)
              ? "Its print is not chosen yet: ask the customer, then set it on the order."
              : null;
    const area = order.area?.trim() ?? "";
    const city = order.city?.trim() ?? "";
    // The street, building and flat, as one line.
    const line = (order.street || "").trim();
    return {
      id: order.id,
      name,
      customer: order.customer,
      city,
      area,
      cod: order.payment === "cod" || order.exchangeOfId ? formatMoney(order.codAmount) : "Paid",
      items,
      held: order.holdAt !== null,
      problems: {
        turbodash:
          never ??
          (!code
            ? city
              ? `Their system has no code for the city “${city}”.`
              : "It has no city."
            : !area
              ? "It has no area."
              : null),
        ridenow: never ?? (!city ? "It has no city." : !line && !area ? "It has no address." : null),
      },
      rows: {
        turbodash: [
          order.customer,
          cod,
          order.phone ?? "",
          order.phone2 || null,
          order.ref ?? "",
          code ?? "",
          area,
          address,
          order.instruction || null,
          items || null,
          null,
          1,
        ],
        ridenow: [
          order.ref ?? "",
          words(order.customer),
          fullPhone(order.phone),
          fullPhone(order.phone2) || null,
          // Their "building" is our street, building and flat in one line;
          // the whole address, with the area, is in "address".
          words(line || area),
          null,
          null,
          null,
          words([line, area].filter(Boolean).join(", ")),
          words((code && CITY_NAMES[code]) || city),
          null,
          words(items) || null,
          words(order.instruction) || null,
          1,
          1,
          cod,
          "STANDARD",
        ],
      },
      exportedAt: order.exportedAt,
      exportedBy: order.exportedBy,
      companyId: order.companyId,
    };
  });
}

// The file for some orders, as one delivery company's system takes it.
export function awbFile(list: AwbOrder[], format: AwbFormat) {
  if (format === "ridenow") return writeCsv([[...RIDENOW_COLUMNS], ...list.map((order) => order.rows.ridenow)]);
  return writeXlsx(
    "Orders",
    [[...AWB_COLUMNS], ...list.map((order) => order.rows.turbodash)],
    [24, 8, 14, 15, 12, 10, 22, 40, 26, 40, 11, 8],
  );
}

// The orders already given out and not picked up yet (the board's "Assigned
// to Riders" and "Assigned to Delivery Companies"), newest first: shown in
// the pop-up next to the New ones, so it is clear what is already done.
export type BookedOrder = {
  id: string;
  name: string;
  customer: string;
  city: string;
  area: string;
  cod: string;
  items: string;
  rider: boolean;
  // The rider or the delivery company it is with.
  with: string | null;
};
export async function bookedOrders(tx: Tx | typeof db): Promise<BookedOrder[]> {
  const found = await tx
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      payment: orders.payment,
      codAmount: orders.codAmount,
      exchangeOfId: orders.exchangeOfId,
      city: orders.city,
      area: orders.area,
      riderId: orders.riderId,
      riderName: orders.riderName,
      company: deliveryCompanies.name,
      customer: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
    .where(inArray(orders.status, ["confirmed", "packed"]))
    .orderBy(desc(orders.portalAt), desc(orders.number))
    .limit(600);
  const inside = await itemsInside(
    tx,
    found.map((order) => order.id),
  );
  return found.map((order) => ({
    id: order.id,
    name: orderName(order.ref, order.number),
    customer: order.customer,
    city: order.city?.trim() ?? "",
    area: order.area?.trim() ?? "",
    cod: order.payment === "cod" || order.exchangeOfId ? formatMoney(order.codAmount) : "Paid",
    items: inside.get(order.id) ?? "",
    rider: order.riderId !== null,
    with: order.riderId !== null ? order.riderName : order.company,
  }));
}

export const pendingAwb = sql`(${orders.status} = 'new' and ${orders.awbExportedAt} is not null)`;
