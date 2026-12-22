import { and, eq, isNull, or, sql } from "drizzle-orm";
import { Coins, PackageCheck, Shirt, Undo2 } from "lucide-react";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { actionDay, refusedParcel, stageOf } from "@/lib/delivery-status";
import { formatMoney } from "@/lib/format";
import { customerRefund, periodMoney, within } from "@/lib/order-amount";
import { backSince } from "@/lib/parcels-back";
import { pieceExchanged, pieceRefused, pieceReturned, pieceSent } from "@/lib/report-pieces";
import { rangeDays, type ReportRange } from "@/lib/report-range";
import { few, How, pct, ShareRow, SumLine, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// Everything that came back, or never got there: returns, parcels refused
// at the door, cancellations, exchanges. What happened in the period, what
// it cost, what became of the pieces, and which products come back most.
export async function ReturnsTab({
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
  const money = periodMoney(since, until);
  // Cancelled in the period, by the same days as the Delivery tab and the
  // Delivery Status page. (What it cost is money: on the day it happened,
  // as on the Overview.)
  const span = rangeDays(range, today);
  const day = sql`coalesce(${actionDay(timezone)}, (${orders.createdAt} at time zone ${timezone})::date)`;
  const cancelledIn = sql`(${orders.status} = 'cancelled'
    and ${span.since ? sql`${day} >= ${span.since}::date` : sql`true`}
    and ${span.until ? sql`${day} <= ${span.until}::date` : sql`true`})`;
  const madeIn = within(sql`${orders.createdAt}`, since, until);
  const takenIn = within(sql`o.created_at`, since, until);

  const [[events], [pieces], [awaited], [unsent], products] = await Promise.all([
    db
      .select({
        returnedAll: sql<number>`(count(*) filter (where ${money.returned} and ${orders.returnAmount} is null))::int`,
        returnedPart: sql<number>`(count(*) filter (where ${money.returned} and ${orders.returnAmount} is not null))::int`,
        refunds: sql<string>`coalesce(sum(${customerRefund}) filter (where ${money.returned}), 0)`,
        covered: sql<string>`coalesce(sum(${orders.returnFee}) filter (where ${money.returned}), 0)`,
        returnCharges: sql<string>`coalesce(sum(${orders.returnCharge}) filter (where ${money.returned}), 0)`,
        // The first trip of an order that came back was paid for too.
        firstTrips: sql<string>`coalesce(sum(${orders.deliveryCharge}) filter (where ${money.returned} and ${orders.returnAmount} is null), 0)`,
        refused: sql<number>`(count(*) filter (where ${cancelledIn} and ${refusedParcel}))::int`,
        opened: sql<number>`(count(*) filter (where ${cancelledIn} and ${stageOf} = 'opened'))::int`,
        // (With what a rider was paid for going to a door that refused, as on the Overview.)
        fees: sql<string>`coalesce(sum(coalesce(${orders.cancelFee}, 0) + coalesce(${orders.riderCancelPay}, 0)) filter (where ${money.cancelled}), 0)`,
        cancelledEarly: sql<number>`(count(*) filter (where ${cancelledIn} and not ${refusedParcel}))::int`,
        exchanges: sql<number>`(count(*) filter (where ${orders.exchangeOfId} is not null and ${orders.status} <> 'cancelled' and ${madeIn}))::int`,
      })
      .from(orders)
      .where(or(money.touched, madeIn, cancelledIn)),
    // Pieces received back in the period: put into stock, or thrown away. And
    // the ones that were marked as not coming back at all.
    db.execute<{
      stocked: number; stocked_cost: string; stocked_unknown: number;
      discarded: number; discarded_cost: string; discarded_unknown: number;
      lost: number; lost_cost: string; lost_unknown: number;
    }>(sql`
      select
        coalesce(sum(i.quantity) filter (where i.back_state = 'stock' and i.unit_cost is null), 0)::int as stocked_unknown,
        coalesce(sum(i.quantity) filter (where i.back_state = 'discarded' and i.unit_cost is null), 0)::int as discarded_unknown,
        coalesce(sum(i.quantity) filter (where i.back_state = 'stock'), 0)::int as stocked,
        coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'stock'), 0) as stocked_cost,
        coalesce(sum(i.quantity) filter (where i.back_state = 'discarded'), 0)::int as discarded,
        coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'discarded'), 0) as discarded_cost,
        coalesce(sum(i.quantity) filter (where i.back_state = 'none'), 0)::int as lost,
        coalesce(sum(i.quantity) filter (where i.back_state = 'none' and i.unit_cost is null), 0)::int as lost_unknown,
        coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'none'), 0) as lost_cost
      from order_items i
      join orders o on o.id = i.order_id
      where i.back_state in ('stock', 'discarded', 'none') and ${within(sql`i.back_at`, since, until)}
        -- (an order cancelled before it was sent out never left the shelf)
        and (o.dispatched_at is not null or o.status = 'returned')`),
    // Pieces on their way back right now, whatever the period: the ones
    // Delivery Status has under "Not returned yet". (The old pieces of an
    // exchange that has not arrived are still with the customer.)
    db.execute<{ units: number; cost: string; unknown: number; orders: number }>(sql`
      select coalesce(sum(i.quantity), 0)::int as units,
        coalesce(sum(i.quantity) filter (where i.unit_cost is null), 0)::int as unknown,
        coalesce(sum(i.quantity * i.unit_cost), 0) as cost,
        count(distinct coalesce(i.back_for, o.id))::int as orders
      from order_items i
      join orders o on o.id = i.order_id
      where i.back_state is null and ${backSince} is not null`),
    db
      .select({
        orders: sql<number>`count(*)::int`,
        money: sql<string>`coalesce(sum(${customerRefund}), 0)`,
      })
      .from(orders)
      .where(and(eq(orders.status, "returned"), isNull(orders.refundSentAt), sql`${customerRefund} > 0`)),
    // Which products come back, of the orders taken in the period.
    db.execute<{ id: string; name: string; sent: number; refused: number; returned: number; exchanged: number }>(sql`
      select p.id, p.name,
        coalesce(sum(i.quantity) filter (where ${pieceSent}), 0)::int as sent,
        coalesce(sum(i.quantity) filter (where ${pieceRefused}), 0)::int as refused,
        coalesce(sum(i.quantity) filter (where ${pieceReturned}), 0)::int as returned,
        coalesce(sum(i.quantity) filter (where ${pieceExchanged}), 0)::int as exchanged
      from order_items i
      join orders o on o.id = i.order_id
      join variants v on v.id = i.variant_id
      join products p on p.id = v.product_id
      where ${takenIn}
      group by p.id, p.name
      having coalesce(sum(i.quantity) filter (where ${pieceSent}), 0) > 0`),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  // Their worth at cost, saying how many have none recorded.
  const atCost = (cost: string, unknown: number) =>
    `${show(cost)} at cost${unknown > 0 ? ` (${few(unknown, "piece has", "pieces have")} no cost recorded)` : ""}`;
  const noCost = (unknown: number) => (unknown > 0 ? `. ${few(unknown, "piece has", "pieces have")} no cost recorded` : "");
  const returned = events.returnedAll + events.returnedPart;
  const cameBack = returned + events.refused;
  // What all of it cost: the trips paid for nothing, less what customers
  // covered, plus the goods that were thrown away or never came back.
  const cost =
    Number(events.returnCharges) -
    Number(events.covered) +
    Number(events.firstTrips) +
    Number(events.fees) +
    Number(pieces.discarded_cost) +
    Number(pieces.lost_cost);
  const happened = cameBack + events.cancelledEarly + events.exchanges;

  return (
    <div className="space-y-3" data-report-returns>
      <Tiles name="returns">
        <Tile name="returned" label="Parcels returned" value={String(returned)} note={`${events.returnedAll} whole, ${events.returnedPart} in part`} tone={returned > 0 ? "rose" : "plain"} href="/orders?status=returned" />
        <Tile name="refused" label="Refused at the door" value={String(events.refused)} note={`${events.opened} after opening the parcel`} tone={events.refused > 0 ? "rose" : "plain"} href="/orders?status=cancelled" />
        <Tile name="cancelled" label="Cancelled before it left" value={String(events.cancelledEarly)} note="no delivery was paid for" href="/orders?status=cancelled" />
        <Tile name="exchanges" label="Exchanges" value={String(events.exchanges)} note="replacement orders made" />
        <Tile name="refunds" label="Refunds to customers" value={show(events.refunds)} note={`${show(unsent.money)} still to send (${few(unsent.orders, "return", "returns")}, all time)`} tone="amber" href="/orders?status=returned" />
        <Tile name="cost" label="What it cost you" value={show(cost)} note="trips paid for nothing, and goods lost or thrown away" tone={cost > 0 ? "rose" : "plain"} />
      </Tiles>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Block title="What happened" subtitle={range.label} icon={<Undo2 />}>
          {happened === 0 ? (
            <p className="text-sm text-stone-500" data-returns-none>
              {Number(events.fees) >= 0.005
                ? "Nothing came back in this time. The charges beside are for parcels refused on another day: a charge counts on the day the order was cancelled here."
                : "Nothing came back and nothing was cancelled in this time."}
            </p>
          ) : (
            <ul className="space-y-2" data-back-kinds>
              <ShareRow name="returned" label="Returned" note="everything came back" count={events.returnedAll} of={happened} tone="bg-rose-500" />
              <ShareRow name="returned-part" label="Returned in part" note="some pieces came back" count={events.returnedPart} of={happened} tone="bg-orange-400" />
              <ShareRow name="refused" label="Refused at the door" note="sent out, not accepted" count={events.refused} of={happened} tone="bg-rose-500" />
              <ShareRow name="cancelled" label="Cancelled before it left" count={events.cancelledEarly} of={happened} tone="bg-stone-400" />
              <ShareRow name="exchanges" label="Exchanged" note="swapped for something else" count={events.exchanges} of={happened} tone="bg-violet-500" />
            </ul>
          )}
          <How>
            Counted on the day it happened: a return on the day it was made, a refused or cancelled
            one on the day the delivery company&apos;s file gives (or the day it was cancelled here), as on
            Delivery Status, an exchange on the day its order was taken. The parcels of
            exchanges are counted here too; the Orders tab and the Overview count customer orders only.
          </How>
        </Block>

        <Block title="What it cost" subtitle={range.label} icon={<Coins />}>
          <dl className="space-y-0.5" data-back-cost>
            <SumLine name="return-charges" label="Charges for returns" sub="Delivery companies and riders" value={show(events.returnCharges)} />
            <SumLine name="covered" label="Covered by the customers" sign="−" value={show(events.covered)} />
            <SumLine name="first-trips" label="First delivery of orders that came back whole" sign="+" value={show(events.firstTrips)} />
            <SumLine name="fees" label="Charges for refused parcels" sub="Delivery companies and riders" sign="+" value={show(events.fees)} />
            <SumLine name="discarded" label="Goods thrown away" sub={few(pieces.discarded, "piece", "pieces") + ", at what they cost you" + noCost(pieces.discarded_unknown)} sign="+" value={show(pieces.discarded_cost)} />
            {pieces.lost > 0 && (
              <SumLine name="lost" label="Goods that never came back" sub={few(pieces.lost, "piece", "pieces") + ", marked as not coming back" + noCost(pieces.lost_unknown)} sign="+" value={show(pieces.lost_cost)} />
            )}
            <SumLine name="total" label="Cost of what came back" strong={cost > 0 ? "bad" : "good"} value={show(cost)} />
          </dl>
          <How>
            Refunds are not a cost in themselves: they give back money that came in. They are taken
            off Income on the Overview. Charges for refused parcels count on the day the order was
            cancelled here, as on the Overview, which can be a day after the company&apos;s own.
          </How>
        </Block>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <Block title="The pieces that came back" icon={<PackageCheck />}>
          <dl className="space-y-2 text-sm" data-back-pieces>
            {[
              ["stocked", "Put back into stock", few(pieces.stocked, "piece", "pieces"), atCost(pieces.stocked_cost, pieces.stocked_unknown) + " · " + range.label],
              ["discarded", "Thrown away", few(pieces.discarded, "piece", "pieces"), atCost(pieces.discarded_cost, pieces.discarded_unknown) + " · " + range.label],
              ...(pieces.lost > 0
                ? [["lost", "Not coming back", few(pieces.lost, "piece", "pieces"), atCost(pieces.lost_cost, pieces.lost_unknown) + " · " + range.label]]
                : []),
              ["awaited", "Still on their way back", few(awaited.units, "piece", "pieces"), `${atCost(awaited.cost, awaited.unknown)} · ${few(awaited.orders, "parcel", "parcels")} · right now`],
            ].map(([key, label, value, note]) => (
              <div key={key} data-back-piece={key} className="rounded-lg bg-brand-50 px-3 py-2">
                <dt className="text-xs font-semibold text-stone-600">{label}</dt>
                <dd className="text-lg leading-tight font-extrabold tabular-nums">{value}</dd>
                <dd className="text-[11px] text-stone-500">{note}</dd>
              </div>
            ))}
          </dl>
        </Block>

        <Block title="Products that come back" subtitle={`Of the pieces sent on orders and exchanges taken · ${range.label}`} icon={<Shirt />} flush>
          <div className="px-4 pb-4">
            <SortTable
              name="back-products"
              by={5}
              empty="Nothing was sent out on orders taken in this time."
              columns={[
                { label: "Product" },
                { label: "Sent", align: "center", hint: "Pieces that left on orders and exchanges taken in this time" },
                { label: "Refused", align: "center", hint: "Not accepted at the door" },
                { label: "Returned", align: "center", hint: "Came back after delivery" },
                { label: "Exchanged", align: "center", hint: "Swapped for something else" },
                { label: "Came back", align: "center" },
                { label: "Back %", align: "center", hint: "Came back, of what was sent" },
              ]}
              rows={products.map((row) => {
                const back = row.refused + row.returned + row.exchanged;
                return {
                  key: row.id,
                  href: `/inventory/${row.id}`,
                  cells: [
                    { text: row.name, sort: row.name },
                    { text: String(row.sent), sort: row.sent },
                    { text: String(row.refused), sort: row.refused, tone: row.refused ? undefined : ("soft" as const) },
                    { text: String(row.returned), sort: row.returned, tone: row.returned ? undefined : ("soft" as const) },
                    { text: String(row.exchanged), sort: row.exchanged, tone: row.exchanged ? undefined : ("soft" as const) },
                    { text: String(back), sort: back, tone: back > 0 ? ("bad" as const) : ("soft" as const) },
                    { text: pct(back, row.sent), sort: row.sent > 0 ? back / row.sent : -1 },
                  ],
                };
              })}
            />
          </div>
        </Block>
      </div>
    </div>
  );
}
