import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { Bike } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { Live } from "@/components/live";
import { SignOut } from "@/components/sign-out";
import { db } from "@/db";
import { customers, orderItems, orderNotes, orders, products, riderHandovers, users, variants } from "@/db/schema";
import { requireRider } from "@/lib/auth";
import { formatDateTime, formatMoney, orderName, variantLabel } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { riderPulse } from "@/lib/pulse";
import { missingCash, owedFor } from "@/lib/rider-short";
import { goingCommission, onGoingTrip, riderCash } from "@/lib/riders";
import { roleLabel } from "@/lib/roles";
import { getPrefs, getSettings } from "@/lib/settings";
import { orderSpot } from "@/lib/uae-areas";
import { pinHref } from "@/lib/pin";
import { type Handover, RiderHome, type RiderOrderCard } from "./rider-screen";

export const metadata = { title: "My deliveries" };

// The rider's own screen, and the only one they have: the orders given to
// them (to pick up, out for delivery, to bring back, delivered on this trip) and
// the cash they hold. Nothing of any other order, of prices or of the
// business can be reached from here.
export default async function RiderPage() {
  "use cache: private";
  heldPage();
  const [rider, { currency, timezone }, business] = await Promise.all([requireRider(), getPrefs(), getSettings()]);
  const company = `${business?.businessName?.trim() || "our"} Logistics`;
  const today = sql`(now() at time zone ${timezone})::date`;
  const [stamp, rows, cash, trip, handovers, people, owed] = await Promise.all([
    // (Asked first: if something changes while the rest is read, the screen
    // is simply fetched once more.)
    riderPulse(rider.id),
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
        deliveryTime: orders.deliveryTime,
        pinLocation: orders.pinLocation,
        pinLat: orders.pinLat,
        pinLon: orders.pinLon,
        portalAt: orders.portalAt,
        dispatchedAt: orders.dispatchedAt,
        deliveredAt: orders.deliveredAt,
        riderCash: orders.riderCash,
        riderShortReason: orders.riderShortReason,
        riderShortNote: orders.riderShortNote,
        riderShortDecision: orders.riderShortDecision,
        riderShortAmount: orders.riderShortAmount,
        riderFailedAt: orders.riderFailedAt,
        riderNote: orders.riderNote,
        escalatedAt: orders.riderEscalatedAt,
        messagedAt: orders.riderMessagedAt,
        messaged2At: orders.riderMessaged2At,
        scheduledFor: orders.riderScheduledFor,
        handoverId: orders.riderHandoverId,
        starredAt: orders.starredAt,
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
            // Delivered on the trip that is going: since they last gave back
            // cash, whatever the day. (One the office marked delivered has no
            // cash of theirs to it: it shows for the day.)
            and(
              eq(orders.status, "delivered"),
              or(
                and(onGoingTrip, sql`${orders.deliveredAt} > now() - interval '30 days'`),
                sql`${orders.riderCash} is null and (${orders.deliveredAt} at time zone ${timezone})::date = ${today}`,
              ),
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
      // In the order the rider put them in; the ones they did not place
      // after those, the oldest first.
      // (The starred ones, the office's highest priority, before all.)
      .orderBy(
        sql`(${orders.starredAt} is null)`,
        sql`${orders.riderSort} asc nulls last`,
        asc(orders.portalAt),
        asc(orders.number),
      )
      .limit(300),
    riderCash(db, rider.id),
    // Their commission on what they delivered this trip: it stays with them.
    goingCommission(db, rider.id),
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
    // Cash they did not collect on earlier trips, which an Owner said they
    // owe, the latest first.
    db
      .select({ number: orders.number, ref: orders.trackingNumber, amount: orders.riderShortAmount })
      .from(orders)
      .where(
        and(
          eq(orders.riderId, rider.id),
          eq(orders.riderShortDecision, "owes"),
          isNotNull(orders.riderHandoverId),
        ),
      )
      .orderBy(desc(orders.riderShortAt), desc(orders.number))
      .limit(30),
  ]);
  // Why "Cash with you" is more than what they collected on this trip: of the
  // cash they still hold from before, the orders they owe it for.
  const added = owedFor(owed, cash.holds - trip.cash);
  const items = rows.length
    ? await db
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
        .where(
          inArray(
            orderItems.orderId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(products.name), asc(variants.createdAt))
    : [];

  // The notes between the rider and the office on these orders.
  const open = rows.filter((row) => row.status !== "delivered" && row.status !== "cancelled").map((row) => row.id);
  const notes = open.length
    ? await db
        .select({
          orderId: orderNotes.orderId,
          body: orderNotes.body,
          userId: orderNotes.userId,
          userName: orderNotes.userName,
          createdAt: orderNotes.createdAt,
        })
        .from(orderNotes)
        .where(and(inArray(orderNotes.orderId, open), eq(orderNotes.forRider, true)))
        .orderBy(asc(orderNotes.createdAt))
    : [];

  // The business's own day, and the days an order can be put on.
  const todayIs = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const dayWords = (day: string) =>
    new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  const days = Array.from({ length: 7 }, (_, index) => {
    const value = new Date(new Date(todayIs + "T00:00:00Z").getTime() + (index + 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    return { value, label: index === 0 ? "Tomorrow" : dayWords(value), words: dayWords(value) };
  });

  // A name inside *bold*: the marks WhatsApp reads as formatting are left out.
  const mark = (words: string) => words.replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();
  const card = (row: (typeof rows)[number]): RiderOrderCard => {
    const due = row.payment === "cod" || row.exchangeOfId ? Number(row.codAmount) : 0;
    const pieces = items
      .filter((item) => item.orderId === row.id)
      .map((item) => `${item.quantity} × ${item.product} · ${variantLabel(item)}`);
    return {
      // What the WhatsApp button starts the chat with: who is writing, the
      // order and its pieces, and what is to be paid at the door. Written
      // the way WhatsApp shows it: *bold*, _italic_, a blank line between
      // the parts.
      hello: [
        `Hi *${mark(row.customer)}*,`,
        "",
        `I am *${mark(rider.name)}* from *${mark(company)}* with your order *${orderName(row.ref, row.number)}*.`,
        "",
        "*Your items*",
        ...pieces.map((piece) => `• ${piece}`),
        "",
        due > 0
          ? `*Cash to pay on delivery:* ${formatMoney(due, currency)}`
          : "*Payment:* already paid, nothing to pay on delivery",
        "",
        "_Please share your location, or tell me a good time to deliver._",
      ].join("\n"),
      id: row.id,
      name: orderName(row.ref, row.number),
      customer: row.customer,
      phone: row.phone,
      phone2: row.phone2,
      place: [row.area, row.city].filter(Boolean).join(", "),
      city: row.city,
      area: row.area,
      street: row.street ?? (row.city || row.area ? null : row.address),
      spot: orderSpot(row),
      pin: pinHref(row.pinLocation, row.pinLat !== null && row.pinLon !== null ? { lat: row.pinLat, lon: row.pinLon } : null),
      instruction: row.instruction,
      deliveryTime: row.deliveryTime,
      exchange: row.exchangeOfId !== null,
      star: row.starredAt !== null && row.status !== "delivered" && row.status !== "cancelled",
      items: pieces,
      due,
      dueText: formatMoney(due, currency),
      messaged: row.messagedAt !== null,
      messaged2: row.messaged2At !== null,
      base: row.status === "shipped" ? "out" : "waiting",
      // Put on another day by the rider: off today's lists until then.
      later: row.scheduledFor && row.scheduledFor > todayIs ? dayWords(row.scheduledFor) : null,
      planned: row.scheduledFor !== null && row.scheduledFor <= todayIs,
      state:
        row.status === "delivered"
          ? "delivered"
          : row.status === "cancelled"
            ? "back"
            : row.scheduledFor && row.scheduledFor > todayIs
              ? "later"
              : row.status === "shipped"
                ? "out"
                : "waiting",
      problem: row.riderFailedAt && row.status === "shipped" ? row.riderNote || "no reason given" : null,
      escalated: row.escalatedAt !== null && row.status !== "delivered" && row.status !== "cancelled",
      notes: notes
        .filter((note) => note.orderId === row.id)
        .slice(-8)
        .map((note) => ({
          body: note.body,
          who: note.userId === rider.id ? "You" : note.userName,
          mine: note.userId === rider.id,
          when: formatDateTime(note.createdAt, timezone),
        })),
      cashText: row.riderCash === null ? null : formatMoney(row.riderCash, currency),
      short: row.status === "delivered" ? shortText(row) : null,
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
  // Of a delivered order they took less than the COD for: what became of it.
  function shortText(row: (typeof rows)[number]) {
    const missing = missingCash(row);
    if (missing >= 0.01) return `${formatMoney(missing, currency)} less than the COD: the office looks at it`;
    if (row.riderShortDecision === null) return null;
    const sum = formatMoney(row.riderShortAmount ?? 0, currency);
    return row.riderShortDecision === "owes"
      ? `${sum} of it was not collected: the office says you owe it`
      : `${sum} less is fine: the office knows about it`;
  }
  const cards = rows.map(card);
  const lists = [
    { key: "out", title: "Out for delivery", empty: "Nothing out with you right now.", tone: "bg-sky-600" },
    { key: "waiting", title: "To pick up", empty: "Nothing waiting to be picked up.", tone: "bg-amber-500" },
    { key: "later", title: "Scheduled for another day", empty: "", tone: "bg-violet-500" },
    { key: "back", title: "Bring back to the office", empty: "", tone: "bg-rose-600" },
    { key: "delivered", title: "Delivered this trip", empty: "Nothing delivered yet on this trip.", tone: "bg-emerald-600" },
  ] as const;
  // What they collected on the trip that is going: since they last gave
  // back cash.
  const collectedToday = rows
    .filter((row) => row.status === "delivered" && row.handoverId === null)
    .reduce((sum, row) => sum + Number(row.riderCash ?? 0), 0);
  const given: Handover[] = handovers.map((one) => ({
    id: one.id,
    amount: formatMoney(Math.abs(Number(one.amount)), currency),
    to: one.toName,
    // Money the office paid them (what it owed them).
    paid: Number(one.amount) < 0,
    day: one.day,
    confirmed: one.confirmedAt !== null,
  }));

  return (
    <main data-rider-screen>
      <Fresh at={builtAt()} />
      {/* What the office does (a new order, a handover confirmed) shows by
          itself within seconds. */}
      <Live of="rider" stamp={stamp} every={20000} />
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

      <RiderHome
        cards={cards}
        lists={lists}
        days={days}
        currency={currency}
        holds={cash.holds}
        commission={Math.round(trip.fees * 100) / 100}
        today={collectedToday}
        waitingText={cash.waiting > 0 ? formatMoney(cash.waiting, currency) : null}
        people={people.map((person) => ({
          id: person.id,
          name: `${person.name} (${roleLabel[person.role]})`,
        }))}
        handovers={given}
        added={added.map((one) => `${orderName(one.ref, one.number)}: ${formatMoney(one.amount ?? 0, currency)}`)}
      />
    </main>
  );
}
