"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

// Days are handled as "2026-12-01" text and worked out in UTC, so a
// calendar never slips a day with the clock of the person's computer.
const utc = (day: string) => new Date(day + "T00:00:00Z");
const text = (date: Date) => date.toISOString().slice(0, 10);
const monthOf = (day: string) => day.slice(0, 7);
const shift = (month: string, by: number) => {
  const date = utc(month + "-01");
  date.setUTCMonth(date.getUTCMonth() + by);
  return text(date).slice(0, 7);
};
const said = (day: string) =>
  utc(day).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

// What the calendar was doing, kept outside the component: the list is
// fetched again after each pick, and the calendar must come back as it was
// (open, with the first day of a range still waiting for its second).
const kept = new Map<string, { open: boolean; anchor: string | null; month: string }>();

// Where the calendar puts the days picked: the page, the names they go by
// in its address, what else is taken out of the address when days are
// picked (another time filter, the page number), and a place on the page to
// stay at.
export type PeriodTarget = { path: string; from: string; to: string; drop: string[]; hash?: string };
const ORDERS: PeriodTarget = { path: "/orders", from: "from", to: "to", drop: ["when", "page"] };

// The calendar beside the time filter: orders taken on a day, or between
// two days, of one's own choosing. One click picks a day and the list shows
// it at once; a click on a second day makes it a range. Everything else in
// the address (the filter, the sorting, the search) stays. It is the orders
// list's calendar; another page can use it by saying where the days go.
export function CustomPeriod({
  from,
  to,
  today,
  active,
  target = ORDERS,
}: {
  from: string;
  to: string;
  today: string;
  // A day or range of one's own is what the list shows now.
  active: boolean;
  // The orders list, unless another page says otherwise.
  target?: PeriodTarget;
}) {
  const router = useRouter();
  const was = kept.get(target.path);
  const [open, setOpen] = useState(was?.open ?? false);
  // The first day picked, while a second one can still make it a range.
  const [anchor, setAnchor] = useState<string | null>(was?.anchor ?? null);
  const [month, setMonth] = useState(was?.month ?? monthOf(to || from || today));
  const [moving, startMove] = useTransition();
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (open) kept.set(target.path, { open, anchor, month });
    else kept.delete(target.path);
  }, [open, anchor, month, target.path]);

  // A click anywhere else, or Escape, puts the calendar away.
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent | TouchEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("touchstart", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const show = (first: string, last: string) => {
    const query = new URLSearchParams(window.location.search);
    for (const name of target.drop) query.delete(name);
    if (first) query.set(target.from, first);
    else query.delete(target.from);
    if (last) query.set(target.to, last);
    else query.delete(target.to);
    const rest = query.toString();
    startMove(() =>
      router.push(target.path + (rest ? `?${rest}` : "") + (target.hash ? `#${target.hash}` : ""), { scroll: false }),
    );
  };
  const pick = (day: string) => {
    if (anchor && anchor !== day) {
      // The second day: the two make a range, whichever was clicked first.
      const [first, last] = anchor < day ? [anchor, day] : [day, anchor];
      setAnchor(null);
      setOpen(false);
      show(first, last);
    } else if (anchor === day) {
      // The same day again: that one day it is.
      setAnchor(null);
      setOpen(false);
    } else {
      setAnchor(day);
      show(day, day);
    }
  };

  // The month on show, as weeks starting on Monday.
  const first = utc(month + "-01");
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`),
  ];
  const start = anchor ?? from;
  const end = anchor ?? to;
  const title = first.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });

  return (
    <span className="relative" ref={box}>
      <button
        type="button"
        data-custom-period
        aria-label="Choose the dates"
        aria-expanded={open}
        title="Pick a day, or two days for a range"
        onClick={() => {
          if (!open) {
            setAnchor(null);
            setMonth(monthOf(to || from || today));
          }
          setOpen((now) => !now);
        }}
        className={
          "flex size-7 cursor-pointer items-center justify-center rounded-full " +
          (active || open
            ? "bg-brand text-white"
            : "bg-stone-200/70 text-stone-700 hover:bg-stone-200")
        }
      >
        <CalendarDays className="size-3.5" />
      </button>
      {open && (
        <div
          data-period-form
          role="dialog"
          aria-label="Choose the dates"
          className="card absolute top-full left-0 z-20 mt-1 w-72 p-3 shadow-lg max-md:fixed max-md:inset-x-3 max-md:top-auto max-md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] max-md:z-40 max-md:w-auto"
        >
          <div className="mb-2 flex items-center gap-1">
            <button
              type="button"
              aria-label="The month before"
              onClick={() => setMonth(shift(month, -1))}
              className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100"
            >
              <ChevronLeft className="size-4" />
            </button>
            <b className="flex-1 text-center text-sm" data-period-month>
              {title}
            </b>
            <button
              type="button"
              aria-label="The month after"
              disabled={month >= monthOf(today)}
              onClick={() => setMonth(shift(month, 1))}
              className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 disabled:cursor-default disabled:opacity-30"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((name) => (
              <span key={name} className="py-1 font-semibold text-stone-500">
                {name}
              </span>
            ))}
            {cells.map((day, index) => {
              if (!day) return <span key={`gap-${index}`} />;
              const ahead = day > today;
              const edge = !!start && (day === start || day === end);
              const inside = !!start && !!end && day > start && day < end;
              return (
                <button
                  key={day}
                  type="button"
                  data-day={day}
                  disabled={ahead}
                  aria-pressed={edge || inside}
                  onClick={() => pick(day)}
                  className={
                    "mx-auto flex size-9 cursor-pointer items-center justify-center rounded-full text-[13px] tabular-nums disabled:cursor-default disabled:text-stone-300 " +
                    (edge
                      ? "bg-brand font-bold text-white"
                      : inside
                        ? "bg-brand-100 font-semibold text-brand-700"
                        : ahead
                          ? ""
                          : "hover:bg-stone-100") +
                    (day === today && !edge ? " ring-1 ring-brand ring-inset" : "")
                  }
                >
                  {Number(day.slice(8))}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-stone-600" data-period-hint>
            {anchor
              ? `${said(anchor)} is shown. Click another day to make it a range.`
              : "Click a day to see that day. Click a second day for a range."}
          </p>
          <div className="mt-2 flex items-center gap-2">
            {(active || anchor) && (
              <button
                type="button"
                data-period-clear
                disabled={moving}
                onClick={() => {
                  setAnchor(null);
                  setOpen(false);
                  show("", "");
                }}
                className="cursor-pointer text-xs font-semibold text-rose-700 hover:underline"
              >
                Clear the dates
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAnchor(null);
                setOpen(false);
              }}
              className="btn-secondary btn-sm ml-auto"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
