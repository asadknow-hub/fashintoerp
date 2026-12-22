import { sql } from "drizzle-orm";
import { Boxes, PackageMinus, PackagePlus } from "lucide-react";
import { Block } from "@/components/ui";
import { db } from "@/db";
import { formatMoney } from "@/lib/format";
import { within } from "@/lib/order-amount";
import { damageCost } from "@/lib/report-pieces";
import type { ReportRange } from "@/lib/report-range";
import { stockBought } from "@/lib/stock-bought";
import { few, How, SumLine, Tile, Tiles } from "./report-ui";
import { SortTable } from "./sort-table";

// The pace a product's stock is measured against: what it sold in the last
// 30 days, whatever period the rest of the report looks at.
const PACE_DAYS = 30;

// The stock: what is on the shelf and what it is worth, product by product
// with how fast it is going, what came in and what was lost in the period.
export async function StockTab({
  range,
  currency,
  timezone,
}: {
  range: ReportRange;
  currency: string;
  timezone: string;
}) {
  const { since, until } = range;
  const movedIn = within(sql`m.created_at`, since, until);

  const [products, [bought], moved, [thrown], paid] = await Promise.all([
    db.execute<{
      id: string;
      name: string;
      units: number;
      cost: string;
      unknown: number;
      selling: string;
      low: number;
      out: number;
      short: number;
      pace: number;
      last_sale: string | null;
    }>(sql`
      select p.id, p.name,
        coalesce(sum(greatest(v.stock, 0)), 0)::int as units,
        coalesce(sum(greatest(v.stock, 0) * v.cost), 0) as cost,
        coalesce(sum(greatest(v.stock, 0)) filter (where coalesce(v.cost, 0) = 0), 0)::int as unknown,
        coalesce(sum(greatest(v.stock, 0) * v.price), 0) as selling,
        (count(*) filter (where v.stock > 0 and v.stock <= v.low_stock_at))::int as low,
        (count(*) filter (where v.stock <= 0))::int as out,
        coalesce(sum(greatest(-v.stock, 0)), 0)::int as short,
        coalesce((
          select -sum(m.change) from stock_movements m
          join variants mv on mv.id = m.variant_id
          where mv.product_id = p.id and m.reason in ('sale', 'return', 'cancelled')
            and m.created_at >= now() - interval '${sql.raw(String(PACE_DAYS))} days'
        ), 0)::int as pace,
        (
          select to_char(max(m.created_at) at time zone ${timezone}, 'YYYY-MM-DD') from stock_movements m
          join variants mv on mv.id = m.variant_id
          where mv.product_id = p.id and m.reason = 'sale'
        ) as last_sale
      from products p
      join variants v on v.product_id = p.id
      where p.archived = false
      group by p.id
      order by p.name`),
    // What was bought in the period.
    db.execute<{ batches: number; units: number; cost: string; unpriced: number }>(sql`
      select count(*)::int as batches, (count(*) filter (where total_cost is null))::int as unpriced, coalesce(sum(units), 0)::int as units, coalesce(sum(total_cost), 0) as cost
      from stock_purchases
      where ${within(sql`created_at`, since, until)}`),
    // Every other change to stock in the period, by kind.
    // (Damaged pieces at what they had cost by then, the rest at today's.)
    db.execute<{ reason: string; units: number; cost: string; unknown: number }>(sql`
      select m.reason, coalesce(sum(m.change), 0)::int as units, coalesce(sum(m.change * ${damageCost}), 0) as cost,
        coalesce(sum(m.change) filter (where ${damageCost} = 0), 0)::int as unknown
      from stock_movements m
      join variants v on v.id = m.variant_id
      where ${movedIn}
      group by m.reason`),
    // Pieces that came back and were thrown away, and the ones that were sent
    // out and never came back.
    db.execute<{ units: number; cost: string; gone: number; gone_cost: string }>(sql`
      select coalesce(sum(i.quantity) filter (where i.back_state = 'discarded'), 0)::int as units,
        coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'discarded'), 0) as cost,
        coalesce(sum(i.quantity) filter (where i.back_state = 'none'), 0)::int as gone,
        coalesce(sum(i.quantity * i.unit_cost) filter (where i.back_state = 'none'), 0) as gone_cost
      from order_items i
      where i.back_state in ('discarded', 'none') and ${within(sql`i.back_at`, since, until)}`),
    stockBought(),
  ]);

  const show = (value: number | string) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${show(Math.abs(value))}`;
  const of = (reason: string) => moved.find((row) => row.reason === reason) ?? { units: 0, cost: "0", unknown: 0 };
  const sum = (pick: (row: (typeof products)[number]) => number) => products.reduce((total, row) => total + pick(row), 0);
  const total = {
    units: sum((row) => row.units),
    cost: sum((row) => Number(row.cost)),
    unknown: sum((row) => row.unknown),
    selling: sum((row) => Number(row.selling)),
    low: sum((row) => row.low),
    out: sum((row) => row.out),
    short: sum((row) => row.short),
    pace: sum((row) => Math.max(row.pace, 0)),
  };
  // A product with stock of which nothing went out in the last 30 days.
  const slow = products.filter((row) => row.units > 0 && row.pace <= 0);
  const slowCost = slow.reduce((all, row) => all + Number(row.cost), 0);
  const state = (row: (typeof products)[number]) =>
    row.units === 0
      ? { text: row.short > 0 ? "Owed to orders" : "Out of stock", sort: 0, tone: "bad" as const }
      : row.pace <= 0
        ? { text: "Not selling", sort: 4, tone: "soft" as const }
        : (row.units * PACE_DAYS) / row.pace <= 7
          ? { text: "Running out", sort: 1, tone: "bad" as const }
          : row.out > 0
            ? { text: "Some sizes out", sort: 2, tone: undefined }
            : row.low > 0
              ? { text: "Some sizes low", sort: 2.5, tone: undefined }
            : { text: "Fine", sort: 3, tone: "good" as const };
  const lasts = (row: (typeof products)[number]) =>
    row.units === 0 || row.pace <= 0
      ? { text: "—", sort: 999_999, tone: "soft" as const }
      : (row.units * PACE_DAYS) / row.pace > 365
        ? { text: "Over a year", sort: (row.units * PACE_DAYS) / row.pace, tone: "soft" as const }
        : { text: `${Math.max(1, Math.round((row.units * PACE_DAYS) / row.pace))} days`, sort: (row.units * PACE_DAYS) / row.pace };
  const damage = of("damage");
  const adjusted = of("adjustment");
  const lost = -Number(damage.cost) + Number(thrown.cost) + Number(thrown.gone_cost) + Math.max(-Number(adjusted.cost), 0);

  return (
    <div className="space-y-3" data-report-stock>
      <Tiles name="stock">
        <Tile name="units" label="Pieces on the shelf" value={String(total.units)} note={`${products.length} products on sale`} tone="brand" href="/inventory" />
        <Tile name="cost" label="Worth, at cost" value={show(total.cost)} note={`at today's cost of each size${total.unknown > 0 ? `. ${few(total.unknown, "piece has", "pieces have")} no cost recorded and count as 0` : ""}`} tone="amber" />
        <Tile name="selling" label="Worth, if all sold" value={show(total.selling)} note={`${show(total.selling - total.cost)} above its cost${total.unknown > 0 ? ", less in truth: some have no cost" : ""}`} tone="green" />
        <Tile name="low" label="Low or out" value={String(total.low + total.out)} note={`${total.out} sizes or colors out, ${total.low} low`} tone={total.out > 0 ? "rose" : "plain"} href="/inventory?view=low" />
        <Tile name="short" label="Owed to orders" value={String(total.short)} note="pieces sold that are not in stock yet" tone={total.short > 0 ? "rose" : "plain"} href="/orders?status=nostock" />
        <Tile name="slow" label="Not selling" value={show(slowCost)} note={`${few(slow.length, "product", "products")} with stock, nothing sold in ${PACE_DAYS} days`} />
      </Tiles>

      <Block title="Every product on the shelf" subtitle="As things stand now · click a heading to sort" icon={<Boxes />} flush>
        <div className="px-4 pb-4">
          <SortTable
            name="stock"
            by={2}
            empty="There are no products on sale."
            columns={[
              { label: "Product" },
              { label: "In stock", align: "center" },
              { label: "Worth at cost", align: "right" },
              { label: "Worth if sold", align: "right" },
              { label: `Sold in ${PACE_DAYS} days`, align: "center", hint: "Pieces taken by orders, also those not sent out yet, less what came back into stock" },
              { label: "Lasts", align: "center", hint: "How long the stock lasts at that pace" },
              { label: "Low", align: "center", hint: "Sizes or colors that are low" },
              { label: "Out", align: "center", hint: "Sizes or colors with nothing left" },
              { label: "Last sale", align: "center" },
              { label: "State", align: "center" },
            ]}
            rows={products.map((row) => ({
              key: row.id,
              href: `/inventory/${row.id}`,
              cells: [
                { text: row.name, sort: row.name },
                { text: String(row.units), sort: row.units, tone: row.units === 0 ? ("bad" as const) : undefined },
                row.unknown > 0 && Number(row.cost) === 0
                  ? { text: "not recorded", sort: 0, tone: "soft" as const }
                  : { text: show(row.cost), sort: Number(row.cost), tone: row.unknown > 0 ? ("soft" as const) : undefined },
                { text: show(row.selling), sort: Number(row.selling) },
                { text: String(Math.max(row.pace, 0)), sort: row.pace },
                lasts(row),
                { text: String(row.low), sort: row.low, tone: row.low ? undefined : ("soft" as const) },
                { text: String(row.out), sort: row.out, tone: row.out ? ("bad" as const) : ("soft" as const) },
                { text: row.last_sale ?? "never", sort: row.last_sale ?? "" },
                state(row),
              ],
            }))}
            foot={[
              "All products",
              String(total.units),
              show(total.cost),
              show(total.selling),
              String(total.pace),
              "",
              String(total.low),
              String(total.out),
              "",
              "",
            ]}
          />
          <How>
            &quot;Sold in {PACE_DAYS} days&quot; counts the pieces orders took from the shelf in the last{" "}
            {PACE_DAYS} days, also on orders not sent out yet and on exchanges, less what came back into
            stock. So it can differ from &quot;Sold&quot; on the Products tab.
          </How>
        </div>
      </Block>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Block title="What came in" subtitle={range.label} icon={<PackagePlus />}>
          <dl className="space-y-0.5" data-stock-in>
            <SumLine name="bought" label="Bought" sub={`${few(bought.batches, "batch", "batches")}, ${few(bought.units, "piece", "pieces")}${bought.unpriced > 0 ? `. ${few(bought.unpriced, "batch has", "batches have")} no amount typed yet` : ""}`} value={show(bought.cost)} />
            <SumLine name="back" label="Came back into stock" sub={few(of("return").units + of("cancelled").units, "piece", "pieces") + " from returns and cancellations"} value={show(Number(of("return").cost) + Number(of("cancelled").cost))} />
            <SumLine
              name="ever"
              label="All stock ever bought"
              sub={`${few(paid.units, "piece", "pieces")}${paid.unpriced > 0 ? `. ${few(paid.unpriced, "batch has", "batches have")} no amount typed yet` : ""}`}
              total
              value={show(paid.total)}
            />
            <SumLine name="left" label="Of it still to pay" sub="The stock bills on Accounts, Transactions" value={show(paid.left)} />
          </dl>
          <How>Pieces that came back are valued at what the product costs today.</How>
        </Block>
        <Block title="What was lost" subtitle={range.label} icon={<PackageMinus />}>
          <dl className="space-y-0.5" data-stock-lost>
            <SumLine name="damage" label="Damaged" sub={(damage.units > 0 ? `${few(damage.units, "piece", "pieces")} written off earlier, put back` : few(-damage.units, "piece", "pieces")) + (damage.unknown < 0 ? `, ${-damage.unknown} with no cost recorded` : "")} value={signed(-Number(damage.cost) || 0)} />
            <SumLine name="discarded" label="Came back and thrown away" sub={few(thrown.units, "piece", "pieces")} sign="+" value={show(thrown.cost)} />
            {thrown.gone > 0 && (
              <SumLine name="gone" label="Sent out and never came back" sub={few(thrown.gone, "piece", "pieces")} sign="+" value={show(thrown.gone_cost)} />
            )}
            <SumLine
              name="adjusted"
              label="Stock put right by hand"
              sub={`${adjusted.units > 0 ? "+" : ""}${adjusted.units} pieces in all (counts and corrections)`}
              sign={Number(adjusted.cost) < 0 ? "+" : undefined}
              value={Number(adjusted.cost) < 0 ? show(-Number(adjusted.cost)) : `${show(adjusted.cost)} found`}
            />
            <SumLine name="lost" label="Lost in this time" strong={lost > 0 ? "bad" : "good"} value={show(lost)} />
          </dl>
          <How>
            A correction that found more stock than the system had is not a loss, and is not taken
            off here. The Overview&apos;s net profit takes off the damaged pieces and those of refused
            parcels; what came back from a delivered order and was lost is in the cost of its goods
            there, and corrections by hand are not taken off.
          </How>
        </Block>
      </div>
    </div>
  );
}
