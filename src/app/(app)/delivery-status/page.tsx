import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  CircleCheck,
  CircleSlash,
  PackageOpen,
  PackageX,
  Repeat,
  Truck,
  type LucideIcon,
  X,
} from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { customers, deliveryCompanies, orders, users } from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { manages, updatesFromFile } from "@/lib/roles";
import { type DeliveryStage, deliveryStages } from "@/lib/delivery-stages";
import { actionDay, lastUploads, stageOf } from "@/lib/delivery-status";
import { formatDateTime, formatMoney, isUuid, orderName } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { parcelsBack } from "@/lib/parcels-back";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { CustomPeriod } from "../orders/order-period";
import { ReturnsWatch } from "./returns-watch";
import { UploadStatus } from "./upload-status";

// How many orders a list shows before "See them all".
const LIST_LIMIT = 40;
const ALL_LIMIT = 2000;

const periods = [
  { key: "", label: "All time", days: null },
  { key: "today", label: "Today", days: 1 },
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
] as const;

const looks: Record<DeliveryStage, { icon: LucideIcon; head: string; chip: string }> = {
  dispatched: { icon: Truck, head: "bg-sky-50 text-sky-800", chip: "bg-sky-100 text-sky-800" },
  cancelled: { icon: CircleSlash, head: "bg-stone-100 text-stone-800", chip: "bg-stone-200 text-stone-800" },
  opened: { icon: PackageOpen, head: "bg-rose-50 text-rose-800", chip: "bg-rose-100 text-rose-800" },
  returned: { icon: PackageX, head: "bg-amber-50 text-amber-900", chip: "bg-amber-100 text-amber-900" },
  exchanged: { icon: Repeat, head: "bg-violet-50 text-violet-800", chip: "bg-violet-100 text-violet-800" },
  delivered: { icon: CircleCheck, head: "bg-emerald-50 text-emerald-800", chip: "bg-emerald-100 text-emerald-800" },
};

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

