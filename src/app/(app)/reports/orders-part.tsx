import { formatMoney } from "@/lib/format";
import { type Fate, type FateDay, fates } from "@/lib/order-fates";
import { Part } from "./report-ui";

// How many orders there were, and where each of them went: one bar and one
// number for each place. Every order is in one place only, so the parts add
// up to the total.
const places = [
  { key: "delivered", label: "Kept", hint: "Delivered, and nothing came back", color: "bg-emerald-500" },
  { key: "exchanged", label: "Exchanged", hint: "Swapped for another parcel", color: "bg-amber-400" },
  { key: "returned", label: "Returned", hint: "Sent back, all of it or some pieces", color: "bg-violet-500" },
  { key: "cancelled", label: "Cancelled", hint: "Before or after it left", color: "bg-rose-500" },
  { key: "out", label: "On the way", hint: "With a delivery company or rider now", color: "bg-sky-500" },
  { key: "waiting", label: "Not sent yet", hint: "New, or waiting for pick-up", color: "bg-stone-400" },
] as const;

export function OrdersPart({ found, currency }: { found: FateDay[]; currency: string }) {
  const sum = Object.fromEntries(fates.map((fate) => [fate, { n: 0, worth: 0 }])) as Record<Fate, { n: number; worth: number }>;
  for (const row of found) {
    sum[row.fate].n += row.n;
    sum[row.fate].worth += Number(row.worth);
  }
  // (An order exchanged first and then sent back is a returned one.)
  const parts = places.map((place) => ({
    ...place,
    n: sum[place.key].n + (place.key === "returned" ? sum.both.n : 0),
    worth: sum[place.key].worth + (place.key === "returned" ? sum.both.worth : 0),
  }));
  const total = parts.reduce((all, part) => ({ n: all.n + part.n, worth: all.worth + part.worth }), { n: 0, worth: 0 });
  const number = (n: number, worth: number) => (
    <>
      <dd className="text-2xl leading-tight font-extrabold tabular-nums" data-fate-n>
        {n.toLocaleString("en")}
      </dd>
      <dd className="truncate text-[11px] text-stone-500 tabular-nums" data-fate-worth>
        {formatMoney(worth, currency)}
      </dd>
    </>
  );

  return (
    <Part n={1} title="Orders" hint="Every order a customer placed, once, on the day it was taken" name="orders">
      <div className="mb-3 flex h-6 gap-0.5 overflow-hidden rounded-lg bg-stone-100" aria-hidden data-fate-bar>
        {parts.map(
          (part) => part.n > 0 && <span key={part.key} title={`${part.label}: ${part.n}`} className={"min-w-1 " + part.color} style={{ flex: part.n }} />,
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4 lg:grid-cols-7">
        <div className="flex min-w-0 flex-col text-brand max-sm:col-span-2" data-fate="total">
          <dt className="text-xs font-semibold">Total orders</dt>
          {number(total.n, total.worth)}
        </div>
        {parts.map((part) => (
          <div key={part.key} className="min-w-0" title={part.hint} data-fate={part.key}>
            <dt className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
              <span className={"size-2.5 shrink-0 rounded-full " + part.color} />
              {part.label}
            </dt>
            {number(part.n, part.worth)}
          </div>
        ))}
      </dl>
    </Part>
  );
}
