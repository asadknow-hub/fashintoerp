import { ChartPie } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { colorDot } from "@/lib/colors";

// What sells: of the pieces of this product that went to customers, which
// share each size and each color makes. It is what to make more of.
//
// "Sold" is counted the way the Units Sold card counts it: pieces that left
// on orders, less the ones that came back (cancelled, returned, exchanged).

export const mixPeriods = [
  { key: "", label: "All time", days: null },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "30", label: "Last 30 days", days: 30 },
] as const;

type Piece = { id: string; size: string | null; color: string | null; sold: number };

// Whole percentages that add up to exactly 100: each share is rounded down
// and the points left over go to the biggest remainders.
export function shares(amounts: number[]) {
  const total = amounts.reduce((sum, n) => sum + n, 0);
  if (total <= 0) return amounts.map(() => 0);
  const exact = amounts.map((n) => (n * 100) / total);
  const whole = exact.map(Math.floor);
  let left = 100 - whole.reduce((sum, n) => sum + n, 0);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || amounts[b.index] - amounts[a.index]);
  for (const { index } of order) {
    if (left <= 0) break;
    if (amounts[index] > 0) {
      whole[index]++;
      left--;
    }
  }
  return whole;
}

export function SalesMix({
  productId,
  period,
  pieces,
  sizes,
  colors,
}: {
  productId: string;
  period: string;
  pieces: Piece[];
  sizes: (string | null)[];
  colors: (string | null)[];
}) {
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
              <b>{share[index]}%</b>
              <span className="text-xs text-stone-500"> · {row.sold}</span>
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
            The share each size and color makes of the pieces sold: what to make more of.
          </p>
        </div>
        <div className="flex flex-wrap gap-1" data-mix-periods>
          {mixPeriods.map((option) => (
            <Link
              key={option.key}
              href={
                `/inventory/${productId}` + (option.key ? `?sold=${option.key}` : "") + "#what-sells"
              }
              scroll={false}
              className={pill(period === option.key)}
            >
              {option.label}
            </Link>
          ))}
        </div>
      </header>

      {total === 0 ? (
        <p className="px-4 pb-4 text-sm text-stone-500" data-mix-none>
          {period ? "Nothing was sold in this time." : "Nothing has been sold yet."}
        </p>
      ) : (
        <div className="space-y-4 px-4 pb-4">
          <p className="text-xs text-stone-600" data-mix-total>
            Out of <b className="tabular-nums">{total}</b> {total === 1 ? "piece" : "pieces"} sold
            {period ? ` in the ${mixPeriods.find((option) => option.key === period)?.label.toLowerCase()}` : ""}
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
                            title={`${piece.sold} sold`}
                            className={"px-2 py-1.5 " + (top ? "font-bold text-brand" : "")}
                            // The more it sells, the deeper the tint.
                            style={{
                              backgroundColor:
                                piece.sold > 0
                                  ? `rgba(91, 79, 217, ${(0.06 + 0.3 * (piece.sold / best)).toFixed(3)})`
                                  : undefined,
                            }}
                          >
                            {piece.sold > 0 ? `${shareOf(piece)}%` : <span className="text-stone-400">0</span>}
                          </td>
                        );
                      })}
                      <td className="px-2 py-1.5 font-bold">{colorShare[colorIndex]}%</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-stone-200 font-bold">
                    <th className="px-2 py-1.5 text-left">All</th>
                    {sizes.map((size, sizeIndex) => (
                      <td key={size ?? "-"} className="px-2 py-1.5">
                        {sizeShare[sizeIndex]}%
                      </td>
                    ))}
                    <td className="px-2 py-1.5">100%</td>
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
