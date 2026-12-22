import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => numeric(name, { precision: 12, scale: 2 });

// Every table has row level security switched on with no policies. The app
// connects as the table owner, so it is unaffected, but Supabase's public
// Data API (anon key) cannot read or write anything.

/* ---------- Business settings (one row) ---------- */

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  businessName: text("business_name").notNull(),
  currency: text("currency").notNull().default("AED"),
  timezone: text("timezone").notNull().default("UTC"),
  // When an owner last downloaded a safety copy of the data.
  lastBackupAt: timestamp("last_backup_at", { withTimezone: true }),
  // When the system last saved a safety copy by itself, and when it last
  // set out to (so a copy that fails is tried again, but not at once).
  lastAutoBackupAt: timestamp("last_auto_backup_at", { withTimezone: true }),
  autoBackupTriedAt: timestamp("auto_backup_tried_at", { withTimezone: true }),
  // Our own airway bills ("Create AWB"): the phone number and address
  // printed on them as the shipper's.
  shipperPhone: text("shipper_phone"),
  shipperAddress: text("shipper_address"),
  // The total spent on marketing until now, as it used to be typed on
  // Payouts. Marketing Spend holds that total now (marketingSpend below), and
  // this is 0. (An old backup still has one: see scripts/restore.ts.)
  marketingTotal: money("marketing_total").notNull().default("0"),
  createdAt: createdAt(),
}).enableRLS();

/* ---------- Team & login ---------- */


export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    // Scrambled one-time code for getting back in after a forgotten password.
    recoveryHash: text("recovery_hash"),
    // "admin" is the one System Admin, "owner" a partner, "rider" a private
    // delivery rider (who sees only their own orders). See src/lib/roles.ts.
    role: text("role", { enum: ["admin", "owner", "staff", "logistics", "rider"] }).notNull().default("staff"),
    // Someone of the Staff who is called "Customer Support": everything they
    // may see and do is what Staff may (the role stays "staff"), and they
    // can be put on the Timetable. See roleName in src/lib/roles.ts.
    support: boolean("support").notNull().default(false),
    active: boolean("active").notNull().default(true),
    // Their job, for the Staff Details page. All optional: a partner may
    // have no salary at all.
    //   salary: what they are paid a month
    //   startDate: the day they started
    //   payDay: the day of the month the salary is due (1-31; a month that
    //     is shorter pays on its last day)
    //   employment: "active", "on_leave" or "left" (does not change whether
    //     they can sign in: that is `active`)
    salary: money("salary"),
    startDate: date("start_date", { mode: "string" }),
    payDay: integer("pay_day"),
    employment: text("employment", { enum: ["active", "on_leave", "left"] })
      .notNull()
      .default("active"),
    // The duties this person was given (see src/lib/duties.ts), shown to
    // them on their dashboard.
    duties: text("duties").array().notNull().default(sql`'{}'::text[]`),
    // A rider: what they are paid for each delivery, when they are paid that
    // way (it becomes the delivery charge of the orders they deliver).
    riderFee: money("rider_fee"),
    // When their screen last checked in: someone seen in the last couple of
    // minutes is "online". Emptied when they sign out.
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("users_role_known", sql`${t.role} IN ('admin', 'owner', 'staff', 'logistics', 'rider')`),
    check("users_rider_fee_not_negative", sql`${t.riderFee} IS NULL OR ${t.riderFee} >= 0`),
    check("users_employment_known", sql`${t.employment} IN ('active', 'on_leave', 'left')`),
    check("users_pay_day_real", sql`${t.payDay} IS NULL OR ${t.payDay} BETWEEN 1 AND 31`),
    check("users_salary_not_negative", sql`${t.salary} IS NULL OR ${t.salary} >= 0`),
    // There is only ever one System Admin.
    uniqueIndex("users_one_admin")
      .on(sql`(true)`)
      .where(sql`${t.role} = 'admin'`),
  ],
).enableRLS();

export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
).enableRLS();

export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: id(),
    email: text("email").notNull(),
    // Where the try came from, so one place can't lock a person out.
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [
    index("login_attempts_email_idx").on(t.email, t.createdAt),
    index("login_attempts_ip_idx").on(t.ip, t.createdAt),
  ],
).enableRLS();

/* ---------- Inventory ---------- */

export const products = pgTable("products", {
  id: id(),
  name: text("name").notNull(),
  // The product's own code. Each size and color has a longer SKU built on it.
  sku: text("sku"),
  category: text("category"),
  description: text("description"),
  // What 2, 3 and 4 pieces of this product cost together (see lib/offer.ts).
  // Empty means no special price for that many. The price for one piece is
  // on each variant.
  price2: money("price_2"),
  price3: money("price_3"),
  price4: money("price_4"),
  archived: boolean("archived").notNull().default(false),
  // "Stop orders at zero": Staff can't take an order (or add pieces to one)
  // for a size and color of this product that is not in stock. Switched on
  // by an Owner, usually with a fresh count, when the stock can be trusted.
  stopAtZero: boolean("stop_at_zero").notNull().default(false),
  // "On Shopify": no means the online store is sent 0 pieces of this product
  // (so it can't be bought there); orders that still arrive are imported.
  onShopify: boolean("on_shopify").notNull().default(true),
  // "Customers choose a print": it is kept plain and printed after the order
  // comes in, with one of the prints below. Stock counts the plain pieces.
  printed: boolean("printed").notNull().default(false),
  // The moment "Create in Shopify" was pressed, while it is being made there
  // (two presses never make it twice), and what is still to do by hand about
  // its photos there.
  shopifySendingAt: timestamp("shopify_sending_at", { withTimezone: true }),
  shopifyNote: text("shopify_note"),
  // The prints as they were last given to the store for it (their names and
  // pictures), and why that did not work the last time, if it didn't.
  shopifyPrints: text("shopify_prints"),
  shopifyPrintsNote: text("shopify_prints_note"),
  createdAt: createdAt(),
}).enableRLS();

// A variant is one sellable item: e.g. "Linen Shirt / M / Black".
export const variants = pgTable(
  "variants",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sku: text("sku").notNull().unique(),
    size: text("size"),
    color: text("color"),
    price: money("price").notNull().default("0"),
    cost: money("cost").notNull().default("0"),
    stock: integer("stock").notNull().default(0),
    lowStockAt: integer("low_stock_at").notNull().default(5),
    createdAt: createdAt(),
  },
  (t) => [
    index("variants_product_idx").on(t.productId),
  ],
).enableRLS();

export const mediaKind = pgEnum("media_kind", ["image", "video"]);

// Photos and videos of a product. The tag says what it is: "Size chart",
// "Inside video" and so on. The files themselves live in file storage; this
// table only keeps their address.
export const productMedia = pgTable(
  "product_media",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    kind: mediaKind("kind").notNull(),
    url: text("url").notNull(),
    // A small picture of the photo, or of one frame of the video, so lists
    // and galleries load fast. Older files may not have one.
    thumbUrl: text("thumb_url"),
    tag: text("tag").notNull(),
    // The color it shows, written as on the sizes and colors (a new product
    // in the online store shows each color with its own photo). Empty: no
    // color in particular.
    color: text("color"),
    fileName: text("file_name"),
    createdAt: createdAt(),
  },
  (t) => [index("product_media_product_idx").on(t.productId, t.createdAt)],
).enableRLS();

// The prints a customer can choose from (see products.printed), the same for
// every product that has them. The picture is a see-through PNG: only its
// shape counts, the ink is light on dark colors and dark on light ones. One
// that is no longer offered is switched off, and stays on the orders it is on.
export const prints = pgTable("prints", {
  id: id(),
  name: text("name").notNull().unique(),
  url: text("url").notNull(),
  active: boolean("active").notNull().default(true),
  position: integer("position").notNull().default(0),
  // The picture as the online store holds it (made there once, when a
  // product with prints is created or its prints are sent).
  shopifyFileId: text("shopify_file_id"),
  shopifyUrl: text("shopify_url"),
  createdAt: createdAt(),
}).enableRLS();

export const stockReason = pgEnum("stock_reason", [
  "opening",
  "purchase",
  "sale",
  "return",
  "cancelled",
  "damage",
  "adjustment",
]);

// Every change to stock is written here, so we always know why a number moved.
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    change: integer("change").notNull(),
    reason: stockReason("reason").notNull(),
    // Of pieces that were damaged or lost: what one had cost by then, so that
    // stock bought later does not change what was lost. (Empty: not known.)
    unitCost: money("unit_cost"),
    note: text("note"),
    orderId: uuid("order_id"),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [index("stock_movements_variant_idx").on(t.variantId, t.createdAt)],
).enableRLS();

