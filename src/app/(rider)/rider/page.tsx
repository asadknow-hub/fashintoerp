import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { Bike } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { SignOut } from "@/components/sign-out";
import { db } from "@/db";
import { customers, orderItems, orders, products, riderHandovers, users, variants } from "@/db/schema";
import { requireRider } from "@/lib/auth";
import { formatDateTime, formatMoney, orderName, variantLabel } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { riderCash } from "@/lib/riders";
import { roleLabel } from "@/lib/roles";
import { getPrefs, getSettings } from "@/lib/settings";
import { CashBox, type Handover, RiderOrder, type RiderOrderCard } from "./rider-screen";

export const metadata = { title: "My deliveries" };

// The rider's own screen, and the only one they have: the orders given to
// them (to pick up, out for delivery, to bring back, delivered today) and
// the cash they hold. Nothing of any other order, of prices or of the
// business can be reached from here.
export default async function RiderPage() {
  "use cache: private";
  heldPage();
  const [rider, { currency, timezone }, business] = await Promise.all([requireRider(), getPrefs(), getSettings()]);
  const company = `${business?.businessName?.trim() || "our"} Logistics`;
  const today = sql`(now() at time zone ${timezone})::date`;
  const [rows, cash, handovers, people] = await Promise.all([
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        status: orders.status,
        payment: orders.payment,
        codAmount: orders.codAmount,
        exchangeOfId: orders.exchangeOfId,
        city: orders.city,
        area: orders.area,
        street: orders.street,
        address: orders.shippingAddress,
        phone2: orders.phone2,
        instruction: orders.instruction,
        portalAt: orders.portalAt,
        dispatchedAt: orders.dispatchedAt,
        deliveredAt: orders.deliveredAt,
        riderCash: orders.riderCash,
        riderFailedAt: orders.riderFailedAt,
        riderNote: orders.riderNote,
        customer: customers.name,
        phone: customers.phone,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(
        and(
          // Only ever this rider's own orders.
          eq(orders.riderId, rider.id),
          or(
            inArray(orders.status, ["confirmed", "packed", "shipped"]),
            and(
              eq(orders.status, "delivered"),
              sql`(${orders.deliveredAt} at time zone ${timezone})::date = ${today}`,
            ),
            // Cancelled after it was picked up: the parcel is to come back.
            and(
              eq(orders.status, "cancelled"),
              isNotNull(orders.dispatchedAt),
              sql`exists (select 1 from order_items i where i.order_id = ${orders.id} and i.back_state is null)`,
            ),
          ),
        ),
      )
      .orderBy(asc(orders.portalAt), asc(orders.number))
      .limit(300),
    riderCash(db, rider.id),
    db
      .select()
      .from(riderHandovers)
      .where(eq(riderHandovers.riderId, rider.id))
      .orderBy(sql`(${riderHandovers.confirmedAt} is not null)`, desc(riderHandovers.createdAt))
      .limit(8),
    // Who cash can be handed to: the people of the office.
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(and(eq(users.active, true), ne(users.role, "rider")))
      .orderBy(asc(users.name)),
  ]);
  const items = rows.length
    ? await db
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
        .where(
          inArray(
            orderItems.orderId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(products.name), asc(variants.createdAt))
    : [];

  const card = (row: (typeof rows)[number]): RiderOrderCard => {
    const due = row.payment === "cod" || row.exchangeOfId ? Number(row.codAmount) : 0;
    const pieces = items
      .filter((item) => item.orderId === row.id)
      .map((item) => `${item.quantity} × ${item.product} · ${variantLabel(item)}`);
    return {
      // What the WhatsApp button starts the chat with: who is writing, the
      // order and its pieces, and what is to be paid at the door.
      hello: [
        `Hi ${row.customer}, I am ${rider.name} from ${company} with your order ${orderName(row.ref, row.number)}:`,
        ...pieces.map((piece) => `• ${piece}`),
        due > 0 ? `Cash to pay on delivery: ${formatMoney(due, currency)}` : "It is already paid: nothing to pay on delivery.",
        "Please share your location, or tell me a good time to deliver.",
      ].join("\n"),
      id: row.id,
      name: orderName(row.ref, row.number),
      customer: row.customer,
      phone: row.phone,
      phone2: row.phone2,
      place: [row.area, row.city].filter(Boolean).join(", "),
      street: row.street ?? (row.city || row.area ? null : row.address),
      instruction: row.instruction,
      exchange: row.exchangeOfId !== null,
      items: pieces,
      due,
      dueText: formatMoney(due, currency),
      state:
        row.status === "shipped"
          ? "out"
          : row.status === "delivered"
            ? "delivered"
            : row.status === "cancelled"
              ? "back"
              : "waiting",
      problem: row.riderFailedAt && row.status === "shipped" ? row.riderNote || "no reason given" : null,
      cashText: row.riderCash === null ? null : formatMoney(row.riderCash, currency),
      when:
        row.status === "delivered" && row.deliveredAt
          ? formatDateTime(row.deliveredAt, timezone)
          : row.status === "shipped" && row.dispatchedAt
            ? formatDateTime(row.dispatchedAt, timezone)
            : row.portalAt
              ? formatDateTime(row.portalAt, timezone)
              : "",
    };
  };
  const cards = rows.map(card);
  const lists = [
    { key: "out", title: "Out for delivery", empty: "Nothing out with you right now.", tone: "bg-sky-600" },
    { key: "waiting", title: "To pick up", empty: "Nothing waiting to be picked up.", tone: "bg-amber-500" },
    { key: "back", title: "Bring back to the office", empty: "", tone: "bg-rose-600" },
    { key: "delivered", title: "Delivered today", empty: "Nothing delivered yet today.", tone: "bg-emerald-600" },
  ] as const;
  const collectedToday = rows
    .filter((row) => row.status === "delivered")
    .reduce((sum, row) => sum + Number(row.riderCash ?? 0), 0);
  const given: Handover[] = handovers.map((one) => ({
    id: one.id,
    amount: formatMoney(one.amount, currency),
    to: one.toName,
    day: one.day,
    confirmed: one.confirmedAt !== null,
  }));

  return (
    <main data-rider-screen>
      <Fresh at={builtAt()} />
      <header className="mb-3 flex items-center gap-2.5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand text-white">
          <Bike className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg leading-tight font-extrabold" data-rider-name>
            {rider.name}
          </h1>
          <p className="text-xs text-stone-500">My deliveries</p>
        </div>
        <SignOut className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700" />
      </header>

      <CashBox
        currency={currency}
        holds={cash.holds}
        holdsText={formatMoney(cash.holds, currency)}
        waitingText={cash.waiting > 0 ? formatMoney(cash.waiting, currency) : null}
        todayText={formatMoney(collectedToday, currency)}
        people={people.map((person) => ({
          id: person.id,
          name: `${person.name} (${roleLabel[person.role]})`,
        }))}
        handovers={given}
      />

      {lists.map((list) => {
        const mine = cards.filter((one) => one.state === list.key);
        if (mine.length === 0 && !list.empty) return null;
        return (
          <section key={list.key} className="mt-5" data-rider-list={list.key}>
            <h2 className="mb-2 flex items-center gap-2 text-sm font-extrabold tracking-tight">
              <span className={"size-2.5 rounded-full " + list.tone} />
              {list.title}
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-bold text-stone-600 tabular-nums">
                {mine.length}
              </span>
            </h2>
            {mine.length === 0 ? (
              <p className="rounded-xl border border-dashed border-stone-300 px-3 py-4 text-center text-sm text-stone-500">
                {list.empty}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {mine.map((one) => (
                  <RiderOrder key={one.id} order={one} currency={currency} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </main>
  );
}
