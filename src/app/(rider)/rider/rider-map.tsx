"use client";

import { ExternalLink, MapPinned } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/modal";
import { MAP_CITIES, type MapCity, mapCity, onMap, UAE_MAP } from "@/lib/uae-map";
import type { RiderOrderCard } from "./rider-screen";

// The rider's deliveries on a map: one pin for each city, with how many
// parcels are still to be delivered there, and under it the same cities
// with their areas.
//
// The map is drawn on a sheet 360 wide and 270 high, whatever the size of
// the screen; it is moved and enlarged so the cities with deliveries fill it.
const WIDE = 360;
const HIGH = 270;
// A name is this tall on the sheet, with the gap to the next one.
const LINE = 27;

type Stop = {
  key: string;
  city: MapCity | null;
  name: string;
  count: number;
  out: number;
  waiting: number;
  later: number;
  areas: [string, number][];
};

// The deliveries still to be made, city by city (the most first). The ones
// in a place that is not on the map come last, together.
export function stopsOf(cards: RiderOrderCard[]): Stop[] {
  const stops = new Map<string, Stop & { places: Map<string, number> }>();
  for (const card of cards) {
    if (card.state !== "out" && card.state !== "waiting" && card.state !== "later") continue;
    const city = mapCity(card.city);
    const key = city?.name ?? "";
    const stop = stops.get(key) ?? {
      key,
      city,
      name: city?.name ?? "Other places",
      count: 0,
      out: 0,
      waiting: 0,
      later: 0,
      areas: [],
      places: new Map<string, number>(),
    };
    stop.count++;
    stop[card.state]++;
    // In a city: its areas. Elsewhere: the places as they were written.
    const place = city ? card.area?.trim() || "Area not given" : card.place || "Place not given";
    stop.places.set(place, (stop.places.get(place) ?? 0) + 1);
    stops.set(key, stop);
  }
  return [...stops.values()]
    .map(({ places, ...stop }) => ({
      ...stop,
      areas: [...places].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    }))
    .sort((a, b) => Number(!a.city) - Number(!b.city) || b.count - a.count || a.name.localeCompare(b.name));
}

// Heights for names that would sit on top of each other: each as near to
// where it wants to be as it can, with a line's room between them.
function spread(wanted: number[]) {
  const blocks: { sum: number; size: number }[] = [];
  wanted.forEach((y, index) => {
    blocks.push({ sum: y - index * LINE, size: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1];
      const before = blocks[blocks.length - 2];
      if (before.sum / before.size <= last.sum / last.size) break;
      before.sum += last.sum;
      before.size += last.size;
      blocks.pop();
    }
  });
  const heights = blocks.flatMap((block) => Array<number>(block.size).fill(block.sum / block.size)).map((y, index) => y + index * LINE);
  // All of them stay on the sheet.
  const top = LINE / 2 + 2;
  const bottom = HIGH - LINE / 2 - 2;
  const shift = heights.length === 0 ? 0 : heights[0] < top ? top - heights[0] : Math.min(0, bottom - heights[heights.length - 1]);
  return heights.map((y) => y + shift);
}

