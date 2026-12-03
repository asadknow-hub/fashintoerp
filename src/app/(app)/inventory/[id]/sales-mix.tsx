"use client";

import { ChartPie, X } from "lucide-react";
import { useEffect, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { colorDot } from "@/lib/colors";
import { mixPeriods, shares } from "@/lib/sales-mix";
import { CustomPeriod } from "../../orders/order-period";

// What sells: of the pieces of this product that went to customers, which
// share each size and each color makes. It is what to make more of.
//
// "Sold" is counted the way the Units Sold card counts it: pieces that left
// on orders, less the ones that came back (cancelled, returned, exchanged).
// It can look at all time, the last 30 or 90 days, or a day or range of
// days picked on the calendar; and it can be read as shares (%) or as the
// plain numbers of pieces.

type Piece = { id: string; size: string | null; color: string | null; sold: number };

// "1 Dec 2026", from "2026-12-01".
const dayText = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
// Whether the numbers were asked for last time, on this device.
const REMEMBER = "what-sells:numbers";

export function SalesMix({
  productId,
  period,
  from,
  to,
  today,
  orders,
  pieces,
  sizes,
  colors,
}: {
  productId: string;
  // "", "90" or "30"; days picked on the calendar (from, to) come before it.
  period: string;
  from: string;
  to: string;
  today: string;
  // How many orders those pieces were sold in.
  orders: number;
  pieces: Piece[];
  sizes: (string | null)[];
  colors: (string | null)[];
}) {
  // Shares (%) or the numbers of pieces themselves.
  const [numbers, setNumbers] = useState(false);
  useEffect(() => {
    try {
      // (Read after the page is drawn, so the first picture matches the server's.)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (window.localStorage.getItem(REMEMBER) === "1") setNumbers(true);
    } catch {
      // No storage here: it simply starts as shares.
    }
  }, []);
  const show = (on: boolean) => {
    setNumbers(on);
    try {
      window.localStorage.setItem(REMEMBER, on ? "1" : "0");
    } catch {
      // Not remembered, that is all.
    }
  };
  const picked = !!(from || to);
  const pickedSaid =
    from && to ? (from === to ? dayText(from) : `${dayText(from)} – ${dayText(to)}`) : from ? `From ${dayText(from)}` : to ? `Until ${dayText(to)}` : "";
  const total = pieces.reduce((sum, piece) => sum + piece.sold, 0);
  const soldOf = (pick: (piece: Piece) => boolean) =>
    pieces.filter(pick).reduce((sum, piece) => sum + piece.sold, 0);
  const bySize = sizes.map((size) => ({ name: size, sold: soldOf((piece) => piece.size === size) }));
  const byColor = colors.map((color) => ({
    name: color,
    sold: soldOf((piece) => piece.color === color),
  }));
  const sizeShare = shares(bySize.map((entry) => entry.sold));
  const colorShare = shares(byColor.map((entry) => entry.sold));
  const cellShare = shares(pieces.map((piece) => piece.sold));
  const shareOf = (piece: Piece) => cellShare[pieces.indexOf(piece)];
  const best = Math.max(0, ...pieces.map((piece) => piece.sold));
  const manySizes = sizes.filter((size) => size !== null).length > 1;
  const manyColors = colors.filter((color) => color !== null).length > 1;

  const pill = (on: boolean) =>
    "rounded-full px-2.5 py-1 text-[11px] font-semibold " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");
  const bars = (
    title: string,
    kind: "size" | "color",
    rows: { name: string | null; sold: number }[],
    share: number[],
  ) => (
    <div data-mix={kind}>
      <h3 className="mb-1.5 text-xs font-bold text-stone-700">{title}</h3>
      <ul className="space-y-1.5">
        {rows.map((row, index) => (
          <li
            key={row.name ?? "-"}
            data-mix-row={row.name ?? "-"}
            className="grid grid-cols-[5.5rem_minmax(0,1fr)_5.5rem] items-center gap-2 text-sm"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-semibold">
              {kind === "color" && (
                <span
                  className="size-3 shrink-0 rounded-full border border-stone-300"
                  style={{ backgroundColor: colorDot(row.name) }}
                />
              )}
              <span className="truncate">{row.name ?? "—"}</span>
            </span>
            <span className="h-2.5 overflow-hidden rounded-full bg-stone-200/70">
              <span
                className="block h-full rounded-full bg-brand"
                style={{ width: `${share[index]}%` }}
              />
            </span>
            <span className="text-right tabular-nums">
              <b>{numbers ? row.sold : `${share[index]}%`}</b>
              <span className="text-xs text-stone-500"> · {numbers ? `${share[index]}%` : row.sold}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <section className="card" id="what-sells" data-sales-mix>
      <header className="flex flex-wrap items-center gap-2.5 px-4 pt-4 pb-2">
        <ChartPie className="size-5 text-brand" />
        <div className="min-w-0 flex-1 max-md:basis-3/4">
          <h2 className="text-base font-bold">What sells</h2>
          <p className="text-xs text-stone-600">
            {numbers
              ? "How many pieces of each size and color were sold: what to make more of."
              : "The share each size and color makes of the pieces sold: what to make more of."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1" data-mix-periods>
          {mixPeriods.map((option) => (
            <Link
              key={option.key}
              href={
                `/inventory/${productId}` + (option.key ? `?sold=${option.key}` : "") + "#what-sells"
              }
              scroll={false}
              className={pill(!picked && period === option.key)}
            >
              {option.label}
            </Link>
          ))}
          {picked && (
            <span
              data-mix-picked
              className="flex items-center gap-1 rounded-full bg-brand py-1 pr-1 pl-2.5 text-[11px] font-semibold text-white"
            >
              {pickedSaid}
              {/* The cross takes the days off again. */}
              <Link
                href={`/inventory/${productId}#what-sells`}
                scroll={false}
                data-mix-clear
                aria-label="Clear the dates"
                title="Clear the dates"
                className="flex size-4 items-center justify-center rounded-full hover:bg-white/25"
              >
                <X className="size-3" strokeWidth={2.6} />
              </Link>
            </span>
          )}
          <CustomPeriod
            from={from}
            to={to}
            today={today}
            active={picked}
            target={{ path: `/inventory/${productId}`, from: "sfrom", to: "sto", drop: ["sold"], hash: "what-sells" }}
          />
          {/* Shares, or the numbers themselves. */}
          <span
            data-mix-mode
            className="ml-1 flex overflow-hidden rounded-full border border-stone-200 bg-white text-[11px] font-semibold"
          >
            {[
              { on: !numbers, label: "%", title: "Show shares (percent)", pick: false },
              { on: numbers, label: "123", title: "Show the numbers of pieces", pick: true },
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={option.on}
                aria-label={option.title}
                title={option.title}
                onClick={() => show(option.pick)}
                className={
                  "cursor-pointer px-2.5 py-1 " +
                  (option.on ? "bg-brand text-white" : "text-stone-700 hover:bg-stone-100")
                }
              >
                {option.label}
              </button>
            ))}
          </span>
        </div>
      </header>

      {total === 0 ? (
        <p className="px-4 pb-4 text-sm text-stone-500" data-mix-none>
          {period || picked ? "Nothing was sold in this time." : "Nothing has been sold yet."}
        </p>
      ) : (
        <div className="space-y-4 px-4 pb-4">
          <p className="text-xs text-stone-600" data-mix-total>
            Out of <b className="tabular-nums">{total}</b> {total === 1 ? "piece" : "pieces"} sold in{" "}
            <b className="tabular-nums" data-mix-orders>
              {orders}
            </b>{" "}
            {orders === 1 ? "order" : "orders"}
            {picked
              ? `, ${pickedSaid.replace(/^From/, "from").replace(/^Until/, "until")}`
              : period
                ? ` in the ${mixPeriods.find((option) => option.key === period)?.label.toLowerCase()}`
                : ""}
            :
          </p>
          {(manySizes || manyColors) && (
            <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
              {manySizes && bars("By size", "size", bySize, sizeShare)}
              {manyColors && bars("By color", "color", byColor, colorShare)}
            </div>
          )}

          {/* Every size and color together: the share of each, of all sold. */}
          {manySizes && manyColors && (
            <div className="overflow-x-auto" data-mix-grid>
              <h3 className="mb-1.5 text-xs font-bold text-stone-700">Size and color together</h3>
              <table className="w-full border-collapse text-center text-sm tabular-nums">
                <thead>
                  <tr className="text-xs text-stone-500">
                    <th className="px-2 py-1 text-left font-medium" />
                    {sizes.map((size) => (
                      <th key={size ?? "-"} className="px-2 py-1 font-semibold">
                        {size ?? "—"}
                      </th>
                    ))}
                    <th className="px-2 py-1 font-semibold text-stone-700">All</th>
                  </tr>
                </thead>
                <tbody>
                  {colors.map((color, colorIndex) => (
                    <tr key={color ?? "-"} className="border-t border-stone-100">
                      <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="size-3 shrink-0 rounded-full border border-stone-300"
                            style={{ backgroundColor: colorDot(color) }}
                          />
                          {color ?? "—"}
                        </span>
                      </th>
                      {sizes.map((size) => {
                        const piece = pieces.find((one) => one.color === color && one.size === size);
                        if (!piece) {
                          return (
                            <td key={size ?? "-"} className="px-2 py-1.5 text-stone-300">
                              —
                            </td>
                          );
                        }
                        const top = piece.sold > 0 && piece.sold === best;
                        return (
                          <td
                            key={size ?? "-"}
                            data-mix-cell={`${color ?? "-"}|${size ?? "-"}`}
                            title={numbers ? `${shareOf(piece)}% of what sold` : `${piece.sold} sold`}
                            className={"px-2 py-1.5 " + (top ? "font-bold text-brand" : "")}
                            // The more it sells, the deeper the tint.
                            style={{
                              backgroundColor:
                                piece.sold > 0
                                  ? `rgba(91, 79, 217, ${(0.06 + 0.3 * (piece.sold / best)).toFixed(3)})`
                                  : undefined,
                            }}
                          >
                            {piece.sold > 0 ? (
                              numbers ? (
                                piece.sold
                              ) : (
                                `${shareOf(piece)}%`
                              )
                            ) : (
                              <span className="text-stone-400">0</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-2 py-1.5 font-bold">
                        {numbers ? byColor[colorIndex].sold : `${colorShare[colorIndex]}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-stone-200 font-bold">
                    <th className="px-2 py-1.5 text-left">All</th>
                    {sizes.map((size, sizeIndex) => (
                      <td key={size ?? "-"} className="px-2 py-1.5">
                        {numbers ? bySize[sizeIndex].sold : `${sizeShare[sizeIndex]}%`}
                      </td>
                    ))}
                    <td className="px-2 py-1.5">{numbers ? total : "100%"}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
