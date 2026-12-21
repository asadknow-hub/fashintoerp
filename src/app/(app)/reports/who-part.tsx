import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { deliveryCompanies, deliveryReceipts, orders } from "@/db/schema";
import { actionDay, lastUploads, stageOf } from "@/lib/delivery-status";
import { formatDateTime, formatMoney } from "@/lib/format";
import type { HolderKind } from "@/lib/holder-orders";
import { periodMoney } from "@/lib/order-amount";
import { holderIsRider, holderKey, holderName, parcelsBack } from "@/lib/parcels-back";
import { expected, owedWhere, settled } from "@/lib/receipts";
import { type ReportRange, rangeDays } from "@/lib/report-range";
import { riderCashSql } from "@/lib/riders";
import { HolderNumber } from "../delivery-status/holder-orders";
import { How, Part, pct } from "./report-ui";

// Who delivered: a line for every delivery company and every rider of our
// own, with what became of their parcels, what they collected and kept, and
// what they still owe.
//
//   - Every parcel counts, an exchange's too, on the day it got to where it
//     is: the same count, and the same lists behind the numbers, as the
//     Delivery Status page.
//   - The money is each amount on the day it happened.
//   - Success: the parcels that reached the customer, of those that went
//     out. One sent back later did reach them; one cancelled before it was
//     picked up was never theirs to deliver.
//   - "Not back yet" and "Still owes you" are as things stand now.
type Line = {
  key: string;
  name: string;
  rider: boolean;
  out: number;
  delivered: number;
  swaps: number;
  failed: number;
  // Of the failed ones: those that reached the customer and were sent back
  // later, and those that left and never reached them.
  later: number;
  lost: number;
  pending: number;
  hours: number | null;
  timed: number;
  cod: number;
  charges: number;
  owed: number;
};

const NOBODY = "-";