// A batch of stock that was bought: how many pieces and the total paid. One
// is written whenever stock is added (opening stock or a delivery). The total
// is empty until someone fills it in. Its lines say which sizes and colors
// came in; changing or deleting a batch that has lines moves stock with it.
// Old batches without lines are money records only.
export const stockPurchases = pgTable(
  "stock_purchases",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    units: integer("units").notNull(),
    totalCost: money("total_cost"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("stock_purchases_product_idx").on(t.productId, t.createdAt)],
).enableRLS();

export const stockPurchaseLines = pgTable(
  "stock_purchase_lines",
  {
    id: id(),
    purchaseId: uuid("purchase_id")
      .notNull()
      .references(() => stockPurchases.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
  },
  (t) => [
    index("stock_purchase_lines_purchase_idx").on(t.purchaseId),
    index("stock_purchase_lines_variant_idx").on(t.variantId),
  ],
).enableRLS();

// A fresh count of the shelf: what was counted, next to what the system had
// at that moment. An Owner's count sets the stock to what was counted, at
// once; a count by Staff waits for an Owner to do that.
export const stockCounts = pgTable(
  "stock_counts",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    note: text("note"),
    // Set when someone chose to make the real stock match this count.
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    // When the count was used to put a purchase batch right (the batch was
    // counted wrong when it came in): that batch's name. Empty when the
    // count was used as the stock, or not used at all.
    appliedBatch: text("applied_batch"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("stock_counts_product_idx").on(t.productId, t.createdAt)],
).enableRLS();

export const stockCountLines = pgTable(
  "stock_count_lines",
  {
    id: id(),
    countId: uuid("count_id")
      .notNull()
      .references(() => stockCounts.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    counted: integer("counted").notNull(),
    // What the system had on the shelf for this item when it was counted:
    // its stock, plus the pieces of orders not sent out yet that were still
    // on the shelf.
    systemStock: integer("system_stock").notNull(),
    // Pieces of it that were packed in parcels then (for orders not sent
    // out yet): in the building, but not on the shelf and not in the count.
    packed: integer("packed").notNull().default(0),
  },
  (t) => [uniqueIndex("stock_count_lines_unique_idx").on(t.countId, t.variantId)],
).enableRLS();

/* ---------- Customers & orders ---------- */

export const customers = pgTable(
  "customers",
  {
    id: id(),
    name: text("name").notNull(),
    phone: text("phone"),
    // A second number to try when the first doesn't answer.
    phone2: text("phone2"),
    email: text("email"),
    // Street, building, apartment.
    address: text("address"),
    area: text("area"),
    city: text("city"),
    country: text("country"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [index("customers_phone_idx").on(t.phone)],
).enableRLS();

export const orderStatus = pgEnum("order_status", [
  "new",
  "confirmed",
  "packed",
  "shipped",
  "delivered",
  "cancelled",
  "returned",
]);

export const paymentMethod = pgEnum("payment_method", ["cod", "prepaid"]);

// The courier companies that deliver orders, with what each usually charges
// for one delivery. Set up in Settings and picked when an order is entered
// in the courier's portal. A company that orders already point at is hidden
// (not active) rather than deleted.
export const deliveryCompanies = pgTable("delivery_companies", {
  id: id(),
  name: text("name").notNull(),
  rate: money("rate").notNull().default("0"),
  // What the company bills when a customer opens the parcel and then
  // refuses it.
  openedFee: money("opened_fee").notNull().default("10"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}).enableRLS();

export const orders = pgTable(
  "orders",
  {
    id: id(),
    number: integer("number")
      .notNull()
      .generatedAlwaysAsIdentity({ startWith: 1001 }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    status: orderStatus("status").notNull().default("new"),
    payment: paymentMethod("payment").notNull().default("cod"),
    source: text("source"),
    // Where it is going. "shippingAddress" is the same thing as one line.
    shippingAddress: text("shipping_address"),
    country: text("country"),
    city: text("city"),
    area: text("area"),
    street: text("street"),
    // The second number the courier can call.
    phone2: text("phone2"),
    // How much the courier collects on delivery. Zero when already paid.
    codAmount: money("cod_amount").notNull().default("0"),
    // What the courier should know: "call before coming", "leave at reception".
    instruction: text("instruction"),
    // When the customer wants the parcel ("After 6 PM", "Tomorrow morning"),
    // as it was said: typed by hand, for the rider and the office to read.
    deliveryTime: text("delivery_time"),
    // The steps after an order is taken: entered in the courier's portal
    // (with which company), handed over, and delivered. The charge is what
    // the courier billed for this delivery, confirmed when it is delivered.
    deliveryCompanyId: uuid("delivery_company_id").references(() => deliveryCompanies.id, {
      onDelete: "set null",
    }),
    portalAt: timestamp("portal_at", { withTimezone: true }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deliveryCharge: money("delivery_charge"),
    // The other way out of the building: one of our own riders instead of a
    // delivery company (then deliveryCompanyId is empty). The steps are the
    // same ones: given to the rider (portalAt), picked up by them
    // (dispatchedAt), delivered. The name is kept as well, so the order
    // still says who if that account is deleted.
    //   riderCash: the cash the rider took from the customer at the door.
    //     It is with the rider until they hand it over (see riderHandovers).
    //   riderFailedAt, riderNote: the rider went and could not deliver, and
    //     why. Emptied when the order is delivered after all, or given to
    //     someone else.
    // Which way it goes out ("rider" or "company"), said when it is given
    // on before its rider or company is chosen: it then waits in that list
    // of the order board ("Assigned to Riders" with no rider yet).
    outWay: text("out_way"),
    riderId: uuid("rider_id").references(() => users.id, { onDelete: "set null" }),
    riderName: text("rider_name"),
    riderCash: money("rider_cash"),
    // The rider took less than the order's COD ("short"): why, in their own
    // choice (src/lib/rider-short.ts) and words. It waits for an Owner while
    // rider_cash is under the COD: "discount" (it was agreed: the COD
    // becomes what was collected), "paid" (the customer paid the rest to the
    // office another way) or "owes" (the rider owes the rest: it counts as
    // cash with them). What the Owner chose, for how much, stays.
    riderShortReason: text("rider_short_reason"),
    riderShortNote: text("rider_short_note"),
    riderShortDecision: text("rider_short_decision"),
    riderShortAmount: money("rider_short_amount"),
    riderShortByName: text("rider_short_by_name"),
    riderShortAt: timestamp("rider_short_at", { withTimezone: true }),
    riderFailedAt: timestamp("rider_failed_at", { withTimezone: true }),
    riderNote: text("rider_note"),
    // The rider asked the office for help with it ("Escalate": the customer
    // does not answer…). Someone of the office tries to reach the customer,
    // and hands it back to the rider with what they found out (a note "for
    // the rider", see orderNotes); then this is emptied.
    riderEscalatedAt: timestamp("rider_escalated_at", { withTimezone: true }),
    // The place the customer sent on WhatsApp ("Location"), or a Google Maps
    // link, pasted on the order; and the exact point it says, when it says
    // one (the riders' maps put the order there).
    pinLocation: text("pin_location"),
    pinLat: doublePrecision("pin_lat"),
    pinLon: doublePrecision("pin_lon"),
    // When the rider opened WhatsApp for the customer's first and second
    // number: their screen shows who has been written to.
    riderMessagedAt: timestamp("rider_messaged_at", { withTimezone: true }),
    riderMessaged2At: timestamp("rider_messaged2_at", { withTimezone: true }),
    // The customer asked for another day: the day the rider put it on.
    riderScheduledFor: date("rider_scheduled_for", { mode: "string" }),
    // The cash handover that closed the trip it was delivered on. A rider's
    // work goes by trips, not by days: a trip runs until they give back the
    // cash, and the orders they delivered since the handover before belong
    // to it. Empty: delivered on the trip that is still going (or not
    // delivered by a rider).
    riderHandoverId: uuid("rider_handover_id").references((): AnyPgColumn => riderHandovers.id, { onDelete: "set null" }),
    // A cancelled order the rider brought back: settled when the office
    // took the cash of that trip (riderCancelHandoverId), and what the rider
    // was paid for the trip to the door, if the office chose to pay it
    // (riderCancelPay). Empty: not settled yet, it is asked at the next
    // "Receive cash".
    riderCancelPay: money("rider_cancel_pay"),
    riderCancelHandoverId: uuid("rider_cancel_handover_id").references((): AnyPgColumn => riderHandovers.id, {
      onDelete: "set null",
    }),
    // The place the rider gave it in their own list (they move the orders
    // up and down to the order they will deliver in). Unset: after the
    // ones they placed, the oldest first.
    riderSort: integer("rider_sort"),
    // "Create AWB": when our own airway bill (the label on the parcel) was
    // last made for this order, and by whom.
    ownAwbAt: timestamp("own_awb_at", { withTimezone: true }),
    ownAwbByName: text("own_awb_by_name"),
    // Packing, ticked in the order's pop-up: the parcel is packed, or its
    // packing is on hold (one or the other, or neither), when and by whom.
    packedAt: timestamp("packed_at", { withTimezone: true }),
    packedByName: text("packed_by_name"),
    packHoldAt: timestamp("pack_hold_at", { withTimezone: true }),
    packHoldByName: text("pack_hold_by_name"),
    // Starred in the order's pop-up: it comes first, on the board and on
    // the rider's screen. When, and by whom.
    starredAt: timestamp("starred_at", { withTimezone: true }),
    starredByName: text("starred_by_name"),
    // "Add a gift" on Create Order: what goes into the parcel for free, and
    // its size (XS to XXL) when it has one. Empty when there is no gift.
    giftNote: text("gift_note"),
    giftSize: text("gift_size"),
    // A return (after delivery). The delivery company charges for the trip
    // back (returnCharge), which comes off the payout. The customer gets
    // their money back by bank transfer, less the part of that delivery
    // cost they agreed to cover (returnFee): usually all of it, sometimes
    // less, sometimes nothing. refundSentAt is when the transfer was made.
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    returnFee: money("return_fee"),
    returnCharge: money("return_charge"),
    refundSentAt: timestamp("refund_sent_at", { withTimezone: true }),
    // A cancellation: when, and what the delivery company charged for it
    // (they charge when the customer opened the parcel before refusing it).
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelFee: money("cancel_fee"),
    // Why it was cancelled, as chosen in "Cancel Order" (see cancel-words.ts),
    // and what was written for "Other".
    cancelReason: text("cancel_reason"),
    cancelNote: text("cancel_note"),
    // Set on an order that replaces another one: the order it is an
    // exchange for.
    exchangeOfId: uuid("exchange_of_id"),
    // Set when someone looked at this order next to one like it ("Find
    // Duplicates") and said they are different orders: it is not shown as a
    // possible duplicate of those again.
    notDuplicateAt: timestamp("not_duplicate_at", { withTimezone: true }),
    // "Export for AWB": when this order was put into the Excel file that is
    // uploaded to the delivery company's system, by whom, and for which
    // company. An order that is still New and carries these is waiting to be
    // confirmed as created there.
    awbExportedAt: timestamp("awb_exported_at", { withTimezone: true }),
    awbExportedByName: text("awb_exported_by_name"),
    awbCompanyId: uuid("awb_company_id").references(() => deliveryCompanies.id, { onDelete: "set null" }),
    // "Delivery Status": what the delivery company's own export (an Excel
    // file) last said about this order's parcel. Their wording ("Assigned to
    // Driver"), what that comes to (waiting, out, delivered, opened,
    // returned, cancelled), the day they give for it, and when the file was
    // uploaded.
    courierStatus: text("courier_status"),
    courierKind: text("courier_kind"),
    courierDay: date("courier_day"),
    courierAt: timestamp("courier_at", { withTimezone: true }),
    // On an exchange: what the customer paid for the goods on the order it
    // replaces. A return of the exchange gives that back (its own COD is only
    // the delivery charge).
    refundBase: money("refund_base"),
    // On a return of only some of the pieces: what comes back to the customer
    // for them, before the delivery cost they cover. That is what they paid,
    // less the product's price for the pieces they keep (marked "kept" on
    // their lines). Empty on a return of everything.
    returnAmount: money("return_amount"),
    shippingFee: money("shipping_fee").notNull().default("0"),
    discount: money("discount").notNull().default("0"),
    total: money("total").notNull().default("0"),
    trackingNumber: text("tracking_number"),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("orders_number_idx").on(t.number),
    index("orders_customer_idx").on(t.customerId),
    index("orders_status_idx").on(t.status),
    // One FO number, one order (whatever the letter case).
    uniqueIndex("orders_ref_unique")
      .on(sql`upper(${t.trackingNumber})`)
      .where(sql`${t.trackingNumber} IS NOT NULL`),
    // The lists show the newest first.
    index("orders_created_idx").on(t.createdAt.desc(), t.id),
    // "Which order replaced this one?" is asked for every row of a list.
    index("orders_exchange_of_idx")
      .on(t.exchangeOfId)
      .where(sql`${t.exchangeOfId} IS NOT NULL`),
    // A rider's own orders, and what each rider holds.
    index("orders_rider_idx")
      .on(t.riderId)
      .where(sql`${t.riderId} IS NOT NULL`),
    // The cancelled orders settled with a handover (see riderCancelHandoverId).
    index("orders_rider_cancel_handover_idx")
      .on(t.riderCancelHandoverId)
      .where(sql`${t.riderCancelHandoverId} IS NOT NULL`),
    // The orders of a rider's trip (see riderHandoverId).
    index("orders_rider_handover_idx")
      .on(t.riderHandoverId)
      .where(sql`${t.riderHandoverId} IS NOT NULL`),
    // An order goes out one way: with a delivery company, or with a rider.
    check(
      "orders_one_carrier",
      sql`${t.riderId} IS NULL OR ${t.deliveryCompanyId} IS NULL`,
    ),
    check("orders_out_way_known", sql`${t.outWay} IS NULL OR ${t.outWay} IN ('rider', 'company')`),
    check("orders_rider_cash_not_negative", sql`${t.riderCash} IS NULL OR ${t.riderCash} >= 0`),
    check(
      "orders_rider_short_known",
      sql`${t.riderShortDecision} IS NULL OR ${t.riderShortDecision} IN ('discount', 'paid', 'owes')`,
    ),
    check(
      "orders_cancel_reason_known",
      sql`${t.cancelReason} IS NULL OR ${t.cancelReason} IN ('changed_mind', 'no_stock', 'defective', 'other')`,
    ),
  ],
).enableRLS();

// Cash a rider gave to someone of the office (usually at the end of the
// day): how much, to whom, and on which day. The rider writes it down, and
// it counts as handed over once the person who took it (or an Owner or the
// System Admin) confirms it; someone of the office can also write it down
// themselves, and then it is confirmed at once. One that is said not to
// have been received is deleted (the activity log keeps the story).
//
// What a rider still holds is the cash of their delivered orders
// (orders.riderCash) less these.
export const riderHandovers = pgTable(
  "rider_handovers",
  {
    id: id(),
    riderId: uuid("rider_id").references(() => users.id, { onDelete: "set null" }),
    riderName: text("rider_name").notNull(),
    // The cash that came to the office.
    amount: money("amount").notNull(),
    // What the rider kept of the cash as their pay: their commission on the
    // deliveries of the trip, and what the office chose to pay for cancelled
    // orders they brought back. Empty: a handover from before the pay was
    // settled at the handover.
    commission: money("commission"),
    toUserId: uuid("to_user_id").references(() => users.id, { onDelete: "set null" }),
    toName: text("to_name").notNull(),
    // The day it was handed over (a calendar day, no time of day).
    day: date("day", { mode: "string" }).notNull(),
    note: text("note"),
    // Who wrote it down (the rider, or someone of the office).
    createdByName: text("created_by_name").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedByName: text("confirmed_by_name"),
    // Who has the cash now, when it was passed on after the handover (chosen
    // on Payouts). Empty: still the one it was handed to.
    heldById: uuid("held_by_id").references(() => users.id, { onDelete: "set null" }),
    heldByName: text("held_by_name"),
    // The payout this cash was counted in (see payouts). Empty: not yet.
    payoutId: uuid("payout_id").references((): AnyPgColumn => payouts.id, { onDelete: "set null" }),
    // "Create a Payout" with this trip picked: the payout that drew its
    // money (see payoutDraws). Empty: not picked for one (yet). A payout
    // that is removed leaves its trips free again.
    drawId: uuid("draw_id").references((): AnyPgColumn => payoutDraws.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("rider_handovers_rider_idx").on(t.riderId, t.createdAt),
    index("rider_handovers_draw_idx").on(t.drawId).where(sql`${t.drawId} IS NOT NULL`),
    // Nothing comes to the office when the rider's pay is all the cash
    // they collected. Less than nothing: the office paid the rider what it
    // owed them ("Pay the rider"), written down at once, with no commission.
    check(
      "rider_handovers_amount_fits",
      sql`${t.amount} >= 0 OR (${t.commission} = 0 AND ${t.confirmedAt} IS NOT NULL)`,
    ),
    check("rider_handovers_commission_not_negative", sql`${t.commission} IS NULL OR ${t.commission} >= 0`),
  ],
).enableRLS();

// Each time our own airway bill of an order was printed ("Create AWB", or
// Print in the order's pop-up): when, and by whom. The order itself keeps
// the latest one (ownAwbAt).
export const ownAwbPrints = pgTable(
  "own_awb_prints",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    byName: text("by_name"),
  },
  (t) => [index("own_awb_prints_order_idx").on(t.orderId, t.at)],
).enableRLS();

// Each time an order was with a rider: one line from the moment it was given
// to them until it left them. An order that goes from one rider to another
// has a line for each of them, so a rider's report can say what they took
// out and what became of it, also once the order is with someone else.
//   pickedAt – when they took it out (empty: given, never picked up)
//   outcome  – how it left them: delivered; cancelled (it came back with
//              them); reassigned (given to another rider); taken_back (to a
//              delivery company, or back to the office). Empty: still theirs.
//   wentTo   – the rider or delivery company it went to (reassigned,
//              taken_back).
// The lines are kept by the database itself (the trigger rider_runs_follow
// on orders, see drizzle/0050_rider_runs.sql), whichever screen moves the
// order; the app only reads them.
export const riderRuns = pgTable(
  "rider_runs",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    riderId: uuid("rider_id").references(() => users.id, { onDelete: "set null" }),
    riderName: text("rider_name").notNull(),
    givenAt: timestamp("given_at", { withTimezone: true }).notNull().defaultNow(),
    pickedAt: timestamp("picked_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    outcome: text("outcome", { enum: ["delivered", "cancelled", "reassigned", "taken_back"] }),
    wentTo: text("went_to"),
  },
  (t) => [
    index("rider_runs_rider_idx").on(t.riderId, t.givenAt),
    index("rider_runs_order_idx").on(t.orderId, t.givenAt),
    check(
      "rider_runs_outcome_known",
      sql`${t.outcome} IS NULL OR ${t.outcome} IN ('delivered', 'cancelled', 'reassigned', 'taken_back')`,
    ),
    check("rider_runs_ended_with_outcome", sql`(${t.endedAt} IS NULL) = (${t.outcome} IS NULL)`),
  ],
).enableRLS();

// Where each rider is: the place their phone last said, while their own
// screen is open and they have turned "Share my location" on. One line for
// each rider, written over each time (no trail of where they were is kept).
// The office sees it on the Riders page's map.
export const riderPlaces = pgTable("rider_places", {
  riderId: uuid("rider_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  // How sure the phone was, in metres.
  accuracy: integer("accuracy"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

// The Timetable: when each Customer Support person works, week after week.
// One line is one shift on one day of the week (0 = Monday … 6 = Sunday).
// Times are minutes of the day in UAE time (540 = 09:00). A shift whose end
// is not after its start runs over midnight into the next day (20:00 to
// 04:00; an end of 0 is midnight). It may have one break, given the same
// way, which lies inside the shift.
export const supportShifts = pgTable(
  "support_shifts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    breakStartMin: integer("break_start_min"),
    breakEndMin: integer("break_end_min"),
    createdAt: createdAt(),
  },
  (t) => [
    index("support_shifts_user_idx").on(t.userId),
    check("support_shifts_weekday_known", sql`${t.weekday} BETWEEN 0 AND 6`),
    check(
      "support_shifts_times_known",
      sql`${t.startMin} BETWEEN 0 AND 1439 AND ${t.endMin} BETWEEN 0 AND 1439 AND ${t.startMin} <> ${t.endMin}`,
    ),
    check(
      "support_shifts_break_whole",
      sql`(${t.breakStartMin} IS NULL AND ${t.breakEndMin} IS NULL) OR (${t.breakStartMin} BETWEEN 0 AND 1439 AND ${t.breakEndMin} BETWEEN 0 AND 1439 AND ${t.breakStartMin} <> ${t.breakEndMin})`,
    ),
  ],
).enableRLS();

// One day of a shift that is not as usual: on that date (the day the shift
// starts on, a UAE date) it has these hours, while every other week keeps
// the usual ones. At most one for a shift and a day.
export const supportShiftDays = pgTable(
  "support_shift_days",
  {
    id: id(),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => supportShifts.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    breakStartMin: integer("break_start_min"),
    breakEndMin: integer("break_end_min"),
    byName: text("by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("support_shift_days_one").on(t.shiftId, t.day),
    check(
      "support_shift_days_times_known",
      sql`${t.startMin} BETWEEN 0 AND 1439 AND ${t.endMin} BETWEEN 0 AND 1439 AND ${t.startMin} <> ${t.endMin}`,
    ),
    check(
      "support_shift_days_break_whole",
      sql`(${t.breakStartMin} IS NULL AND ${t.breakEndMin} IS NULL) OR (${t.breakStartMin} BETWEEN 0 AND 1439 AND ${t.breakEndMin} BETWEEN 0 AND 1439 AND ${t.breakStartMin} <> ${t.breakEndMin})`,
    ),
  ],
).enableRLS();

// Time off of someone on the Timetable (a vacation, a day off): whole days,
// from one day to another (both counted; the same day twice is one day), in
// UAE dates. Their shifts on those days show as off, and don't count as
// cover.
export const supportTimeOff = pgTable(
  "support_time_off",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fromDay: date("from_day", { mode: "string" }).notNull(),
    toDay: date("to_day", { mode: "string" }).notNull(),
    // What it is: "Vacation", "Day off", "Sick"…
    note: text("note"),
    byName: text("by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("support_time_off_user_idx").on(t.userId, t.toDay),
    check("support_time_off_days_in_order", sql`${t.toDay} >= ${t.fromDay}`),
  ],
).enableRLS();

// Who is typing an order with which shipper ref right now. The Create Order
// screen keeps its line fresh while the ref is in the box, so two people who
// start on the same FO number can be told about each other. Old lines are
// simply ignored.
export const shipperRefClaims = pgTable(
  "shipper_ref_claims",
  {
    ref: text("ref").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    // Who the order being typed is for, so two people entering the same
    // customer's order at the same time can be told about each other.
    phone: text("phone"),
    name: text("name"),
  },
  (t) => [primaryKey({ columns: [t.ref, t.userId] })],
).enableRLS();

// The accounts book: money that went out (rent, packaging, salaries, ads…)
// or came in apart from orders, each with its date, amount, what it was for
// and who it was by. Stock purchases are not kept here: they are the
// purchase batches, and the Accounts page shows both together.
// Bills the business owes that are not stock (rent, packaging, a
// supplier's invoice…): a name, a total and its day. They are paid from the
// money in hand on Accounts, all at once or in parts; each part is a line
// in the accounts book (transactions, with its bill). Stock purchases are
// bills too, the same way, without a row here.
// A cost that comes back every month (a subscription, an agency's fee,
// rent): each month it becomes a bill to pay, on its day of the month, from
// the month it starts. Stopped, it makes no more bills. `madeUntil` is the
// last month a bill was made for ("2026-12"), so a bill deleted by hand is
// not made again.
export const recurringCosts = pgTable(
  "recurring_costs",
  {
    id: id(),
    name: text("name").notNull(),
    amount: money("amount").notNull(),
    category: text("category").notNull().default("misc"),
    dayOfMonth: integer("day_of_month").notNull().default(1),
    // The first month it is due (its first day).
    starts: date("starts", { mode: "string" }).notNull(),
    madeUntil: text("made_until"),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("recurring_costs_amount_positive", sql`${t.amount} > 0`),
    check("recurring_costs_day_known", sql`${t.dayOfMonth} BETWEEN 1 AND 28`),
    check("recurring_costs_category_known", sql`${t.category} IN ('marketing', 'subscriptions', 'personal', 'misc')`),
  ],
).enableRLS();

export const bills = pgTable(
  "bills",
  {
    id: id(),
    name: text("name").notNull(),
    total: money("total").notNull(),
    // The day of the bill (a calendar day, no time of day).
    day: date("day", { mode: "string" }).notNull(),
    // What kind of spending it is (src/lib/spend-kinds.ts): its payments
    // count there on Accounts.
    category: text("category").notNull().default("misc"),
    // A month's bill of a recurring cost, and which month ("2026-12").
    recurringId: uuid("recurring_id").references(() => recurringCosts.id, { onDelete: "set null" }),
    period: text("period"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("bills_day_idx").on(t.day),
    uniqueIndex("bills_recurring_month").on(t.recurringId, t.period),
    check("bills_total_positive", sql`${t.total} > 0`),
    check("bills_category_known", sql`${t.category} IN ('marketing', 'stock', 'subscriptions', 'personal', 'misc')`),
  ],
).enableRLS();

export const transactions = pgTable(
  "transactions",
  {
    id: id(),
    // The day it happened (a calendar day, no time of day).
    day: date("day", { mode: "string" }).notNull(),
    // "out" = paid out, "in" = received.
    direction: text("direction", { enum: ["out", "in"] }).notNull().default("out"),
    amount: money("amount").notNull(),
    purpose: text("purpose").notNull(),
    // Which member of staff it was by. The name is kept as well, so the line
    // still says who if that account is deleted later.
    byUserId: uuid("by_user_id").references(() => users.id, { onDelete: "set null" }),
    byName: text("by_name").notNull(),
    // What it paid, when it paid a bill or a stock purchase (all of it or a
    // part). A bill or purchase deleted later leaves the line as it is.
    billId: uuid("bill_id").references(() => bills.id, { onDelete: "set null" }),
    stockPurchaseId: uuid("stock_purchase_id").references(() => stockPurchases.id, { onDelete: "set null" }),
    // What kind of spending it is (src/lib/spend-kinds.ts), for money out.
    category: text("category").notNull().default("misc"),
    // Paid straight from a payout ("For Stock", picking the bills), not
    // from an owner's hand. It goes when that payout is removed.
    payoutId: uuid("payout_id").references(() => payoutDraws.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("transactions_day_idx").on(t.day),
    index("transactions_bill_idx").on(t.billId),
    index("transactions_stock_purchase_idx").on(t.stockPurchaseId),
    check("transactions_one_bill", sql`${t.billId} IS NULL OR ${t.stockPurchaseId} IS NULL`),
    check(
      "transactions_category_known",
      sql`${t.category} IN ('salaries', 'marketing', 'stock', 'subscriptions', 'personal', 'misc')`,
    ),
    index("transactions_payout_idx").on(t.payoutId),
    check("transactions_direction_known", sql`${t.direction} IN ('out', 'in')`),
    check("transactions_amount_positive", sql`${t.amount} > 0`),
  ],
).enableRLS();

// What has been spent on advertising a product, so far. It is one running
// figure per product: "until today we have spent 1,000", corrected upwards
// as the spending goes on. Every change of the figure is kept in the log
// below, with its day, so a report can count each rise on the day it was
// entered, and so the cost of winning one order (the CPA) can be shown.
// One line has no product: general ads, that were not for one product. All
// the lines together are the marketing total of the business, everywhere.
export const marketingSpend = pgTable(
  "marketing_spend",
  {
    id: id(),
    productId: uuid("product_id")
      .unique()
      .references(() => products.id, { onDelete: "cascade" }),
    amount: money("amount").notNull(),
    // Orders are counted from this day on (empty: every order of the
    // product), for a product that was selling before it was advertised.
    since: date("since", { mode: "string" }),
    updatedByName: text("updated_by_name").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    // One line of general ads.
    uniqueIndex("marketing_spend_general_idx")
      .on(sql`(${t.productId} IS NULL)`)
      .where(sql`${t.productId} IS NULL`),
    check("marketing_spend_not_negative", sql`${t.amount} >= 0`),
  ],
).enableRLS();

export const marketingSpendLog = pgTable(
  "marketing_spend_log",
  {
    id: id(),
    spendId: uuid("spend_id")
      .notNull()
      .references(() => marketingSpend.id, { onDelete: "cascade" }),
    // The day the figure was changed (a calendar day, no time of day).
    day: date("day", { mode: "string" }).notNull(),
    before: money("before").notNull(),
    after: money("after").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("marketing_spend_log_spend_idx").on(t.spendId, t.createdAt),
    index("marketing_spend_log_day_idx").on(t.day),
  ],
).enableRLS();

// Money paid to a member of staff: a salary payment, or an advance on one.
//
//   - An advance is money given early. It stays "outstanding" until a salary
//     payment deducts it (settledById says which one).
//   - A salary payment is for `amount`; `deducted` of that was already given
//     as advances, so the money that actually left on its day is
//     amount - deducted.
//
// Each one shows in the accounts book by itself. The name is
// kept as well, so the line still says who if that account is deleted.
//
// A salary is for a month ("2026-12"), whatever day it was paid on. (Empty
// on an advance; on a salary from an old backup, the month of its day.)
// monthDone: that month is finished with this payment, because it reached the
// salary of that day or an Owner said that was all for it (unpaid days, a
// first half month). A raise later does not open it again.
//
// Paid from a payout "For Salaries", it is the same money as that payout and
// counts once: payoutId says which. payoutMade: the payout wrote it down
// itself, so it goes when that payout is removed; one typed on the Staff
// page before stays, and is only no longer part of the payout.
export const salaryPayments = pgTable(
  "salary_payments",
  {
    id: id(),
    // Its reference: PAY-1001 for a salary, ADV-1002 for an advance.
    number: integer("number").notNull().generatedAlwaysAsIdentity({ startWith: 1001 }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    staffName: text("staff_name").notNull(),
    kind: text("kind", { enum: ["salary", "advance"] }).notNull(),
    amount: money("amount").notNull(),
    deducted: money("deducted").notNull().default("0"),
    settledById: uuid("settled_by_id").references((): AnyPgColumn => salaryPayments.id, {
      onDelete: "set null",
    }),
    method: text("method", { enum: ["bank", "cash"] }).notNull().default("bank"),
    // The day it was paid (a calendar day, no time of day).
    day: date("day", { mode: "string" }).notNull(),
    month: text("month"),
    monthDone: boolean("month_done").notNull().default(false),
    note: text("note"),
    payoutId: uuid("payout_id").references((): AnyPgColumn => payoutDraws.id, { onDelete: "set null" }),
    payoutMade: boolean("payout_made").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("salary_payments_user_idx").on(t.userId, t.day),
    index("salary_payments_payout_idx").on(t.payoutId).where(sql`${t.payoutId} IS NOT NULL`),
    check("salary_payments_month_known", sql`${t.month} IS NULL OR ${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    index("salary_payments_day_idx").on(t.day),
    check("salary_payments_kind_known", sql`${t.kind} IN ('salary', 'advance')`),
    check("salary_payments_method_known", sql`${t.method} IN ('bank', 'cash')`),
    check("salary_payments_amount_positive", sql`${t.amount} > 0`),
    check(
      "salary_payments_deducted_fits",
      sql`${t.deducted} >= 0 AND ${t.deducted} <= ${t.amount}`,
    ),
  ],
).enableRLS();

export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id),
    quantity: integer("quantity").notNull(),
    // The print chosen for these pieces, by its name, for a product that is
    // printed after the order comes in (products.printed). Empty on such a
    // product: it still has to be asked for.
    print: text("print"),
    unitPrice: money("unit_price").notNull(),
    // Taken off this line by a multi-piece price, so the line comes to
    // quantity × unit price − discount.
    discount: money("discount").notNull().default("0"),
    // The product's prices for several pieces ("2 pieces = 99") on the day
    // the order was taken, kept so a later return is worked out at the prices
    // the customer was given, whatever the product costs by then. `ownPrice`
    // marks a line whose price was typed by hand: it is outside those prices.
    price2: money("price_2"),
    price3: money("price_3"),
    price4: money("price_4"),
    ownPrice: boolean("own_price").notNull().default(false),
    // What one piece cost the business when the order was taken, so profit
    // can be worked out later whatever stock costs by then. Empty when the
    // cost was not known.
    unitCost: money("unit_cost"),
    // For pieces that are on their way back (a return, an exchange, a parcel
    // refused at the door): what happened to them once they arrived.
    // Empty = not here yet, "stock" = put back into stock, "discarded" =
    // thrown away, "none" = not coming back, "kept" = the customer keeps it
    // (it was not part of the return or the exchange).
    backState: text("back_state"),
    backAt: timestamp("back_at", { withTimezone: true }),
    // Which order's return or exchange made this piece come back (a piece
    // kept from an earlier order can be sent back through a later one), and
    // whether that was a return. Kept so that undoing that return or
    // exchange puts exactly these pieces back with the customer.
    backFor: uuid("back_for"),
    backReturn: boolean("back_return").notNull().default(false),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    index("order_items_variant_idx").on(t.variantId),
  ],
).enableRLS();

// The notes on an order, kept like the replies on a ticket: each one is
// added under the last, with who wrote it and when. Nothing is overwritten.
export const orderNotes = pgTable(
  "order_notes",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    // The name is kept as well, so the note still says who wrote it if that
    // account is deleted later.
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    // Between the rider and the office: written by the rider, or by the
    // office to the rider. The rider sees only these (on their screen).
    forRider: boolean("for_rider").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("order_notes_order_idx").on(t.orderId, t.createdAt)],
).enableRLS();

/* ---------- Tickets: what has to be sorted out, and who does it ---------- */

// Something that someone has to sort out, so it is not lost in a chat:
// a piece of an order that is out of stock (its size or color has to be
// changed before it can go), a complaint (it arrived torn, broken or wrong),
// a request to one of us (a size chart, a video of a product), or a query
// (someone asks about wholesale). A ticket is Open, then Waiting (for an
// answer), then Done.
export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity({ startWith: 1 }),
    // The order it is about: always for a stock problem and a complaint,
    // sometimes for a request or a query.
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "cascade" }),
    // "stock" (a piece of an order is not there), "complaint" (about an
    // order that arrived), "request" (something one of us has to do: a size
    // chart, a video of a product) or "query" (someone asks: wholesale…).
    kind: text("kind").notNull(),
    // "open", "waiting" (for an answer) or "solved" (done).
    status: text("status").notNull().default("open"),
    // Who asks, for a query with no order: a name and a number.
    contactName: text("contact_name"),
    contactPhone: text("contact_phone"),
    // What is wrong, as the person who made the ticket wrote it.
    problem: text("problem").notNull(),
    // Whose job it is. The name is kept too, so it still says who if that
    // account is deleted later.
    assignedToId: uuid("assigned_to_id").references(() => users.id, { onDelete: "set null" }),
    assignedToName: text("assigned_to_name"),
    // When the person it is given to said "I take it": until then the
    // ticket can't be moved on. (Empty again when it is given to another.)
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    // What a complaint is: "defective" (a defective item), "wrong_item"
    // (the wrong item was sent), "size_change" or "color_change" (the
    // customer asks for another size or color).
    reason: text("reason"),
    // How it started, for a complaint and a query: "whatsapp", "sms",
    // "call" or "in_person".
    startedVia: text("started_via"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull(),
    createdAt: createdAt(),
    // When it was solved, by whom, and how ("changed to L, Black").
    solvedAt: timestamp("solved_at", { withTimezone: true }),
    solvedByName: text("solved_by_name"),
    outcome: text("outcome"),
    // When it should be solved by ("Seeking resolution in 3 days" from when
    // it was made). When that is over, it is done or given more time.
    dueAt: timestamp("due_at", { withTimezone: true }),
  },
  (t) => [
    index("tickets_order_idx").on(t.orderId),
    index("tickets_status_idx").on(t.status, t.createdAt),
    check("tickets_kind_known", sql`${t.kind} IN ('stock', 'complaint', 'request', 'query')`),
    check("tickets_order_needed", sql`${t.kind} IN ('request', 'query') OR ${t.orderId} IS NOT NULL`),
    check("tickets_status_known", sql`${t.status} IN ('open', 'waiting', 'solved')`),
    check(
      "tickets_reason_known",
      sql`${t.reason} IS NULL OR ${t.reason} IN ('defective', 'wrong_item', 'size_change', 'color_change')`,
    ),
    check(
      "tickets_started_known",
      sql`${t.startedVia} IS NULL OR ${t.startedVia} IN ('whatsapp', 'sms', 'call', 'in_person')`,
    ),
  ],
).enableRLS();

// What was done about a ticket, one line under the other: a note someone
// wrote after a call ("note"), a step the system wrote down ("step":
// moved to waiting, solved, opened again, given to someone), a daily report
// ("report": where it stands today), or a note only its writer ever sees
// ("private").
export const ticketNotes = pgTable(
  "ticket_notes",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("note"),
    body: text("body").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("ticket_notes_ticket_idx").on(t.ticketId, t.createdAt),
    check("ticket_notes_kind_known", sql`${t.kind} IN ('note', 'step', 'report', 'private')`),
  ],
).enableRLS();

// The photos on a ticket: what the customer sent of the damage.
export const ticketPhotos = pgTable(
  "ticket_photos",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    userName: text("user_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("ticket_photos_ticket_idx").on(t.ticketId, t.createdAt)],
).enableRLS();

// A statement from a delivery company: the list of shipments it settles for
// a period, and what it pays over. One is read from the PDF the company
// sends, checked against the orders, and then accepted. Until it is accepted
// it changes nothing and counts for nothing.
export const deliveryReceipts = pgTable(
  "delivery_receipts",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => deliveryCompanies.id),
    // The company's own number for the statement, e.g. "CP200021741".
    invoiceNo: text("invoice_no").notNull(),
    invoiceDate: date("invoice_date", { mode: "string" }),
    periodFrom: date("period_from", { mode: "string" }),
    periodTo: date("period_to", { mode: "string" }),
    // The net total printed on the statement.
    statedTotal: money("stated_total").notNull(),
    fileName: text("file_name"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedByName: text("uploaded_by_name").notNull(),
    createdAt: createdAt(),
    // Set when someone accepted it: from then on its lines count as settled.
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedByName: text("accepted_by_name"),
    // Set when the money itself arrived.
    receivedAt: timestamp("received_at", { withTimezone: true }),
    // What was recorded about that money: the day it came in, how ("bank" or
    // "cash"), and the proof of it (a picture of the transfer or the slip).
    receivedOn: date("received_on", { mode: "string" }),
    paymentMethod: text("payment_method", { enum: ["bank", "cash"] }),
    proofUrl: text("proof_url"),
    // How much actually came in, to set against the statement's total.
    receivedAmount: money("received_amount"),
    // Who has that money: the person whose account or hand it came into.
    // Empty: nobody has said.
    heldById: uuid("held_by_id").references(() => users.id, { onDelete: "set null" }),
    heldByName: text("held_by_name"),
    // The payout this money was counted in (see payouts). Empty: not yet.
    payoutId: uuid("payout_id").references((): AnyPgColumn => payouts.id, { onDelete: "set null" }),
  },
  (t) => [
    // The same statement can't be saved twice.
    uniqueIndex("delivery_receipts_invoice_idx").on(t.companyId, sql`upper(${t.invoiceNo})`),
  ],
).enableRLS();

// One shipment on such a statement, as the company printed it, with the
// order it belongs to (found by its FO number) and, once the statement is
// accepted, what was done about it.
export const deliveryReceiptLines = pgTable(
  "delivery_receipt_lines",
  {
    id: id(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => deliveryReceipts.id, { onDelete: "cascade" }),
    sr: integer("sr").notNull(),
    ref: text("ref").notNull(),
    // The FO number someone gave the line by hand, when the statement had
    // none or a wrong one. The line then belongs to that order.
    linkedRef: text("linked_ref"),
    tracking: text("tracking"),
    day: date("day", { mode: "string" }),
    consignee: text("consignee"),
    phone: text("phone"),
    // Their wording: "Delivered", "Open and Cancel", "Exchange & Delivered"…
    status: text("status").notNull(),
    cod: money("cod").notNull(),
    prepaid: money("prepaid").notNull().default("0"),
    charges: money("charges").notNull(),
    toSettle: money("to_settle").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    // Filled in when the statement is accepted: what this line turned out
    // to be (see src/lib/receipts.ts) and, in words, what was done.
    outcome: text("outcome"),
    note: text("note"),
    // Why a line needs a person, when it is about money ("double", "short",
    // "over" or "missing"), and how much there is to ask the company for.
    issue: text("issue"),
    claim: money("claim"),
    // Someone looked and said the company's own figure is right: the line is
    // then taken as it stands.
    okayedAt: timestamp("okayed_at", { withTimezone: true }),
    okayedByName: text("okayed_by_name"),
    // Someone said the company paid the claim back: it counts as settled.
    sortedAt: timestamp("sorted_at", { withTimezone: true }),
    sortedByName: text("sorted_by_name"),
  },
  (t) => [
    index("delivery_receipt_lines_receipt_idx").on(t.receiptId, t.sr),
    index("delivery_receipt_lines_tracking_idx").on(sql`upper(${t.tracking})`),
    index("delivery_receipt_lines_order_idx").on(t.orderId),
  ],
).enableRLS();

// Payouts: the books are closed each time money has come in.
//
//   money received   the statements whose money arrived, and the cash the
//                    riders handed over (each one points at its payout)
//   − refunds        sent back to customers by bank transfer
//   − marketing      the total spent so far is typed in; what counts is how
//                    much it rose since the payout before
//   − stock used     what the pieces of the delivered orders that this
//                    money was for cost, less pieces that came back
//   = profit
//
// Every figure is kept as it was on the day the payout was closed, so a
// closed payout never changes. Only the newest one can be undone.
export const payouts = pgTable(
  "payouts",
  {
    id: id(),
    // Payout 1, 2, 3… in the order they were closed.
    number: integer("number").notNull(),
    companyMoney: money("company_money").notNull(),
    riderMoney: money("rider_money").notNull(),
    refunds: money("refunds").notNull().default("0"),
    // The total typed in, and the total of the payout before it.
    marketingTotal: money("marketing_total").notNull(),
    marketingBefore: money("marketing_before").notNull(),
    stockUsed: money("stock_used").notNull(),
    stockBack: money("stock_back").notNull().default("0"),
    profit: money("profit").notNull(),
    // How many orders and pieces the stock used is for, and how many of
    // those pieces had no cost price (they count as nothing).
    orders: integer("orders").notNull().default(0),
    pieces: integer("pieces").notNull().default(0),
    unknownPieces: integer("unknown_pieces").notNull().default(0),
    note: text("note"),
    closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
    closedByName: text("closed_by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payouts_number_idx").on(t.number),
    check("payouts_marketing_rises", sql`${t.marketingTotal} >= ${t.marketingBefore} AND ${t.marketingBefore} >= 0`),
  ],
).enableRLS();

// What a payout counted, order by order:
//   used   – a delivered order whose money came in: what its pieces cost
//            (`amount`), less the pieces that were back in stock already
//   back   – pieces of an order counted in an earlier payout came back into
//            stock since: their cost comes off the stock used
//   refund – money sent back to the customer of a returned order
// `backSeen` is the cost of that order's pieces back in stock that this line
// took into account, so the next payout only counts what came back after.
// The order's name and where the money came from are kept in words, so the
// line still reads if the order is deleted.
export const payoutLines = pgTable(
  "payout_lines",
  {
    id: id(),
    payoutId: uuid("payout_id")
      .notNull()
      .references(() => payouts.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["used", "back", "refund"] }).notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    orderName: text("order_name").notNull(),
    customer: text("customer"),
    via: text("via"),
    pieces: integer("pieces").notNull().default(0),
    unknownPieces: integer("unknown_pieces").notNull().default(0),
    amount: money("amount").notNull(),
    backSeen: money("back_seen").notNull().default("0"),
  },
  (t) => [
    index("payout_lines_payout_idx").on(t.payoutId, t.kind),
    index("payout_lines_order_idx").on(t.orderId),
    // An order's stock is counted once, and its refund once.
    uniqueIndex("payout_lines_once_idx")
      .on(t.orderId, t.kind)
      .where(sql`${t.kind} IN ('used', 'refund') AND ${t.orderId} IS NOT NULL`),
    check("payout_lines_kind_known", sql`${t.kind} IN ('used', 'back', 'refund')`),
  ],
).enableRLS();

// "Create a Payout" (Accounts, Payouts). The page is the company's bank: the
// money that came in sits on one of two sides (the delivery companies, our
// own riders), and a payout draws an amount from one side, with the reason
// in words. What is left on a side is what came in, less the refunds sent
// and less its payouts. (The tables above are the earlier way, where the
// books were closed; they are kept as they were and no longer written.)
export const payoutDraws = pgTable(
  "payout_draws",
  {
    id: id(),
    // Payout 1, 2, 3… in the order they were made.
    number: integer("number").notNull(),
    side: text("side", { enum: ["company", "riders"] }).notNull(),
    amount: money("amount").notNull(),
    // Why the money was drawn.
    note: text("note").notNull(),
    byId: uuid("by_id").references(() => users.id, { onDelete: "set null" }),
    byName: text("by_name").notNull(),
    // The owner who took the money, when not the one who made the payout
    // (empty: the one who made it). It is in that owner's hand on Accounts.
    takenById: uuid("taken_by_id").references(() => users.id, { onDelete: "set null" }),
    takenByName: text("taken_by_name"),
    // What it is for (src/lib/spend-kinds.ts). "hold": the money is in the
    // hand of who took it, to pay with on Accounts. Anything else: it was
    // spent on that at once, and counts there.
    purpose: text("purpose").notNull().default("hold"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("payout_draws_number_idx").on(t.number),
    check(
      "payout_draws_purpose_known",
      sql`${t.purpose} IN ('hold', 'salaries', 'marketing', 'stock', 'subscriptions', 'personal', 'misc')`,
    ),
    index("payout_draws_side_idx").on(t.side),
    check("payout_draws_side_known", sql`${t.side} IN ('company', 'riders')`),
    check("payout_draws_amount_positive", sql`${t.amount} > 0`),
  ],
).enableRLS();

// "Delivery Status": each time the delivery company's Excel export was
// uploaded to bring the orders up to date. The file itself is not kept: only
// whose it was, its name, and what it did.
export const deliveryStatusUploads = pgTable(
  "delivery_status_uploads",
  {
    id: id(),
    companyId: uuid("company_id").references(() => deliveryCompanies.id, { onDelete: "set null" }),
    companyName: text("company_name").notNull(),
    fileName: text("file_name").notNull(),
    // Shipments in the file, how many answered to an order, how many orders
    // were moved on.
    shipments: integer("shipments").notNull().default(0),
    matched: integer("matched").notNull().default(0),
    changed: integer("changed").notNull().default(0),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedByName: text("uploaded_by_name"),
    createdAt: createdAt(),
  },
  (t) => [index("delivery_status_uploads_at_idx").on(t.createdAt)],
).enableRLS();

// A line of a delivery company's Excel that someone chose to ignore on the
// Delivery Status upload ("we know, nothing to do"): it is not listed again
// on the next upload, as long as the file still says the same about it.
//   subject – the order's id, or their own tracking number and reference
//             for a shipment no order answers to
//   note    – what kind of line it was ("conflict", "notPicked", "twice",
//             "notOurs")
//   said    – what their file said at the time
export const deliveryStatusIgnored = pgTable(
  "delivery_status_ignored",
  {
    id: id(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => deliveryCompanies.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    note: text("note").notNull(),
    said: text("said").notNull().default(""),
    ignoredBy: uuid("ignored_by").references(() => users.id, { onDelete: "set null" }),
    ignoredByName: text("ignored_by_name"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("delivery_status_ignored_one_idx").on(t.companyId, t.subject, t.note)],
).enableRLS();

// The record of who did what and when: every change made in the system
// writes one line here. Lines are never edited or removed by the app. The
// person's name is kept on the line itself, so it still reads right after
// their account is gone.
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    // orders, stock, products, staff, settings or account.
    area: text("area").notNull(),
    // A short code for the kind of change, e.g. "order.delivered".
    action: text("action").notNull(),
    // What it was done to ("Order FO003", "Linen Shirt") and what was done.
    subject: text("subject").notNull(),
    summary: text("summary").notNull(),
    orderId: uuid("order_id"),
    productId: uuid("product_id"),
  },
  (t) => [
    index("audit_log_at_idx").on(t.at),
    index("audit_log_order_idx").on(t.orderId),
    index("audit_log_area_idx").on(t.area, t.at),
  ],
).enableRLS();

// Things that went wrong on the server (a page or a save that failed), kept
// so the System Admin can see that something broke and when. Old lines are
// cleared by themselves.
export const errorLog = pgTable(
  "error_log",
  {
    id: id(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    // The page or action it happened on, and what the error said.
    path: text("path").notNull(),
    message: text("message").notNull(),
    // The short code shown to the person on the "didn't load" screen.
    digest: text("digest"),
  },
  (t) => [index("error_log_at_idx").on(t.at)],
).enableRLS();

/* ---------- Chats (inbox) ---------- */

export const chatChannel = pgEnum("chat_channel", [
  "whatsapp",
  "instagram",
  "messenger",
]);

export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    channel: chatChannel("channel").notNull(),
    // The other person's id on that channel (phone number / Instagram id / Messenger id).
    externalId: text("external_id").notNull(),
    contactName: text("contact_name"),
    customerId: uuid("customer_id").references(() => customers.id, {
      onDelete: "set null",
    }),
    assignedTo: uuid("assigned_to").references(() => users.id, {
      onDelete: "set null",
    }),
    open: boolean("open").notNull().default(true),
    unread: integer("unread").notNull().default(0),
    lastMessage: text("last_message"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("conversations_channel_external_idx").on(
      t.channel,
      t.externalId,
    ),
    index("conversations_last_idx").on(t.lastMessageAt),
  ],
).enableRLS();

export const messageDirection = pgEnum("message_direction", ["in", "out"]);
export const messageStatus = pgEnum("message_status", [
  "received",
  "sent",
  "failed",
]);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    direction: messageDirection("direction").notNull(),
    body: text("body").notNull(),
    status: messageStatus("status").notNull(),
    error: text("error"),
    // Message id on the channel, used to ignore duplicates.
    externalId: text("external_id").unique(),
    // Who sent it from our side. Empty for customer messages and auto-replies.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    automated: boolean("automated").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
).enableRLS();

// Saved replies the team can insert with one click.
export const quickReplies = pgTable("quick_replies", {
  id: id(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdAt: createdAt(),
}).enableRLS();

// Auto-replies: when a customer message contains the keyword, send the reply.
export const autoReplies = pgTable("auto_replies", {
  id: id(),
  keyword: text("keyword").notNull(),
  reply: text("reply").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}).enableRLS();

/* ---------- Shopify: the online store (fashinto.ae) ---------- */

// Who owns what (see docs/shopify.md):
//   Shopify owns an order's existence, its customer, address, items, prices
//     and payment, and its own statuses (paid, fulfilled, cancelled there).
//   The ERP owns the work on an order (confirmed, packed, shipped...), the
//     stock of every size and color, and how a parcel goes out (company or
//     rider, and its FO number, which is the tracking number sent back).
// Nothing flows back the way it came, so no change can bounce between the two.

// The one row of settings for the connection. The keys themselves are never
// here: they live in the server's environment variables only.
//   locationId: the Shopify location that is the ERP's shelf
//   ordersOn: new Shopify orders are made into ERP orders (off: preview only)
//   ordersFrom: when that was switched on; older orders are never brought in
//   inventoryMode / fulfillmentMode: "off", "dry_run" (worked out and kept
//     here, nothing sent) or "live" (sent to the store)
//   approvedAt: an Owner looked at the mappings and the test results and
//     approved them; any change to the mappings takes it back
//   check, preview: the last connection test and order-import preview
//   reconciledAt / reconcileFrom: the last look for missed changes, and the
//     newest Shopify change seen by it
//   syncTriedAt: when the background work last started (one at a time)
export const shopifyState = pgTable(
  "shopify_state",
  {
    id: integer("id").primaryKey().default(1),
    locationId: text("location_id"),
    locationName: text("location_name"),
    ordersOn: boolean("orders_on").notNull().default(false),
    ordersFrom: timestamp("orders_from", { withTimezone: true }),
    inventoryMode: text("inventory_mode").notNull().default("off"),
    fulfillmentMode: text("fulfillment_mode").notNull().default("off"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByName: text("approved_by_name"),
    // An Owner saw that the first few ERP orders sent to the store look right
    // there: bigger batches are allowed after that.
    exportsTrialOkAt: timestamp("exports_trial_ok_at", { withTimezone: true }),
    check: jsonb("check"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    preview: jsonb("preview"),
    previewAt: timestamp("preview_at", { withTimezone: true }),
    variantsLoadedAt: timestamp("variants_loaded_at", { withTimezone: true }),
    webhooksAt: timestamp("webhooks_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    reconcileFrom: timestamp("reconcile_from", { withTimezone: true }),
    reconcileNote: text("reconcile_note"),
    syncTriedAt: timestamp("sync_tried_at", { withTimezone: true }),
  },
  (t) => [
    check("shopify_state_one_row", sql`${t.id} = 1`),
    check("shopify_state_inventory_mode", sql`${t.inventoryMode} IN ('off', 'dry_run', 'live')`),
    check("shopify_state_fulfillment_mode", sql`${t.fulfillmentMode} IN ('off', 'dry_run', 'live')`),
  ],
).enableRLS();

// One Shopify variant (size and color of a product in the store) and the ERP
// size and color it is. Matched by SKU as a suggestion only: nothing is used
// until an Owner approves it. Several possible matches, or none, are flagged
// instead of guessed.
//   state: "suggested" (one SKU matches), "approved", "ambiguous", "unmatched"
//     or "ignored" (not sold through the ERP)
//   note: why it is ambiguous or unmatched
//   lastQty / lastQtyAt: the stock last sent to the store for it
export const shopifyVariantLinks = pgTable(
  "shopify_variant_links",
  {
    id: id(),
    shopifyVariantId: text("shopify_variant_id").notNull().unique(),
    shopifyProductId: text("shopify_product_id"),
    inventoryItemId: text("inventory_item_id"),
    title: text("title").notNull(),
    sku: text("sku"),
    variantId: uuid("variant_id").references(() => variants.id, { onDelete: "set null" }),
    state: text("state").notNull().default("unmatched"),
    note: text("note"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByName: text("approved_by_name"),
    lastQty: integer("last_qty"),
    lastQtyAt: timestamp("last_qty_at", { withTimezone: true }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("shopify_variant_links_state", sql`${t.state} IN ('suggested', 'approved', 'ambiguous', 'unmatched', 'ignored')`),
    check("shopify_variant_links_approved_has_variant", sql`${t.state} <> 'approved' OR ${t.variantId} IS NOT NULL`),
    // One ERP size and color is one variant in the store.
    uniqueIndex("shopify_variant_links_variant_idx")
      .on(t.variantId)
      .where(sql`${t.state} = 'approved'`),
  ],
).enableRLS();

// A Shopify order and the ERP order made from it.
//   state: "imported" (an ERP order exists) or "held" (it could not be made
//     safely: heldReason says why; it is tried again when that is fixed)
//   shopifyUpdatedAt: the newest version seen; an older one arriving late
//     is ignored
//   financialStatus, fulfillmentStatus, cancelledAt: as Shopify says (its own)
//   notice: a change in Shopify the ERP did not apply by itself (the order
//     was already being worked on, its items changed, it was cancelled
//     there): for someone to look at
//   fulfillmentId, sentTracking: what the ERP sent back when it went out
export const shopifyOrderLinks = pgTable(
  "shopify_order_links",
  {
    id: id(),
    shopifyOrderId: text("shopify_order_id").notNull().unique(),
    name: text("name").notNull(),
    orderId: uuid("order_id")
      .unique()
      .references(() => orders.id, { onDelete: "set null" }),
    state: text("state").notNull(),
    heldReason: text("held_reason"),
    shopifyCreatedAt: timestamp("shopify_created_at", { withTimezone: true }),
    shopifyUpdatedAt: timestamp("shopify_updated_at", { withTimezone: true }),
    financialStatus: text("financial_status"),
    fulfillmentStatus: text("fulfillment_status"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    notice: text("notice"),
    noticeAt: timestamp("notice_at", { withTimezone: true }),
    fulfillmentId: text("fulfillment_id"),
    sentTracking: text("sent_tracking"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("shopify_order_links_state", sql`${t.state} IN ('imported', 'held')`)],
).enableRLS();

// Every webhook Shopify delivered, kept before anything is done with it. A
// second delivery of the same one (Shopify retries) has the same webhook id
// and is dropped by the unique index. Failed ones are tried again.
//   status: "pending", "done", "skipped" (nothing to do) or "failed"
export const shopifyEvents = pgTable(
  "shopify_events",
  {
    id: id(),
    webhookId: text("webhook_id").notNull().unique(),
    eventId: text("event_id"),
    topic: text("topic").notNull(),
    resourceId: text("resource_id"),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [
    check("shopify_events_status", sql`${t.status} IN ('pending', 'done', 'skipped', 'failed')`),
    index("shopify_events_open_idx").on(t.nextAt).where(sql`${t.status} IN ('pending', 'failed')`),
  ],
).enableRLS();

// What the ERP has to tell the store: a size and color's stock ("inventory",
// subjectId = the variant) or that an order went out ("fulfillment",
// subjectId = the order). Put here by the database itself whenever stock or
// an order changes (see the migration), at most one open job per subject:
// it always sends the values as they are when it runs.
//   status: "waiting", "done", "dry_run" (worked out, not sent: `sent` is
//     what would have gone), "failed" (tried 5 times; Retry on the Shopify
//     page)
export const shopifyJobs = pgTable(
  "shopify_jobs",
  {
    id: id(),
    kind: text("kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    status: text("status").notNull().default("waiting"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    sent: jsonb("sent"),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [
    check("shopify_jobs_kind", sql`${t.kind} IN ('inventory', 'fulfillment')`),
    check("shopify_jobs_status", sql`${t.status} IN ('waiting', 'done', 'dry_run', 'failed')`),
    uniqueIndex("shopify_jobs_open_idx")
      .on(t.kind, t.subjectId)
      .where(sql`${t.status} IN ('waiting', 'failed')`),
    index("shopify_jobs_next_idx").on(t.nextAt).where(sql`${t.status} = 'waiting'`),
    index("shopify_jobs_subject_idx").on(t.subjectId, t.createdAt),
  ],
).enableRLS();

/* ---------- Relations ---------- */

export const productsRelations = relations(products, ({ many }) => ({
  variants: many(variants),
}));

export const variantsRelations = relations(variants, ({ one, many }) => ({
  product: one(products, {
    fields: [variants.productId],
    references: [products.id],
  }),
  movements: many(stockMovements),
}));

export const stockMovementsRelations = relations(stockMovements, ({ one }) => ({
  variant: one(variants, {
    fields: [stockMovements.variantId],
    references: [variants.id],
  }),
  user: one(users, { fields: [stockMovements.userId], references: [users.id] }),
}));

export const customersRelations = relations(customers, ({ many }) => ({
  orders: many(orders),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, {
    fields: [orders.customerId],
    references: [customers.id],
  }),
  items: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  variant: one(variants, {
    fields: [orderItems.variantId],
    references: [variants.id],
  }),
}));

export const conversationsRelations = relations(
  conversations,
  ({ one, many }) => ({
    customer: one(customers, {
      fields: [conversations.customerId],
      references: [customers.id],
    }),
    messages: many(messages),
  }),
);

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  user: one(users, { fields: [messages.userId], references: [users.id] }),
}));

// ERP orders sent to the store as finished sales (for the store's order
// count): one row per ERP order, never sent twice. The order in Shopify
// carries the tag "erp-sent", so it is never imported back.
//   state: "waiting" (to be sent), "sending" (claimed), "sent", "failed"
export const shopifyExports = pgTable(
  "shopify_exports",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("waiting"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    shopifyOrderId: text("shopify_order_id"),
    shopifyName: text("shopify_name"),
    queuedByName: text("queued_by_name"),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    check("shopify_exports_state", sql`${t.state} IN ('waiting', 'sending', 'sent', 'failed')`),
    index("shopify_exports_open_idx").on(t.nextAt).where(sql`${t.state} IN ('waiting', 'sending')`),
  ],
).enableRLS();
