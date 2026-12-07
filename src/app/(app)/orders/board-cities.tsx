"use client";

import { Check, ChevronDown, LoaderCircle, MapPin } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

// On the board: only the orders of the cities that are ticked (none ticked:
// every city). The list is the cities that have an order on the board now.
export function BoardCities({
  chosen,
  cities,
}: {
  // The cities ticked; "" stands for orders with no city.
  chosen: string[];
  cities: { name: string; count: number }[];
}) {
  const router = useRouter();
  const [waiting, start] = useTransition();
  const [open, setOpen] = useState(false);
  // What is ticked shows at once, while the board is fetched.
  const [picked, setPicked] = useState(chosen);
  const [seen, setSeen] = useState(chosen.join("|"));
  if (chosen.join("|") !== seen) {
    setSeen(chosen.join("|"));
    setPicked(chosen);
  }
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  if (cities.length === 0) return null;

  const show = (next: string[]) => {
    setPicked(next);
    // Everything else in the address (the search, the company or rider) stays.
    const query = new URLSearchParams(window.location.search);
    if (next.length > 0) query.set("city", next.join("|"));
    else query.delete("city");
    start(() => router.replace(`/orders?${query}`, { scroll: false }));
  };
  const words = (name: string) => name || "No city";
  const label =
    picked.length === 0 ? "All cities" : picked.length === 1 ? words(picked[0]) : `${picked.length} cities`;
  const Icon = waiting ? LoaderCircle : MapPin;
  return (
    <div ref={box} className="relative shrink-0 max-md:w-full" data-board-cities={picked.length}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={
          "input flex w-44 max-w-full cursor-pointer items-center gap-1.5 text-left max-md:w-full " +
          (picked.length > 0 ? "border-brand-300 bg-brand-50 font-semibold text-brand" : "")
        }
      >
        <Icon
          className={
            "size-4 shrink-0 " +
            (waiting ? "animate-spin text-brand" : picked.length > 0 ? "text-brand" : "text-stone-400")
          }
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronDown className="size-4 shrink-0 text-stone-400" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label="Cities"
          className="absolute top-full right-0 z-30 mt-1 w-60 overflow-hidden rounded-xl border border-stone-200 bg-white text-sm shadow-xl max-md:left-0 max-md:w-full"
        >
          <ul className="max-h-72 overflow-y-auto py-1">
            {cities.map((city) => {
              const on = picked.includes(city.name);
              return (
                <li key={city.name}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    data-city={words(city.name)}
                    onClick={() =>
                      show(on ? picked.filter((name) => name !== city.name) : [...picked, city.name])
                    }
                    className={
                      "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left hover:bg-brand-50 " +
                      (on ? "font-semibold text-brand" : "text-stone-800")
                    }
                  >
                    <span
                      className={
                        "flex size-4 shrink-0 items-center justify-center rounded border " +
                        (on ? "border-brand bg-brand text-white" : "border-stone-300 bg-white")
                      }
                    >
                      {on && <Check className="size-3" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{words(city.name)}</span>
                    <span className="shrink-0 text-xs font-normal text-stone-500 tabular-nums">{city.count}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t border-stone-200 bg-stone-50 px-3 py-2">
            <button
              type="button"
              data-cities-clear
              disabled={picked.length === 0}
              onClick={() => show([])}
              className="cursor-pointer text-xs font-semibold text-brand disabled:cursor-default disabled:text-stone-400"
            >
              All cities
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn btn-sm">
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
