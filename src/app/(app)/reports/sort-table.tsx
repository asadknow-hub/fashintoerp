"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";

// A table of the report whose columns can be sorted by clicking their
// heading (again for the other way round). On a phone each row is a card.

export type SortColumn = {
  label: string;
  // What the heading means, shown when it is pointed at.
  hint?: string;
  align?: "left" | "center" | "right";
};
export type SortCell = {
  text: string;
  // What it is sorted by (the number behind the text).
  sort: number | string;
  tone?: "bad" | "good" | "soft";
};
export type SortRow = { key: string; href?: string; cells: SortCell[] };

const tones = { bad: "font-semibold text-rose-700", good: "font-semibold text-emerald-700", soft: "text-stone-500" };

export function SortTable({
  name,
  columns,
  rows,
  foot,
  by = 1,
  empty,
}: {
  name: string;
  columns: SortColumn[];
  rows: SortRow[];
  // The totals, under the rows (they stay put when the rows are sorted).
  foot?: string[];
  // The column it starts sorted by, biggest first.
  by?: number;
  empty: string;
}) {
  const [sort, setSort] = useState<{ column: number; up: boolean }>({ column: by, up: false });
  const sorted = [...rows].sort((a, b) => {
    const x = a.cells[sort.column]?.sort ?? 0;
    const y = b.cells[sort.column]?.sort ?? 0;
    const order =
      typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.up ? order : -order;
  });
  const side = (align?: string) => (align === "right" ? " text-right" : align === "center" ? " text-center" : "");
  return (
    <div className="overflow-x-auto">
      <table className="m-cards w-full tabular-nums" data-report-table={name}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                key={column.label}
                title={column.hint}
                aria-sort={sort.column === index ? (sort.up ? "ascending" : "descending") : undefined}
                className={
                  "th whitespace-nowrap" +
                  side(column.align) +
                  (index === 0 ? " rounded-l-lg" : index === columns.length - 1 ? " rounded-r-lg" : "")
                }
              >
                <button
                  type="button"
                  data-sort-by={index}
                  onClick={() =>
                    setSort((now) => ({ column: index, up: now.column === index ? !now.up : index === 0 }))
                  }
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-brand"
                >
                  {column.label}
                  {sort.column === index &&
                    (sort.up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="td py-4 text-center text-stone-500">
                {empty}
              </td>
            </tr>
          )}
          {sorted.map((row) => (
            <tr key={row.key} data-row={row.cells[0]?.text} className="hover:bg-stone-50">
              {row.cells.map((cell, index) =>
                index === 0 ? (
                  <td key={index} data-main className="td font-semibold">
                    {row.href ? (
                      <Link href={row.href} className="hover:text-brand hover:underline">
                        {cell.text}
                      </Link>
                    ) : (
                      cell.text
                    )}
                  </td>
                ) : (
                  <td
                    key={index}
                    data-label={columns[index]?.label}
                    className={"td" + side(columns[index]?.align) + (columns[index]?.align === "right" ? " md:whitespace-nowrap" : "") + (cell.tone ? " " + tones[cell.tone] : "")}
                  >
                    {cell.text}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {foot && sorted.length > 0 && (
          <tfoot>
            <tr className="bg-brand-50 font-bold">
              {foot.map((text, index) => (
                <td
                  key={index}
                  data-label={index === 0 ? undefined : columns[index]?.label}
                  {...(index === 0 ? { "data-main": true } : {})}
                  className={
                    "td" +
                    side(columns[index]?.align) +
                    (index === 0 ? " rounded-l-lg" : index === foot.length - 1 ? " rounded-r-lg" : "")
                  }
                >
                  {text}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
