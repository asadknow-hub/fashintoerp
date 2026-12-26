import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

// A "pulse" is a short mark of what a screen shows right now. The screen
// asks for it every few seconds (one small question to the database); only
// when it differs from the mark the screen was built with is the screen
// itself fetched again. So a screen left open follows what other people do
// within seconds, without being reloaded over and over. See <Live>.

const one = async (query: ReturnType<typeof sql>) => {
  const [row] = await db.execute<{ stamp: string }>(query);
  return row?.stamp ?? "";
};

// A rider's own screen: their orders and the cash they handed over. (With
// where each order goes, to whom and what is in it: a corrected address or
// a changed size reaches the screen at the next beat, not minutes later.)
export const riderPulse = (riderId: string) =>
  one(sql`
    select md5(
      coalesce((
        select string_agg(
          o.id::text || o.status || o.cod_amount::text || coalesce(o.rider_cash::text, '')
            || coalesce(o.rider_short_at::text, '') || coalesce(o.rider_failed_at::text, '') || coalesce(o.instruction, '') || coalesce(o.delivery_time, '')
            || coalesce(o.rider_scheduled_for::text, '') || (o.rider_messaged_at is not null)::text
            || (o.rider_messaged2_at is not null)::text || coalesce(o.rider_sort::text, '')
            || (o.starred_at is not null)::text || coalesce(o.rider_escalated_at::text, '') || coalesce(o.pin_location, '')
            || (select count(*)::text from order_notes n where n.order_id = o.id and n.for_rider)
            || coalesce(o.city, '') || coalesce(o.area, '') || coalesce(o.street, '') || coalesce(o.phone2, '')
            || coalesce((select c.name || coalesce(c.phone, '') from customers c where c.id = o.customer_id), '')
            || coalesce((select string_agg(i.variant_id::text || ':' || i.quantity::text || coalesce(i.print, ''), ';' order by i.id) from order_items i where i.order_id = o.id), ''),
          ',' order by o.id)
        from orders o
        where o.rider_id = ${riderId}
          and (o.status in ('confirmed', 'packed', 'shipped')
            or coalesce(o.delivered_at, o.cancelled_at, o.created_at) > now() - interval '36 hours')
      ), '')
      || '|' || (
        select count(*)::text || ':' || coalesce(sum(h.amount), 0)::text || ':' || count(h.confirmed_at)::text
        from rider_handovers h where h.rider_id = ${riderId}
      )
    ) as stamp`);

// The office's Riders page: every order with a rider, the cash, the handovers.
export const ridersPulse = () =>
  one(sql`
    select md5(
      coalesce((
        select string_agg(
          o.id::text || o.status || o.rider_id::text || coalesce(o.rider_failed_at::text, '')
            || coalesce(o.rider_scheduled_for::text, '') || coalesce(o.rider_escalated_at::text, '') || coalesce(o.pin_location, '')
            || (select count(*)::text from order_notes n where n.order_id = o.id and n.for_rider),
          ',' order by o.id)
        from orders o
        where o.rider_id is not null and o.status in ('confirmed', 'packed', 'shipped')
      ), '')
      || '|' || (
        select count(*)::text || ':' || coalesce(sum(o.rider_cash), 0)::text || ':' || coalesce(sum(o.cod_amount), 0)::text
          || ':' || count(o.rider_short_at)::text
        from orders o where o.rider_id is not null and o.status = 'delivered'
      )
      || '|' || (
        select count(*)::text || ':' || coalesce(sum(h.amount), 0)::text || ':' || count(h.confirmed_at)::text
        from rider_handovers h
      )
      || '|' || (select count(*)::text || ':' || count(*) filter (where u.active)::text from users u where u.role = 'rider')
    ) as stamp`);

// The order board: every order still on its way, and how many were delivered.
export const boardPulse = () =>
  one(sql`
    select md5(
      coalesce((
        select string_agg(
          o.id::text || o.status || coalesce(o.rider_id::text, o.delivery_company_id::text, '')
            || (o.rider_failed_at is not null)::text || (o.awb_exported_at is not null)::text
            || o.cod_amount::text || coalesce(o.instruction, '') || coalesce(o.delivery_time, '') || coalesce(o.rider_scheduled_for::text, '')
            || (o.packed_at is not null)::text || (o.pack_hold_at is not null)::text
            || coalesce(o.own_awb_at::text, '') || coalesce(o.gift_note, '') || coalesce(o.gift_size, '')
            || (o.starred_at is not null)::text
            || (exists (select 1 from shopify_order_links l where l.order_id = o.id and l.cancelled_at is not null))::text
            || coalesce(o.city, '') || coalesce(o.area, '') || coalesce(o.street, '') || coalesce(o.phone2, '')
            || coalesce((select c.name || coalesce(c.phone, '') from customers c where c.id = o.customer_id), '')
            || coalesce((select string_agg(i.variant_id::text || ':' || i.quantity::text || coalesce(i.print, ''), ';' order by i.id) from order_items i where i.order_id = o.id), ''),
          ',' order by o.id)
        from orders o
        where o.status in ('new', 'confirmed', 'packed', 'shipped')
      ), '')
      || '|' || (select count(*)::text from orders o where o.status = 'delivered' and o.delivered_at > now() - interval '7 days')
    ) as stamp`);

// The map of the Riders page: where each rider is, and the orders that are
// with riders now.
export const ridersMapPulse = () =>
  one(sql`
    select md5(
      coalesce((
        select string_agg(p.rider_id::text || p.at::text, ',' order by p.rider_id) from rider_places p
      ), '')
      || '|' || coalesce((
        select string_agg(
          o.id::text || o.status || o.rider_id::text || coalesce(o.rider_failed_at::text, '')
            || coalesce(o.city, '') || coalesce(o.area, ''),
          ',' order by o.id)
        from orders o
        where o.rider_id is not null and o.status in ('confirmed', 'packed', 'shipped')
      ), '')
      || '|' || (select count(*)::text || ':' || count(*) filter (where u.active)::text from users u where u.role = 'rider')
    ) as stamp`);
