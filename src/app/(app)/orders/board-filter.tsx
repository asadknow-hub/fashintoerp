"use client";

import { Funnel, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

// On the board: only the orders that are with one delivery company, or with
// one rider (or with any rider). New orders are with nobody yet, so a
// choice here leaves the New column empty.
export function BoardFilter({
  value,
  companies,
  riders,
}: {
  // "" (everything), "riders", "c:<company id>" or "r:<rider id>".
  value: string;
  companies: { id: string; name: string }[];
  riders: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [waiting, start] = useTransition();
  if (companies.length === 0 && riders.length === 0) return null;
  const Icon = waiting ? LoaderCircle : Funnel;
  return (
    <label className="relative block shrink-0 max-md:w-full" data-board-filter>
      <Icon
        className={
          "pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 " +
          (waiting ? "animate-spin text-brand" : value ? "text-brand" : "text-stone-400")
        }
      />
      <select
        aria-label="Show orders with"
        value={value}
        onChange={(event) => {
          // Everything else in the address (the search, the view) stays.
          const query = new URLSearchParams(window.location.search);
          if (event.target.value) query.set("with", event.target.value);
          else query.delete("with");
          // (Not left under the fingers: the board keeps itself up to date
          // only while nothing is being typed or chosen.)
          event.target.blur();
          start(() => router.replace(`/orders?${query}`, { scroll: false }));
        }}
        className={
          "input w-52 max-w-full cursor-pointer pl-8 max-md:w-full " +
          (value ? "border-brand-300 bg-brand-50 font-semibold text-brand" : "")
        }
      >
        <option value="">All companies and riders</option>
        {companies.length > 0 && (
          <optgroup label="Delivery company">
            {companies.map((one) => (
              <option key={one.id} value={"c:" + one.id}>
                {one.name}
              </option>
            ))}
          </optgroup>
        )}
        {riders.length > 0 && (
          <optgroup label="Private rider">
            {riders.length > 1 && <option value="riders">All riders</option>}
            {riders.map((one) => (
              <option key={one.id} value={"r:" + one.id}>
                {one.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}
