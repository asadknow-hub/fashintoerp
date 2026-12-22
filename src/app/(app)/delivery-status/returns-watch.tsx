import { type SQL, sql } from "drizzle-orm";
import { CircleCheck, PackageX, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { deliveryCompanies, orders } from "@/db/schema";
import { stageOf } from "@/lib/delivery-status";
import { orderName } from "@/lib/format";
import { holderIsRider, holderKey, holderName, parcelsBack } from "@/lib/parcels-back";
import type { HolderKind } from "@/lib/holder-orders";
import { LATE_PARCEL_DAYS } from "@/lib/receipts";
import { HolderNumber } from "./holder-orders";

// Delivery Status, split by who has the parcels: every delivery company and
// every rider of our own.
//
//   - The table: how many orders each has out, delivered and not delivered
//     (for the dates chosen), and of the parcels that come back (RTO) how
//     many they have still not returned, and how many they did. A click
//     on a number lists the orders behind it, to copy and send on.
//   - The list under the board: the parcels not returned yet, by who has
//     them, the longest wait first; or the ones that are back.
//
// A parcel counts as returned once its pieces are marked received on its
// order (put back into stock, or thrown away). "Not returned yet" is always
// as things are now, whatever the dates.

const LIST_LIMIT = 300;
const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

type Holder = {
  key: string;
  name: string;
  rider: boolean;
  dispatched: number;
  delivered: number;
  failed: number;
  pending: number;
  pieces: number;
  oldest: number | null;
  returned: number;
};

export async function ReturnsWatch({
  whereAll,
  companyId,
  riderId,
  since,
  until,
  timezone,
  currency,
  show,
  href,
}: {
  // The orders of the board for the dates chosen, of everyone.
  whereAll: SQL | undefined;
  companyId: string;
  riderId: string;
  since: string;
  until: string;
  timezone: string;
  currency: string;
  // Which parcels the list shows: not returned yet, or back.
  show: "pending" | "back";
  href: (change: { company?: string; rider?: string; rto?: "pending" | "back" }) => string;
}) {
  // Received in the days chosen.
  const gotIn = sql`${since ? sql`and (b.got_at at time zone ${timezone})::date >= ${since}::date` : sql``}
    ${until ? sql`and (b.got_at at time zone ${timezone})::date <= ${until}::date` : sql``}`;
  const ofHolder = companyId
    ? sql`and h.delivery_company_id = ${companyId}`
    : riderId
      ? sql`and h.rider_id = ${riderId}`
      : sql``;
  const [stages, parcels, list] = await Promise.all([
    db.execute<{ key: string; name: string; rider: boolean; dispatched: number; delivered: number; failed: number }>(sql`
      select coalesce('c:' || ${orders.deliveryCompanyId}::text, 'r:' || ${orders.riderId}::text, 'n:' || ${orders.riderName}, '-') as key,
        max(coalesce(${deliveryCompanies.name}, 'Rider · ' || ${orders.riderName}, 'Not with anyone')) as name,
        bool_or(${orders.deliveryCompanyId} is null and ${orders.riderName} is not null) as rider,
        count(*) filter (where ${stageOf} = 'dispatched')::int as dispatched,
        count(*) filter (where ${stageOf} in ('delivered', 'exchanged'))::int as delivered,
        count(*) filter (where ${stageOf} in ('cancelled', 'opened', 'returned'))::int as failed
      from ${orders}
      left join ${deliveryCompanies} on ${deliveryCompanies.id} = ${orders.deliveryCompanyId}
      where ${whereAll ?? sql`true`}
      group by 1`),
    db.execute<{ key: string; name: string; rider: boolean; pending: number; pieces: number; oldest: number | null; returned: number }>(sql`
      with back as (${parcelsBack})
      select ${holderKey} as key, max(${holderName}) as name, bool_or(${holderIsRider}) as rider,
        count(*) filter (where b.awaited > 0)::int as pending,
        coalesce(sum(b.awaited), 0)::int as pieces,
        extract(day from now() - min(b.since) filter (where b.awaited > 0))::int as oldest,
        count(*) filter (where b.awaited = 0 and b.got > 0 ${gotIn})::int as returned
      from back b
      join orders h on h.id = b.home
      left join delivery_companies d on d.id = h.delivery_company_id
      group by 1`),
    db.execute<{
      id: string;
      number: number;
      ref: string | null;
      customer: string;
      key: string;
      name: string;
      awaited: number;
      got: number;
      lost: number;
      days: number;
      since: string;
      got_day: string | null;
      kind: string;
    }>(sql`
      with back as (${parcelsBack})
      select h.id, h.number, h.tracking_number as ref, c.name as customer,
        ${holderKey} as key, ${holderName} as name,
        b.awaited, b.got, b.lost,
        extract(day from now() - b.since)::int as days,
        (b.since at time zone ${timezone})::date::text as since,
        (b.got_at at time zone ${timezone})::date::text as got_day,
        case
          when h.status = 'returned' then 'Return'
          when h.status = 'cancelled' then
            case when h.courier_kind = 'opened' or coalesce(h.cancel_fee, 0) > 0 then 'Open and cancel' else 'Cancelled after it left' end
          else 'Exchange'
        end as kind
      from back b
      join orders h on h.id = b.home
      join customers c on c.id = h.customer_id
      left join delivery_companies d on d.id = h.delivery_company_id
      where ${show === "pending" ? sql`b.awaited > 0` : sql`b.awaited = 0 and b.got > 0 ${gotIn}`}
        ${ofHolder}
      order by ${show === "pending" ? sql`b.since, h.number` : sql`b.got_at desc, h.number desc`}
      limit ${LIST_LIMIT}`),
  ]);

  // Everyone who has, or had, something: one line each.
  const holders = new Map<string, Holder>();
  const holder = (row: { key: string; name: string; rider: boolean }) => {
    let one = holders.get(row.key);
    if (!one) {
      one = { key: row.key, name: row.name, rider: row.rider, dispatched: 0, delivered: 0, failed: 0, pending: 0, pieces: 0, oldest: null, returned: 0 };
      holders.set(row.key, one);
    }
    return one;
  };
  for (const row of stages) {
    Object.assign(holder(row), {
      dispatched: Number(row.dispatched),
      delivered: Number(row.delivered),
      failed: Number(row.failed),
    });
  }
  for (const row of parcels) {
    Object.assign(holder(row), {
      pending: Number(row.pending),
      pieces: Number(row.pieces),
      oldest: row.oldest === null ? null : Number(row.oldest),
      returned: Number(row.returned),
    });
  }
  // Delivery companies first, then our riders; by name.
  const lines = [...holders.values()]
    .filter((one) => one.dispatched + one.delivered + one.failed + one.pending + one.returned > 0)
    .sort((a, b) => Number(a.rider) - Number(b.rider) || a.name.localeCompare(b.name));
  const sum = (pick: (one: Holder) => number) => lines.reduce((total, one) => total + pick(one), 0);
  const pickedKey = companyId ? `c:${companyId}` : riderId ? `r:${riderId}` : "";
  // The link that narrows the page to one of them (none for a rider whose
  // account is gone, or an order with nobody).
  const linkOf = (one: Holder, rto?: "pending" | "back") =>
    one.key.startsWith("c:")
      ? href({ company: one.key.slice(2), rider: "", rto })
      : one.key.startsWith("r:")
        ? href({ company: "", rider: one.key.slice(2), rto })
        : null;
  const shownPending = pickedKey ? (holders.get(pickedKey)?.pending ?? 0) : sum((one) => one.pending);
  const shownReturned = pickedKey ? (holders.get(pickedKey)?.returned ?? 0) : sum((one) => one.returned);

  const th = "bg-stone-100 px-3 py-2 font-semibold";
  // A number of the table: a click lists the orders behind it.
  const number = (who: string, name: string, kind: HolderKind, value: number, more?: React.ReactNode) =>
    value === 0 ? (
      <span className="text-stone-400">0</span>
    ) : (
      <HolderNumber who={who} name={name} kind={kind} since={since} until={until} currency={currency}>
        <b>{value}</b>
        {more}
      </HolderNumber>
    );

  const table = (
    <section className="card mb-3 p-3" data-status-holders>
      <div className="mb-2 flex items-center gap-2">
        <Users className="size-[18px] shrink-0 text-brand" />
        <h2 className="text-sm font-bold">By delivery company and rider</h2>
        <span className="text-xs text-stone-500">Click a name to see only theirs, a number to list its orders.</span>
      </div>
      {lines.length === 0 ? (
        <p className="py-3 text-center text-xs text-stone-500">Nothing has gone out yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="m-cards w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-xs text-stone-600">
                <th className={th + " rounded-l-lg"}>Who</th>
                <th className={th + " text-center"}>Dispatched</th>
                <th className={th + " text-center"}>Delivered</th>
                <th className={th + " text-center"}>Cancelled / Return</th>
                <th className={th + " text-center text-rose-700"}>Not returned yet</th>
                <th className={th + " text-center text-emerald-700"}>Returned</th>
                <th className={th + " rounded-r-lg text-right"}>Longest wait</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {lines.map((one) => {
                const link = linkOf(one);
                const late = one.oldest !== null && one.oldest > LATE_PARCEL_DAYS;
                return (
                  <tr key={one.key} data-holder={one.name} className={one.key === pickedKey ? "bg-brand-50/70" : ""}>
                    <td data-main className="td font-bold whitespace-nowrap">
                      {link ? (
                        <Link href={link} scroll={false} className="text-brand hover:underline">
                          {one.name}
                        </Link>
                      ) : (
                        one.name
                      )}
                    </td>
                    <td data-label="Dispatched" data-holder-n="dispatched" className="td text-center">
                      {number(one.key, one.name, "dispatched", one.dispatched)}
                    </td>
                    <td data-label="Delivered" data-holder-n="delivered" className="td text-center">
                      {number(one.key, one.name, "delivered", one.delivered)}
                    </td>
                    <td data-label="Cancelled / Return" data-holder-n="failed" className="td text-center">
                      {number(one.key, one.name, "failed", one.failed)}
                    </td>
                    <td data-label="Not returned yet" data-holder-n="pending" className="td text-center text-rose-700">
                      {number(
                        one.key,
                        one.name,
                        "pending",
                        one.pending,
                        <span className="text-xs font-normal text-stone-500"> ({few(one.pieces, "piece")})</span>,
                      )}
                    </td>
                    <td data-label="Returned" data-holder-n="returned" className="td text-center text-emerald-700">
                      {number(one.key, one.name, "returned", one.returned)}
                    </td>
                    <td
                      data-label="Longest wait"
                      data-holder-n="oldest"
                      className={"td text-right whitespace-nowrap " + (late ? "font-bold text-rose-700" : "")}
                    >
                      {one.oldest === null ? <span className="text-stone-400">—</span> : few(one.oldest, "day")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {lines.length > 1 && (
              <tfoot>
                <tr className="border-t border-stone-200 font-bold" data-holder-total>
                  <td data-main className="td">Everyone</td>
                  <td data-label="Dispatched" className="td text-center">
                    {number("*", "Everyone", "dispatched", sum((one) => one.dispatched))}
                  </td>
                  <td data-label="Delivered" className="td text-center">
                    {number("*", "Everyone", "delivered", sum((one) => one.delivered))}
                  </td>
                  <td data-label="Cancelled / Return" className="td text-center">
                    {number("*", "Everyone", "failed", sum((one) => one.failed))}
                  </td>
                  <td data-label="Not returned yet" className="td text-center text-rose-700">
                    {number("*", "Everyone", "pending", sum((one) => one.pending))}
                  </td>
                  <td data-label="Returned" className="td text-center text-emerald-700">
                    {number("*", "Everyone", "returned", sum((one) => one.returned))}
                  </td>
                  <td className="td max-md:hidden" />
                </tr>
              </tfoot>
            )}
          </table>
          <p className="mt-2 px-1 text-[11px] leading-snug text-stone-500" data-holders-how>
            &quot;Delivered&quot; here is the Delivered and Exchanged lists of the board together. &quot;Not returned
            yet&quot; and &quot;Longest wait&quot; are as things stand now, whatever the dates.
          </p>
        </div>
      )}
    </section>
  );

  // The list, by who has the parcels: the ones with the longest wait first.
  const groups: { key: string; name: string; rows: (typeof list)[number][] }[] = [];
  for (const row of list) {
    let group = groups.find((one) => one.key === row.key);
    if (!group) {
      group = { key: row.key, name: row.name, rows: [] };
      groups.push(group);
    }
    group.rows.push(row);
  }
  const pill = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");
  const pickedName = pickedKey ? (holders.get(pickedKey)?.name ?? null) : null;

  const parcelsList = (
    <section id="rto" className="card mt-3 scroll-mt-20 p-4" data-status-rto={show}>
      <div className="mb-3 flex flex-wrap items-start gap-x-3 gap-y-2">
        <PackageX className="mt-0.5 size-5 shrink-0 text-rose-600" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">Parcels coming back (RTO){pickedName ? ` · ${pickedName}` : ""}</h2>
          <p className="text-xs text-stone-600">
            Returns, cancelled and refused parcels, and the pieces an exchange brings back. A parcel is returned once
            its pieces are marked received on the order.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1" data-rto-show>
          <Link href={href({ rto: "pending" })} scroll={false} className={pill(show === "pending")} data-rto-pill="pending">
            Not returned yet · {shownPending}
          </Link>
          <Link href={href({ rto: "back" })} scroll={false} className={pill(show === "back")} data-rto-pill="back">
            Returned · {shownReturned}
          </Link>
        </div>
      </div>
      {groups.length === 0 ? (
        <p className="flex items-center justify-center gap-2 py-6 text-sm text-stone-600" data-rto-empty>
          {show === "pending" ? (
            <>
              <CircleCheck className="size-5 text-emerald-600" /> Nothing is waiting to come back.
            </>
          ) : (
            "No parcel was received back in these dates."
          )}
        </p>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => {
            const pieces = group.rows.reduce((total, row) => total + Number(show === "pending" ? row.awaited : row.got), 0);
            return (
              <div key={group.key} data-rto-group={group.name}>
                <h3 className="mb-1.5 flex flex-wrap items-baseline gap-x-2 text-sm font-bold">
                  <span className="rounded bg-brand-50 px-2 py-0.5 text-brand-700">{group.name}</span>
                  <span className="text-xs font-semibold text-stone-600" data-rto-group-said>
                    {few(group.rows.length, "parcel")} · {few(pieces, "piece")}
                    {show === "pending" ? ` · longest wait ${few(Math.max(...group.rows.map((row) => Number(row.days))), "day")}` : ""}
                  </span>
                  {/* The list with phone and COD, to copy and send on. */}
                  <span className="text-xs font-semibold text-brand" data-rto-copy>
                    <HolderNumber who={group.key} name={group.name} kind={show === "pending" ? "pending" : "returned"} since={since} until={until} currency={currency}>
                      List to copy
                    </HolderNumber>
                  </span>
                </h3>
                <div className="overflow-x-auto">
                  <table className="m-cards w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left text-xs text-stone-600">
                        <th className={th + " rounded-l-lg"}>Order</th>
                        <th className={th}>Customer</th>
                        <th className={th}>Why it comes back</th>
                        <th className={th + " text-center"}>Pieces</th>
                        <th className={th}>{show === "pending" ? "Sent back" : "Received"}</th>
                        <th className={th + " rounded-r-lg text-right"}>{show === "pending" ? "Waiting" : "Took"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {group.rows.map((row) => {
                        const name = orderName(row.ref, row.number);
                        const days = Number(row.days);
                        const part = show === "pending" && Number(row.got) + Number(row.lost) > 0;
                        return (
                          <tr key={row.id} data-rto-parcel={name}>
                            <td data-main className="td font-bold whitespace-nowrap">
                              <Link href={`/orders/${row.id}`} className="text-brand hover:underline" title="Open the order to mark its pieces">
                                {name}
                              </Link>
                            </td>
                            <td data-label="Customer" className="td">{row.customer}</td>
                            <td data-label="Why it comes back" className="td">{row.kind}</td>
                            <td data-label="Pieces" className="td text-center">
                              {show === "pending" ? row.awaited : row.got}
                              {part && (
                                <span className="block text-[11px] text-stone-500">
                                  of {Number(row.awaited) + Number(row.got) + Number(row.lost)} still to come
                                </span>
                              )}
                              {show === "back" && Number(row.lost) > 0 && (
                                <span className="block text-[11px] text-rose-700">{row.lost} not coming back</span>
                              )}
                            </td>
                            <td data-label={show === "pending" ? "Sent back" : "Received"} className="td whitespace-nowrap">
                              {dayWords(show === "pending" ? row.since : (row.got_day ?? row.since))}
                            </td>
                            <td
                              data-label={show === "pending" ? "Waiting" : "Took"}
                              className={
                                "td text-right whitespace-nowrap " +
                                (show === "pending" && days > LATE_PARCEL_DAYS ? "font-bold text-rose-700" : "")
                              }
                            >
                              {show === "pending"
                                ? few(days, "day")
                                : few(
                                    Math.max(0, Math.round((Date.parse((row.got_day ?? row.since) + "T00:00:00Z") - Date.parse(row.since + "T00:00:00Z")) / 86_400_000)),
                                    "day",
                                  )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
          {list.length >= LIST_LIMIT && (
            <p className="text-xs text-stone-500">The first {LIST_LIMIT} are shown. Pick a delivery company or rider above to see theirs.</p>
          )}
        </div>
      )}
    </section>
  );

  return { table, parcelsList };
}
