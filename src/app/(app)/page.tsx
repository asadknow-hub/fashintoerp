import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { Check, ClipboardCheck, Package, TrendingUp, TriangleAlert, Truck } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import {
  Badge,
  Block,
  OrderBadge,
  PageHeader,
  stockTone,
} from "@/components/ui";
import { db } from "@/db";
import {
  customers,
  orders,
  products,
  settings,
  users,
  variants,
} from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { formatDate, formatMoney, orderName, variantLabel } from "@/lib/format";
import { countsAsSale, periodStart, soldAmount } from "@/lib/order-amount";
import { LATE_MONEY_DAYS, LATE_PARCEL_DAYS, lateOwed, parcelsNotBack } from "@/lib/receipts";
import { getPrefs } from "@/lib/settings";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";
import { InstallApp } from "@/components/install-app";
import { dutyLabels } from "@/lib/duties";

export default async function DashboardPage() {
  "use cache: private";
  heldPage();
  const [user, { currency, timezone }] = await Promise.all([requireUser(), getPrefs()]);

  const owner = user.role !== "staff";
  const [[sales], [toShip], [onHand], lowStock, recentOrders, [care], notBack] = await Promise.all([
    db
      .select({
        total: sql<string>`coalesce(sum(${soldAmount}), 0)`,
        count: sql<number>`count(*)::int`,
      })
      .from(orders)
      .where(
        // Today and the six days before it, in the business's time zone.
        and(sql`${orders.createdAt} >= ${periodStart(7, timezone)}`, countsAsSale),
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .where(inArray(orders.status, ["new", "confirmed", "packed"])),
    db
      .select({ units: sql<number>`coalesce(sum(greatest(${variants.stock}, 0)), 0)::int` })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(eq(products.archived, false)),
    db
      .select({
        id: variants.id,
        productId: products.id,
        name: products.name,
        size: variants.size,
        color: variants.color,
        stock: variants.stock,
        lowStockAt: variants.lowStockAt,
      })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(
        and(eq(products.archived, false), lte(variants.stock, variants.lowStockAt)),
      )
      .orderBy(asc(variants.stock))
      .limit(8),
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        exchanged: sql<boolean>`exists (
          select 1 from orders x where x.exchange_of_id = ${orders.id} and x.status <> 'cancelled'
        )`,
        status: orders.status,
        payment: orders.payment,
        codAmount: orders.codAmount,
        createdAt: orders.createdAt,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .orderBy(desc(orders.createdAt))
      .limit(8),
    // Housekeeping an owner should not forget.
    db
      .select({
        // The system saves a copy by itself every day; an owner is only told
        // when that has stopped and they have not downloaded one either.
        backupDue: sql<boolean>`(select (${settings.lastBackupAt} is null or ${settings.lastBackupAt} < now() - interval '7 days') and (${settings.lastAutoBackupAt} is null or ${settings.lastAutoBackupAt} < now() - interval '3 days') from ${settings} limit 1)`,
        hasData: sql<boolean>`exists (select 1 from ${products})`,
        hasCode: sql<boolean>`${users.recoveryHash} is not null`,
        duties: users.duties,
        problems: sql<number>`(select count(*)::int from error_log where at > now() - interval '24 hours')`,
        // Delivery money that needs chasing (Owners and the System Admin).
        lateOrders: owner
          ? sql<number>`(select count(*)::int from ${orders} where ${lateOwed})`
          : sql<number>`0`,
        lateStatements: owner
          ? sql<number>`(select count(*)::int from delivery_receipts where accepted_at is not null and received_at is null and accepted_at < now() - interval '${sql.raw(String(LATE_MONEY_DAYS))} days')`
          : sql<number>`0`,
        shortStatements: owner
          ? sql<number>`(select count(*)::int from delivery_receipts where received_at is not null and received_amount is not null and stated_total - received_amount > 0.005)`
          : sql<number>`0`,
        claims: owner
          ? sql<string>`(select coalesce(sum(l.claim), 0) from delivery_receipt_lines l join delivery_receipts r on r.id = l.receipt_id where r.accepted_at is not null and l.outcome in ('check', 'missing') and l.sorted_at is null)`
          : sql<string>`'0'`,
      })
      .from(users)
      .where(eq(users.id, user.id)),
    owner ? parcelsNotBack() : Promise.resolve([]),
  ]);
  const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const moneyAlerts = care
    ? [
        care.lateOrders > 0
          ? `${few(care.lateOrders, "order was", "orders were")} delivered over ${LATE_MONEY_DAYS} days ago and the delivery company has still not paid for ${care.lateOrders === 1 ? "it" : "them"}.`
          : null,
        care.lateStatements > 0
          ? `${few(care.lateStatements, "statement was", "statements were")} accepted over ${LATE_MONEY_DAYS} days ago and the money is still not in.`
          : null,
        care.shortStatements > 0
          ? `${few(care.shortStatements, "statement was", "statements were")} paid short of ${care.shortStatements === 1 ? "its" : "their"} total.`
          : null,
        Number(care.claims) > 0
          ? `${formatMoney(care.claims, currency)} is still to be claimed back from the delivery company.`
          : null,
        notBack.length > 0
          ? `${few(notBack.length, "parcel", "parcels")} sent back over ${LATE_PARCEL_DAYS} days ago ${notBack.length === 1 ? "has" : "have"} not arrived.`
          : null,
      ].filter((text) => text !== null)
    : [];
  const reminders =
    user.role !== "staff"
      ? [
          care?.backupDue && care.hasData
            ? "No safety copy of your data was saved in the last 3 days. Download one in Settings."
            : null,
          care && !care.hasCode
            ? "You have no recovery code, so a forgotten password could lock you out."
            : null,
          // Only the System Admin is told that something broke.
          user.role === "admin" && care && care.problems > 0
            ? `Something went wrong ${care.problems === 1 ? "once" : `${care.problems} times`} in the last 24 hours. See Activity Log → Problems.`
            : null,
        ].filter((text) => text !== null)
      : [];

  // What this person was asked to look after (ticked on their Staff page).
  const myDuties = dutyLabels(care?.duties ?? []);

  const stats = [
    // What the orders brought in is for Owners and the System Admin; staff
    // see how many were taken.
    {
      label: user.role === "staff" ? "Orders, last 7 days" : "Sales, last 7 days",
      value: user.role === "staff" ? String(sales.count) : formatMoney(sales.total, currency),
      note:
        user.role === "staff"
          ? "Taken in the last 7 days"
          : sales.count === 1
            ? "1 order"
            : `${sales.count} orders`,
      href: "/orders",
      icon: TrendingUp,
      tone: "bg-brand-50 border-brand-100",
      iconTone: "bg-brand-100 text-brand",
    },
    {
      label: "Orders to send out",
      value: String(toShip.count),
      note: "New or in the delivery portal",
      href: "/orders?status=open",
      icon: Truck,
      tone: "bg-rose-50 border-rose-100",
      iconTone: "bg-rose-100 text-rose-600",
    },
    {
      label: "Stock on hand",
      value: `${onHand.units} units`,
      note: "Across all products",
      href: "/inventory",
      icon: Package,
      tone: "bg-emerald-50 border-emerald-100",
      iconTone: "bg-emerald-100 text-emerald-600",
    },
    {
      label: "Low stock items",
      value: lowStock.length >= 8 ? "8+" : String(lowStock.length),
      note: "At or below alert level",
      href: "/inventory?view=low",
      icon: TriangleAlert,
      tone: "bg-amber-50 border-amber-100",
      iconTone: "bg-amber-100 text-amber-600",
    },
  ];

  const row = "flex items-center gap-2 px-4 py-2 text-sm hover:bg-stone-50";

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader title={`Hello, ${user.name.split(" ")[0]}`} subtitle="Today at a glance." />
      {/* On a phone only, until it is installed or waved away. */}
      <InstallApp banner />

      {moneyAlerts.length > 0 && (
        <div
          data-money-alerts
          className="card mb-3 space-y-0.5 border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900"
        >
          {moneyAlerts.map((text) => (
            <p key={text}>{text}</p>
          ))}
          <Link href="/accounts/receipts" className="inline-block font-semibold underline">
            Open Delivery Receipts
          </Link>
        </div>
      )}

      {reminders.length > 0 && (
        <div
          data-reminders
          className="card mb-3 space-y-0.5 border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {reminders.map((text) => (
            <p key={text}>{text}</p>
          ))}
          <Link href="/settings" className="inline-block font-semibold underline">
            Fix this in Settings
          </Link>
        </div>
      )}

      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <Link
            key={stat.label}
            href={stat.href}
            className={"flex items-center gap-3 rounded-xl border px-4 py-3 hover:shadow-sm " + stat.tone}
          >
            <span className={"flex size-10 shrink-0 items-center justify-center rounded-lg " + stat.iconTone}>
              <stat.icon className="size-5" strokeWidth={1.9} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-medium text-stone-600">{stat.label}</span>
              <span className="block text-base leading-tight font-extrabold tabular-nums">
                {stat.value}
              </span>
              <span className="block truncate text-[11px] text-stone-500">{stat.note}</span>
            </span>
          </Link>
        ))}
      </div>

      {(user.role === "staff" || myDuties.length > 0) && (
        <section className="card mb-3" data-my-duties>
          <header className="flex items-center gap-2 px-4 pt-3 pb-2">
            <ClipboardCheck className="size-5 text-brand" strokeWidth={1.9} />
            <h2 className="text-sm font-bold">Duties assigned to me</h2>
          </header>
          {myDuties.length > 0 ? (
            <ul className="flex flex-wrap gap-2 px-4 pb-3.5">
              {myDuties.map((duty) => (
                <li
                  key={duty}
                  className="flex items-center gap-1.5 rounded-full border border-brand-100 bg-brand-50 px-3 py-1.5 text-sm font-semibold"
                >
                  <Check className="size-4 text-brand" strokeWidth={2.4} />
                  {duty}
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 pb-3.5 text-sm text-stone-500">
              No duties have been assigned to you yet.
            </p>
          )}
        </section>
      )}

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Block
          title="Recent orders"
          icon={<TrendingUp />}
          flush
          aside={
            <Link href="/orders/new" className="text-xs font-semibold underline">
              Create Order
            </Link>
          }
        >
          <div className="divide-y divide-stone-100">
            {recentOrders.length === 0 && (
              <p className="px-3 py-2 text-sm text-stone-500">No orders yet.</p>
            )}
            {recentOrders.map((order) => (
              <Link key={order.id} href={`/orders/${order.id}`} className={row}>
                <span className="font-semibold tabular-nums">
                  {orderName(order.ref, order.number)}
                </span>
                <span className="min-w-0 flex-1 truncate text-stone-600">
                  {order.customer} · {formatDate(order.createdAt, timezone)}
                </span>
                <OrderBadge status={order.status} exchanged={order.exchanged} />
                <span className="text-right tabular-nums">
                  {order.payment === "cod" ? formatMoney(order.codAmount, currency) : "Paid"}
                </span>
              </Link>
            ))}
          </div>
        </Block>

        <Block title="Running low" icon={<TriangleAlert />} flush>
          <div className="divide-y divide-stone-100">
            {lowStock.length === 0 && (
              <p className="px-3 py-2 text-sm text-stone-500">Nothing is running low.</p>
            )}
            {lowStock.map((item) => (
              <Link key={item.id} href={`/inventory/${item.productId}`} className={row}>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{item.name}</span>
                  <span className="text-stone-500"> · {variantLabel(item)}</span>
                </span>
                <Badge tone={stockTone(item.stock, item.lowStockAt)}>
                  {item.stock < 0 ? `${-item.stock} sold beyond stock` : `${item.stock} left`}
                </Badge>
              </Link>
            ))}
          </div>
        </Block>
      </div>
    </>
  );
}
