"use client";

import { Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

// The pen beside the time filter: orders taken between two days of one's
// own choosing. Everything else in the address (the filter, the sorting,
// the search) stays.
export function CustomPeriod({
  from,
  to,
  today,
  active,
}: {
  from: string;
  to: string;
  today: string;
  // A range of one's own is what the list shows now.
  active: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  const [moving, startMove] = useTransition();
  const show = (first: string, last: string) => {
    const query = new URLSearchParams(window.location.search);
    query.delete("when");
    query.delete("page");
    if (first) query.set("from", first);
    else query.delete("from");
    if (last) query.set("to", last);
    else query.delete("to");
    const rest = query.toString();
    startMove(() => router.push(rest ? `/orders?${rest}` : "/orders", { scroll: false }));
    setOpen(false);
  };
  return (
    <span className="relative">
      <button
        type="button"
        data-custom-period
        aria-label="Choose the dates"
        aria-expanded={open}
        title="Choose the dates yourself"
        onClick={() => {
          setStart(from);
          setEnd(to);
          setOpen((now) => !now);
        }}
        className={
          "flex size-7 cursor-pointer items-center justify-center rounded-full " +
          (active || open
            ? "bg-brand text-white"
            : "bg-stone-200/70 text-stone-700 hover:bg-stone-200")
        }
      >
        <Pencil className="size-3.5" />
      </button>
      {open && (
        <form
          data-period-form
          className="card absolute top-full left-0 z-20 mt-1 flex w-max items-end gap-2 p-2.5 shadow-lg max-md:fixed max-md:inset-x-3 max-md:top-auto max-md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] max-md:z-40 max-md:w-auto max-md:flex-wrap"
          onSubmit={(event) => {
            event.preventDefault();
            if (!moving) show(start, end);
          }}
        >
          <label className="block">
            <span className="label">From</span>
            <input
              type="date"
              value={start}
              max={end || today}
              onChange={(event) => setStart(event.target.value)}
              className="input"
            />
          </label>
          <label className="block">
            <span className="label">To</span>
            <input
              type="date"
              value={end}
              min={start || undefined}
              max={today}
              onChange={(event) => setEnd(event.target.value)}
              className="input"
            />
          </label>
          <button type="submit" disabled={moving || (!start && !end)} className="btn">
            Show
          </button>
        </form>
      )}
    </span>
  );
}
