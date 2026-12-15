"use client";

import { ClipboardList, ListChecks, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { type PackOrder, type StockList, stockList } from "./stock-list-actions";

type Tab = "ready" | "short" | "items" | "packed";

const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The small clipboard button in a list's heading on the Order Board. It
// opens "What can be packed": which of that list's orders can be packed from
// what is on the shelf right now, which ones cannot (and what they are short
// of), the items of the list added up (for all its orders, or only for the
// ones that can be packed), and the orders that are packed already.
export function StockListButton({
  column,
  ids,
  picked = [],
  onTick,
}: {
  column: string;
  ids: string[];
  // The ones of them that are ticked on the board: with any, the list is
  // about those (and can be widened to all of them).
  picked?: string[];
  // Ticks these orders on the board, to print their airway bills (only on a
  // list whose orders can have our own airway bill).
  onTick?: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<StockList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("ready");
  // The items added up: for every order of the list, or only for the ones
  // that can be packed.
  const [onlyReady, setOnlyReady] = useState(false);
  const [, load] = useTransition();
  // How many ticked orders the list is narrowed to (0: it is the whole list).
  const [narrow, setNarrow] = useState(0);

  const show = (whole = false) => {
    const wanted = picked.length > 0 && !whole ? picked : ids;
    setOpen(true);
    setList(null);
    setError(null);
    setTab("ready");
    setOnlyReady(false);
    setNarrow(wanted === picked ? picked.length : 0);
    load(async () => {
      try {
        const found = await stockList(wanted);
        setList(found);
        // Nothing can be packed: straight to what is missing.
        if (found.ready.length === 0 && found.short.length > 0) setTab("short");
        // Everything here is packed: straight to those.
        else if (found.orders === 0 && found.done.length > 0) setTab("packed");
      } catch {
        setError(
          "The list could not be made. Check the connection and try again.",
        );
      }
    });
  };

  const tabs: { key: Tab; label: string; count: number }[] = list
    ? [
        { key: "ready", label: "Can be packed", count: list.ready.length },
        { key: "short", label: "Not enough stock", count: list.short.length },
        { key: "items", label: "Items to take", count: list.all.pieces },
        { key: "packed", label: "Packed", count: list.done.length },
      ]
    : [];

  // Some orders cannot be packed: the items can be seen for all of them, or
  // only for the ones that can.
  const twoSums = !!list && list.short.length > 0;
  const items = list ? (twoSums && onlyReady ? { pieces: list.pieces, products: list.products } : list.all) : null;

  return (
    <>
      <button
        type="button"
        data-stock-list-button
        onClick={() => show()}
        aria-label={`${column}: what can be packed`}
        title="What can be packed from the shelf"
        className="-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-white/70 text-stone-700 shadow-sm hover:bg-white hover:text-stone-900"
      >
        <ClipboardList className="size-4" />
      </button>
      {open && (
        // (It sits inside the column's colored heading: back to the page's own text color.)
        <div className="font-normal text-[#1c1a33]">
          <Modal
            title="What can be packed"
            subtitle={
              list
                ? `${column} · ${list.ready.length} of ${few(list.orders, "order", "orders")} can be packed from the shelf`
                : column
            }
            onClose={() => setOpen(false)}
            wide
          >
            <div
              className="max-h-[70dvh] space-y-3 overflow-y-auto p-4 text-sm"
              data-stock-list
              data-stock-list-tab={list ? tab : undefined}
            >
              {error && (
                <p role="alert" className="font-semibold text-rose-700">
                  {error}
                </p>
              )}
              {narrow > 0 && (
                <p
                  data-stock-list-narrow
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700"
                >
                  <span className="min-w-0 flex-1">
                    Only the {few(narrow, "order", "orders")} ticked on the board.
                  </span>
                  <button
                    type="button"
                    data-stock-list-whole
                    onClick={() => show(true)}
                    className="cursor-pointer underline"
                  >
                    Show the whole list ({ids.length})
                  </button>
                </p>
              )}
              {list === null && !error && (
                <p className="flex items-center gap-2 py-6 text-stone-600">
                  <LoaderCircle className="size-4 animate-spin" /> Checking the
                  shelf…
                </p>
              )}
              {list && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {tabs.map((one) => (
                      <button
                        key={one.key}
                        type="button"
                        data-pack-tab={one.key}
                        aria-pressed={tab === one.key}
                        onClick={() => setTab(one.key)}
                        className={
                          "cursor-pointer rounded-full px-3 py-1.5 text-sm font-semibold " +
                          (tab === one.key
                            ? one.key === "short"
                              ? "bg-rose-600 text-white"
                              : one.key === "packed"
                                ? "bg-emerald-600 text-white"
                                : "bg-brand text-white"
                            : "bg-stone-100 text-stone-700 hover:bg-stone-200")
                        }
                      >
                        {one.label} · <span className="tabular-nums">{one.count}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-stone-600" data-pack-said>
                    No piece is counted twice: the shelf goes first to the orders
                    whose airway bill is made, then to the oldest.
                    {list.packed > 0 &&
                      ` ${few(list.packed, "order of this list is", "orders of this list are")} already packed.`}
                  </p>
                </>
              )}

              {list && tab === "ready" && onTick && list.ready.length > 0 && (
                <button
                  type="button"
                  data-pack-tick
                  onClick={() => {
                    onTick(list.ready.map((order) => order.id));
                    setOpen(false);
                  }}
                  className="btn w-full justify-center"
                >
                  <ListChecks className="size-4" /> Tick these {list.ready.length} on the board for AWB
                </button>
              )}
              {list && tab === "ready" && (
                <Orders
                  orders={list.ready}
                  empty={
                    list.orders === 0
                      ? "No order is waiting to be packed here."
                      : "None of these orders can be packed from what is on the shelf."
                  }
                />
              )}
              {list && tab === "short" && (
                <Orders
                  orders={list.short}
                  empty="Every order here can be packed: nothing is missing."
                />
              )}

              {list && tab === "packed" && (
                <Orders orders={list.done} empty="No order of this list is packed yet." />
              )}

              {list && items && tab === "items" && (
                <>
                  {twoSums && (
                    <div className="flex flex-wrap gap-2" data-items-of={onlyReady ? "ready" : "all"}>
                      {[
                        { only: false, label: `All ${few(list.orders, "order", "orders")}`, count: list.all.pieces },
                        { only: true, label: `Only the ${list.ready.length} that can be packed`, count: list.pieces },
                      ].map((one) => (
                        <button
                          key={String(one.only)}
                          type="button"
                          data-items-for={one.only ? "ready" : "all"}
                          aria-pressed={onlyReady === one.only}
                          onClick={() => setOnlyReady(one.only)}
                          className={
                            "cursor-pointer rounded-lg border px-3 py-1.5 text-sm font-semibold " +
                            (onlyReady === one.only
                              ? "border-brand bg-brand-50 text-brand-700"
                              : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50")
                          }
                        >
                          {one.label} · <span className="tabular-nums">{one.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {twoSums && !onlyReady && (
                    <p className="text-xs text-stone-600" data-items-note>
                      {few(list.short.length, "order", "orders")} of these cannot be packed in full:
                      what is missing is under &ldquo;Not enough stock&rdquo;.
                    </p>
                  )}
                  {items.products.length === 0 && (
                    <p
                      className="py-6 text-center text-stone-600"
                      data-stock-list-none
                    >
                      No items to take.
                    </p>
                  )}
                  {items.products.map((product) => (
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
                  {items.products.length > 1 && (
                    <p
                      className="flex items-center justify-between rounded-lg bg-stone-100 px-3 py-2 font-bold"
                      data-stock-list-total
                    >
                      <span>All items</span>
                      <span className="tabular-nums">{items.pieces}</span>
                    </p>
                  )}
                </>
              )}
            </div>
          </Modal>
        </div>
      )}
    </>
  );
}

// The orders of one tab: each with its items, and what it is short of.
function Orders({ orders, empty }: { orders: PackOrder[]; empty: string }) {
  if (orders.length === 0) {
    return (
      <p className="py-6 text-center text-stone-600" data-pack-none>
        {empty}
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {orders.map((order) => (
        <li
          key={order.id}
          data-pack-order={order.name}
          className="overflow-hidden rounded-xl border border-stone-200"
        >
          <header className="flex items-center justify-between gap-3 bg-stone-50 px-3 py-2">
            <span className="min-w-0 truncate">
              <Link
                href={`/orders/${order.id}`}
                className="font-bold text-brand hover:underline"
              >
                {order.name}
              </Link>
              {order.customer && (
                <span className="text-stone-700"> · {order.customer}</span>
              )}
            </span>
            <span className="shrink-0 text-xs text-stone-600 tabular-nums">
              {few(order.pieces, "piece", "pieces")}
            </span>
          </header>
          <ul className="divide-y divide-stone-100">
            {order.lines.map((line) => (
              <li
                key={line.label}
                data-pack-line={line.left === null ? "ok" : "short"}
                className="flex items-center justify-between gap-3 px-3 py-1.5"
              >
                <span className="min-w-0">
                  <b className="tabular-nums">{line.quantity} ×</b> {line.label}
                </span>
                {line.left !== null && (
                  <span className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                    {line.left === 0
                      ? "none on the shelf"
                      : `only ${line.left} on the shelf`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