export async function WhoPart({
  range,
  currency,
  timezone,
  today,
}: {
  range: ReportRange;
  currency: string;
  timezone: string;
  today: string;
}) {
  const days = rangeDays(range, today);
  const money = periodMoney(range.since, range.until);
  const day = actionDay(timezone);
  const who = {
    key: sql<string>`coalesce('c:' || ${orders.deliveryCompanyId}::text, 'r:' || ${orders.riderId}::text, 'n:' || ${orders.riderName}, ${sql.raw(`'${NOBODY}'`)})`,
    name: sql<string>`max(coalesce(${deliveryCompanies.name}, ${orders.riderName} || ' (rider)', 'Not given to anyone'))`,
    rider: sql<boolean>`bool_or(${orders.deliveryCompanyId} is null and ${orders.riderName} is not null)`,
  };
  const n = (stages: string[]) => sql<number>`(count(*) filter (where ${inArray(stageOf, stages)}))::int`;
  // (Both at the very same moment: only one of the two days was known.)
  const timed = sql`${orders.deliveredAt} > ${orders.dispatchedAt} and ${orders.status} in ('delivered', 'returned')`;

  const [counts, sums, back, owing, unpaid, cash, uploads, companies] = await Promise.all([
    db
      .select({
        ...who,
        out: n(["dispatched"]),
        delivered: n(["delivered", "exchanged"]),
        swaps: n(["exchanged"]),
        failed: n(["cancelled", "opened", "returned"]),
        later: sql<number>`(count(*) filter (where ${orders.status} = 'returned'))::int`,
        lost: sql<number>`(count(*) filter (where ${orders.status} = 'cancelled' and (${orders.dispatchedAt} is not null or ${stageOf} in ('opened', 'returned'))))::int`,
        hours: sql<number | null>`sum(extract(epoch from (${orders.deliveredAt} - ${orders.dispatchedAt})) / 3600) filter (where ${timed})`,
        timed: sql<number>`(count(*) filter (where ${timed}))::int`,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(
        and(
          inArray(orders.status, ["shipped", "delivered", "cancelled", "returned"]),
          days.since ? sql`${day} >= ${days.since}::date` : undefined,
          days.until ? sql`${day} <= ${days.until}::date` : undefined,
        ),
      )
      .groupBy(sql`1`),
    db
      .select({ ...who, cod: money.collected, charges: money.charges })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(money.touched)
      .groupBy(sql`1`),
    // The parcels they still have to bring back.
    db.execute<{ key: string; name: string; rider: boolean; pending: number }>(sql`
      with back as (${parcelsBack})
      select ${holderKey} as key, max(${holderName}) as name, bool_or(${holderIsRider}) as rider, count(*)::int as pending
      from back b
      join orders h on h.id = b.home
      left join delivery_companies d on d.id = h.delivery_company_id
      where b.awaited > 0
      group by 1`),
    // What the companies still owe: not covered by an accepted statement.
    db
      .select({ ...who, owed: sql<string>`coalesce(sum(${expected} - ${settled}), 0)` })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(owedWhere(null))
      .groupBy(sql`1`),
    // …and the statements that were accepted, whose money has not come in.
    db
      .select({
        key: sql<string>`'c:' || ${deliveryCompanies.id}::text`,
        name: deliveryCompanies.name,
        rider: sql<boolean>`false`,
        owed: sql<string>`sum(${deliveryReceipts.statedTotal})`,
      })
      .from(deliveryReceipts)
      .innerJoin(deliveryCompanies, eq(deliveryCompanies.id, deliveryReceipts.companyId))
      .where(and(isNotNull(deliveryReceipts.acceptedAt), isNull(deliveryReceipts.receivedAt)))
      .groupBy(deliveryCompanies.id, deliveryCompanies.name),
    // And the riders: the cash they hold.
    db.execute<{ key: string; name: string; rider: boolean; owed: string }>(sql`
      select 'r:' || u.id as key, u.name || ' (rider)' as name, true as rider,
        cash.collected - cash.handed - cash.waiting - cash.kept as owed
      from users u join (${riderCashSql}) cash on cash.id = u.id`),
    lastUploads(),
    db
      .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.active, true))
      .orderBy(asc(deliveryCompanies.name)),
  ]);

  const lines = new Map<string, Line>();
  const line = (row: { key: string; name: string; rider: boolean }) => {
    let one = lines.get(row.key);
    if (!one) {
      const name = row.name.startsWith("Rider · ") ? row.name.slice(8) + " (rider)" : row.name;
      one = { key: row.key, name, rider: row.rider, out: 0, delivered: 0, swaps: 0, failed: 0, later: 0, lost: 0, pending: 0, hours: null, timed: 0, cod: 0, charges: 0, owed: 0 };
      lines.set(row.key, one);
    }
    return one;
  };
  for (const row of counts) {
    Object.assign(line(row), { out: row.out, delivered: row.delivered, swaps: row.swaps, failed: row.failed, later: row.later, lost: row.lost, hours: row.hours === null ? null : Number(row.hours), timed: row.timed });
  }
  for (const row of sums) Object.assign(line(row), { cod: Number(row.cod), charges: Number(row.charges) });
  for (const row of back) line(row).pending = Number(row.pending);
  for (const row of [...owing, ...unpaid, ...cash]) line(row).owed += Number(row.owed);

  // The companies, then the riders, whoever delivered most first; what was
  // never given to anyone comes last.
  const shown = [...lines.values()]
    .filter((one) => one.out + one.delivered + one.failed + one.pending > 0 || [one.cod, one.charges, one.owed].some((sum) => Math.abs(sum) >= 0.005))
    .sort(
      (a, b) =>
        Number(a.key === NOBODY) - Number(b.key === NOBODY) ||
        Number(a.rider) - Number(b.rider) ||
        b.delivered - a.delivered ||
        a.name.localeCompare(b.name),
    );
  const sum = (pick: (one: Line) => number, rows = shown) => rows.reduce((total, one) => total + pick(one), 0);
  const all: Line = {
    key: "*",
    name: "Everyone",
    rider: false,
    out: sum((one) => one.out),
    delivered: sum((one) => one.delivered),
    swaps: sum((one) => one.swaps),
    failed: sum((one) => one.failed),
    later: sum((one) => one.later),
    lost: sum((one) => one.lost),
    pending: sum((one) => one.pending),
    hours: sum((one) => one.hours ?? 0),
    timed: sum((one) => one.timed),
    cod: sum((one) => one.cod),
    charges: sum((one) => one.charges),
    owed: sum((one) => one.owed),
  };
  // A parcel nobody was given is nobody's failure.
  const tried = shown.filter((one) => one.key !== NOBODY);
  const reached = (one: Line) => one.delivered + one.later;
  const triedDone = sum(reached, tried);
  const triedAll = triedDone + sum((one) => one.lost, tried);

  const show = (value: number) => (Math.abs(value) < 0.005 ? "—" : `${value < 0 ? "− " : ""}${formatMoney(Math.abs(value), currency)}`);
  const count = (one: Line, kind: HolderKind, value: number, label: string, name: string, tone = "") => (
    <td data-label={label} data-n={name} className={"td text-right " + tone}>
      {value === 0 ? (
        <span className="text-stone-400">0</span>
      ) : (
        <HolderNumber who={one.key} name={one.name} kind={kind} since={days.since} until={days.until} currency={currency}>
          <b>{value.toLocaleString("en")}</b>
        </HolderNumber>
      )}
    </td>
  );
  // The orders of one of them, on the Delivery Status page.
  const linkOf = (one: Line) => {
    const query = new URLSearchParams();
    if (one.key.startsWith("c:")) query.set("company", one.key.slice(2));
    else if (one.key.startsWith("r:")) query.set("rider", one.key.slice(2));
    else return null;
    if (days.since) query.set("from", days.since);
    if (days.until) query.set("to", days.until);
    return `/delivery-status?${query}`;
  };
  const cells = (one: Line, success: string) => (
    <>
      {count(one, "dispatched", one.out, "On the way", "out")}
      {count(one, "delivered", one.delivered, "Delivered", "delivered", "text-emerald-700")}
      {count(one, "failed", one.failed, "Cancelled / returned", "failed")}
      <td data-label="Success" data-n="success" className="td text-right">{success}</td>
      <td data-label="Days to deliver" data-n="days" className="td text-right">
        {one.timed > 0 && one.hours !== null ? (one.hours / one.timed / 24).toFixed(1) : "—"}
      </td>
      {count(one, "pending", one.pending, "Not back yet", "pending", one.pending > 0 ? "text-rose-700" : "")}
      <td data-label="Collected" data-n="cod" className="td text-right whitespace-nowrap">{show(one.cod)}</td>
      <td data-label="Their charge" data-n="charges" className="td text-right whitespace-nowrap">{show(one.charges)}</td>
      <td
        data-label="Still owes you"
        data-n="owed"
        className={"td text-right font-bold whitespace-nowrap " + (one.owed >= 0.005 ? "text-amber-700" : "")}
      >
        {show(one.owed)}
      </td>
    </>
  );
  const th = "th text-right";

  return (
    <Part
      n={2}
      title="Who delivered"
      hint="Every parcel, by delivery company and rider. Click a name for its orders, a number for its list."
      name="who"
    >
      {shown.length === 0 ? (
        <p className="py-3 text-sm text-stone-600" data-who-none>
          Nothing was sent out or delivered in this time.
        </p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm tabular-nums" data-who-table>
              <thead>
                <tr>
                  <th className="th rounded-l-lg">Who</th>
                  <th className={th}>On the way</th>
                  <th className={th}>Delivered</th>
                  <th className={th} title="Cancelled, refused at the door, or returned">Cancelled / returned</th>
                  <th className={th} title="Reached the customer, of those that went out and are finished">Success</th>
                  <th className={th} title="From pick-up to delivery, on average">Days to deliver</th>
                  <th className={th} title="Parcels they still have to bring back, right now">Not back yet</th>
                  <th className={th} title="What they collected from customers">Collected</th>
                  <th className={th} title="What they keep for delivering, returning and refused parcels">Their charge</th>
                  <th className={th + " rounded-r-lg"} title="A company: what it has not paid you yet. A rider: the cash they hold. Right now.">
                    Still owes you
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {shown.map((one) => {
                  const link = linkOf(one);
                  return (
                    <tr key={one.key} data-who={one.name} className="hover:bg-stone-50">
                      <td data-main className="td font-semibold whitespace-nowrap">
                        {link ? (
                          <Link href={link} className="text-brand hover:underline">
                            {one.name}
                          </Link>
                        ) : (
                          one.name
                        )}
                      </td>
                      {cells(one, one.key === NOBODY ? "—" : pct(reached(one), reached(one) + one.lost))}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-brand-50 font-bold" data-who-total>
                  <td data-main className="td justify-start! rounded-l-lg">Everyone</td>
                  {cells(all, pct(triedDone, triedAll))}
                </tr>
              </tfoot>
            </table>
          </div>
          {all.swaps > 0 && (
            <p className="mt-2 text-xs text-stone-700" data-who-why>
              <b>{all.delivered.toLocaleString("en")} parcels delivered</b> = {(all.delivered - all.swaps).toLocaleString("en")} customer orders +{" "}
              {all.swaps.toLocaleString("en")} exchange {all.swaps === 1 ? "parcel" : "parcels"}. (An exchange sends a second parcel, but it is not a new order.)
            </p>
          )}
          {all.later > 0 && (
            <p className="mt-1.5 text-xs text-stone-700" data-who-later>
              {all.later.toLocaleString("en")} more {all.later === 1 ? "parcel was" : "parcels were"} delivered and sent back later:{" "}
              {all.later === 1 ? "it is" : "they are"} under Cancelled / returned, but {all.later === 1 ? "counts" : "count"} as delivered in Success.
            </p>
          )}
          {companies.length > 0 && (
            <p className="mt-1.5 text-xs text-stone-600" data-report-fresh>
              <b>Up to date as of the last file you uploaded:</b>{" "}
              {companies
                .map((row) => {
                  const at = uploads.find((one) => one.companyId === row.id)?.at;
                  return `${row.name}: ${at ? formatDateTime(at, timezone) : "no file yet"}`;
                })
                .join(" · ")}{" "}
              <Link href="/delivery-status" className="font-semibold text-brand hover:underline">
                Upload a new one
              </Link>
            </p>
          )}
          <How>
            Parcels count on the day they were delivered, cancelled or sent out, not the day of the order. &quot;Not
            back yet&quot; and &quot;Still owes you&quot; are as things stand now, whatever the dates. Success is the
            parcels that reached the customer, of those that went out: an order cancelled before it was picked up, or
            never given to anyone, is not counted in it.
          </How>
        </>
      )}
    </Part>
  );
}