// Where everything goes on the sheet: the part of the map that is shown,
// each city's pin, and its name beside it.
function layout(stops: Stop[]) {
  const pins = stops.flatMap((stop) => (stop.city ? [{ stop, city: stop.city, at: onMap(stop.city.lat, stop.city.lon) }] : []));
  const xs = pins.map((pin) => pin.at.x);
  const ys = pins.map((pin) => pin.at.y);
  // Room for the names: on the left of the pins, and on the right when a
  // city has its name there.
  const left = pins.some((pin) => pin.city.side === "left") ? 132 : 30;
  const right = pins.some((pin) => pin.city.side === "right") ? 104 : 30;
  const room = { x: WIDE - left - right, y: HIGH - 60 };
  const span = pins.length ? { x: Math.max(...xs) - Math.min(...xs), y: Math.max(...ys) - Math.min(...ys) } : { x: 0, y: 0 };
  // Never nearer than a city and its surroundings, never farther than the
  // whole country.
  const whole = Math.min(WIDE / UAE_MAP.width, HIGH / UAE_MAP.height);
  const scale = pins.length ? Math.max(whole, Math.min(3, room.x / Math.max(span.x, 0.001), room.y / Math.max(span.y, 0.001))) : whole;
  const view = { w: WIDE / scale, h: HIGH / scale, x: 0, y: 0 };
  const hold = (wanted: number, size: number, all: number) => (size >= all ? (all - size) / 2 : Math.min(Math.max(wanted, 0), all - size));
  view.x = hold(pins.length ? Math.min(...xs) - (left + (room.x - span.x * scale) / 2) / scale : 0, view.w, UAE_MAP.width);
  view.y = hold(pins.length ? Math.min(...ys) - (30 + (room.y - span.y * scale) / 2) / scale : 0, view.h, UAE_MAP.height);
  const placed = pins.map((pin) => ({ ...pin, x: (pin.at.x - view.x) * scale, y: (pin.at.y - view.y) * scale, edge: 0, line: 0 }));
  for (const side of ["left", "right"] as const) {
    const group = placed.filter((pin) => pin.city.side === side).sort((a, b) => a.y - b.y);
    const heights = spread(group.map((pin) => pin.y));
    group.forEach((pin, index) => {
      pin.line = heights[index];
      // The name's near edge, kept far enough from the side of the sheet
      // for the whole name to fit.
      const wide = 40 + pin.city.name.length * 6.6;
      pin.edge = side === "left" ? Math.max(pin.x - 15, wide + 3) : Math.min(pin.x + 15, WIDE - wide - 3);
    });
  }
  return { view, placed };
}

const words = (stop: Stop) =>
  [
    stop.out ? `${stop.out} out for delivery` : "",
    stop.waiting ? `${stop.waiting} to pick up` : "",
    stop.later ? `${stop.later} on another day` : "",
  ]
    .filter(Boolean)
    .join(" · ");

export function RiderMap({ cards }: { cards: RiderOrderCard[] }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const stops = stopsOf(cards);
  const total = stops.reduce((sum, stop) => sum + stop.count, 0);
  const cities = stops.filter((stop) => stop.city).length;

  return (
    <>
      <button
        type="button"
        data-rider-map
        onClick={() => {
          setChosen(null);
          setOpen(true);
        }}
        className="mt-3 flex w-full cursor-pointer items-center gap-2.5 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-left shadow-sm active:bg-stone-50"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#fdf4ce] text-[#0e2e2b]">
          <MapPinned className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <b className="block text-sm font-extrabold tracking-tight">Map</b>
          <span className="block truncate text-xs text-stone-600">
            {total === 0
              ? "Nothing to deliver right now"
              : `${total} ${total === 1 ? "delivery" : "deliveries"} in ${cities} ${cities === 1 ? "city" : "cities"}`}
          </span>
        </span>
        <span className="rounded-full bg-[#0e2e2b] px-2.5 py-1 text-xs font-bold text-white tabular-nums">{total}</span>
      </button>
      {open && (
        <Modal
          title="My deliveries on the map"
          subtitle={
            total === 0
              ? "Nothing to deliver right now"
              : `${total} still to deliver, in ${cities} ${cities === 1 ? "city" : "cities"}`
          }
          onClose={() => setOpen(false)}
        >
          <MapSheet stops={stops} chosen={chosen} choose={setChosen} />
        </Modal>
      )}
    </>
  );
}

