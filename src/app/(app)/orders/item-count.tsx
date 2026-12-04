"use client";

import { ClipboardList } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/modal";

// Beside the product filter on the orders list, when one product is picked:
// a small clipboard button that opens the item count, the pieces of that
// product on the orders the list is showing (every page of it), added up
// by size and color.
export function ItemCount({
  product,
  showing,
  orders,
  lines,
}: {
  product: string;
  // What the list is narrowed to, in words: "Dispatched · All time".
  showing: string;
  orders: number;
  lines: { label: string; quantity: number }[];
}) {
  const [open, setOpen] = useState(false);
  const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <>
      <button
        type="button"
        data-item-count-button
        onClick={() => setOpen(true)}
        aria-label={`Item count: ${product}`}
        title="Item count: the pieces of this product on the orders shown"
        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-stone-200/70 text-stone-700 hover:bg-stone-200"
      >
        <ClipboardList className="size-3.5" />
      </button>
      {open && (
        <Modal
          title="Item count"
          subtitle={`${showing} · ${pieces} ${pieces === 1 ? "piece" : "pieces"} on ${orders} ${orders === 1 ? "order" : "orders"}`}
          onClose={() => setOpen(false)}
        >
          <div className="max-h-[70dvh] space-y-3 overflow-y-auto p-4 text-sm" data-item-count>
            {lines.length === 0 ? (
              <p className="py-6 text-center text-stone-600" data-item-count-none>
                No orders are showing, so there is nothing to count.
              </p>
            ) : (
              <section className="overflow-hidden rounded-xl border border-stone-200">
                <header className="flex items-center justify-between gap-3 bg-brand-50 px-3 py-2">
                  <b className="min-w-0 truncate">{product}</b>
                  <span
                    data-item-count-total
                    className="shrink-0 rounded-full bg-brand px-2 py-0.5 text-xs font-bold text-white tabular-nums"
                  >
                    {pieces}
                  </span>
                </header>
                <ul className="divide-y divide-stone-100">
                  {lines.map((line) => (
                    <li
                      key={line.label}
                      data-item-count-line
                      className="flex items-center justify-between gap-3 px-3 py-1.5"
                    >
                      <span className="min-w-0 truncate">{line.label}</span>
                      <b className="shrink-0 text-base tabular-nums">{line.quantity}</b>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
