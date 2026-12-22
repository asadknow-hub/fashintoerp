import { sql } from "drizzle-orm";
import { Layers, Palette, Ruler, Shirt } from "lucide-react";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { formatMoney } from "@/lib/format";
import { itemShares, within } from "@/lib/order-amount";
import { pieceExchanged, pieceRefused, pieceReturned, pieceSent } from "@/lib/report-pieces";
import type { ReportRange } from "@/lib/report-range";
import { few, How, pct, ShareRow, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// Every product in the period: how much of it sold and in how many orders,
// what that brought in, what those pieces cost, what is left as profit, how
// much of what was sent came back, and how long the stock will last.
export async function ProductsTab({ range, currency }: { range: ReportRange; currency: string }) {
  const saleIn = within(sql`s.created_at`, range.since, range.until);
  const takenIn = within(sql`o.created_at`, range.since, range.until);

  const [sold, fate, stock, bySize, byColor, [life], [stands]] = await Promise.all([
    // What stayed sold, by product: pieces, sales, their share of the money
    // and what the pieces cost when the order was taken.
    db.execute<{
      id: string;
      units: number;
      orders: number;
      revenue: string;
      cost: string;
      unknown: number;
    }>(sql`
      select v.product_id as id,
        sum(s.quantity)::int as units,
        count(distinct s.root)::int as orders,
        coalesce(sum(s.share), 0) as revenue,
        coalesce(sum(s.quantity * s.unit_cost), 0) as cost,
        coalesce(sum(s.quantity) filter (where s.unit_cost is null), 0)::int as unknown
      from (${itemShares}) s
      join variants v on v.id = s.variant_id
      where s.counts and ${saleIn}
      group by v.product_id`),
    // What became of the pieces of the orders taken in the period.
    db.execute<{ id: string; sent: number; refused: number; returned: number; exchanged: number }>(sql`
      select v.product_id as id,
        coalesce(sum(i.quantity) filter (where ${pieceSent}), 0)::int as sent,
        coalesce(sum(i.quantity) filter (where ${pieceRefused}), 0)::int as refused,
        coalesce(sum(i.quantity) filter (where ${pieceReturned}), 0)::int as returned,
        coalesce(sum(i.quantity) filter (where ${pieceExchanged}), 0)::int as exchanged
      from order_items i
      join orders o on o.id = i.order_id
      join variants v on v.id = i.variant_id
      where ${takenIn}
      group by v.product_id`),
    db.execute<{ id: string; name: string; category: string | null; archived: boolean; units: number; cost: string }>(sql`
      select p.id, p.name, p.category, p.archived,
        coalesce(sum(greatest(v.stock, 0)), 0)::int as units,
        coalesce(sum(greatest(v.stock, 0) * v.cost), 0) as cost
      from products p
      left join variants v on v.product_id = p.id
      group by p.id
      order by p.name`),
    db.execute<{ name: string; units: number }>(sql`
      select coalesce(nullif(trim(v.size), ''), 'One size') as name, sum(s.quantity)::int as units
      from (${itemShares}) s
      join variants v on v.id = s.variant_id
      where s.counts and ${saleIn}
      group by 1 order by 2 desc limit 10`),
    db.execute<{ name: string; units: number }>(sql`
      select coalesce(nullif(trim(v.color), ''), 'No color') as name, sum(s.quantity)::int as units
      from (${itemShares}) s
      join variants v on v.id = s.variant_id
      where s.counts and ${saleIn}
      group by 1 order by 2 desc limit 10`),
    // How many days of selling this is: from the first day of the period (or
    // the first order, when that came later) to its last day, or to now.
    db.execute<{ days: number }>(sql`
      select greatest(1, ceil(extract(epoch from (
        least(now(), ${range.until ?? sql`now()`}) - greatest(coalesce(min(created_at), now()), ${range.since ?? sql`min(created_at)`})
      )) / 86400))::int as days
      from orders`),
    // The orders those sales are. (One with three products is a sale of each.)
    db.execute<{ orders: number }>(sql`
      select count(distinct s.root)::int as orders from (${itemShares}) s where s.counts and ${saleIn}`),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  const days = life.days;
  const rows = stock
    .map((product) => {
      const sale = sold.find((row) => row.id === product.id);
      const went = fate.find((row) => row.id === product.id);
      const units = sale?.units ?? 0;
      const revenue = Number(sale?.revenue ?? 0);
      const cost = Number(sale?.cost ?? 0);
      const sent = went?.sent ?? 0;
      const back = (went?.refused ?? 0) + (went?.returned ?? 0) + (went?.exchanged ?? 0);
      // How long the stock lasts at the pace of the period.
      const cover = units > 0 ? (product.units * days) / units : null;
      return {
        ...product,
        units,
        orders: sale?.orders ?? 0,
        revenue,
        cost,
        unknown: sale?.unknown ?? 0,
        profit: revenue - cost,
        sent,
        back,
        refused: went?.refused ?? 0,
        returned: went?.returned ?? 0,
        exchanged: went?.exchanged ?? 0,
        archived: product.archived,
        stock: product.units,
        stockCost: Number(product.cost),
        cover,
      };
    })
    .filter((row) => row.units > 0 || row.sent > 0 || (row.stock > 0 && !row.archived));
  const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const total = {
    units: sum((row) => row.units),
    orders: stands.orders,
    revenue: sum((row) => row.revenue),
    cost: sum((row) => row.cost),
    unknown: sum((row) => row.unknown),
    sent: sum((row) => row.sent),
    back: sum((row) => row.back),
    refused: sum((row) => row.refused),
    returned: sum((row) => row.returned),
    exchanged: sum((row) => row.exchanged),
    // (As the tile above: an archived product is not on sale any more.)
    stock: sum((row) => (row.archived ? 0 : row.stock)),
  };
  const lasts = (row: (typeof rows)[number]) =>
    row.stock === 0
      ? row.units > 0
        ? { text: "Sold out", sort: 0, tone: "bad" as const }
        : { text: "—", sort: 999_999, tone: "soft" as const }
      : row.cover === null
        ? { text: "Not selling", sort: 999_998, tone: "soft" as const }
        : row.cover < 1
          ? { text: "Under a day", sort: row.cover, tone: "bad" as const }
          : { text: few(Math.round(row.cover), "day", "days"), sort: row.cover, tone: row.cover <= 7 ? ("bad" as const) : undefined };
  // None of the pieces it sold has a cost recorded.
  const noCost = (row: (typeof rows)[number]) => row.units > 0 && row.unknown >= row.units;
  // By category, when the products are sorted into more than one.
  const categories = [...new Set(rows.map((row) => row.category ?? ""))];
  const byCategory = categories
    .map((category) => {
      const inIt = rows.filter((row) => (row.category ?? "") === category);
      const add = (pick: (row: (typeof rows)[number]) => number) => inIt.reduce((all, row) => all + pick(row), 0);
      return { category: category || "No category", units: add((row) => row.units), revenue: add((row) => row.revenue), profit: add((row) => row.profit), unknown: add((row) => row.unknown) };
    })
    .filter((row) => row.units > 0);

  return (
    <div className="space-y-3" data-report-products>
      <Tiles name="products">
        <Tile name="units" label="Pieces sold" value={String(total.units)} note={`on ${few(total.orders, "order", "orders")}`} tone="brand" />
        <Tile name="revenue" label="They brought in" value={show(total.revenue)} note="their share of what customers paid" tone="green" />
        <Tile
          name="cost"
          label="They cost you"
          value={show(total.cost)}
          note={total.unknown > 0 ? `${total.unknown} pieces have no cost recorded` : "at the cost when each order was taken"}
        />
        <Tile
          name="profit"
          label="Profit on the goods"
          value={show(total.revenue - total.cost)}
          note={
            total.unknown > 0
              ? `${pct(total.revenue - total.cost, total.revenue)} of what they brought in. Too high: those ${few(total.unknown, "piece", "pieces")} count as free`
              : `${pct(total.revenue - total.cost, total.revenue)} of what they brought in`
          }
          tone="amber"
        />
        <Tile name="sent" label="Pieces sent out" value={String(total.sent)} note="on orders and exchanges taken in this time" />
        <Tile
          name="back"
          label="Pieces that came back"
          value={String(total.back)}
          note={`${pct(total.back, total.sent)} of what was sent`}
          tone={total.back > 0 ? "rose" : "plain"}
        />
      </Tiles>

      <Block title="Every product" subtitle={`${range.label} · click a heading to sort`} icon={<Shirt />} flush>
        <div className="px-4 pb-4">
          <SortTable
            name="products"
            by={3}
            empty="Nothing was sold or sent in this time."
            columns={[
              { label: "Product" },
              { label: "Orders", align: "center", hint: "Orders that sold it and still stand. One with two products counts for each, and once in the total." },
              { label: "Sold", align: "center", hint: "Pieces customers kept" },
              { label: "Brought in", align: "right", hint: "Its share of what customers pay" },
              { label: "Cost", align: "right", hint: "What those pieces cost you" },
              { label: "Profit", align: "right", hint: "Brought in, less cost. Before delivery charges." },
              { label: "Margin", align: "center", hint: "Profit as a share of what it brought in" },
              { label: "Sent", align: "center", hint: "Pieces that left on orders and exchanges taken in this time" },
              { label: "Came back", align: "center", hint: "Refused at the door, returned, or exchanged" },
              { label: "Back %", align: "center", hint: "Came back, of what was sent" },
              { label: "In stock now", align: "center", hint: "Today, whatever the dates" },
              { label: "Lasts", align: "center", hint: "How long the stock lasts at this pace" },
            ]}
            rows={rows.map((row) => ({
              key: row.id,
              href: `/inventory/${row.id}`,
              cells: [
                { text: row.archived ? `${row.name} (archived)` : row.name, sort: row.name },
                { text: String(row.orders), sort: row.orders },
                { text: String(row.units), sort: row.units },
                { text: show(row.revenue), sort: row.revenue },
                { text: noCost(row) ? "not recorded" : show(row.cost), sort: row.cost, tone: row.unknown > 0 ? ("soft" as const) : undefined },
                // (With no cost at all there is no profit to speak of.)
                noCost(row)
                  ? { text: "not known", sort: -999_999_999, tone: "soft" as const }
                  : { text: show(row.profit), sort: row.profit, tone: row.profit < 0 ? ("bad" as const) : row.unknown > 0 ? ("soft" as const) : undefined },
                noCost(row)
                  ? { text: "—", sort: -9, tone: "soft" as const }
                  : { text: pct(row.profit, row.revenue), sort: row.revenue > 0 ? row.profit / row.revenue : -9, tone: row.unknown > 0 ? ("soft" as const) : undefined },
                { text: String(row.sent), sort: row.sent },
                {
                  text: row.back > 0 ? `${row.back}` : "0",
                  sort: row.back,
                  tone: row.back > 0 ? ("bad" as const) : ("soft" as const),
                },
                { text: pct(row.back, row.sent), sort: row.sent > 0 ? row.back / row.sent : -1 },
                // (Pieces of an archived product are not on sale: not in the total either.)
                row.archived
                  ? { text: "—", sort: -1, tone: "soft" as const }
                  : { text: String(row.stock), sort: row.stock, tone: row.stock === 0 ? ("bad" as const) : undefined },
                row.archived ? { text: "—", sort: 999_999, tone: "soft" as const } : lasts(row),
              ],
            }))}
            foot={[
              "All products",
              String(total.orders),
              String(total.units),
              show(total.revenue),
              show(total.cost),
              show(total.revenue - total.cost),
              pct(total.revenue - total.cost, total.revenue),
              String(total.sent),
              String(total.back),
              pct(total.back, total.sent),
              String(total.stock),
              "",
            ]}
          />
          <How>
            &quot;Sold&quot; counts every order that stands (not cancelled or returned), dated by the
            day it was taken, so it includes orders still on their way. &quot;Came back&quot; is{" "}
            {total.refused} refused at the door, {total.returned} returned and {total.exchanged}{" "}
            exchanged.{" "}
            {total.unknown > 0 && "A profit in pale letters includes pieces with no cost recorded, so it looks higher than it is. "}
            Profit here is before the delivery companies&apos; charges, and on every
            standing order; the Overview&apos;s profit counts only what was delivered, and takes those
            charges off.
          </How>
        </div>
      </Block>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
        <Block title="Sizes that sell" subtitle={range.label} icon={<Ruler />}>
          {bySize.length === 0 ? (
            <p className="text-sm text-stone-500">Nothing was sold in this time.</p>
          ) : (
            <ul className="space-y-2" data-by-size>
              {bySize.map((row) => (
                <ShareRow key={row.name} name={row.name} label={row.name} count={row.units} of={total.units} />
              ))}
            </ul>
          )}
        </Block>
        <Block title="Colors that sell" subtitle={range.label} icon={<Palette />}>
          {byColor.length === 0 ? (
            <p className="text-sm text-stone-500">Nothing was sold in this time.</p>
          ) : (
            <ul className="space-y-2" data-by-color>
              {byColor.map((row) => (
                <ShareRow key={row.name} name={row.name} label={row.name} count={row.units} of={total.units} />
              ))}
            </ul>
          )}
        </Block>
        <Block title="By category" subtitle={range.label} icon={<Layers />} flush>
          <div className="px-4 pb-4">
            <SortTable
              name="categories"
              by={2}
              empty="Nothing was sold in this time."
              columns={[
                { label: "Category" },
                { label: "Sold", align: "center" },
                { label: "Brought in", align: "right" },
                { label: "Profit", align: "right" },
              ]}
              rows={byCategory.map((row) => ({
                key: row.category,
                cells: [
                  { text: row.category, sort: row.category },
                  { text: String(row.units), sort: row.units },
                  { text: show(row.revenue), sort: row.revenue },
                  { text: show(row.profit), sort: row.profit, tone: row.profit < 0 ? ("bad" as const) : row.unknown > 0 ? ("soft" as const) : undefined },
                ],
              }))}
            />
          </div>
        </Block>
      </div>
    </div>
  );
}