function MapSheet({
  stops,
  chosen,
  choose,
}: {
  stops: Stop[];
  chosen: string | null;
  choose: (key: string | null) => void;
}) {
  const { view, placed } = layout(stops);
  const percent = (value: number, of: number) => `${(value / of) * 100}%`;
  return (
    <div className="p-3" data-rider-map-sheet>
      <div
        className="relative w-full overflow-hidden rounded-xl border border-stone-200 bg-[#d6e8f7]"
        style={{ aspectRatio: `${WIDE} / ${HIGH}` }}
        data-map
        data-map-view={[view.x, view.y, view.w, view.h].map((n) => n.toFixed(1)).join(" ")}
      >
        <svg
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          className="absolute inset-0 size-full"
          role="img"
          aria-label="Map of the United Arab Emirates"
        >
          <path d={UAE_MAP.around} fill="#eceae4" stroke="#d3cec4" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <path
            d={UAE_MAP.uae}
            fill="#fdf4ce"
            stroke="#0e2e2b"
            strokeWidth={1.2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {/* The cities with nothing to deliver, as small dots, to find the way by. */}
          {MAP_CITIES.filter((city) => !placed.some((pin) => pin.city.name === city.name)).map((city) => {
            const at = onMap(city.lat, city.lon);
            return <circle key={city.name} cx={at.x} cy={at.y} r={(view.w / WIDE) * 2.2} fill="#0e2e2b" opacity={0.3} />;
          })}
        </svg>
        {/* From each name to its place on the map. */}
        <svg viewBox={`0 0 ${WIDE} ${HIGH}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          {placed.map((pin) => (
            <g key={pin.city.name}>
              <line x1={pin.edge} y1={pin.line} x2={pin.x} y2={pin.y} stroke="#0e2e2b" strokeWidth={1.2} />
              <circle cx={pin.x} cy={pin.y} r={4.2} fill={chosen === pin.stop.key ? "#5b4fd9" : "#e11d48"} stroke="#fff" strokeWidth={1.6} />
            </g>
          ))}
        </svg>
        {placed.map((pin) => (
          <button
            key={pin.city.name}
            type="button"
            data-map-pin={pin.city.name}
            data-map-count={pin.stop.count}
            data-map-at={`${pin.x.toFixed(1)} ${pin.y.toFixed(1)}`}
            aria-pressed={chosen === pin.stop.key}
            onClick={() => choose(chosen === pin.stop.key ? null : pin.stop.key)}
            style={{
              top: percent(pin.line, HIGH),
              ...(pin.city.side === "left"
                ? { right: percent(WIDE - pin.edge, WIDE) }
                : { left: percent(pin.edge, WIDE) }),
            }}
            className={
              "absolute flex h-[22px] -translate-y-1/2 cursor-pointer items-center gap-1.5 rounded-full border py-0 pr-2.5 pl-[3px] text-[11px] leading-none font-bold whitespace-nowrap shadow-sm " +
              (chosen === pin.stop.key ? "border-brand bg-brand text-white" : "border-[#0e2e2b]/25 bg-white text-stone-900")
            }
          >
            <span
              className={
                "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] tabular-nums " +
                (chosen === pin.stop.key ? "bg-white text-brand" : "bg-[#0e2e2b] text-white")
              }
            >
              {pin.stop.count}
            </span>
            {pin.city.name}
          </button>
        ))}
        {stops.length === 0 && (
          <p className="absolute inset-x-0 bottom-2 mx-auto w-fit rounded-full bg-white/90 px-3 py-1 text-xs font-semibold text-stone-700 shadow-sm">
            No deliveries to show
          </p>
        )}
      </div>
      {stops.length > 0 && (
        <ul className="mt-3 space-y-2" data-map-list>
          {stops.map((stop) => {
            const on = chosen === stop.key;
            return (
              <li
                key={stop.key}
                data-map-city={stop.name}
                className={"rounded-xl border px-3 py-2.5 " + (on ? "border-brand bg-brand-50" : "border-stone-200 bg-white")}
              >
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    onClick={() => choose(on ? null : stop.key)}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                  >
                    <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[#0e2e2b] px-1.5 text-xs font-bold text-white tabular-nums">
                      {stop.count}
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block text-sm leading-6 font-extrabold tracking-tight">{stop.name}</b>
                      <span className="block text-xs text-stone-600" data-map-words>
                        {words(stop)}
                      </span>
                    </span>
                  </button>
                  {stop.city && (
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(stop.city.name + ", United Arab Emirates")}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${stop.name} in Google Maps`}
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-stone-200 text-stone-600 active:bg-stone-100"
                    >
                      <ExternalLink className="size-4" />
                    </a>
                  )}
                </div>
                <ul className="mt-1.5 flex flex-wrap gap-1.5 pl-[34px]" data-map-areas>
                  {stop.areas.map(([area, count]) => (
                    <li
                      key={area}
                      className="flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold text-stone-800"
                    >
                      {area}
                      <span className="tabular-nums text-stone-500">{count}</span>
                    </li>
                  ))}
                </ul>
                {!stop.city && <p className="mt-1 pl-[34px] text-[11px] text-stone-500">Not in a city of the map.</p>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
