"use client";

import { CircleCheck, Package, SquarePlus, Truck } from "lucide-react";
import { useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { type Company, type OrderCard, StepsModal } from "../../orders/order-actions";

export type BoardColumn = {
  key: "portal" | "dispatched" | "delivered";
  // How many orders are at this step in all (the list may show fewer).
  count: number;
  orders: OrderCard[];
  // For the dispatched column: how many of its orders were marked delivered
  // but are on no accepted statement yet, and which of the listed ones they
  // are.
  waiting?: { count: number; ids: string[] };
};

const looks = {
  portal: {
    title: "Created in delivery system",
    pill: "Created",
    icon: SquarePlus,
    head: "bg-brand-50 text-brand-700",
    chip: "bg-brand-100 text-brand-700",
    more: "/orders?status=open",
  },
  dispatched: {
    title: "Dispatched",
    pill: "Dispatched",
    icon: Truck,
    head: "bg-sky-50 text-sky-800",
    chip: "bg-sky-100 text-sky-800",
    more: "/orders?status=shipped",
  },
  delivered: {
    title: "Delivered",
    pill: "Delivered",
    icon: CircleCheck,
    head: "bg-emerald-50 text-emerald-800",
    chip: "bg-emerald-100 text-emerald-800",
    more: "/orders?status=delivered",
  },
} as const;

// The orders the delivery companies have in hand, by the step they are at,
// and the orders delivered, as the statements say. An order that was marked
// delivered but is on no accepted statement yet stays under Dispatched here
// (marked, and first) until a statement covers it.
// A row opens the same "what has been done" pop-up as on the orders list,
// so an order is moved on from here.
export function UpdateBoard({
  columns,
  companies,
  currency,
}: {
  columns: BoardColumn[];
  companies: Company[];
  currency: string;
}) {
  const [open, setOpen] = useState<OrderCard | null>(null);
  return (
    <div className="grid gap-3 px-4 pb-4 md:grid-cols-3" data-update-board>
      {columns.map((column) => {
        const look = looks[column.key];
        return (
          <section
            key={column.key}
            data-board-column={column.key}
            className="min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white"
          >
            <header className={"flex items-center gap-2 px-3 py-2.5 " + look.head}>
              <look.icon className="size-[18px] shrink-0" strokeWidth={2} />
              <h3 className="min-w-0 flex-1 truncate text-sm font-bold">{look.title}</h3>
              <span
                data-board-count
                className="rounded-full bg-white px-2 py-0.5 text-xs font-bold text-stone-800 tabular-nums shadow-sm"
              >
                {column.count}
              </span>
            </header>
            {column.waiting && column.waiting.count > 0 && (
              <p
                data-board-waiting
                className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900"
              >
                {column.waiting.count} marked delivered, not on a statement yet
              </p>
            )}
            {column.key === "delivered" && column.count > 0 && (
              <p data-board-settled className="border-b border-stone-100 px-3 py-1.5 text-xs font-semibold text-stone-600">
                As per the statements
              </p>
            )}
            {column.orders.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-stone-500">No orders at this step.</p>
            ) : (
              <ul className="max-h-80 divide-y divide-stone-100 overflow-y-auto">
                {column.orders.map((order) => (
                  <li key={order.id}>
                    <button
                      type="button"
                      data-board-order={order.name}
                      onClick={() => setOpen(order)}
                      title="Update this order"
                      className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-stone-50"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand">
                        <Package className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <b className="block text-sm leading-tight">{order.name}</b>
                        <span className="block truncate text-xs text-stone-600">
                          {order.customer} • COD: {order.cod}
                        </span>
                        {column.waiting?.ids.includes(order.id) && (
                          <span data-board-unsettled className="block text-[11px] font-semibold text-amber-700">
                            Marked delivered · not on a statement yet
                          </span>
                        )}
                      </span>
                      <span className={"shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold " + look.chip}>
                        {look.pill}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {column.count > column.orders.length && (
              <p className="border-t border-stone-100 px-3 py-2 text-xs text-stone-500">
                and {column.count - column.orders.length} more.{" "}
                <Link href={look.more} className="font-semibold text-brand hover:underline">
                  See them all
                </Link>
              </p>
            )}
          </section>
        );
      })}
      {open && (
        <StepsModal
          order={open}
          companies={companies}
          currency={currency}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
