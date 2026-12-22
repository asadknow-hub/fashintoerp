import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Hourglass, Truck } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { customers, deliveryCompanies, deliveryReceipts, orders } from "@/db/schema";
import { formatDateTime, formatMoney, orderName } from "@/lib/format";
import { periodMoney } from "@/lib/order-amount";
import { actionDay, lastUploads, stageOf } from "@/lib/delivery-status";
import { expected, LATE_MONEY_DAYS, lateOwed, owedWhere, settled } from "@/lib/receipts";
import { type ReportRange, rangeDays } from "@/lib/report-range";
import { riderCashSql } from "@/lib/riders";
import { few, How, pct, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

const OWN_RIDERS = "Our own riders";

// How many of the parcels out for over a week are listed.
const STUCK_SHOWN = 30;

// The delivery companies: how the parcels handed to each one fared, what
// each one collected and kept, what they still owe, and the parcels that
// have been out too long.
//
//   - Every parcel that went out counts, an exchange's too, on the day it
//     got to where it is: the same count, by the same days, as the Delivery
//     Status page.
//   - The money is each amount on the day it happened.
//   - What is owed is as things stand now: for a company what no accepted
//     statement covers and the accepted statements it has not paid, for our
//     own riders the cash they hold.
export async function DeliveryTab({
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
  const { since, until } = range;
  const span = rangeDays(range, today);
  const day = actionDay(timezone);
  const money = periodMoney(since, until);
  // (What our own riders delivered is theirs: not a company nobody chose.)
  const ownRiders = sql`(${orders.riderId} is not null or ${orders.riderName} is not null)`;
  const company = sql<string>`case when ${deliveryCompanies.name} is not null then ${deliveryCompanies.name} when ${ownRiders} then ${sql.raw(`'${OWN_RIDERS}'`)} else 'No company chosen' end`;
  const n = (where: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${where}))::int`;
  // A cancelled parcel that had left: refused at the door, or sent back.
  const refused = sql`(${orders.status} = 'cancelled' and (${orders.dispatchedAt} is not null or ${stageOf} in ('opened', 'returned')))`;
  const lateStatement = sql`${deliveryReceipts.acceptedAt} < now() - interval '${sql.raw(String(LATE_MONEY_DAYS))} days'`;
  // (Both at the very same moment: only one of the two days was known.)
  const timed = sql`(${orders.status} in ('delivered', 'returned') and ${orders.deliveredAt} > ${orders.dispatchedAt})`;

  const outLong = sql`${orders.status} = 'shipped' and ${orders.dispatchedAt} < now() - interval '7 days'`;

  const [fared, paid, owing, unpaid, [cash], [claims], stuck, [stuckAll], uploads, companies] = await Promise.all([
    // The parcels that went out, by where they stand today.
    db
      .select({
        company,
        delivered: n(sql`${orders.status} = 'delivered'`),
        swaps: n(sql`${orders.status} = 'delivered' and ${orders.exchangeOfId} is not null`),
        returned: n(sql`${orders.status} = 'returned'`),
        refused: n(refused),
        out: n(sql`${orders.status} = 'shipped'`),
        hours: sql<number | null>`avg(extract(epoch from (${orders.deliveredAt} - ${orders.dispatchedAt})) / 3600) filter (where ${timed})`,
        charge: sql<string | null>`avg(${orders.deliveryCharge}) filter (where ${orders.status} in ('delivered', 'returned') and ${orders.deliveryCharge} is not null)`,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(
        and(
          sql`(${inArray(orders.status, ["shipped", "delivered", "returned"])} or ${refused})`,
          span.since ? sql`${day} >= ${span.since}::date` : undefined,
          span.until ? sql`${day} <= ${span.until}::date` : undefined,
        ),
      )
      .groupBy(sql`1`),
    // The money of the period, each amount on the day it happened.
    db
      .select({ company, orders: money.deliveredOrders, cod: money.collected, charges: money.charges })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(money.touched)
      .groupBy(sql`1`),
    // What each one still owes, right now: not on an accepted statement…
    db
      .select({
        company,
        orders: n(sql`true`),
        owed: sql<string>`coalesce(sum(${expected} - ${settled}), 0)`,
        late: n(lateOwed),
        lateMoney: sql<string>`coalesce(sum(${expected} - ${settled}) filter (where ${lateOwed}), 0)`,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(owedWhere(null))
      .groupBy(sql`1`),
    // …and on one that was accepted, whose money has not come in.
    db
      .select({
        company: deliveryCompanies.name,
        statements: sql<number>`count(*)::int`,
        owed: sql<string>`sum(${deliveryReceipts.statedTotal})`,
        // (accepted that long ago, and the money is still not in)
        late: sql<number>`(count(*) filter (where ${lateStatement}))::int`,
        lateMoney: sql<string>`coalesce(sum(${deliveryReceipts.statedTotal}) filter (where ${lateStatement}), 0)`,
      })
      .from(deliveryReceipts)
      .innerJoin(deliveryCompanies, eq(deliveryCompanies.id, deliveryReceipts.companyId))
      .where(and(isNotNull(deliveryReceipts.acceptedAt), isNull(deliveryReceipts.receivedAt)))
      .groupBy(deliveryCompanies.id, deliveryCompanies.name),
    // The cash our own riders hold.
    db.execute<{ holds: string }>(sql`
      select coalesce(sum(collected - handed - waiting - kept), 0) as holds from (${riderCashSql}) cash`),
    db.execute<{ claim: string; lines: number; unpaid: number; to_check: number }>(sql`
      select
        coalesce((select sum(l.claim) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id
          where r.accepted_at is not null and l.outcome in ('check', 'missing') and l.sorted_at is null), 0) as claim,
        (select count(*) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id
          where r.accepted_at is not null and l.outcome in ('check', 'missing') and l.sorted_at is null and coalesce(l.claim, 0) > 0)::int as lines,
        (select count(*) from delivery_receipts where accepted_at is not null and received_at is null)::int as unpaid,
        (select count(*) from delivery_receipts where accepted_at is null)::int as to_check`),
    // Parcels out for over a week, the oldest first.
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        customer: customers.name,
        city: orders.city,
        company,
        days: sql<number>`extract(day from now() - ${orders.dispatchedAt})::int`,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(outLong)
      .orderBy(asc(orders.dispatchedAt))
      .limit(STUCK_SHOWN),
    // …and how many there are in all.
    db.select({ n: sql<number>`count(*)::int` }).from(orders).where(outLong),
    lastUploads(),
    db
      .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.active, true))
      .orderBy(asc(deliveryCompanies.name)),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  // How fresh each company's figures are: the last file of theirs.
  const fresh = companies.map((row) => ({ name: row.name, at: uploads.find((one) => one.companyId === row.id)?.at ?? null }));
  const signed = (value: number) => `${value < 0 ? "− " : ""}${show(Math.abs(value))}`;
  const holds = Number(cash.holds);
  const names = [
    ...new Set([...[...fared, ...paid, ...owing, ...unpaid].map((row) => row.company), ...(Math.abs(holds) >= 0.005 ? [OWN_RIDERS] : [])]),
  ].sort();
  const rows = names.map((name) => {
    const a = fared.find((row) => row.company === name);
    const b = paid.find((row) => row.company === name);
    const c = owing.find((row) => row.company === name);
    const d = unpaid.find((row) => row.company === name);
    const reached = (a?.delivered ?? 0) + (a?.returned ?? 0);
    const done = reached + (a?.refused ?? 0);
    return {
      name,
      parcels: done + (a?.out ?? 0),
      reached,
      delivered: a?.delivered ?? 0,
      swaps: a?.swaps ?? 0,
      returned: a?.returned ?? 0,
      refused: a?.refused ?? 0,
      out: a?.out ?? 0,
      done,
      days: a?.hours === null || a?.hours === undefined ? null : Number(a.hours) / 24,
      charge: a?.charge === null || a?.charge === undefined ? null : Number(a.charge),
      cod: Number(b?.cod ?? 0),
      charges: Number(b?.charges ?? 0),
      owed: Number(c?.owed ?? 0) + Number(d?.owed ?? 0) + (name === OWN_RIDERS ? holds : 0),
    };
  });
  // (A company with nothing at all in this time is left out.)
  const shown = rows.filter((row) => row.parcels > 0 || row.cod !== 0 || row.charges !== 0 || Math.abs(row.owed) > 0.005);
  const sum = (pick: (row: (typeof rows)[number]) => number) => shown.reduce((total, row) => total + pick(row), 0);
  const all = {
    parcels: sum((row) => row.parcels),
    reached: sum((row) => row.reached),
    delivered: sum((row) => row.delivered),
    swaps: sum((row) => row.swaps),
    returned: sum((row) => row.returned),
    refused: sum((row) => row.refused),
    out: sum((row) => row.out),
    done: sum((row) => row.done),
    cod: sum((row) => row.cod),
    charges: sum((row) => row.charges),
    owed: sum((row) => row.owed),
  };
  // The companies alone: the riders' cash is on the Riders page.
  const theyOwe = all.owed - (names.includes(OWN_RIDERS) ? holds : 0);
  const statements = unpaid.reduce((total, row) => total + row.statements, 0);
  const owedOrders = owing.reduce((total, row) => total + row.orders, 0);
  const late = [...owing, ...unpaid].reduce((total, row) => ({ n: total.n + row.late, money: total.money + Number(row.lateMoney) }), { n: 0, money: 0 });

  return (
    <div className="space-y-3" data-report-delivery>
      <Tiles name="delivery">
        <Tile name="handed" label="Parcels sent out" value={String(all.parcels)} note={range.label} tone="brand" />
        <Tile name="success" label="Reached the customer" value={pct(all.reached, all.done)} note={`${all.reached} of ${all.done} that are finished`} tone="green" />
        <Tile name="refused" label="Refused at the door" value={String(all.refused)} note={`${pct(all.refused, all.done)} of those finished`} tone={all.refused > 0 ? "rose" : "plain"} />
        <Tile name="out" label="Still on the way" value={String(all.out)} note={`Of all parcels, ${few(stuckAll.n, "has", "have")} been out over 7 days`} />
        <Tile name="owed" label="They still owe you" value={signed(theyOwe)} note={`${few(owedOrders, "order", "orders")}${statements > 0 ? ` and ${few(statements, "statement", "statements")}` : ""}${late.n > 0 ? ` · ${signed(late.money)} of it waiting over ${LATE_MONEY_DAYS} days` : ""}`} tone={late.n > 0 ? "rose" : "amber"} href="/accounts/receipts" />
        <Tile name="claims" label="To claim back" value={show(claims.claim)} note={`on ${few(claims.lines, "statement line", "statement lines")} · ${few(claims.unpaid, "statement", "statements")} not paid yet, ${claims.to_check} to check`} tone={Number(claims.claim) > 0 ? "rose" : "plain"} href="/accounts/receipts" />
      </Tiles>

      <Block title="Each delivery company" subtitle={`Every parcel that went out · ${range.label}`} icon={<Truck />} flush>
        <div className="px-4 pb-4">
          <SortTable
            name="companies"
            by={1}
            empty="No parcel went out, and no money moved, in this time."
            columns={[
              { label: "Delivery company" },
              { label: "Sent out", align: "center", hint: "On the way, reached or refused in this time" },
              { label: "Reached", align: "center", hint: "Delivered, including those returned afterwards" },
              { label: "Refused", align: "center" },
              { label: "On the way", align: "center" },
              { label: "Success", align: "center", hint: "Reached, of those that are finished" },
              { label: "Days to deliver", align: "center", hint: "From dispatch to delivery, on average" },
              { label: "Charge", align: "right", hint: "Their average charge for a delivery" },
              { label: "Collected", align: "right", hint: "What customers paid on their deliveries in this time" },
              { label: "They kept", align: "right", hint: "Their charges in this time" },
              { label: "Owes now", align: "right", hint: "Not paid to you yet: a company's orders and statements, the cash our riders hold (without what they say they handed over and nobody confirmed yet)" },
            ]}
            rows={shown.map((row) => ({
              key: row.name,
              cells: [
                { text: row.name, sort: row.name },
                { text: String(row.parcels), sort: row.parcels },
                { text: String(row.reached), sort: row.reached },
                { text: String(row.refused), sort: row.refused, tone: row.refused > 0 ? ("bad" as const) : ("soft" as const) },
                { text: String(row.out), sort: row.out },
                { text: pct(row.reached, row.done), sort: row.done > 0 ? row.reached / row.done : -1 },
                { text: row.days === null ? "—" : row.days.toFixed(1), sort: row.days ?? -1 },
                { text: row.charge === null ? "—" : show(row.charge), sort: row.charge ?? -1 },
                { text: show(row.cod), sort: row.cod },
                { text: show(row.charges), sort: row.charges },
                { text: signed(row.owed), sort: row.owed, tone: row.owed > 0.005 ? ("bad" as const) : ("soft" as const) },
              ],
            }))}
            foot={[
              "Everyone",
              String(all.parcels),
              String(all.reached),
              String(all.refused),
              String(all.out),
              pct(all.reached, all.done),
              "",
              "",
              show(all.cod),
              show(all.charges),
              signed(all.owed),
            ]}
          />
          {fresh.length > 0 && (
            <p className="mt-3 text-xs text-stone-600" data-report-fresh>
              <b>Up to date as of the last file you uploaded:</b>{" "}
              {fresh.map((row) => `${row.name}: ${row.at ? formatDateTime(row.at, timezone) : "no file yet"}`).join(" · ")}{" "}
              <Link href="/delivery-status" className="font-semibold text-brand hover:underline">
                Upload a new one
              </Link>
            </p>
          )}
          {all.reached > 0 && (
            <p className="mt-2 text-xs text-stone-700" data-report-parcels>
              <b>{all.reached.toLocaleString("en")} reached</b> = {all.delivered.toLocaleString("en")} delivered, as on Delivery
              Status ({few(all.delivered - all.swaps, "customer order", "customer orders")} +{" "}
              {few(all.swaps, "exchange parcel", "exchange parcels")})
              {all.returned > 0 ? ` + ${all.returned.toLocaleString("en")} delivered and sent back later` : ""}.
            </p>
          )}
          <How>
            Parcels count on the day they were sent out, delivered, refused or returned, whichever is where they
            stand now. &quot;Collected&quot; and &quot;They kept&quot; are the money of this time, each amount on
            the day it happened. &quot;Owes now&quot; is as things stand today.
          </How>
        </div>
      </Block>

      <Block title="Out for over a week" subtitle={`Dispatched and not delivered yet, the oldest first${stuckAll.n > stuck.length ? ` · the oldest ${stuck.length} of ${stuckAll.n}` : ""}`} icon={<Hourglass />} flush>
        {stuck.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-stone-600" data-stuck-none>
            No parcel has been out for more than 7 days.
          </p>
        ) : (
          <div className="overflow-x-auto px-4 pb-4">
            <table className="m-cards w-full tabular-nums" data-stuck>
              <thead>
                <tr>
                  <th className="th rounded-l-lg">Order</th>
                  <th className="th">Customer</th>
                  <th className="th">City</th>
                  <th className="th">Delivery company</th>
                  <th className="th rounded-r-lg text-right">Out for</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {stuck.map((row) => (
                  <tr key={row.id} className="hover:bg-stone-50">
                    <td data-main className="td font-bold">
                      <Link href={`/orders/${row.id}`} className="text-brand hover:underline">
                        {orderName(row.ref, row.number)}
                      </Link>
                    </td>
                    <td data-label="Customer" className="td">{row.customer}</td>
                    <td data-label="City" className="td">{row.city ?? "—"}</td>
                    <td data-label="Delivery company" className="td">{row.company}</td>
                    <td data-label="Out for" className="td text-right font-bold text-rose-700">{row.days} days</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Block>
    </div>
  );
}
