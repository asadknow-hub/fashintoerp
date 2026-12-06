import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Banknote, Bike, ListChecks } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { Live } from "@/components/live";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Block, Empty, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { customers, orders, riderHandovers } from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { formatDateTime, formatMoney, orderName } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { ridersPulse } from "@/lib/pulse";
import { riderCashSql } from "@/lib/riders";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { HandoverButtons, ReceiveCash } from "./riders-controls";

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

// Riders: your own delivery riders at a glance. For each one, the orders
// they have, and the cash they hold; below, the orders that are with riders
// now, and the cash they handed over (to confirm, or confirmed).
//
// Everyone of the office sees it. A handover is confirmed by the person the
// cash was given to, or by an Owner or the System Admin.
export default async function RidersPage() {
  "use cache: private";
  heldPage();
  const [user, { currency, timezone }] = await Promise.all([requireDesk(), getPrefs()]);
  const manager = manages(user.role);
  const [stamp, riders, withRiders, handovers] = await Promise.all([
    ridersPulse(),
    db.execute<{
      id: string;
      name: string;
      active: boolean;
      to_pick: number;
      out: number;
      failed: number;
      today: number;
      fee: string | null;
      worth: string;
      collected: string;
      handed: string;
      waiting: string;
    }>(sql`
      select u.id, u.name, u.active,
        (select count(*) from orders o where o.rider_id = u.id and o.status in ('confirmed', 'packed'))::int as to_pick,
        (select count(*) from orders o where o.rider_id = u.id and o.status = 'shipped' and o.rider_failed_at is null)::int as out,
        (select count(*) from orders o where o.rider_id = u.id and o.status = 'shipped' and o.rider_failed_at is not null)::int as failed,
        (select count(*) from orders o where o.rider_id = u.id and o.status = 'delivered'
          and (o.delivered_at at time zone ${timezone})::date = (now() at time zone ${timezone})::date)::int as today,
        u.rider_fee as fee,
        coalesce((select sum(case when o.payment = 'cod' or o.exchange_of_id is not null then o.cod_amount else 0 end)
          from orders o where o.rider_id = u.id and o.status in ('confirmed', 'packed', 'shipped')), 0) as worth,
        cash.collected, cash.handed, cash.waiting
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
  ]);

  const held = (row: (typeof riders)[number]) =>
    Math.round((Number(row.collected) - Number(row.handed) - Number(row.waiting)) * 100) / 100;
  const totalHeld = riders.reduce((sum, row) => sum + held(row), 0);
  const toConfirm = handovers.filter((one) => one.confirmedAt === null);

  return (
    <>
      <Fresh at={builtAt()} />
      {/* What riders do on their phones shows here by itself within seconds. */}
      <Live of="riders" stamp={stamp} every={6000} />
      <PageHeader
        title="Riders"
        subtitle="Your own delivery riders: the orders they have and the cash they hold."
        {...(manager ? { action: { href: "/staff/new", label: "Add rider" } } : {})}
      />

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
              return (
                <section key={row.id} className="card p-4" data-rider-card={row.name}>
                  <header className="flex items-center gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand">
                      <Bike className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-sm font-bold">
                        {manager ? (
                          <Link href={`/staff/${row.id}`} className="hover:underline">
                            {row.name}
                          </Link>
                        ) : (
                          row.name
                        )}
                      </h2>
                      {!row.active && <Badge tone="red">Access off</Badge>}
                    </div>
                    <ReceiveCash
                      riderId={row.id}
                      rider={row.name}
                      holds={holds}
                      holdsText={formatMoney(holds, currency)}
                      currency={currency}
                    />
                  </header>
                  <dl className="mt-3 grid grid-cols-4 gap-1.5 text-center text-xs">
                    {(
                      [
                        ["To pick up", row.to_pick, "bg-amber-50 text-amber-900"],
                        ["Out", row.out, "bg-sky-50 text-sky-900"],
                        ["Not delivered", row.failed, row.failed ? "bg-rose-100 text-rose-800" : "bg-stone-50 text-stone-600"],
                        ["Delivered today", row.today, "bg-emerald-50 text-emerald-900"],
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
                      <Banknote className="size-4" /> Cash with the rider
                    </span>
                    <span className="tabular-nums" data-rider-holds>
                      {formatMoney(holds, currency)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-stone-500">
                    Collected {formatMoney(row.collected, currency)} in all · handed over{" "}
                    {formatMoney(row.handed, currency)}
                    {Number(row.waiting) > 0 && (
                      <b className="text-amber-800"> · {formatMoney(row.waiting, currency)} to confirm</b>
                    )}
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
          subtitle="Given to a rider and not delivered yet. A rider's report that an order could not be delivered comes first."
          icon={<ListChecks />}
          flush
          className="mb-4"
        >
          <div className="overflow-x-auto">
            <table className="m-cards w-full" data-rider-orders>
              <thead className="border-b border-stone-200">
                <tr>
                  <th className="th">Order</th>
                  <th className="th">Rider</th>
                  <th className="th">Customer</th>
                  <th className="th">Where</th>
                  <th className="th text-right">COD</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {withRiders.map((row) => (
                  <tr key={row.id} data-rider-order={orderName(row.ref, row.number)} className="hover:bg-brand-50/60">
                    <td data-main className="td font-bold whitespace-nowrap">
                      <Link href={`/orders/${row.id}`} className="text-brand hover:underline">
                        {orderName(row.ref, row.number)}
                      </Link>
                    </td>
                    <td data-label="Rider" className="td">{row.rider}</td>
                    <td data-label="Customer" className="td">{row.customer}</td>
                    <td data-label="Where" className="td text-stone-600">
                      {[row.area, row.city].filter(Boolean).join(", ") || "—"}
                    </td>
                    <td data-label="COD" className="td text-right font-semibold whitespace-nowrap tabular-nums">
                      {row.payment === "cod" || row.exchangeOfId ? formatMoney(row.codAmount, currency) : "Paid"}
                    </td>
                    <td data-label="Status" className="td">
                      {row.failedAt ? (
                        <span className="block">
                          <Badge tone="red">Could not deliver</Badge>
                          <span className="mt-0.5 block text-xs text-rose-800">
                            {row.note || "no reason given"} · {formatDateTime(row.failedAt, timezone)}
                          </span>
                        </span>
                      ) : row.later ? (
                        <span className="block" data-rider-later={row.later}>
                          <Badge tone="purple">Scheduled</Badge>
                          <span className="mt-0.5 block text-xs text-stone-500">
                            for {dayWords(row.later)}: the customer asked for another day
                          </span>
                        </span>
                      ) : row.status === "shipped" ? (
                        <span className="block">
                          <Badge tone="blue">Out for delivery</Badge>
                          {row.dispatchedAt && (
                            <span className="mt-0.5 block text-xs text-stone-500">
                              since {formatDateTime(row.dispatchedAt, timezone)}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="block">
                          <Badge tone="amber">To pick up</Badge>
                          {row.portalAt && (
                            <span className="mt-0.5 block text-xs text-stone-500">
                              given {formatDateTime(row.portalAt, timezone)}
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Block>
      )}

      {riders.length > 0 && (
        <Block
          title="Cash handed over"
          subtitle="What riders gave to the office. A rider's handover counts once the person who took the cash confirms it."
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
                    <th className="th">Status</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {handovers.map((one) => {
                    const mine = manager || one.toUserId === user.id;
                    const confirmed = one.confirmedAt !== null;
                    return (
                      <tr key={one.id} data-handover={one.riderName} data-confirmed={confirmed}>
                        <td data-label="Day" className="td whitespace-nowrap">{dayWords(one.day)}</td>
                        <td data-main className="td font-semibold">{one.riderName}</td>
                        <td data-label="Amount" className="td text-right font-bold whitespace-nowrap tabular-nums">
                          {formatMoney(one.amount, currency)}
                        </td>
                        <td data-label="Given to" className="td">
                          {one.toName}
                          {one.note && <span className="block text-xs text-stone-500">{one.note}</span>}
                        </td>
                        <td data-label="Status" className="td">
                          {confirmed ? (
                            <span className="block">
                              <Badge tone="green">Received</Badge>
                              <span className="mt-0.5 block text-xs text-stone-500">
                                {one.createdByName === one.riderName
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
                              what={`${formatMoney(one.amount, currency)} from ${one.riderName}`}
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
