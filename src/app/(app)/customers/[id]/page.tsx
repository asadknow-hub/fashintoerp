import { desc, eq, sql } from "drizzle-orm";
import {
  Ban,
  CalendarClock,
  Coins,
  LifeBuoy,
  MapPin,
  MessageCircle,
  PackageCheck,
  Phone,
  Receipt,
  Repeat,
  ShoppingBag,
  ShoppingCart,
  Undo2,
  UserRound,
} from "lucide-react";
import { notFound } from "next/navigation";
import { BackButton } from "@/components/back-button";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { ExchangeInfo, OrderBadge } from "@/components/ui";
import { db } from "@/db";
import { customers, orders } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { formatDate, formatMoney, isUuid } from "@/lib/format";
import { countsAsSale, orderAmount, soldAmount } from "@/lib/order-amount";
import { builtAt, heldPage } from "@/lib/page-life";
import { NO_PRINT } from "@/lib/prints-look";
import { getPrefs } from "@/lib/settings";

// A number as WhatsApp wants it: with the country code, digits only. (A
// local number starting with 0 is taken to be of the Emirates.)
const forWhatsApp = (phone: string) => {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.startsWith("0") ? "971" + digits.slice(1) : digits;
};

// One customer: who they are, how they buy (orders, what became of them,
// what they spent), what they buy most, and every order.
export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  "use cache: private";
  heldPage();
  const [, { id }, { currency, timezone }] = await Promise.all([requireUser(), params, getPrefs()]);
  if (!isUuid(id)) notFound();

  const name = sql<string>`coalesce(${orders.trackingNumber}, '#' || ${orders.number})`;
  // The order of the row, written out in full inside the questions below
  // (where other tables have an id too).
  const oid = sql.raw('"orders"."id"');
  const ofId = sql.raw('"orders"."exchange_of_id"');
  const [[customer], [stats], list, favourites] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, id)),
    db
      .select({
        orders: sql<number>`count(*) filter (where ${orders.exchangeOfId} is null)::int`,
        delivered: sql<number>`count(*) filter (where ${orders.exchangeOfId} is null and ${orders.status} = 'delivered')::int`,
        returned: sql<number>`count(*) filter (where ${orders.status} = 'returned')::int`,
        cancelled: sql<number>`count(*) filter (where ${orders.status} = 'cancelled')::int`,
        exchanges: sql<number>`count(*) filter (where ${orders.exchangeOfId} is not null and ${orders.status} <> 'cancelled')::int`,
        open: sql<number>`count(*) filter (where ${orders.status} not in ('delivered', 'cancelled', 'returned'))::int`,
        sales: sql<number>`count(*) filter (where ${countsAsSale})::int`,
        spent: sql<string>`coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0)`,
        first: sql<Date | null>`min(${orders.createdAt})`,
        last: sql<Date | null>`max(${orders.createdAt})`,
        tickets: sql<number>`(select count(*) from tickets t where t.order_id in (select x.id from orders x where x.customer_id = ${id}))::int`,
      })
      .from(orders)
      .where(eq(orders.customerId, id)),
    db
      .select({
        id: orders.id,
        name,
        status: orders.status,
        createdAt: orders.createdAt,
        amount: orderAmount,
        exchangeOf: sql<string | null>`(
          select coalesce(x.tracking_number, '#' || x.number) from orders x where x.id = ${ofId}
        )`,
        exchangedWith: sql<string | null>`(
          select coalesce(x.tracking_number, '#' || x.number) from orders x
          where x.exchange_of_id = ${oid} and x.status <> 'cancelled' limit 1
        )`,
        pieces: sql<number>`(select coalesce(sum(i.quantity), 0) from order_items i where i.order_id = ${oid})::int`,
        items: sql<string>`(
          select string_agg(p.name || coalesce(' · ' || nullif(concat_ws(' / ', v.size, v.color, case when i.print = ${NO_PRINT} then 'no print' else i.print || ' print' end), ''), '')
            || case when i.quantity > 1 then ' × ' || i.quantity else '' end, ', ' order by i.id)
          from order_items i join variants v on v.id = i.variant_id join products p on p.id = v.product_id
          where i.order_id = ${oid}
        )`,
      })
      .from(orders)
      .where(eq(orders.customerId, id))
      .orderBy(desc(orders.createdAt))
      .limit(200),
    // What they buy most: pieces of each product, from orders that were not
    // cancelled.
    db.execute<{ id: string; name: string; pieces: number }>(sql`
      select p.id, p.name, sum(i.quantity)::int as pieces
      from order_items i
      join orders o on o.id = i.order_id
      join variants v on v.id = i.variant_id
      join products p on p.id = v.product_id
      where o.customer_id = ${id} and o.status <> 'cancelled'
      group by p.id, p.name
      order by pieces desc, p.name
      limit 5
    `),
  ]);
  if (!customer) notFound();

  const spent = Number(stats.spent);
  const finished = stats.delivered + stats.returned + stats.cancelled;
  const rate = finished > 0 ? Math.round((stats.delivered / finished) * 100) : null;
  const where = [customer.address, customer.area, customer.city, customer.country].filter(Boolean).join(", ");
  const phones = [customer.phone, customer.phone2].filter((one): one is string => Boolean(one));

  const tiles: { key: string; label: string; value: string; note?: string; icon: React.ReactNode; tone?: string }[] = [
    {
      key: "spent",
      label: "Spent",
      value: formatMoney(spent, currency),
      note: stats.sales > 0 ? `${formatMoney(spent / stats.sales, currency)} an order` : "Nothing bought yet",
      icon: <Coins />,
      tone: "border-brand-200 bg-brand-50",
    },
    {
      key: "orders",
      label: "Orders",
      // The orders they kept (cancelled and returned ones have tiles of their own).
      value: String(stats.sales),
      note: stats.open > 0 ? `${stats.open} on the way` : undefined,
      icon: <ShoppingCart />,
    },
    {
      key: "delivered",
      label: "Delivered",
      value: String(stats.delivered),
      note: rate === null ? undefined : `${rate}% of finished orders`,
      icon: <PackageCheck />,
    },
    { key: "returned", label: "Returned", value: String(stats.returned), icon: <Undo2 /> },
    { key: "cancelled", label: "Cancelled", value: String(stats.cancelled), icon: <Ban /> },
    { key: "exchanges", label: "Exchanges", value: String(stats.exchanges), icon: <Repeat /> },
    {
      key: "last",
      label: "Last order",
      value: stats.last ? formatDate(new Date(stats.last), timezone) : "—",
      note: stats.first ? `First on ${formatDate(new Date(stats.first), timezone)}` : undefined,
      icon: <CalendarClock />,
    },
    { key: "tickets", label: "Tickets", value: String(stats.tickets), icon: <LifeBuoy /> },
  ];

  return (
    <div className="space-y-4" data-customer>
      <Fresh at={builtAt()} />
      <div className="flex min-w-0 items-center gap-3">
        <BackButton href="/customers" label="Back to customers" />
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Customer</h1>
          <p className="text-sm text-stone-600">Who they are, how they buy, and every order.</p>
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        {/* ---------- Who they are ---------- */}
        <aside className="card min-w-0" data-customer-info>
          <div className="flex items-center gap-3 border-b border-stone-200 p-4">
            <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-brand-100 text-brand">
              <UserRound className="size-7" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-lg leading-tight font-bold" data-customer-name>
                {customer.name}
              </p>
              <p className="text-xs text-stone-500">Customer since {formatDate(customer.createdAt, timezone)}</p>
              {stats.sales > 1 && (
                <span className="mt-1 inline-block rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700" data-repeat>
                  Repeat customer
                </span>
              )}
            </div>
          </div>
          <ul className="space-y-3 p-4 text-sm">
            {phones.map((phone) => (
              <li key={phone} className="flex items-center gap-2" data-customer-phone>
                <Phone className="size-4 shrink-0 text-stone-400" />
                <a href={`tel:${phone}`} className="min-w-0 flex-1 truncate font-semibold tabular-nums hover:text-brand">
                  {phone}
                </a>
                <a
                  href={`https://wa.me/${forWhatsApp(phone)}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`WhatsApp ${phone}`}
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                >
                  <MessageCircle className="size-3.5" /> WhatsApp
                </a>
              </li>
            ))}
            {where && (
              <li className="flex items-start gap-2">
                <MapPin className="mt-0.5 size-4 shrink-0 text-stone-400" />
                <span className="min-w-0 break-words">{where}</span>
              </li>
            )}
            {customer.email && (
              <li className="truncate text-stone-600">{customer.email}</li>
            )}
            {customer.notes && (
              <li className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{customer.notes}</li>
            )}
          </ul>
          {favourites.length > 0 && (
            <div className="border-t border-stone-200 p-4" data-customer-favourites>
              <h2 className="mb-2 flex items-center gap-2 text-sm font-bold">
                <ShoppingBag className="size-4 text-brand" /> What they buy most
              </h2>
              <ul className="space-y-1.5 text-sm">
                {favourites.map((one) => (
                  <li key={one.id} className="flex items-center justify-between gap-2">
                    <Link href={`/inventory/${one.id}`} className="min-w-0 truncate hover:text-brand hover:underline">
                      {one.name}
                    </Link>
                    <span className="shrink-0 text-xs font-semibold text-stone-500 tabular-nums">
                      {one.pieces} {one.pieces === 1 ? "piece" : "pieces"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        <div className="min-w-0 space-y-4">
          {/* ---------- How they buy ---------- */}
          <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" data-customer-stats>
            {tiles.map((one) => (
              <div
                key={one.key}
                data-tile={one.key}
                className={
                  "flex min-w-0 flex-col gap-1 rounded-xl border px-3.5 py-3 " +
                  (one.tone ?? "border-stone-200 bg-white")
                }
              >
                <span className="text-brand [&>svg]:size-5">{one.icon}</span>
                <span className="text-xs text-stone-600">{one.label}</span>
                <b className="truncate text-lg leading-tight tabular-nums">{one.value}</b>
                {one.note && <span className="text-xs text-stone-500">{one.note}</span>}
              </div>
            ))}
          </section>

          {/* ---------- Every order ---------- */}
          <section className="card overflow-hidden" data-customer-orders>
            <header className="flex items-center gap-2.5 px-4 pt-4 pb-3">
              <Receipt className="size-[18px] text-brand" />
              <h2 className="text-sm font-bold">Orders</h2>
              <span className="text-xs text-stone-500">{list.length}</span>
            </header>
            {list.length === 0 ? (
              <p className="px-4 pb-5 text-sm text-stone-500">No orders yet.</p>
            ) : (
              <table className="m-cards w-full text-sm">
                <thead className="border-y border-stone-200 bg-stone-50">
                  <tr>
                    <th className="th">Order</th>
                    <th className="th">Date</th>
                    <th className="th">Items</th>
                    <th className="th">Status</th>
                    <th className="th text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {list.map((order) => (
                    <tr key={order.id} className="relative hover:bg-stone-50" data-customer-order={order.name}>
                      <td data-main className="td font-semibold whitespace-nowrap">
                        <Link
                          href={`/orders/${order.id}`}
                          className="text-brand after:absolute after:inset-0 hover:underline"
                        >
                          {order.name}
                        </Link>
                        {order.exchangeOf && <ExchangeInfo of={order.exchangeOf} />}
                      </td>
                      <td data-label="Date" className="td whitespace-nowrap text-stone-600">
                        {formatDate(order.createdAt, timezone)}
                      </td>
                      <td data-label="Items" className="td max-w-xs text-stone-600">
                        <span className="line-clamp-2">{order.items ?? "—"}</span>
                      </td>
                      <td data-label="Status" className="td">
                        <OrderBadge status={order.status} exchanged={order.exchangedWith !== null} />
                      </td>
                      <td data-label="Amount" className="td text-right font-semibold whitespace-nowrap tabular-nums">
                        {formatMoney(order.amount, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
