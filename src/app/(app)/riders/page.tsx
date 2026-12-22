import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Banknote, Bike, CircleCheck, CircleDashed, List, ListChecks, MapPinned, PackageCheck, Undo2 } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { Live } from "@/components/live";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Block, Empty, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { customers, orderNotes, orders, riderHandovers } from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { formatDateTime, formatMoney, orderName } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { ridersPulse } from "@/lib/pulse";
import { shortWhy } from "@/lib/rider-short";
import { cameBackUnsettled, riderCashSql } from "@/lib/riders";
import { customerRefund, riderShort } from "@/lib/order-amount";
import { parcelsBack } from "@/lib/parcels-back";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { CashMissing } from "./cash-missing";
import { type Escalation, Escalations } from "./escalations";
import { RidersMapView } from "./map-view";
import { RiderOrders } from "./rider-orders";
import { HandoverButtons, PayRider, ReceiveCash } from "./riders-controls";

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

// Riders: your own delivery riders at a glance. For each one, the orders
// they have, and the cash they hold; below, the orders that are with riders
// now, what they delivered on the trip that is going, and the cash they
// handed over (to confirm, or confirmed) with the deliveries it was for.
//
// A rider's work is counted by trips, not by days (see endTrip in
// src/lib/riders.ts): a trip runs until they give back the cash.
//
// Everyone of the office sees it. A handover is confirmed by the person the
// cash was given to, or by an Owner or the System Admin.
//
// "Map view" shows where each rider is and the places they still have to go
// to (see map-view.tsx) instead of the lists.
export default async function RidersPage({ searchParams }: PageProps<"/riders">) {
  "use cache: private";
  heldPage();
  const [user, { currency, timezone }, params] = await Promise.all([requireDesk(), getPrefs(), searchParams]);
  const manager = manages(user.role);
  const map = params.view === "map";
  const head = (
    <>
      <PageHeader
        title="Riders"
        subtitle={
          map
            ? "Where your riders are, and the places they still have orders for."
            : "Your own delivery riders: the orders they have and the cash they hold."
        }
        {...(manager ? { action: { href: "/staff/new", label: "Add rider" } } : {})}
      />
      <div
        data-view-toggle
        className="mb-3 flex w-fit overflow-hidden rounded-lg border border-stone-200 bg-white text-xs font-semibold"
      >
        {[
          { on: !map, href: "/riders", label: "List", icon: List },
          { on: map, href: "/riders?view=map", label: "Map view", icon: MapPinned },
        ].map((view) => (
          <Link
            key={view.label}
            href={view.href}
            aria-current={view.on ? "true" : undefined}
            className={
              "flex items-center gap-1.5 px-3 py-1.5 " +
              (view.on ? "bg-brand text-white" : "text-stone-700 hover:bg-stone-100")
            }
          >
            <view.icon className="size-3.5" /> {view.label}
          </Link>
        ))}
      </div>
    </>
  );
  if (map) {
    return (
      <>
        <Fresh at={builtAt()} />
        {head}
        <RidersMapView timezone={timezone} />
      </>
    );
  }
  const [stamp, riders, withRiders, handovers, delivered, cameBack, missing] = await Promise.all([
    ridersPulse(),
    db.execute<{
      id: string;
      name: string;
      active: boolean;
      to_pick: number;
      out: number;
      failed: number;
      fee: string | null;
      worth: string;
      collected: string;
      handed: string;
      waiting: string;
      kept: string;
      paid: string;
    }>(sql`
      select u.id, u.name, u.active,
        (select count(*) from orders o where o.rider_id = u.id and o.status in ('confirmed', 'packed'))::int as to_pick,
        (select count(*) from orders o where o.rider_id = u.id and o.status = 'shipped' and o.rider_failed_at is null)::int as out,
        (select count(*) from orders o where o.rider_id = u.id and o.status = 'shipped' and o.rider_failed_at is not null)::int as failed,
        u.rider_fee as fee,
        coalesce((select sum(case when o.payment = 'cod' or o.exchange_of_id is not null then o.cod_amount else 0 end)
          from orders o where o.rider_id = u.id and o.status in ('confirmed', 'packed', 'shipped')), 0) as worth,
        cash.collected, cash.handed, cash.waiting, cash.kept,
        coalesce((select -sum(h.amount) from rider_handovers h where h.rider_id = u.id and h.amount < 0), 0) as paid
      from users u
      join (${riderCashSql}) cash on cash.id = u.id
      where u.role = 'rider'
      order by u.active desc, u.name`),
    // The orders riders have in hand now.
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
        riderId: orders.riderId,
        rider: orders.riderName,
        portalAt: orders.portalAt,
        dispatchedAt: orders.dispatchedAt,
        failedAt: orders.riderFailedAt,
        note: orders.riderNote,
        // Put on another day by the rider (only while that day is to come).
        later: sql<string | null>`case when ${orders.riderScheduledFor} > (now() at time zone ${timezone})::date then ${orders.riderScheduledFor}::text end`,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(and(isNotNull(orders.riderId), inArray(orders.status, ["confirmed", "packed", "shipped"])))
      .orderBy(sql`(${orders.riderFailedAt} is null)`, asc(orders.riderName), asc(orders.portalAt))
      .limit(300),
    db
      .select()
      .from(riderHandovers)
      .orderBy(sql`(${riderHandovers.confirmedAt} is not null)`, desc(riderHandovers.createdAt))
      .limit(100),
    // What riders delivered: on the trip that is going (no handover yet),
    // and on the trips the handovers shown below ended.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        riderId: orders.riderId,
        status: orders.status,
        handoverId: orders.riderHandoverId,
        deliveredAt: orders.deliveredAt,
        cash: orders.riderCash,
        missing: riderShort,
        why: orders.riderShortReason,
        whyNote: orders.riderShortNote,
        owes: sql<string>`case when ${orders.riderShortDecision} = 'owes' then coalesce(${orders.riderShortAmount}, 0) else 0 end`,
        fee: orders.deliveryCharge,
        city: orders.city,
        area: orders.area,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(
        sql`${orders.riderId} is not null and ${orders.riderCash} is not null and (
          ${orders.riderHandoverId} is null
          or ${orders.riderHandoverId} in (
            select h.id from rider_handovers h order by (h.confirmed_at is not null), h.created_at desc limit 100
          ))`,
      )
      .orderBy(asc(orders.deliveredAt), asc(orders.number))
      .limit(4000),
    // Cancelled orders riders brought back: the ones not settled yet (asked
    // at "Receive cash"), and the ones paid with the handovers shown below.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        riderId: orders.riderId,
        handoverId: orders.riderCancelHandoverId,
        pay: orders.riderCancelPay,
        cancelledAt: orders.cancelledAt,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(
        sql`${cameBackUnsettled} or (${orders.riderCancelPay} is not null and ${orders.riderCancelHandoverId} in (
          select h.id from rider_handovers h order by (h.confirmed_at is not null), h.created_at desc limit 100
        ))`,
      )
      .orderBy(asc(orders.cancelledAt), asc(orders.number))
      .limit(2000),
    // Delivered for less than the COD, and nobody said yet what the rest is.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        riderId: orders.riderId,
        rider: orders.riderName,
        customer: customers.name,
        deliveredAt: orders.deliveredAt,
        cod: orders.codAmount,
        cash: orders.riderCash,
        missing: riderShort,
        reason: orders.riderShortReason,
        note: orders.riderShortNote,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(sql`${riderShort} >= 0.01`)
      .orderBy(desc(orders.deliveredAt), asc(orders.number))
      .limit(200),
  ]);
  // Orders that came back from riders and still need something done: the
  // pieces to receive back on the order, the rider's pay for the trip to the
  // door (asked at the next "Receive cash"), the money to send back to the
  // customer of a return.
  const toFinish = await db.execute<{
    id: string;
    number: number;
    ref: string | null;
    rider: string | null;
    customer: string;
    status: "cancelled" | "returned";
    opened: boolean;
    at: Date | string | null;
    awaited: number;
    got: number;
    lost: number;
    unsettled: boolean;
    paid: string | null;
    refund: string;
    refunded: boolean;
    missing: string;
  }>(sql`
    with back as (${parcelsBack})
    select orders.id, orders.number, orders.tracking_number as ref, orders.rider_name as rider, c.name as customer,
      orders.status, (coalesce(orders.cancel_fee, 0) > 0 or orders.courier_kind = 'opened') as opened,
      coalesce(orders.returned_at, orders.cancelled_at) as at,
      coalesce(b.awaited, 0) as awaited, coalesce(b.got, 0) as got, coalesce(b.lost, 0) as lost,
      ${cameBackUnsettled} as unsettled, orders.rider_cancel_pay as paid,
      ${customerRefund} as refund, orders.refund_sent_at is not null as refunded,
      case when orders.refund_base is null then ${riderShort} else 0 end as missing
    from orders
    join customers c on c.id = orders.customer_id
    left join back b on b.home = orders.id
    where orders.rider_id is not null and orders.dispatched_at is not null
      and orders.status in ('cancelled', 'returned')
      and coalesce(orders.returned_at, orders.cancelled_at, orders.created_at) > now() - interval '60 days'
      and (
        coalesce(b.awaited, 0) > 0
        or ${cameBackUnsettled}
        or (orders.status = 'returned' and orders.refund_sent_at is null and ${customerRefund} >= 0.005)
      )
    order by coalesce(orders.returned_at, orders.cancelled_at) nulls last, orders.number
    limit 200`);

  // The orders riders escalated, with the notes between them and the office.
  const escalatedRows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      rider: orders.riderName,
      city: orders.city,
      area: orders.area,
      street: orders.street,
      payment: orders.payment,
      codAmount: orders.codAmount,
      exchangeOfId: orders.exchangeOfId,
      phone2: orders.phone2,
      at: orders.riderEscalatedAt,
      pin: orders.pinLocation,
      pinLat: orders.pinLat,
      pinLon: orders.pinLon,
      customer: customers.name,
      phone: customers.phone,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        isNotNull(orders.riderId),
        isNotNull(orders.riderEscalatedAt),
        inArray(orders.status, ["confirmed", "packed", "shipped"]),
      ),
    )
    .orderBy(asc(orders.riderEscalatedAt))
    .limit(100);
  const escalatedNotes = escalatedRows.length
    ? await db
        .select({
          orderId: orderNotes.orderId,
          body: orderNotes.body,
          userName: orderNotes.userName,
          userId: orderNotes.userId,
          createdAt: orderNotes.createdAt,
          role: sql<string | null>`(select u.role from users u where u.id = ${orderNotes.userId})`,
        })
        .from(orderNotes)
        .where(
          and(
            inArray(
              orderNotes.orderId,
              escalatedRows.map((row) => row.id),
            ),
            eq(orderNotes.forRider, true),
          ),
        )
        .orderBy(asc(orderNotes.createdAt))
    : [];
  const escalations: Escalation[] = escalatedRows.map((row) => {
    const due = row.payment === "cod" || row.exchangeOfId ? Number(row.codAmount) : 0;
    return {
      id: row.id,
      name: orderName(row.ref, row.number),
      rider: row.rider ?? "the rider",
      customer: row.customer,
      phones: [row.phone, row.phone2].filter((one): one is string => !!one),
      place: [row.street, row.area, row.city].filter(Boolean).join(", "),
      pin: row.pin,
      pinAt: row.pinLat !== null && row.pinLon !== null ? { lat: row.pinLat, lon: row.pinLon } : null,
      due: due > 0 ? `Collect ${formatMoney(due, currency)}` : "Paid: nothing to collect",
      since: row.at ? formatDateTime(row.at, timezone) : "",
      notes: escalatedNotes
        .filter((note) => note.orderId === row.id)
        .map((note) => ({
          who: note.userName,
          body: note.body,
          when: formatDateTime(note.createdAt, timezone),
          rider: note.role === "rider",
        })),
    };
  });

  // The cancelled orders still to settle, by rider; the ones paid, by handover.
  const toSettle = new Map<string, typeof cameBack>();
  const paidBack = new Map<string, typeof cameBack>();
  for (const row of cameBack) {
    const [lists, key] = row.handoverId ? [paidBack, row.handoverId] : [toSettle, row.riderId ?? ""];
    lists.set(key, [...(lists.get(key) ?? []), row]);
  }

  // The deliveries of each trip: the going one of each rider, and the one
  // each handover ended.
  type Delivery = (typeof delivered)[number];
  const going = new Map<string, Delivery[]>();
  const ended = new Map<string, Delivery[]>();
  for (const row of delivered) {
    const [trips, key] = row.handoverId ? [ended, row.handoverId] : [going, row.riderId ?? ""];
    trips.set(key, [...(trips.get(key) ?? []), row]);
  }
  const sums = (rows: Delivery[]) => {
    const cash = rows.reduce((sum, row) => sum + Number(row.cash ?? 0), 0);
    const fees = rows.reduce((sum, row) => sum + Number(row.fee ?? 0), 0);
    return { cash, fees, after: Math.round((cash - fees) * 100) / 100 };
  };
  // One delivery, as a line of a trip's list.
  const line = (row: Delivery) => (
    <li key={row.id} data-trip-order={orderName(row.ref, row.number)} className="flex flex-wrap items-baseline gap-x-2 py-1 text-sm">
      <Link href={`/orders/${row.id}`} className="font-bold text-brand hover:underline">
        {orderName(row.ref, row.number)}
      </Link>
      <span className="min-w-0 flex-1 text-stone-700">
        {row.customer}
        <span className="text-xs text-stone-500">
          {" · "}
          {[row.area, row.city].filter(Boolean).join(", ") || "—"}
          {row.deliveredAt ? ` · delivered ${formatDateTime(row.deliveredAt, timezone)}` : ""}
        </span>
      </span>
      <span className="font-semibold whitespace-nowrap tabular-nums">{formatMoney(row.cash ?? 0, currency)}</span>
      <span className="w-full text-right text-xs text-stone-500 tabular-nums sm:w-auto">
        his commission {formatMoney(row.fee ?? 0, currency)}
      </span>
    </li>
  );
  // What a trip comes to: the cash, the rider's commission, what is left.
  const totals = (rows: Delivery[]) => {
    const { cash, fees, after } = sums(rows);
    return (
      <dl className="mt-1 grid grid-cols-3 gap-1.5 text-center text-xs" data-trip-totals>
        {(
          [
            ["Cash collected", cash, "bg-stone-100 text-stone-800"],
            ["His commission", fees, "bg-amber-50 text-amber-900"],
            ["After his commission", after, "bg-emerald-50 text-emerald-900"],
          ] as const
        ).map(([label, value, tone]) => (
          <div key={label} className={"rounded-lg px-1.5 py-1.5 " + tone}>
            <dd className="text-sm leading-tight font-extrabold tabular-nums">{formatMoney(value, currency)}</dd>
            <dt className="leading-tight">{label}</dt>
          </div>
        ))}
      </dl>
    );
  };

  const held = (row: (typeof riders)[number]) =>
    Math.round((Number(row.collected) - Number(row.handed) - Number(row.waiting) - Number(row.kept)) * 100) / 100;
  const totalHeld = riders.reduce((sum, row) => sum + held(row), 0);
  const toConfirm = handovers.filter((one) => one.confirmedAt === null);

  return (
    <>
      <Fresh at={builtAt()} />
      {/* What riders do on their phones shows here by itself within seconds. */}
      <Live of="riders" stamp={stamp} every={30000} />
      {head}
      <Escalations list={escalations} />

      {missing.length > 0 && (
        <div id="missing" className="scroll-mt-4">
        <Block
          title="Cash missing"
          subtitle={
            manager
              ? "A rider took less than the COD. Say what the rest is: until then it is taken off the profit in Reports."
              : "A rider took less than the COD. An Owner says what the rest is."
          }
          icon={<Banknote />}
          flush
          className="mb-4"
        >
          <CashMissing
            currency={currency}
            decides={manager}
            list={missing.map((row) => ({
              id: row.id,
              name: orderName(row.ref, row.number),
              rider: row.rider ?? "The rider",
              customer: row.customer,
              when: row.deliveredAt ? formatDateTime(row.deliveredAt, timezone) : "",
              cod: Number(row.cod),
              cash: Number(row.cash ?? 0),
              missing: Number(row.missing),
              why: shortWhy(row.reason, row.note),
              canOwe: row.riderId !== null,
            }))}
          />
        </Block>
        </div>
      )}

      {riders.length === 0 ? (
        <Empty title="No riders yet">
          {manager
            ? "Add a rider under Staff: choose the role Rider. They sign in on their phone and see only the orders you give them."
            : "An Owner adds riders under Staff, with the role Rider."}
        </Empty>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-riders>
            {riders.map((row) => {
              const holds = held(row);
              // The orders in hand: what they are worth (the cash to take at
              // the door), and what is left of it after the rider's fee for
              // each of them.
              const inHand = row.to_pick + row.out + row.failed;
              const worth = Number(row.worth);
              const fee = Number(row.fee ?? 0);
              const fees = Math.round(fee * inHand * 100) / 100;
              const afterFee = Math.round((worth - fees) * 100) / 100;
              // What they delivered since they last gave back cash.
              const trip = going.get(row.id) ?? [];
              const tripSums = sums(trip);
              return (
                <section
                  key={row.id}
                  className="card relative p-4 transition-shadow hover:shadow-md hover:ring-1 hover:ring-brand/30"
                  data-rider-card={row.name}
                >
                  {/* The whole card opens the rider's report. */}
                  <Link
                    href={`/riders/${row.id}`}
                    aria-label={`The report of ${row.name}`}
                    data-rider-report
                    className="absolute inset-0 rounded-[inherit] focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
                  />
                  <header className="flex items-center gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand">
                      <Bike className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-sm font-bold">{row.name}</h2>
                      {!row.active && <Badge tone="red">Access off</Badge>}
                    </div>
                    {/* Painted over the card's own link (it comes after it), so it
                        stays a button of its own. No z-index: the pop-up it
                        opens must not be held under the page's header. */}
                    <div className="relative">
                      <ReceiveCash
                        riderId={row.id}
                        rider={row.name}
                        holds={holds}
                        fee={row.fee === null ? null : fee}
                        deliveries={trip.map((one) => ({
                          id: one.id,
                          name: orderName(one.ref, one.number),
                          customer: one.customer,
                          cash: Number(one.cash ?? 0),
                          fee: Number(one.fee ?? 0),
                          fixed: one.status !== "delivered",
                          missing: Number(one.missing),
                          why: shortWhy(one.why, one.whyNote),
                          owes: Number(one.owes),
                        }))}
                        inHand={withRiders
                          .filter((one) => one.riderId === row.id)
                          // What left with him first, then what waits to be picked up.
                          .sort((a, b) => Number(b.status === "shipped") - Number(a.status === "shipped") || a.number - b.number)
                          .map((one) => ({
                            id: one.id,
                            name: orderName(one.ref, one.number),
                            customer: one.customer,
                            state:
                              one.status !== "shipped"
                                ? "Not picked up yet"
                                : one.failedAt
                                  ? `He could not deliver it${one.note ? `: ${one.note}` : ""}`
                                  : one.later
                                    ? "Out with him, put on a later day"
                                    : "Out with him",
                            picked: one.status === "shipped",
                            due: one.payment === "cod" || one.exchangeOfId !== null ? Number(one.codAmount) : 0,
                          }))}
                        cancelled={(toSettle.get(row.id) ?? []).map((one) => ({
                          id: one.id,
                          name: orderName(one.ref, one.number),
                          customer: one.customer,
                          when: one.cancelledAt ? formatDateTime(one.cancelledAt, timezone) : "",
                        }))}
                        currency={currency}
                      />
                    </div>
                  </header>
                  <dl className="mt-3 grid grid-cols-4 gap-1.5 text-center text-xs">
                    {(
                      [
                        ["To pick up", row.to_pick, "bg-amber-50 text-amber-900"],
                        ["Out", row.out, "bg-sky-50 text-sky-900"],
                        ["Not delivered", row.failed, row.failed ? "bg-rose-100 text-rose-800" : "bg-stone-50 text-stone-600"],
                        ["Delivered this trip", trip.length, "bg-emerald-50 text-emerald-900"],
                      ] as const
                    ).map(([label, count, tone]) => (
                      <div key={label} className={"rounded-lg px-1 py-1.5 " + tone}>
                        <dd className="text-base leading-tight font-extrabold tabular-nums">{count}</dd>
                        <dt className="leading-tight">{label}</dt>
                      </div>
                    ))}
                  </dl>
                  <dl className="mt-3 space-y-1 rounded-lg bg-stone-50 px-3 py-2 text-sm" data-rider-money>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-stone-700">
                        Orders with the rider{" "}
                        <span className="text-xs text-stone-500">
                          ({inHand} {inHand === 1 ? "order" : "orders"})
                        </span>
                      </dt>
                      <dd className="font-bold tabular-nums" data-rider-worth>
                        {formatMoney(worth, currency)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-xs text-stone-600">
                      <dt>
                        {row.fee === null
                          ? "His fee: not set"
                          : `His fee (${inHand} × ${formatMoney(fee, currency)})`}
                      </dt>
                      <dd className="tabular-nums" data-rider-fees>
                        − {formatMoney(fees, currency)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-stone-200 pt-1">
                      <dt className="font-semibold">To collect after his fee</dt>
                      <dd className="font-extrabold text-brand tabular-nums" data-rider-after-fee>
                        {formatMoney(afterFee, currency)}
                      </dd>
                    </div>
                  </dl>
                  <div
                    className={
                      "mt-2 flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold " +
                      (holds > 0.004 ? "bg-amber-100 text-amber-900" : holds < -0.004 ? "bg-rose-100 text-rose-800" : "bg-emerald-50 text-emerald-800")
                    }
                  >
                    <span className="flex items-center gap-1.5">
                      <Banknote className="size-4" /> {holds < -0.004 ? "Owed to the rider" : "Cash with the rider"}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums" data-rider-holds>
                        {formatMoney(Math.abs(holds) < 0.005 ? 0 : Math.abs(holds), currency)}
                      </span>
                    </span>
                  </div>
                  {holds < -0.004 && (
                    <div className="relative mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-900" data-rider-owed>
                      <span>Their pay was more than the cash they collected. Pay them the rest when you give it.</span>
                      <PayRider riderId={row.id} rider={row.name} owed={Math.abs(holds)} currency={currency} />
                    </div>
                  )}
                  <p className="mt-1.5 text-xs text-stone-700" data-rider-trip>
                    {trip.length === 0 ? (
                      "This trip: nothing delivered yet."
                    ) : (
                      <>
                        This trip: <b>{trip.length} delivered</b>, {formatMoney(tripSums.cash, currency)} collected, his
                        commission <b>{formatMoney(tripSums.fees, currency)}</b>, so{" "}
                        <b>{formatMoney(tripSums.after, currency)}</b> comes to the company.
                      </>
                    )}
                    {(toSettle.get(row.id) ?? []).length > 0 && (
                      <span className="block text-rose-800" data-rider-came-back>
                        {(toSettle.get(row.id) ?? []).length} cancelled, brought back: pay or not is asked at Receive
                        cash.
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-[11px] text-stone-500">
                    Collected {formatMoney(row.collected, currency)} in all · handed over{" "}
                    {formatMoney(Number(row.handed) + Number(row.paid), currency)}
                    {Number(row.kept) > 0 && ` · kept ${formatMoney(row.kept, currency)} as commission`}
                    {Number(row.paid) > 0 && ` · paid ${formatMoney(row.paid, currency)} by the office`}
                    {Number(row.waiting) > 0 && (
                      <b className="text-amber-800"> · {formatMoney(row.waiting, currency)} to confirm</b>
                    )}
                  </p>
                  {toConfirm
                    .filter((one) => one.riderId === row.id)
                    .map((one) => (
                      <div
                        key={one.id}
                        className="relative mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                        data-rider-to-confirm={row.name}
                      >
                        <p>
                          <b>{row.name}</b> says {formatMoney(one.amount, currency)} was given to <b>{one.toName}</b> on{" "}
                          {dayWords(one.day)}. Did it arrive?
                        </p>
                        {manager || one.toUserId === user.id ? (
                          <div className="mt-1.5">
                            <HandoverButtons
                              id={one.id}
                              what={`${formatMoney(one.amount, currency)} from ${one.riderName}`}
                              confirmed={false}
                            />
                          </div>
                        ) : (
                          <p className="mt-1 text-amber-800">Only {one.toName}, an Owner or the System Admin can confirm it.</p>
                        )}
                      </div>
                    ))}
                  <p className="mt-2 text-xs font-semibold text-brand" aria-hidden>
                    Open his report: trips, deliveries, returns →
                  </p>
                </section>
              );
            })}
          </div>
          <p className="mb-4 text-xs text-stone-500" data-riders-total>
            All riders together hold <b className="text-stone-800">{formatMoney(totalHeld, currency)}</b>
            {toConfirm.length > 0 &&
              `; ${toConfirm.length} ${toConfirm.length === 1 ? "handover waits" : "handovers wait"} to be confirmed`}
            .
          </p>
        </>
      )}

      {withRiders.length > 0 && (
        <Block
          title="Orders with riders now"
          subtitle="Given to a rider and not delivered yet. A rider's report that an order could not be delivered comes first. Click an order to see what the rider did on it, and to change it."
          icon={<ListChecks />}
          flush
          className="mb-4"
        >
          <RiderOrders
            currency={currency}
            limited={user.role === "logistics"}
            rows={withRiders.map((row) => ({
              id: row.id,
              name: orderName(row.ref, row.number),
              rider: row.rider ?? "Rider",
              customer: row.customer,
              where: [row.area, row.city].filter(Boolean).join(", ") || "—",
              cod: row.payment === "cod" || row.exchangeOfId ? formatMoney(row.codAmount, currency) : "Paid",
              state: row.failedAt ? "failed" : row.later ? "later" : row.status === "shipped" ? "out" : "pick",
              words: row.failedAt
                ? `${row.note || "no reason given"} · ${formatDateTime(row.failedAt, timezone)}`
                : row.later
                  ? `for ${dayWords(row.later)}: the customer asked for another day`
                  : row.status === "shipped"
                    ? row.dispatchedAt
                      ? `since ${formatDateTime(row.dispatchedAt, timezone)}`
                      : null
                    : row.portalAt
                      ? `given ${formatDateTime(row.portalAt, timezone)}`
                      : null,
              later: row.failedAt ? null : row.later,
            }))}
          />
        </Block>
      )}

      {toFinish.length > 0 && (
        <Block
          title="Came back from riders: to finish"
          subtitle="Cancelled or returned orders of riders with a step still open. Each one leaves this list once its pieces are received back on the order, the rider's trip is settled at Receive cash, and any refund is sent."
          icon={<Undo2 />}
          flush
          className="mb-4"
        >
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm" data-to-finish>
              <thead className="border-b border-stone-200">
                <tr>
                  <th className="th">Order</th>
                  <th className="th">Rider</th>
                  <th className="th">What happened</th>
                  <th className="th">Pieces back</th>
                  <th className="th">Rider&apos;s trip</th>
                  <th className="th">Refund</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {toFinish.map((row) => {
                  const name = orderName(row.ref, row.number);
                  const step = (done: boolean | null, text: string, key: string) =>
                    done === null ? (
                      <span className="text-xs text-stone-400">—</span>
                    ) : (
                      <span
                        className={"flex items-start gap-1 text-xs " + (done ? "text-emerald-700" : "font-semibold text-amber-800")}
                        data-finish-step={key}
                        data-finish-done={done}
                      >
                        {done ? <CircleCheck className="mt-px size-3.5 shrink-0" /> : <CircleDashed className="mt-px size-3.5 shrink-0" />}
                        {text}
                      </span>
                    );
                  const pieces = row.awaited + row.got + row.lost;
                  const refund = Number(row.refund);
                  return (
                    <tr key={row.id} data-finish={name} className="hover:bg-stone-50">
                      <td data-main className="td">
                        <Link href={`/orders/${row.id}`} className="font-bold text-brand hover:underline">
                          {name}
                        </Link>
                        <span className="block text-xs text-stone-500">{row.customer}</span>
                      </td>
                      <td data-label="Rider" className="td">{row.rider ?? "—"}</td>
                      <td data-label="What happened" className="td text-xs">
                        {row.status === "returned" ? "Returned" : row.opened ? "Opened, then cancelled" : "Cancelled after pickup"}
                        {row.at && <span className="block text-stone-500">{formatDateTime(new Date(row.at), timezone)}</span>}
                      </td>
                      <td data-label="Pieces back" className="td">
                        {pieces === 0
                          ? step(null, "", "pieces")
                          : row.awaited > 0
                            ? (
                              <>
                                {step(false, `${row.awaited} of ${pieces} ${pieces === 1 ? "piece" : "pieces"} not received yet`, "pieces")}
                                <Link href={`/orders/${row.id}`} className="text-xs font-semibold text-brand hover:underline">
                                  Receive them on the order →
                                </Link>
                              </>
                            )
                            : step(true, row.lost > 0 ? `Back (${row.lost} not coming back)` : "All back", "pieces")}
                      </td>
                      <td data-label="Rider's trip" className="td">
                        {row.status === "returned"
                          ? step(null, "", "trip")
                          : row.unsettled
                            ? step(false, "Pay or not: asked at the next Receive cash", "trip")
                            : step(true, row.paid ? `Paid ${formatMoney(row.paid, currency)}` : "Settled, not paid", "trip")}
                      </td>
                      <td data-label="Refund" className="td">
                        {row.status !== "returned" || refund < 0.005
                          ? step(null, "", "refund")
                          : row.refunded
                            ? step(true, "Sent", "refund")
                            : (
                              <>
                                {step(false, `${formatMoney(refund, currency)} to send back`, "refund")}
                                {Number(row.missing) >= 0.01 ? (
                                  <span className="block text-xs font-semibold text-rose-700" data-finish-missing>
                                    First, under Cash missing: what is the {formatMoney(row.missing, currency)} the rider did
                                    not collect?
                                  </span>
                                ) : (
                                  <Link href={`/orders/${row.id}`} className="text-xs font-semibold text-brand hover:underline">
                                    Mark it sent on the order →
                                  </Link>
                                )}
                              </>
                            )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Block>
      )}

      {going.size > 0 && (
        <Block
          title="Delivered on the trip that is going"
          subtitle="What each rider delivered since they last gave back cash, whatever the day. The trip ends when they hand over the cash; what is still with them goes on the next one."
          icon={<PackageCheck />}
          className="mb-4"
        >
          <div className="space-y-4" data-trips>
            {riders
              .filter((rider) => going.has(rider.id))
              .map((rider) => {
                const trip = going.get(rider.id) ?? [];
                return (
                  <section key={rider.id} data-trip={rider.name}>
                    <h3 className="flex items-center gap-2 text-sm font-bold">
                      <Bike className="size-4 text-brand" /> {rider.name}
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900 tabular-nums">
                        {trip.length} delivered
                      </span>
                    </h3>
                    <ul className="mt-1 divide-y divide-stone-100">{trip.map(line)}</ul>
                    {totals(trip)}
                  </section>
                );
              })}
          </div>
        </Block>
      )}

      {riders.length > 0 && (
        <Block
          title="Cash handed over"
          subtitle="What riders gave to the office, and the deliveries of the trip each handover ended. A rider's handover counts once the person who took the cash confirms it."
          icon={<Banknote />}
          flush
        >
          {handovers.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-stone-500">No cash has been handed over yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="m-cards w-full" data-handovers>
                <thead className="border-b border-stone-200">
                  <tr>
                    <th className="th">Day</th>
                    <th className="th">Rider</th>
                    <th className="th text-right">Amount</th>
                    <th className="th">Given to</th>
                    <th className="th">Deliveries of the trip</th>
                    <th className="th">Status</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {handovers.map((one) => {
                    const mine = manager || one.toUserId === user.id;
                    const confirmed = one.confirmedAt !== null;
                    const trip = ended.get(one.id) ?? [];
                    const paid = paidBack.get(one.id) ?? [];
                    return (
                      <tr key={one.id} data-handover={one.riderName} data-confirmed={confirmed}>
                        <td data-label="Day" className="td whitespace-nowrap">{dayWords(one.day)}</td>
                        <td data-main className="td font-semibold">{one.riderName}</td>
                        <td data-label="Amount" className="td text-right font-bold whitespace-nowrap tabular-nums">
                          {Number(one.amount) < 0 ? (
                            <span className="text-rose-700" data-handover-paid-rider>
                              − {formatMoney(Math.abs(Number(one.amount)), currency)}
                              <span className="block text-xs font-normal">paid to the rider</span>
                            </span>
                          ) : (
                            formatMoney(one.amount, currency)
                          )}
                          {one.commission !== null && Number(one.commission) > 0 && (
                            <span className="block text-xs font-normal text-amber-800" data-handover-commission>
                              he kept {formatMoney(one.commission, currency)}
                            </span>
                          )}
                        </td>
                        <td data-label="Given to" className="td">
                          {one.toName}
                          {one.note && <span className="block text-xs text-stone-500">{one.note}</span>}
                        </td>
                        <td data-label="Deliveries" className="td min-w-64 xl:min-w-[30rem]" data-handover-trip={trip.length}>
                          {paid.length > 0 && (
                            <span className="mb-0.5 block text-xs text-rose-800" data-handover-paid-back={paid.length}>
                              Paid for {paid.length} cancelled ({paid.map((row) => orderName(row.ref, row.number)).join(", ")}
                              ): {formatMoney(paid.reduce((sum, row) => sum + Number(row.pay ?? 0), 0), currency)}
                            </span>
                          )}
                          {Number(one.amount) < 0 ? (
                            <span className="text-xs text-stone-500">
                              The office paid {one.riderName} what it owed them (paid by {one.toName}).
                            </span>
                          ) : trip.length === 0 ? (
                            <span className="text-xs text-stone-500">
                              {paid.length > 0 ? "No deliveries on this trip." : "No new deliveries: cash from before."}
                            </span>
                          ) : (
                            <details>
                              <summary className="cursor-pointer text-sm font-semibold text-brand">
                                {trip.length} {trip.length === 1 ? "delivery" : "deliveries"} · his commission{" "}
                                {formatMoney(sums(trip).fees, currency)}
                              </summary>
                              <ul className="mt-1 divide-y divide-stone-100">{trip.map(line)}</ul>
                              {totals(trip)}
                            </details>
                          )}
                        </td>
                        <td data-label="Status" className="td">
                          {confirmed ? (
                            <span className="block">
                              <Badge tone="green">{Number(one.amount) < 0 ? "Paid" : "Received"}</Badge>
                              <span className="mt-0.5 block text-xs text-stone-500">
                                {Number(one.amount) < 0
                                  ? `by ${one.createdByName}`
                                  : one.createdByName === one.riderName
                                  ? `confirmed by ${one.confirmedByName ?? "—"}`
                                  : `recorded by ${one.createdByName}`}
                              </span>
                            </span>
                          ) : (
                            <Badge tone="amber">Waiting to be confirmed</Badge>
                          )}
                        </td>
                        <td className="td">
                          {(confirmed ? manager : mine) && (
                            <HandoverButtons
                              id={one.id}
                              what={Number(one.amount) < 0 ? `${formatMoney(-Number(one.amount), currency)} paid to ${one.riderName}` : `${formatMoney(one.amount, currency)} from ${one.riderName}`}
                              confirmed={confirmed}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Block>
      )}
    </>
  );
}
