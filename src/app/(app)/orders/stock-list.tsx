"use client";

import { ClipboardList, LoaderCircle } from "lucide-react";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { type StockList, stockList } from "./stock-list-actions";

// The small clipboard button in a column's heading on the Order Board. It
// opens the stock list: the pieces that column's orders need, added up by
// product, size and color. No order numbers, only what to take off the shelf.
export function StockListButton({
  column,
  ids,
}: {
  column: string;
  ids: string[];
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<StockList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, load] = useTransition();

  const show = () => {
    setOpen(true);
    setList(null);
    setError(null);
    load(async () => {
      try {
        setList(await stockList(ids));
      } catch {
        setError(
          "The stock list could not be made. Check the connection and try again.",
        );
      }
    });
  };

  return (
    <>
      <button
        type="button"
        data-stock-list-button
        onClick={show}
        aria-label={`${column}: stock list`}
        title="Stock list: the items these orders need"
        className="-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-white/70 text-stone-700 shadow-sm hover:bg-white hover:text-stone-900"
      >
        <ClipboardList className="size-4" />
      </button>
      {open && (
        // (It sits inside the column's colored heading: back to the page's own text color.)
        <div className="font-normal text-[#1c1a33]">
          <Modal
            title="Stock list"
            subtitle={
              list
                ? `${column} · ${list.pieces} ${list.pieces === 1 ? "piece" : "pieces"} for ${list.orders} ${list.orders === 1 ? "order" : "orders"}`
                : column
            }
            onClose={() => setOpen(false)}
          >
            <div
              className="max-h-[70dvh] space-y-3 overflow-y-auto p-4 text-sm"
              data-stock-list
            >
              {error && (
                <p role="alert" className="font-semibold text-rose-700">
                  {error}
                </p>
              )}
              {list === null && !error && (
                <p className="flex items-center gap-2 py-6 text-stone-600">
                  <LoaderCircle className="size-4 animate-spin" /> Adding up the
                  items…
                </p>
              )}
              {list?.products.length === 0 && (
                <p
                  className="py-6 text-center text-stone-600"
                  data-stock-list-none
                >
                  No items are needed here.
                </p>
              )}
              {list?.products.map((product) => (
                <section
                  key={product.name}
                  data-stock-list-product={product.name}
                  className="overflow-hidden rounded-xl border border-stone-200"
                >
                  <header className="flex items-center justify-between gap-3 bg-brand-50 px-3 py-2">
                    <b className="min-w-0 truncate">{product.name}</b>
                    <span className="shrink-0 rounded-full bg-brand px-2 py-0.5 text-xs font-bold text-white tabular-nums">
                      {product.pieces}
                    </span>
                  </header>
                  <ul className="divide-y divide-stone-100">
                    {product.lines.map((line) => (
                      <li
                        key={line.label}
                        data-stock-list-line
                        className="flex items-center justify-between gap-3 px-3 py-1.5"
                      >
                        <span className="min-w-0 truncate">{line.label}</span>
                        <b className="shrink-0 text-base tabular-nums">
                          {line.quantity}
                        </b>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {list && list.products.length > 1 && (
                <p
                  className="flex items-center justify-between rounded-lg bg-stone-100 px-3 py-2 font-bold"
                  data-stock-list-total
                >
                  <span>All items</span>
                  <span className="tabular-nums">{list.pieces}</span>
                </p>
              )}
            </div>
          </Modal>
        </div>
      )}
    </>
  );
}
