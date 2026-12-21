import { asc, eq, sql } from "drizzle-orm";
import { Hourglass, Truck } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { customers, deliveryCompanies, orders } from "@/db/schema";
import { formatDateTime, formatMoney, orderName } from "@/lib/format";
import { periodMoney, within } from "@/lib/order-amount";
import { lastUploads } from "@/lib/delivery-status";
import { expected, LATE_MONEY_DAYS, lateOwed, owedWhere, settled } from "@/lib/receipts";
import type { ReportRange } from "@/lib/report-range";
import { few, How, pct, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// The delivery companies: how the parcels handed to each one fared, what
// each one collected and kept, what they still owe, and the parcels that
// have been out too long.
export async function DeliveryTab({ range, currency, timezone }: { range: ReportRange; currency: string; timezone: string }) {
  const { since, until } = range;
  const handed = within(sql`${orders.dispatchedAt}`, since, until);
  const money = periodMoney(since, until);
  // (What our own riders delivered is theirs: not a company nobody chose.)
  const ownRiders = sql`(${orders.riderId} is not null)`;
  const company = sql<string>`case when ${deliveryCompanies.name} is not null then ${deliveryCompanies.name} when ${ownRiders} then 'Our own riders' else 'No company chosen' end`;
  const n = (where: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${where}))::int`;

  const [fared, paid, owing, [claims], stuck, uploads, companies] = await Promise.all([
    // The parcels handed over in the period, by where they stand today.
    db
      .select({
        company,
        handed: n(sql`true`),
        delivered: n(sql`${orders.status} = 'delivered'`),
        returned: n(sql`${orders.status} = 'returned'`),
        refused: n(sql`${orders.status} = 'cancelled'`),
        out: n(sql`${orders.status} = 'shipped'`),
        // (Both at the very same moment: only one of the two days was known.)
        hours: sql<number | null>`avg(extract(epoch from (${orders.deliveredAt} - ${orders.dispatchedAt})) / 3600) filter (where ${orders.deliveredAt} is not null and ${orders.deliveredAt} > ${orders.dispatchedAt})`,
        charge: sql<string | null>`avg(${orders.deliveryCharge}) filter (where ${orders.status} in ('delivered', 'returned') and ${orders.deliveryCharge} is not null)`,
      })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(sql`${orders.dispatchedAt} is not null and ${handed}`)
      .groupBy(deliveryCompanies.id, deliveryCompanies.name, ownRiders),
    // The money of the period, each amount on the day it happened.
    db
      .select({ company, orders: money.deliveredOrders, cod: money.collected, charges: money.charges })
      .from(orders)
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(money.touched)
      .groupBy(deliveryCompanies.id, deliveryCompanies.name, ownRiders),
    // What each one still owes, right now.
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
      .groupBy(deliveryCompanies.id, deliveryCompanies.name, ownRiders),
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
      .where(sql`${orders.status} = 'shipped' and ${orders.dispatchedAt} < now() - interval '7 days'`)
      .orderBy(asc(orders.dispatchedAt))
      .limit(30),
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
  const names = [...new Set([...fared, ...paid, ...owing].map((row) => row.company))].sort();
  const rows = names.map((name) => {
    const a = fared.find((row) => row.company === name);
    const b = paid.find((row) => row.company === name);
    const c = owing.find((row) => row.company === name);
    const reached = (a?.delivered ?? 0) + (a?.returned ?? 0);
    const done = reached + (a?.refused ?? 0);
    return {
      name,
      handed: a?.handed ?? 0,
      reached,
      refused: a?.refused ?? 0,
      out: a?.out ?? 0,
      done,
      days: a?.hours === null || a?.hours === undefined ? null : Number(a.hours) / 24,
      charge: a?.charge === null || a?.charge === undefined ? null : Number(a.charge),
      cod: Number(b?.cod ?? 0),
      charges: Number(b?.charges ?? 0),
      owed: Number(c?.owed ?? 0),
      owedOrders: c?.orders ?? 0,
    };
  });
  // (A company with nothing at all in this time is left out.)
  const shown = rows.filter((row) => row.handed > 0 || row.cod !== 0 || row.charges !== 0 || Math.abs(row.owed) > 0.005);
  const sum = (pick: (row: (typeof rows)[number]) => number) => shown.reduce((total, row) => total + pick(row), 0);
  const all = {
    handed: sum((row) => row.handed),
    reached: sum((row) => row.reached),
    refused: sum((row) => row.refused),
    out: sum((row) => row.out),
    done: sum((row) => row.done),
    cod: sum((row) => row.cod),
    charges: sum((row) => row.charges),
    owed: sum((row) => row.owed),
    owedOrders: sum((row) => row.owedOrders),
  };
  const late = owing.reduce((total, row) => ({ orders: total.orders + row.late, money: total.money + Number(row.lateMoney) }), { orders: 0, money: 0 });

  return (
    <div className="space-y-3" data-report-delivery>
      <Tiles name="delivery">
        <Tile name="handed" label="Parcels handed over" value={String(all.handed)} note={range.label} tone="brand" />
        <Tile name="success" label="Reached the customer" value={pct(all.reached, all.done)} note={`${all.reached} of ${all.done} that are finished`} tone="green" />
        <Tile name="refused" label="Refused at the door" value={String(all.refused)} note={`${pct(all.refused, all.done)} of those finished`} tone={all.refused > 0 ? "rose" : "plain"} />
        <Tile name="out" label="Still on the way" value={String(all.out)} note={`${stuck.length}${stuck.length === 30 ? "+" : ""} of all parcels out over 7 days`} />
        <Tile name="owed" label="They still owe you" value={signed(all.owed)} note={`${few(all.owedOrders, "order", "orders")} · ${late.orders} over ${LATE_MONEY_DAYS} days (${signed(late.money)})`} tone={late.orders > 0 ? "rose" : "amber"} href="/accounts/receipts" />
        <Tile name="claims" label="To claim back" value={show(claims.claim)} note={`${few(claims.lines, "statement line", "statement lines")} · ${claims.unpaid} unpaid, ${claims.to_check} to check`} tone={Number(claims.claim) > 0 ? "rose" : "plain"} href="/accounts/receipts" />
      </Tiles>

      <Block title="Each delivery company" subtitle={`Parcels handed over · ${range.label}`} icon={<Truck />} flush>
        <div className="px-4 pb-4">
          <SortTable
            name="companies"
            by={1}
            empty="No parcel was handed over, and no money moved, in this time."
            columns={[
              { label: "Delivery company" },
              { label: "Handed over", align: "center", hint: "Parcels dispatched in this time" },
              { label: "Reached", align: "center", hint: "Delivered, including those returned afterwards" },
              { label: "Refused", align: "center" },
              { label: "On the way", align: "center" },
              { label: "Success", align: "center", hint: "Reached, of those that are finished" },
              { label: "Days to deliver", align: "center", hint: "From dispatch to delivery, on average" },
              { label: "Charge", align: "right", hint: "Their average charge for a delivery" },
              { label: "Collected", align: "right", hint: "COD they collected in this time" },
              { label: "They kept", align: "right", hint: "Their charges in this time" },
              { label: "Owes now", align: "right", hint: "Not yet covered by an accepted statement" },
            ]}
            rows={shown.map((row) => ({
              key: row.name,
              cells: [
                { text: row.name, sort: row.name },
                { text: String(row.handed), sort: row.handed },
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
              "All companies",
              String(all.handed),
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
          <How>
            The first columns follow the parcels handed over in this time. &quot;Collected&quot; and
            &quot;They kept&quot; are the money of this time, each amount on the day it happened.
            &quot;Owes now&quot; is as things stand today.
          </How>
        </div>
      </Block>

      <Block title="Out for over a week" subtitle="Dispatched and not delivered yet, the oldest first" icon={<Hourglass />} flush>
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
