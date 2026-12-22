import { sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  BadgeCheck,
  Ban,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  Lightbulb,
  ShoppingBag,
  Truck,
  Wallet,
} from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { db } from "@/db";
import { isFuture, periodOf, stepOf, todayIn } from "@/lib/account-period";
import { requireOwner } from "@/lib/auth";
import { formatMoney } from "@/lib/format";
import { countsAsSale, courierCharges, orderAmount, riderShort, soldAmount } from "@/lib/order-amount";
import { builtAt, heldPage } from "@/lib/page-life";
import { owedByOrder, paidOrderIds } from "@/lib/payouts";
import { getPrefs } from "@/lib/settings";

type PartnerRow = {
  key: string;
  name: string;
  kind: "company" | "rider" | "none";
  orders: number;
  delivered: number;
  paid: number;
  cancelled: number;
  returned: number;
  going: number;
  // …of them already sent out, and returns of some pieces only.
  sent: number;
  part: number;
  brought: string;
  paid_money: string;
  waiting_money: string;
  going_money: string;
  charges: string;
  days: string | null;
};

// Accounts: the money coming in, like a delivery journal. For the orders
// taken in a month (or a year, or all time): how many unique orders there
// were (an exchange is not a new order), what the delivered ones brought
// in, how many of those were paid (the money reached us) and how many are
// still waiting for it, and the same for each delivery company and rider,
// with a few plain insights. Only Owners and the System Admin.
export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  "use cache: private";
  heldPage();
  const [, params, { currency, timezone }] = await Promise.all([
    requireOwner(),
    searchParams,
    getPrefs(),
  ]);
  const one = (key: string) =>
    typeof params[key] === "string" ? (params[key] as string).trim() : "";
  // The old addresses of the list of payments now open Transactions.
  if (["cat", "kind", "by", "q", "page"].some((key) => one(key))) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string") query.set(key, value);
    }
    redirect(`/accounts/transactions?${query.toString()}`);
  }
  const today = todayIn(timezone);
  const period = periodOf(one("p"), today);
  const day = sql`(orders.created_at at time zone ${timezone})::date`;
  const inPeriod = period.from
    ? sql`${day} >= ${period.from}::date and ${day} < ${period.to}::date`
    : sql`true`;

  // One row for each delivery company, each rider, and the orders not given
  // to anyone yet.
  const rows = await db.execute<PartnerRow>(sql`
    with paid_ids as (${paidOrderIds}),
    -- cash a rider still has to give for an order that is otherwise paid
    still_owed as (${owedByOrder}),
    taken as (
      select orders.id, orders.status, orders.payment,
        case when orders.delivery_company_id is not null then 'c:' || orders.delivery_company_id
          when orders.rider_id is not null then 'r:' || orders.rider_id
          else 'none' end as key,
        case when orders.delivery_company_id is not null then 'company'
          when orders.rider_id is not null then 'rider' else 'none' end as kind,
        case when orders.delivery_company_id is not null then coalesce(dc.name, 'A delivery company')
          when orders.rider_id is not null then coalesce(orders.rider_name, 'A rider')
          else 'Not given to anyone yet' end as name,
        (orders.delivered_at is not null and ${countsAsSale}) as delivered,
        -- (less what a rider did not collect of it)
        greatest(${soldAmount} - ${riderShort}, 0) as sold,
        coalesce((select w.owed from still_owed w where w.order_id = orders.id), 0) as owed,
        orders.exchange_of_id is null as own,
        ${orderAmount} as amount,
        ${courierCharges} as charges,
        orders.dispatched_at, orders.delivered_at,
        (orders.id in (select order_id from paid_ids) or orders.payment = 'prepaid') as paid
      from orders
      left join delivery_companies dc on dc.id = orders.delivery_company_id
      where ${inPeriod}
    )
    -- (an exchange is no new order, but its parcel is paid for too)
    select key, min(name) as name, min(kind) as kind,
      (count(*) filter (where own))::int as orders,
      (count(*) filter (where delivered))::int as delivered,
      (count(*) filter (where delivered and paid))::int as paid,
      (count(*) filter (where own and status = 'cancelled'))::int as cancelled,
      (count(*) filter (where own and status in ('delivered', 'returned') and not delivered))::int as returned,
      (count(*) filter (where own and status in ('new', 'confirmed', 'packed', 'shipped')))::int as going,
      (count(*) filter (where own and status = 'shipped'))::int as sent,
      (count(*) filter (where own and status = 'returned' and delivered))::int as part,
      coalesce(sum(sold) filter (where delivered), 0) as brought,
      coalesce(sum(greatest(sold - owed, 0)) filter (where delivered and paid), 0) as paid_money,
      coalesce(sum(case when paid then least(owed, sold) else sold end) filter (where delivered), 0) as waiting_money,
      coalesce(sum(amount) filter (where own and status in ('new', 'confirmed', 'packed', 'shipped')), 0) as going_money,
      coalesce(sum(charges), 0) as charges,
      avg(extract(epoch from (delivered_at - dispatched_at)) / 86400) filter (
        where delivered and delivered_at > dispatched_at
      ) as days
    from taken
    group by key
    having count(*) filter (where own) > 0 or sum(charges) > 0
    order by count(*) filter (where own) desc, min(name)`);
  const [customers] = await db.execute<{ people: number }>(sql`
    select count(distinct orders.customer_id)::int as people
    from orders where orders.exchange_of_id is null and ${inPeriod}`);

  // The orders not given to anyone yet come last.
  rows.sort((a, b) => Number(a.kind === "none") - Number(b.kind === "none"));
  const add = (pick: (row: PartnerRow) => number) => rows.reduce((sum, row) => sum + pick(row), 0);
  const total = {
    orders: add((row) => row.orders),
    delivered: add((row) => row.delivered),
    paid: add((row) => row.paid),
    cancelled: add((row) => row.cancelled),
    returned: add((row) => row.returned),
    going: add((row) => row.going),
    sent: add((row) => row.sent),
    part: add((row) => row.part),
    brought: add((row) => Number(row.brought)),
    paidMoney: add((row) => Number(row.paid_money)),
    waitingMoney: add((row) => Number(row.waiting_money)),
    goingMoney: add((row) => Number(row.going_money)),
    charges: add((row) => Number(row.charges)),
  };
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
  // (A small share with one decimal: 0.6% is not 1%.)
  const share = (part: number, whole: number) => {
    const exact = whole > 0 ? (part / whole) * 100 : 0;
    return exact > 0 && exact < 10 ? exact.toFixed(1) : String(Math.round(exact));
  };
  const money = (value: number | string) => formatMoney(value, currency);
  const partners = rows.filter((row) => row.kind !== "none");
  // Who did best and worst: only partners with a few orders count, so one
  // lucky parcel doesn't win.
  const enough = partners.filter((row) => row.orders >= 3);
  const best = [...enough].sort(
    (a, b) => b.delivered / b.orders - a.delivered / a.orders || b.orders - a.orders,
  )[0];
  const worst = [...enough].sort(
    (a, b) =>
      (b.cancelled + b.returned) / b.orders - (a.cancelled + a.returned) / a.orders ||
      b.orders - a.orders,
  )[0];
  const fastest = partners
    .filter((row) => row.days !== null && row.delivered >= 2)
    .sort((a, b) => Number(a.days) - Number(b.days))[0];
  const owing = [...partners].sort((a, b) => Number(b.waiting_money) - Number(a.waiting_money))[0];
  // (Two with as many orders are both named.)
  const busiest = partners.filter((row) => row.orders > 0 && row.orders === partners[0].orders);
  const insights: string[] = [];
  if (busiest.length > 0 && busiest.length <= 3)
    insights.push(
      `${busiest.map((row) => row.name).join(" and ")} handled the most orders: ${busiest[0].orders}${busiest.length > 1 ? " each" : ""} of ${total.orders} (${pct(busiest[0].orders, total.orders)}%).`,
    );
  if (best && best.delivered > 0)
    insights.push(`Most orders delivered and kept: ${best.name}, ${pct(best.delivered, best.orders)}% of its orders.`);
  if (worst && worst.cancelled + worst.returned > 0)
    insights.push(
      `Most cancelled or returned: ${worst.name}, ${pct(worst.cancelled + worst.returned, worst.orders)}% of its orders.`,
    );
  if (fastest)
    insights.push(`Fastest to deliver: ${fastest.name}, ${daysText(Number(fastest.days))} on average from pickup.`);
  if (owing && Number(owing.waiting_money) >= 0.01)
    insights.push(
      `Most money still to come: ${owing.name}, ${money(owing.waiting_money)} for delivered orders not paid yet.`,
    );
  if (total.delivered > 0 && total.charges > 0)
    insights.push(
      `Delivery costs took ${share(total.charges, total.brought)}% of the money brought in (${money(total.charges)}).`,
    );

  const before = stepOf(period, -1);
  const after = stepOf(period, 1);
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const link = (key: string) => (key === thisMonth ? "/accounts" : `/accounts?p=${key}`);
  const segment = (on: boolean) =>
    "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold " +
    (on ? "bg-brand text-white shadow-sm" : "text-stone-600 hover:bg-stone-100");

  const tiles = [
    {
      key: "orders",
      label: "Unique orders",
      value: String(total.orders),
      hint: `${customers?.people ?? 0} customers · exchanges not counted`,
      icon: ShoppingBag,
      tone: "bg-brand-100 text-brand",
    },
    {
      key: "brought",
      label: "Money brought in",
      value: money(total.brought),
      hint: `${total.delivered} delivered ${total.delivered === 1 ? "order" : "orders"} (what the customers paid)`,
      icon: Wallet,
      tone: "bg-emerald-100 text-emerald-700",
    },
    {
      key: "paid",
      label: "Delivered and paid",
      value: money(total.paidMoney),
      hint: `${total.paid} ${total.paid === 1 ? "order" : "orders"}: the money reached us`,
      icon: BadgeCheck,
      tone: "bg-sky-100 text-sky-700",
    },
    {
      key: "waiting",
      label: "Delivered, money not in yet",
      value: money(total.waitingMoney),
      hint: `${total.delivered - total.paid} ${total.delivered - total.paid === 1 ? "order" : "orders"} waiting for the courier or rider to pay`,
      icon: Hourglass,
      tone: "bg-amber-100 text-amber-800",
    },
    {
      key: "going",
      label: "Not delivered yet",
      value: money(total.goingMoney),
      hint: `${total.going} ${total.going === 1 ? "order" : "orders"}: ${total.sent} on the way, ${total.going - total.sent} not sent out yet`,
      icon: Truck,
      tone: "bg-indigo-100 text-indigo-700",
    },
    {
      key: "lost",
      label: "Cancelled or returned",
      value: String(total.cancelled + total.returned),
      hint: `${total.cancelled} cancelled · ${total.returned} returned in full · ${pct(total.cancelled + total.returned, total.orders)}% of orders${total.part > 0 ? `. ${total.part} returned in part count as delivered` : ""}`,
      icon: Ban,
      tone: "bg-rose-100 text-rose-700",
    },
  ];

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Accounts</h1>
          <p className="mt-0.5 text-xs text-stone-500">
            The money coming in: the orders taken, what they brought in, and what was paid.
          </p>
        </div>
        <nav
          className="flex items-center gap-0.5 rounded-full border border-stone-200 bg-white p-1 shadow-sm"
          aria-label="Time shown"
          data-period-kind={period.kind}
        >
          <Link href={link(thisMonth)} className={segment(period.kind === "month")}>
            Month
          </Link>
          <Link href={link(thisYear)} className={segment(period.kind === "year")}>
            Year
          </Link>
          <Link href={link("all")} className={segment(period.kind === "all")}>
            All time
          </Link>
        </nav>
      </div>

      <div className="mb-3 flex items-center gap-1">
        {before && (
          <Link
            href={link(before)}
            aria-label="Before"
            className="flex size-8 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"
          >
            <ChevronLeft className="size-4.5" />
          </Link>
        )}
        <h2 className="px-1 text-lg font-extrabold tracking-tight" data-period-label>
          Orders taken in {period.kind === "all" ? "all time" : period.label}
        </h2>
        {after && !isFuture(after, today) && (
          <Link
            href={link(after)}
            aria-label="After"
            className="flex size-8 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"
          >
            <ChevronRight className="size-4.5" />
          </Link>
        )}
      </div>

      <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3" data-money-in>
        {tiles.map((tile) => (
          <div key={tile.key} className="card flex items-center gap-3 px-4 py-3" data-money-tile={tile.key}>
            <span className={"flex size-11 shrink-0 items-center justify-center rounded-full " + tile.tone}>
              <tile.icon className="size-5" />
            </span>
            <div className="min-w-0">
              <dt className="text-xs font-semibold text-stone-600">{tile.label}</dt>
              <dd className="text-xl font-extrabold tracking-tight tabular-nums" data-money-value>
                {tile.value}
              </dd>
              <dd className="text-xs text-stone-500">{tile.hint}</dd>
            </div>
          </div>
        ))}
      </dl>

      {total.delivered > 0 && (
        <div className="card mt-3 px-4 py-3 text-sm" data-paid-bar>
          <p className="flex flex-wrap justify-between gap-2 text-xs font-semibold text-stone-600">
            <span>Of the money brought in</span>
            <span className="tabular-nums">
              {pct(total.paidMoney, total.brought)}% paid · {pct(total.waitingMoney, total.brought)}% still to come
            </span>
          </p>
          <span className="mt-1.5 flex h-2.5 overflow-hidden rounded-full bg-amber-200" aria-hidden>
            <span className="block h-full bg-emerald-500" style={{ width: `${pct(total.paidMoney, total.brought)}%` }} />
          </span>
        </div>
      )}

      {insights.length > 0 && (
        <section className="card mt-4 border-amber-100 bg-amber-50/50 px-4 py-3" data-insights>
          <h2 className="flex items-center gap-2 text-sm font-extrabold">
            <Lightbulb className="size-4 text-amber-600" /> Insights
          </h2>
          <ul className="mt-1.5 space-y-1 text-sm text-stone-700">
            {insights.map((text) => (
              <li key={text} data-insight className="flex gap-2">
                <span className="text-amber-500">•</span>
                {text}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-4" data-partners>
        <h2 className="mb-2 text-base font-extrabold">By delivery company and rider</h2>
        {rows.length === 0 ? (
          <p className="card px-4 py-6 text-center text-sm text-stone-500">
            No orders taken in {period.kind === "all" ? "all time" : period.label}.
          </p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="m-cards w-full text-sm tabular-nums">
              <thead className="border-b border-stone-200">
                <tr>
                  <th className="th">Delivered by</th>
                  <th className="th text-right">Orders</th>
                  <th className="th text-right whitespace-nowrap">Delivered and kept</th>
                  <th className="th text-right whitespace-nowrap">Cancelled / returned</th>
                  <th className="th text-right whitespace-nowrap">Not delivered yet</th>
                  <th className="th text-right whitespace-nowrap">Brought in</th>
                  <th className="th text-right">Paid</th>
                  <th className="th text-right whitespace-nowrap">Not paid yet</th>
                  <th className="th text-right whitespace-nowrap">Delivery costs</th>
                  <th className="th text-right whitespace-nowrap">Days to deliver</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {rows.map((row) => (
                  <tr key={row.key} data-partner={row.name} className="hover:bg-stone-50">
                    <td data-main className="td font-semibold">
                      {row.name}
                      <span className="block text-xs font-normal text-stone-500">
                        {row.kind === "company"
                          ? "Delivery company"
                          : row.kind === "rider"
                            ? "Our rider"
                            : "No delivery company or rider chosen"}
                      </span>
                    </td>
                    <td data-label="Orders" className="td text-right" data-partner-orders>
                      {row.orders}
                    </td>
                    <td data-label="Delivered and kept" className="td text-right" data-partner-delivered>
                      {row.delivered}
                      <span className="block text-xs text-stone-500">{pct(row.delivered, row.orders)}%</span>
                    </td>
                    <td data-label="Cancelled / returned" className="td text-right">
                      {row.cancelled + row.returned}
                      <span className="block text-xs text-stone-500">
                        {pct(row.cancelled + row.returned, row.orders)}%
                      </span>
                    </td>
                    <td data-label="Not delivered yet" className="td text-right">
                      {row.going}
                      {row.going > 0 && <span className="block text-xs text-stone-500">{row.sent} on the way</span>}
                    </td>
                    <td data-label="Brought in" className="td text-right font-bold whitespace-nowrap" data-partner-brought>
                      {money(row.brought)}
                    </td>
                    <td data-label="Paid" className="td text-right whitespace-nowrap text-emerald-700" data-partner-paid>
                      {money(row.paid_money)}
                      <span className="block text-xs text-stone-500">
                        {row.paid} {row.paid === 1 ? "order" : "orders"}
                      </span>
                    </td>
                    <td
                      data-label="Not paid yet"
                      className={
                        "td text-right whitespace-nowrap " +
                        (Number(row.waiting_money) >= 0.01 ? "font-semibold text-amber-700" : "text-stone-400")
                      }
                      data-partner-waiting
                    >
                      {money(row.waiting_money)}
                    </td>
                    <td data-label="Delivery costs" className="td text-right whitespace-nowrap">
                      {money(row.charges)}
                      {row.delivered > 0 && (
                        <span className="block text-xs text-stone-500">
                          {money(Number(row.charges) / row.delivered)} per order kept
                        </span>
                      )}
                    </td>
                    <td data-label="Days to deliver" className="td text-right whitespace-nowrap">
                      {row.days === null ? "—" : daysText(Number(row.days))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-stone-500">
          Counted by the day each order was taken. “Brought in” is what the customers paid for the
          orders that were delivered and kept. “Paid” means the money reached us: the delivery
          company&apos;s statement was paid, the rider handed the cash over, or the customer paid
          beforehand.
        </p>
      </section>

      <nav className="mt-5 grid gap-2 text-sm sm:grid-cols-2 xl:grid-cols-4" data-accounts-pages>
        {[
          ["/accounts/transactions", "Transactions", "What was spent, and what is still to pay"],
          ["/accounts/payouts", "Payouts", "Take money out of the company bank"],
          ["/accounts/receipts", "Delivery Receipts", "The companies' statements and what they owe"],
          ["/accounts/marketing", "Marketing Spend", "Spent on ads, product by product"],
        ].map(([href, label, hint]) => (
          <Link
            key={href}
            href={href}
            className="card flex items-center gap-3 px-4 py-3 hover:border-brand-200 hover:bg-brand-50/40"
          >
            <span className="min-w-0 flex-1">
              <span className="block font-bold">{label}</span>
              <span className="block text-xs text-stone-500">{hint}</span>
            </span>
            <ArrowRight className="size-4 shrink-0 text-stone-400" />
          </Link>
        ))}
      </nav>
    </>
  );
}

// "1.5 days", "6 hours".
function daysText(days: number) {
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24));
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const rounded = Math.round(days * 10) / 10;
  return `${rounded} ${rounded === 1 ? "day" : "days"}`;
}