// Delivery Status: where the delivery companies have every order that went
// out, as a board. One list for each place a parcel can be: dispatched,
// cancelled, opened and refused, on its way back, exchanged, delivered.
//
//   - "Update from File" takes the delivery company's own export and brings the
//     orders up to date with it, everywhere in the system; each order keeps
//     what they said about it and the day they give.
//   - The lists can be narrowed to one delivery company or one of our own
//     riders, and to a day or a stretch of days (the day the parcel got to
//     where it is).
//   - A table splits it all by delivery company and rider, with the parcels
//     that come back (RTO): who has still not returned them, and who did.
//     (Not for Owners and the System Admin: theirs is in the report.)
//     Under the board those parcels are listed, by who has them.
//   - Each list's heading says how many orders it holds and what their COD
//     comes to.
//
// Everyone can see it; only Owners and the System Admin can upload.
export default async function DeliveryStatusPage({ searchParams }: PageProps<"/delivery-status">) {
  "use cache: private";
  heldPage();
  const [user, params, { currency, timezone }] = await Promise.all([
    requireDesk(),
    searchParams,
    getPrefs(),
  ]);
  const text = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const companyId = isUuid(text("company")) ? text("company") : "";
  // One of our own riders instead of a delivery company.
  const riderId = !companyId && isUuid(text("rider")) ? text("rider") : "";
  // Which of the parcels that come back are listed.
  const rto = text("rto") === "back" ? "back" : "pending";
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  let from = realDay(text("from")) ? text("from") : "";
  let to = realDay(text("to")) ? text("to") : "";
  if (from && to && from > to) [from, to] = [to, from];
  const custom = !!(from || to);
  const period = custom ? null : (periods.find((option) => option.key === text("period")) ?? periods[0]);
  // The first and last day shown; nothing means no limit on that side.
  const since = custom
    ? from
    : period?.days
      ? new Date(Date.parse(today + "T00:00:00Z") - (period.days - 1) * 86_400_000).toISOString().slice(0, 10)
      : "";
  const until = custom ? to : "";
  const showAll = deliveryStages.find((stage) => stage.key === text("all"))?.key ?? null;

  const day = actionDay(timezone);
  const cod = sql`case when ${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null then ${orders.codAmount} else 0 end`;
  // Everyone's orders in the dates chosen, and those of who is picked.
  const whereAll = and(
    inArray(orders.status, ["shipped", "delivered", "cancelled", "returned"]),
    since ? sql`${day} >= ${since}::date` : undefined,
    until ? sql`${day} <= ${until}::date` : undefined,
  );
  const where = and(
    whereAll,
    companyId ? eq(orders.deliveryCompanyId, companyId) : undefined,
    riderId ? eq(orders.riderId, riderId) : undefined,
  );

  const href = (change: {
    company?: string;
    rider?: string;
    period?: string;
    clear?: boolean;
    all?: string | null;
    rto?: "pending" | "back";
  }) => {
    const query = new URLSearchParams();
    const company = change.company !== undefined ? change.company : companyId;
    // (A delivery company picked takes the rider off, and the other way round.)
    const rider = change.rider !== undefined ? change.rider : change.company ? "" : riderId;
    if (company) query.set("company", company);
    else if (rider) query.set("rider", rider);
    if (change.period !== undefined) {
      if (change.period) query.set("period", change.period);
    } else if (!change.clear) {
      if (custom) {
        if (from) query.set("from", from);
        if (to) query.set("to", to);
      } else if (period?.key) query.set("period", period.key);
    }
    const all = change.all !== undefined ? change.all : showAll;
    if (all) query.set("all", all);
    if ((change.rto ?? rto) === "back") query.set("rto", "back");
    const said = query.toString();
    return "/delivery-status" + (said ? `?${said}` : "");
  };

  const [companies, riders, totals, rows, uploads, watch] = await Promise.all([
    db
      .select({ id: deliveryCompanies.id, name: deliveryCompanies.name, active: deliveryCompanies.active })
      .from(deliveryCompanies)
      .orderBy(asc(deliveryCompanies.name)),
    // Our own riders who took an order out, and the one being looked at.
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        and(
          eq(users.role, "rider"),
          sql`(${users.id}::text = ${riderId} or exists (
            select 1 from orders o
            where o.rider_id = ${users.id} and o.status in ('shipped', 'delivered', 'cancelled', 'returned')))`,
        ),
      )
      .orderBy(asc(users.name)),
    // How many orders each list holds, and what their COD comes to.
    db
      .select({
        stage: sql<DeliveryStage>`${stageOf}`.as("stage"),
        orders: sql<number>`count(*)::int`,
        cod: sql<string>`coalesce(sum(${cod}), 0)`,
      })
      .from(orders)
      .where(where)
      .groupBy(sql`1`),
    // The orders of each list, the latest first.
    db.execute<{
      id: string;
      number: number;
      ref: string | null;
      stage: DeliveryStage;
      day: string | null;
      customer: string;
      payment: string;
      cod: string;
      company: string | null;
      their: string | null;
      exchange_of: string | null;
      back: boolean;
      awaited: number | null;
      got: number | null;
    }>(sql`
      with parcels as (${parcelsBack})
      select * from (
        select ${orders.id} as id, ${orders.number} as number, ${orders.trackingNumber} as ref,
          ${stageOf} as stage, ${day}::text as day,
          ${customers.name} as customer,
          case when ${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null then 'cod' else 'paid' end as payment,
          ${orders.codAmount} as cod,
          coalesce(${deliveryCompanies.name}, 'Rider · ' || ${orders.riderName}) as company,
          ${orders.courierStatus} as their,
          (select coalesce(x.tracking_number, '#' || x.number) from orders x where x.id = ${orders.exchangeOfId}) as exchange_of,
          (${orders.status} = 'returned') as back,
          -- (Its parcel on the way back to us: pieces still to come, and received.)
          parcels.awaited as awaited, parcels.got as got,
          row_number() over (
            partition by ${stageOf}
            order by ${day} desc nulls last, ${orders.number} desc
          ) as place
        from ${orders}
        inner join ${customers} on ${customers.id} = ${orders.customerId}
        left join ${deliveryCompanies} on ${deliveryCompanies.id} = ${orders.deliveryCompanyId}
        left join parcels on parcels.home = ${orders.id}
        where ${where}
      ) listed
      where place <= case when stage = ${showAll ?? ""}::text then ${ALL_LIMIT}::int else ${LIST_LIMIT}::int end
      order by stage, place`),
    lastUploads(),
    ReturnsWatch({ whereAll, companyId, riderId, since, until, timezone, currency, show: rto, href }),
  ]);

  const canUpload = updatesFromFile(user.role);
  const active = companies.filter((company) => company.active);
  // The filter offers the companies in use, and the one being looked at.
  const offered = companies.filter((company) => company.active || company.id === companyId);
  const picked = companies.find((company) => company.id === companyId) ?? null;
  // The upload the heading speaks of: the picked company's last one, or the
  // last one of all.
  const shownUploads = (picked ? uploads.filter((one) => one.companyId === picked.id) : uploads).sort(
    (a, b) => b.at.getTime() - a.at.getTime(),
  );

  const pill = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");
  const rangeWords = from && to ? (from === to ? dayWords(from) : `${dayWords(from)} – ${dayWords(to)}`) : from ? `From ${dayWords(from)}` : to ? `Until ${dayWords(to)}` : "";

  return (
    <>
      <Fresh at={builtAt()} />
      {/* ---------- Title, and the upload ---------- */}
      <div className="mb-3 flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand">
          <Truck className="size-6" strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Delivery Status</h1>
          <p className="text-sm text-stone-600">
            Where the delivery company has every order, as their own file says.
          </p>
        </div>
        {canUpload && (
          <UploadStatus companies={active.map((company) => ({ id: company.id, name: company.name }))} />
        )}
      </div>

      {/* ---------- Whose file the board was last brought up to date with ---------- */}
      <p
        data-last-upload
        className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm"
      >
        {shownUploads.length === 0 ? (
          <span className="text-stone-600">
            {picked ? `No file of ${picked.name} has been uploaded yet.` : "No file has been uploaded yet."}
            {canUpload && " Use Update from File to bring the orders up to date."}
          </span>
        ) : (
          shownUploads.slice(0, 3).map((one) => (
            <span key={one.id} data-upload-of={one.company} className="flex flex-wrap items-center gap-x-2">
              <b className="rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-bold text-brand-700">
                {one.company}
              </b>
              <span className="text-stone-700">
                {one.fileName} · {formatDateTime(one.at, timezone)}
                {one.by ? ` · by ${one.by}` : ""} · {one.shipments} shipments, {one.changed}{" "}
                {one.changed === 1 ? "order" : "orders"} updated
              </span>
            </span>
          ))
        )}
      </p>

      {/* ---------- The filters ---------- */}
      <div className="mb-3 space-y-2">
        <div className="m-slide flex flex-wrap items-center gap-1" aria-label="Delivery company or rider" data-status-company>
          <span className="mr-1 text-xs font-semibold text-stone-600">Company</span>
          <Link href={href({ company: "", rider: "" })} className={pill(!companyId && !riderId)} data-company="all">
            {riders.length > 0 ? "Everyone" : "All companies"}
          </Link>
          {offered.map((company) => (
            <Link
              key={company.id}
              href={href({ company: company.id })}
              className={pill(companyId === company.id)}
              data-company={company.name}
            >
              {company.name}
            </Link>
          ))}
          {riders.map((rider) => (
            <Link
              key={rider.id}
              href={href({ company: "", rider: rider.id })}
              className={pill(riderId === rider.id)}
              data-rider={rider.name}
            >
              Rider · {rider.name}
            </Link>
          ))}
        </div>
        <div className="m-slide flex flex-wrap items-center gap-1" aria-label="Dates" data-status-period>
          <span className="mr-1 text-xs font-semibold text-stone-600">Dates</span>
          {periods.map((option) => (
            <Link
              key={option.key || "all"}
              href={href({ period: option.key })}
              className={pill(!custom && period?.key === option.key)}
              data-period={option.key || "all"}
            >
              {option.label}
            </Link>
          ))}
          {custom && (
            <span
              data-status-picked
              className="flex items-center gap-1 rounded-full bg-brand py-1.5 pr-1 pl-3 text-xs font-semibold whitespace-nowrap text-white"
            >
              {rangeWords}
              <Link
                href={href({ clear: true })}
                data-status-clear
                aria-label="Clear the dates"
                title="Clear the dates"
                className="flex size-5 items-center justify-center rounded-full hover:bg-white/25"
              >
                <X className="size-3.5" strokeWidth={2.6} />
              </Link>
            </span>
          )}
          <CustomPeriod
            from={from}
            to={to}
            today={today}
            active={custom}
            target={{ path: "/delivery-status", from: "from", to: "to", drop: ["period"] }}
          />
        </div>
      </div>

      {/* ---------- Split by who has the parcels ---------- */}
      {/* (Owners and the System Admin have it, with the money, in the report.) */}
      {manages(user.role) ? (
        <p className="mb-3 text-xs text-stone-600" data-status-report>
          How each delivery company and rider is doing is in{" "}
          <Link href="/reports" className="font-semibold text-brand hover:underline">
            Reports
          </Link>
          , under &quot;Who delivered&quot;.
        </p>
      ) : (
        watch.table
      )}

      {/* ---------- The board ---------- */}
      <div
        data-status-board
        className="grid grid-flow-col auto-cols-[minmax(15.5rem,1fr)] items-start gap-3 overflow-x-auto pb-2 md:auto-cols-[minmax(10.25rem,1fr)] md:gap-2.5"
      >
        {deliveryStages.map((stage) => {
          const look = looks[stage.key];
          const total = totals.find((row) => row.stage === stage.key);
          const count = total?.orders ?? 0;
          const mine = rows.filter((row) => row.stage === stage.key);
          return (
            <section
              key={stage.key}
              data-status-column={stage.key}
              className="min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white"
            >
              <header className={"px-3 py-2.5 " + look.head}>
                <div className="flex items-center gap-2">
                  <look.icon className="size-[18px] shrink-0" strokeWidth={2} />
                  <h2 className="min-w-0 flex-1 truncate text-sm font-bold">{stage.label}</h2>
                  <span
                    data-status-count
                    className="rounded-full bg-white px-2 py-0.5 text-xs font-bold text-stone-800 tabular-nums shadow-sm"
                  >
                    {count}
                  </span>
                </div>
                {/* The money of the list. */}
                <p className="mt-1.5 tabular-nums">
                  <b data-status-money className="block text-base leading-tight font-extrabold whitespace-nowrap">
                    {formatMoney(total?.cod ?? 0, currency)}
                  </b>
                  <span className="block truncate text-[11px] font-semibold opacity-80">{stage.money}</span>
                </p>
              </header>
              {mine.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-stone-500">Nothing here</p>
              ) : (
                <ul className="max-h-[calc(100dvh-19rem)] min-h-24 divide-y divide-stone-100 overflow-y-auto max-md:max-h-[calc(100dvh-24rem)]">
                  {mine.map((row) => {
                    const name = orderName(row.ref, row.number);
                    // What they say about it, or what it is when their file
                    // never spoke of it.
                    const said =
                      row.their ?? (row.back ? "Returned by the customer" : null);
                    return (
                      <li key={row.id}>
                        <Link
                          href={`/orders/${row.id}`}
                          data-status-order={name}
                          title="Open the order"
                          className="flex items-center gap-2.5 px-3 py-2 hover:bg-stone-50"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-1.5">
                              <b className="text-sm leading-tight tabular-nums">{name}</b>
                              {row.exchange_of && (
                                <span className="truncate text-[11px] font-semibold text-violet-700">
                                  Exchange of {row.exchange_of}
                                </span>
                              )}
                            </span>
                            <span className="block truncate text-xs text-stone-600">
                              {row.customer} • {row.payment === "cod" ? `COD: ${formatMoney(row.cod, currency)}` : "Paid"}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]">
                              {row.company && (
                                <span
                                  data-status-company-name
                                  className="rounded bg-brand-50 px-1.5 py-0.5 font-semibold text-brand-700"
                                >
                                  {row.company}
                                </span>
                              )}
                              {said && <span className={"rounded px-1.5 py-0.5 font-semibold " + look.chip}>{said}</span>}
                              {/* Its parcel on the way back: here yet, or not. */}
                              {Number(row.awaited) > 0 ? (
                                <span data-status-back="pending" className="rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-800">
                                  Not returned yet
                                </span>
                              ) : Number(row.got) > 0 ? (
                                <span data-status-back="returned" className="rounded bg-emerald-100 px-1.5 py-0.5 font-bold text-emerald-800">
                                  Returned
                                </span>
                              ) : null}
                              {row.day && <span className="text-stone-500">{dayWords(row.day)}</span>}
                            </span>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
              {count > mine.length && (
                <p className="border-t border-stone-100 px-3 py-2 text-xs text-stone-500">
                  and {count - mine.length} more.{" "}
                  <Link
                    href={href({ all: stage.key })}
                    data-status-all
                    className="font-semibold text-brand hover:underline"
                  >
                    See them all
                  </Link>
                </p>
              )}
            </section>
          );
        })}
      </div>

      {/* ---------- The parcels that come back, by who has them ---------- */}
      {watch.parcelsList}
    </>
  );
}
