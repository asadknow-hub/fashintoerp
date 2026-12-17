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

// Where to look, as the buttons above the box say it.
const WHERE = [
  { key: "all", label: "Everywhere", ask: "An amount (249), or words of the address, items, description or instruction", hint: "An amount finds orders with that total or COD. Words find orders whose address, items, description, instruction or delivery time has all of them." },
  { key: "price", label: "Price", ask: "The amount: 249", hint: "Orders whose total or COD is exactly this amount." },
  { key: "address", label: "Address", ask: "Words of the address: marina gate 2405", hint: "Orders whose street, area or city has all these words." },
  { key: "description", label: "Items & description", ask: "Words of the items or description: black abaya", hint: "Orders whose items or description have all these words." },
  { key: "instruction", label: "Instruction", ask: "Words of the instruction: call before", hint: "Orders whose instruction has all these words." },
  { key: "delivery", label: "Delivery time", ask: "Words of the delivery time: after 6", hint: "Orders whose delivery time has all these words." },
] as const;
type Where = (typeof WHERE)[number]["key"];
const REMEMBER = "order-lookup-where";
const isAmount = (text: string) =>
  /^\d{1,9}(\.\d{1,2})?$/.test(text.replace(/^(aed|dhs?)\s*/i, "").replace(/(?<=\d),(?=\d{3}\b)/g, ""));

function LookupBox({ onClose }: { onClose: () => void }) {
  const [typed, setTyped] = useState("");
  // (The last place chosen is chosen again next time, on this computer.)
  const [where, setWhere] = useState<Where>(() => {
    try {
      const kept = window.localStorage.getItem(REMEMBER);
      return WHERE.some((one) => one.key === kept) ? (kept as Where) : "all";
    } catch {
      return "all";
    }
  });
  const [found, setFound] = useState<{ q: string; where: Where; orders: FoundOrder[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const q = typed.trim();
  const priceOnly = where === "price";
  // (A price that is not an amount is not looked for.)
  const notAmount = priceOnly && q !== "" && !isAmount(q);
  const enough = q.length >= (priceOnly ? 1 : 2) && !notAmount;
  const look = WHERE.find((one) => one.key === where)!;

  useEffect(() => {
    if (!enough) return;
    const ask = ++asked.current;
    const timer = window.setTimeout(() => {
      lookUpOrders(q, where)
        .then((orders) => {
          if (ask !== asked.current) return;
          setFailed(false);
          setFound({ q, where, orders });
        })
        .catch(() => ask === asked.current && setFailed(true));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [q, where, enough]);
  const results = enough && found?.q === q && found.where === where ? found.orders : null;
  const waiting = enough && !results && !failed;

  return (
    <Modal title="Look up an order" subtitle="Forgot the number or the customer? Type what you remember." onClose={onClose} wide>
      <div className="space-y-3 p-4 text-sm" data-order-lookup-box>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Look in" data-order-lookup-where>
          {WHERE.map((one) => (
            <button
              key={one.key}
              type="button"
              aria-pressed={where === one.key}
              data-order-lookup-in={one.key}
              onClick={() => {
                setWhere(one.key);
                try {
                  window.localStorage.setItem(REMEMBER, one.key);
                } catch {}
                input.current?.focus();
              }}
              className={
                "cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold " +
                (where === one.key ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
              }
            >
              {one.label}
            </button>
          ))}
        </div>
        <div className="relative">
          {waiting ? (
            <LoaderCircle className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 animate-spin text-brand" />
          ) : (
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400" />
          )}
          <input
            ref={input}
            type="search"
            data-autofocus
            data-order-lookup-input
            aria-label="What you remember of the order"
            inputMode={priceOnly ? "decimal" : undefined}
            placeholder={look.ask}
            value={typed}
            maxLength={80}
            onChange={(event) => setTyped(event.target.value)}
            className="input pl-9"
          />
        </div>
        <p className="text-xs text-stone-500" data-order-lookup-hint>
          {look.hint} The newest first.
        </p>
        {notAmount && (
          <p role="alert" className="font-semibold text-rose-700" data-order-lookup-not-amount>
            Type an amount, like 249 or 249.50.
          </p>
        )}
        {failed && (
          <p role="alert" className="font-semibold text-rose-700">
            The orders could not be looked through. Check the connection and try again.
          </p>
        )}
        {results && !notAmount && (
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
