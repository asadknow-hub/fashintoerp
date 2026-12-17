"use client";

import { LoaderCircle, Search, SearchCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { type FoundOrder, lookUpOrders } from "./actions";

// The magnifier beside the search: finds an order when its number and its
// customer are forgotten, by its amount ("249") or by words of its address,
// description or instruction ("marina gate", "black abaya", "call first").
export function OrderLookup() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-order-lookup
        aria-label="Look up an order"
        title="Look up an order by its amount, address, description or instruction"
        onClick={() => setOpen(true)}
        className="btn-secondary shrink-0 px-2.5"
      >
        <SearchCheck className="size-4" />
      </button>
      {open && <LookupBox onClose={() => setOpen(false)} />}
    </>
  );
}

function LookupBox({ onClose }: { onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<{ q: string; orders: FoundOrder[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const q = typed.trim();

  useEffect(() => {
    if (q.length < 2) return;
    const ask = ++asked.current;
    const timer = window.setTimeout(() => {
      lookUpOrders(q)
        .then((orders) => {
          if (ask !== asked.current) return;
          setFailed(false);
          setFound({ q, orders });
        })
        .catch(() => ask === asked.current && setFailed(true));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q]);
  const results = q.length >= 2 && found?.q === q ? found.orders : null;
  const waiting = q.length >= 2 && !results && !failed;

  return (
    <Modal title="Look up an order" subtitle="Forgot the number or the customer? Type what you remember." onClose={onClose} wide>
      <div className="space-y-3 p-4 text-sm" data-order-lookup-box>
        <div className="relative">
          {waiting ? (
            <LoaderCircle className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 animate-spin text-brand" />
          ) : (
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400" />
          )}
          <input
            type="search"
            data-autofocus
            data-order-lookup-input
            aria-label="What you remember of the order"
            placeholder="An amount (249), or words of the address, items, description or instruction"
            value={typed}
            maxLength={80}
            onChange={(event) => setTyped(event.target.value)}
            className="input pl-9"
          />
        </div>
        <p className="text-xs text-stone-500">
          An amount finds orders with that total or COD. Words find orders whose address, items, description,
          instruction or delivery time has all of them, the newest first.
        </p>
        {failed && (
          <p role="alert" className="font-semibold text-rose-700">
            The orders could not be looked through. Check the connection and try again.
          </p>
        )}
        {results && (
          <ul className="max-h-[60dvh] divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200" data-order-lookup-results>
            {results.length === 0 && <li className="px-3 py-4 text-center text-xs text-stone-500">No order has that.</li>}
            {results.map((one) => (
              <li key={one.id}>
                <Link
                  href={`/orders/${one.id}`}
                  data-order-lookup-hit={one.name}
                  onClick={onClose}
                  className="block px-3 py-2.5 hover:bg-stone-50"
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <b className="tabular-nums">{one.name}</b>
                    <span className="font-semibold text-stone-800">{one.customer}</span>
                    <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-semibold text-stone-700">{one.status}</span>
                    <span className="ml-auto text-xs text-stone-500 tabular-nums">
                      {one.date} · {one.total} · COD {one.cod}
                    </span>
                  </span>
                  {one.place && <span className="mt-0.5 block truncate text-xs text-stone-600">{one.place}</span>}
                  {one.matched && (
                    <span className="mt-0.5 block truncate text-xs text-brand" data-order-lookup-matched>
                      Found in {one.matched}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
