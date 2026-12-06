import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { customers, orderItems, orders, products, variants } from "@/db/schema";
import { formatMoney, orderName } from "@/lib/format";
import { DEFAULT_COUNTRY } from "@/lib/locations";
import { type Cell, writeXlsx } from "@/lib/xlsx-write";

// "Export for AWB" on the Order Board: the New orders written into the
// Excel sheet the delivery company's system takes in one upload, so their
// airway bills are made in one go instead of being typed there one by one.
//
// The sheet is theirs: one called "Orders", with these columns in this
// order. A row is one order.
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
    const label = [line.size, line.color].filter(Boolean).join(" ");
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

export type AwbOrder = {
  id: string;
  name: string;
  customer: string;
  place: string;
  cod: string;
  items: string;
  // Why it can't go into the file, when it can't.
  problem: string | null;
  // The line of the sheet it becomes.
  row: Cell[];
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
  const inside = await itemsInside(
    tx,
    found.map((order) => order.id),
  );
  return found.map((order): AwbOrder => {
    const name = orderName(order.ref, order.number);
    const items = inside.get(order.id) ?? "";
    const code = awbCity(order.city);
    const address = (order.street || order.shippingAddress || order.area || "").trim();
    const cod = order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;
    const abroad = !!order.country && order.country !== DEFAULT_COUNTRY;
    const problem = order.exchangeOfId
      ? "An exchange: create this one in their system by hand, as before."
      : !order.ref
        ? "It has no FO number."
        : abroad
          ? `It goes to ${order.country}, outside the UAE.`
          : !order.phone
            ? "It has no mobile number."
            : !code
              ? order.city
                ? `Their system has no code for the city “${order.city}”.`
                : "It has no city."
              : !order.area?.trim()
                ? "It has no area."
                : null;
    return {
      id: order.id,
      name,
      customer: order.customer,
      place: [order.area, order.city].filter(Boolean).join(", "),
      cod: order.payment === "cod" || order.exchangeOfId ? formatMoney(order.codAmount) : "Paid",
      items,
      problem,
      row: [
        order.customer,
        cod,
        order.phone ?? "",
        order.phone2 || null,
        order.ref ?? "",
        code ?? "",
        order.area?.trim() ?? "",
        address,
        order.instruction || null,
        items || null,
        null,
        1,
      ],
      exportedAt: order.exportedAt,
      exportedBy: order.exportedBy,
      companyId: order.companyId,
    };
  });
}

// The Excel file for some orders.
export function awbFile(list: AwbOrder[]) {
  return writeXlsx(
    "Orders",
    [[...AWB_COLUMNS], ...list.map((order) => order.row)],
    [24, 8, 14, 15, 12, 10, 22, 40, 26, 40, 11, 8],
  );
}

export const pendingAwb = sql`(${orders.status} = 'new' and ${orders.awbExportedAt} is not null)`;
