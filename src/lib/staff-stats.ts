import "server-only";
import { type SQL, sql } from "drizzle-orm";
import { db } from "@/db";
import { countsAsSale, soldAmount } from "@/lib/order-amount";
import type { Role } from "@/lib/roles";

// One figure on a profile: in all, and so far this month. `money` figures
// are amounts; `note` is a line under it ("92% of finished orders").
export type WorkTile = {
  key: string;
  label: string;
  all: number;
  month: number | null;
  money?: boolean;
  note?: string;
};

type Row = Record<string, string | number | null>;

const n = (value: string | number | null | undefined) => Number(value ?? 0);
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "");

// What a member of the team did, as fits their role: an order taker's
// orders and sales, the logistics manager's parcels moved, a rider's
// deliveries and cash, an owner's payouts and payments.
//   monthStart: where this month starts (a timestamp), monthDay its first
//   day ("2026-12-01").
export async function staffStats(
  id: string,
  role: Role,
  monthStart: SQL,
  monthDay: string,
): Promise<WorkTile[]> {
  // How many orders they did something to, by the activity log (one per
  // order), in all and this month.
  const logged = (action: string, name: string) => sql`
    (select count(distinct coalesce(a.order_id::text, a.id::text)) from audit_log a
      where a.user_id = ${id} and a.action = ${action})::int as ${sql.raw(name)},
    (select count(distinct coalesce(a.order_id::text, a.id::text)) from audit_log a
      where a.user_id = ${id} and a.action = ${action} and a.at >= ${monthStart})::int as ${sql.raw(name + "_month")}`;
  const tile = (row: Row, key: string, label: string, extra: Partial<WorkTile> = {}): WorkTile => ({
    key,
    label,
    all: n(row[key]),
    month: row[key + "_month"] === undefined ? null : n(row[key + "_month"]),
    ...extra,
  });

  if (role === "rider") {
    const [row] = await db.execute<Row>(sql`
      select
        (select count(*) from orders o where o.rider_id = ${id} and o.delivered_at is not null)::int as delivered,
        (select count(*) from orders o where o.rider_id = ${id} and o.delivered_at >= ${monthStart})::int as delivered_month,
        (select count(*) from orders o where o.rider_id = ${id} and o.status = 'cancelled')::int as brought_back,
        (select count(*) from orders o where o.rider_id = ${id} and o.status = 'cancelled'
          and o.cancelled_at >= ${monthStart})::int as brought_back_month,
        (select coalesce(sum(o.rider_cash), 0) from orders o where o.rider_id = ${id} and o.delivered_at is not null) as cash,
        (select coalesce(sum(o.rider_cash), 0) from orders o where o.rider_id = ${id} and o.delivered_at >= ${monthStart}) as cash_month,
        (select coalesce(sum(g.amount), 0) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null) as handed,
        (select coalesce(sum(g.amount), 0) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null
          and g.day >= ${monthDay}::date) as handed_month,
        (select count(*) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null and g.amount >= 0)::int as trips,
        (select count(*) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null and g.amount >= 0
          and g.day >= ${monthDay}::date)::int as trips_month,
        (select coalesce(sum(g.commission), 0) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null) as earned,
        (select coalesce(sum(g.commission), 0) from rider_handovers g where g.rider_id = ${id} and g.confirmed_at is not null
          and g.day >= ${monthDay}::date) as earned_month,
        ${logged("order.rider_failed", "failed")},
        (select count(*) from orders o where o.rider_id = ${id} and o.delivered_at is null
          and o.status not in ('cancelled', 'returned', 'delivered'))::int as now
    `);
    const delivered = n(row.delivered);
    return [
      tile(row, "delivered", "Orders delivered", {
        note: pct(delivered, delivered + n(row.brought_back)) && `${pct(delivered, delivered + n(row.brought_back))} of their orders`,
      }),
      tile(row, "cash", "Cash collected", { money: true }),
      tile(row, "handed", "Cash handed over", { money: true }),
      tile(row, "earned", "Rider's pay earned", { money: true }),
      tile(row, "trips", "Trips settled"),
      tile(row, "failed", "Could not deliver"),
      tile(row, "brought_back", "Cancelled, brought back"),
      { key: "now", label: "With them now", all: n(row.now), month: null, note: "orders not delivered yet" },
    ];
  }

  if (role === "logistics") {
    const [row] = await db.execute<Row>(sql`
      select
        ${logged("order.packed", "packed")},
        ${logged("order.portal", "sent")},
        ${logged("order.dispatched", "dispatched")},
        ${logged("order.delivered", "delivered")},
        ${logged("order.rider_assigned", "riders")},
        ${logged("order.cancelled", "cancelled")},
        ${logged("orders.delivery_status_upload", "uploads")},
        ${logged("ticket.solved", "tickets")}
    `);
    return [
      tile(row, "packed", "Parcels packed"),
      tile(row, "sent", "Sent to the courier"),
      tile(row, "riders", "Given to riders"),
      tile(row, "dispatched", "Handed over"),
      tile(row, "delivered", "Marked delivered"),
      tile(row, "cancelled", "Orders cancelled"),
      tile(row, "uploads", "Status files uploaded"),
      tile(row, "tickets", "Tickets solved"),
    ];
  }

  // Orders they took, and what those sold.
  const taken = sql`
    (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null)::int as orders,
    (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null
      and o.created_at >= ${monthStart})::int as orders_month,
    (select coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0) from orders where orders.created_by = ${id}) as sales,
    (select coalesce(sum(${soldAmount}) filter (where ${countsAsSale}), 0) from orders where orders.created_by = ${id}
      and orders.created_at >= ${monthStart}) as sales_month`;

  if (role === "owner" || role === "admin") {
    const [row] = await db.execute<Row>(sql`
      select
        ${taken},
        (select coalesce(sum(d.amount), 0) from payout_draws d where d.by_id = ${id}) as payouts,
        (select coalesce(sum(d.amount), 0) from payout_draws d where d.by_id = ${id} and d.created_at >= ${monthStart}) as payouts_month,
        (select count(*) from payout_draws d where d.by_id = ${id})::int as payouts_count,
        (select coalesce(sum(t.amount), 0) from transactions t where t.direction = 'out'
          and coalesce(t.by_user_id, t.created_by) = ${id} and t.payout_id is null) as paid,
        (select coalesce(sum(t.amount), 0) from transactions t where t.direction = 'out'
          and coalesce(t.by_user_id, t.created_by) = ${id} and t.payout_id is null and t.created_at >= ${monthStart}) as paid_month,
        (select coalesce(sum(p.total_cost), 0) from stock_purchases p where p.created_by = ${id}) as stock,
        (select coalesce(sum(p.total_cost), 0) from stock_purchases p where p.created_by = ${id} and p.created_at >= ${monthStart}) as stock_month,
        ${logged("product.created", "products")},
        ${logged("ticket.solved", "tickets")}
    `);
    return [
      tile(row, "orders", "Orders taken"),
      tile(row, "sales", "Sales from their orders", { money: true }),
      tile(row, "payouts", "Payouts made", { money: true, note: `${n(row.payouts_count)} in all` }),
      tile(row, "paid", "Bills and costs paid", { money: true }),
      tile(row, "stock", "Stock bought", { money: true }),
      tile(row, "products", "Products added"),
      tile(row, "tickets", "Tickets solved"),
    ];
  }

  // Staff (and Customer Support): the orders they take and what becomes of them.
  const [row] = await db.execute<Row>(sql`
    select
      ${taken},
      (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null
        and o.status = 'delivered')::int as delivered,
      (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null
        and o.status = 'delivered' and o.created_at >= ${monthStart})::int as delivered_month,
      (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null
        and o.status in ('delivered', 'returned', 'cancelled'))::int as finished,
      (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is not null)::int as exchanges,
      (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is not null
        and o.created_at >= ${monthStart})::int as exchanges_month,
      ${logged("order.returned", "returns")},
      ${logged("order.cancelled", "cancelled")},
      ${logged("ticket.solved", "tickets")},
      (select count(distinct o.customer_id) from orders o where o.created_by = ${id})::int as customers,
      (select count(distinct o.customer_id) from orders o where o.created_by = ${id}
        and o.created_at >= ${monthStart})::int as customers_month
  `);
  const rate = pct(n(row.delivered), n(row.finished));
  return [
    tile(row, "orders", "Orders taken"),
    tile(row, "sales", "Sales from their orders", { money: true }),
    tile(row, "delivered", "Their orders delivered", { note: rate && `${rate} of finished orders` }),
    tile(row, "customers", "Customers served"),
    tile(row, "exchanges", "Exchanges created"),
    tile(row, "returns", "Returns created"),
    tile(row, "cancelled", "Orders cancelled"),
    tile(row, "tickets", "Tickets solved"),
  ];
}
