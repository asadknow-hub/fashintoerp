"use client";

import { clothOf, inkOn, NO_PRINT } from "@/lib/prints-look";

// A print as it is offered: its name and its (see-through) picture.
export type PrintChoice = { name: string; url: string };

// One print, in the ink it would have on a piece of this color.
export function PrintMark({
  url,
  color,
  className = "size-10",
}: {
  url: string;
  color: string | null | undefined;
  className?: string;
}) {
  const cloth = clothOf(color ?? "black");
  const shape = `url(${JSON.stringify(url)}) center / contain no-repeat`;
  return (
    <span
      aria-hidden
      className={"block shrink-0 rounded-md border border-stone-200 p-0.5 " + className}
      style={{ backgroundColor: cloth }}
    >
      <span className="block size-full" style={{ backgroundColor: inkOn(cloth), mask: shape, WebkitMask: shape }} />
    </span>
  );
}

// The prints side by side, to tap one. Nothing chosen yet shows in red: it
// has to be asked.
export function PrintPicker({
  prints,
  plain = false,
  value,
  color,
  onChange,
}: {
  prints: PrintChoice[];
  // "No print" can be chosen too: on an order that holds a piece without one.
  plain?: boolean;
  value: string | null;
  color: string | null | undefined;
  onChange: (print: string) => void;
}) {
  // One that is no longer offered stays shown on a line that has it.
  const all = plain ? [...prints, { name: NO_PRINT, url: "" }] : prints;
  const shown = value && !all.some((print) => print.name === value) ? [...all, { name: value, url: "" }] : all;
  return (
    <div role="radiogroup" aria-label="Print" data-prints className="flex flex-wrap items-center gap-1.5">
      <span className={"mr-1 text-xs font-bold " + (value ? "text-stone-600" : "text-rose-700")}>
        {value ? "Print" : "Choose the print"}
      </span>
      {shown.map((print) => (
        <button
          key={print.name}
          type="button"
          role="radio"
          aria-checked={print.name === value}
          aria-label={print.name === NO_PRINT ? "No print" : print.name}
          title={print.name === NO_PRINT ? "Sold plain: nothing is printed on it" : print.name}
          onClick={() => onChange(print.name)}
          className={
            "flex cursor-pointer flex-col items-center gap-0.5 rounded-lg border bg-white p-1 text-[10px] leading-none font-bold " +
            (print.name === value
              ? "border-brand ring-2 ring-brand"
              : value
                ? "border-stone-200 hover:border-stone-400"
                : "border-rose-300 hover:border-rose-500")
          }
        >
          {print.url ? <PrintMark url={print.url} color={color} className="h-10 w-9 max-md:h-9 max-md:w-8" /> : null}
          {print.name === NO_PRINT ? <span className="flex h-10 items-center px-1 max-md:h-9">No print</span> : print.name}
        </button>
      ))}
    </div>
  );
}
