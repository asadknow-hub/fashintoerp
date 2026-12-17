"use client";

import "leaflet/dist/leaflet.css";
import type { LayerGroup, Map as StreetMap } from "leaflet";
import { LocateFixed, MapPinned, Navigation, Route } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/modal";
import { type Point, visitOrder } from "@/lib/route";
import type { RiderOrderCard } from "./rider-screen";
import { MAP_ATTRIBUTION, MAP_TILES, MAP_TILES_MAX_ZOOM } from "@/lib/map-tiles";

// The rider's deliveries on a street map: a numbered pin for each place to
// go to, in the order that makes the way round short, the same places as a
// list under it, and the whole round ready to open in Google Maps.
//
// Where each order is comes from the system's own list of the areas of the
// UAE (src/lib/uae-areas.ts); only the picture of the streets is fetched
// from OpenStreetMap. Where the rider is stays in their browser.

export type Stop = Point & {
  key: string;
  // The area, and its city ("Business Bay", "Dubai").
  name: string;
  city: string;
  // The area was not found: this is the middle of the city.
  rough: boolean;
  cards: RiderOrderCard[];
  out: number;
  waiting: number;
};

// What is to be delivered now, place by place, and what has no place on
// the map. Orders put on another day are not on today's round.
export function stopsOf(cards: RiderOrderCard[]): { stops: Stop[]; off: RiderOrderCard[]; later: number } {
  const stops = new Map<string, Stop>();
  const off: RiderOrderCard[] = [];
  let later = 0;
  for (const card of cards) {
    if (card.state === "later") later++;
    if (card.state !== "out" && card.state !== "waiting") continue;
    if (!card.spot) {
      off.push(card);
      continue;
    }
    const key = `${card.spot.lat.toFixed(4)},${card.spot.lon.toFixed(4)}`;
    const stop = stops.get(key) ?? { key, ...card.spot, cards: [], out: 0, waiting: 0 };
    stop.cards.push(card);
    stop[card.state]++;
    stops.set(key, stop);
  }
  return { stops: [...stops.values()].sort((a, b) => a.key.localeCompare(b.key)), off, later };
}

const at = (point: Point) => `${point.lat.toFixed(5)},${point.lon.toFixed(5)}`;

// The round in Google Maps, which takes ten places at a time: a longer one
// is cut into parts of about the same size. The first part starts where the
// rider is, each next one where the last ended.
export function googleRounds(stops: Stop[]): { from: number; to: number; href: string }[] {
  const rounds = [];
  const size = Math.ceil(stops.length / Math.ceil(stops.length / 10));
  for (let first = 0; first < stops.length; first += size) {
    const part = stops.slice(first, first + size);
    const query = new URLSearchParams({ api: "1", travelmode: "driving", destination: at(part[part.length - 1]) });
    if (first > 0) query.set("origin", at(stops[first - 1]));
    if (part.length > 1) query.set("waypoints", part.slice(0, -1).map(at).join("|"));
    rounds.push({ from: first + 1, to: first + part.length, href: `https://www.google.com/maps/dir/?${query}` });
  }
  return rounds;
}

const words = (stop: Stop) =>
  [stop.out ? `${stop.out} out for delivery` : "", stop.waiting ? `${stop.waiting} to pick up` : ""].filter(Boolean).join(" · ");

// The rider chose to start the round from where they are: asked again by
// itself the next time the map is opened.
const FROM_ME = "rider-map-from-me";
const remembered = () => {
  try {
    return window.localStorage.getItem(FROM_ME) === "1";
  } catch {
    return false;
  }
};
const remember = (on: boolean) => {
  try {
    if (on) window.localStorage.setItem(FROM_ME, "1");
    else window.localStorage.removeItem(FROM_ME);
  } catch {
    // Nothing to keep it in: it is asked each time.
  }
};

// Where the rider last was when the map found them (kept for half an hour),
// so the list in route order starts from there too.
const PLACE = "rider-map-place";
export function lastPlace(): Point | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(PLACE) ?? "null") as (Point & { at: number }) | null;
    return kept && Date.now() - kept.at < 30 * 60_000 ? { lat: kept.lat, lon: kept.lon } : null;
  } catch {
    return null;
  }
}
const keepPlace = (point: Point | null) => {
  try {
    if (point) window.localStorage.setItem(PLACE, JSON.stringify({ ...point, at: Date.now() }));
    else window.localStorage.removeItem(PLACE);
  } catch {
    // Nothing to keep it in.
  }
};

// Each order's place in the round, as the map numbers the stops: the
// orders of one stop together, in the order to go to them. Orders with no
// place on the map are not in it.
export function routeRanks(cards: RiderOrderCard[], start: Point | null): Map<string, number> {
  const { stops } = stopsOf(cards);
  const ranks = new Map<string, number>();
  visitOrder(stops, start).forEach((index, place) => {
    for (const card of stops[index].cards) ranks.set(card.id, place);
  });
  return ranks;
}

export function RiderMap({ cards }: { cards: RiderOrderCard[] }) {
  const [open, setOpen] = useState(false);
  const { stops, off, later } = useMemo(() => stopsOf(cards), [cards]);
  const total = stops.reduce((sum, stop) => sum + stop.cards.length, 0) + off.length;
  const places = stops.length;
  const says =
    total === 0
      ? "Nothing to deliver right now"
      : `${total} ${total === 1 ? "delivery" : "deliveries"}, ${places} ${places === 1 ? "stop" : "stops"}`;

  return (
    <>
      <button
        type="button"
        data-rider-map
        onClick={() => setOpen(true)}
        className="mt-3 flex w-full cursor-pointer items-center gap-2.5 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-left shadow-sm active:bg-stone-50"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#fdf4ce] text-[#0e2e2b]">
          <MapPinned className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <b className="block text-sm font-extrabold tracking-tight">Map and route</b>
          <span className="block truncate text-xs text-stone-600">{says}</span>
        </span>
        <span className="rounded-full bg-[#0e2e2b] px-2.5 py-1 text-xs font-bold text-white tabular-nums">{total}</span>
      </button>
      {open && (
        <Modal
          title="My route"
          subtitle={total === 0 ? "Nothing to deliver right now" : `${total} to deliver, at ${places} ${places === 1 ? "stop" : "stops"}`}
          onClose={() => setOpen(false)}
          wide
        >
          <MapSheet stops={stops} off={off} later={later} />
        </Modal>
      )}
    </>
  );
}

function MapSheet({ stops, off, later }: { stops: Stop[]; off: RiderOrderCard[]; later: number }) {
  const [chosen, setChosen] = useState<string | null>(null);
  // Where the rider is, when they asked to start from there.
  const [me, setMe] = useState<Point | null>(null);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setRefused(true);
      return;
    }
    setAsking(true);
    setRefused(false);
    const found = (place: GeolocationPosition) => {
      setMe({ lat: place.coords.latitude, lon: place.coords.longitude });
      keepPlace({ lat: place.coords.latitude, lon: place.coords.longitude });
      setAsking(false);
      remember(true);
    };
    const failed = () => {
      setAsking(false);
      setRefused(true);
      remember(false);
    };
    navigator.geolocation.getCurrentPosition(
      found,
      (error) => {
        // Some phones only answer when asked for the exact place (GPS):
        // asked once more that way, unless the rider said no.
        if (error.code === 1) failed();
        else {
          navigator.geolocation.getCurrentPosition(found, failed, {
            enableHighAccuracy: true,
            timeout: 25000,
            maximumAge: 60000,
          });
        }
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 120000 },
    );
  };
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !remembered()) return;
    asked.current = true;
    locate();
  }, []);

  // The places in the order to go to them.
  const round = useMemo(() => visitOrder(stops, me).map((index) => stops[index]), [stops, me]);
  const rounds = googleRounds(round);

  const choose = (key: string, from: "pin" | "list") => {
    setChosen((was) => (was === key && from === "list" ? null : key));
    if (from === "pin") {
      list.current?.querySelector<HTMLElement>(`[data-map-stop="${key}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  };

  return (
    <div className="p-3" data-rider-map-sheet>
      <StreetsMap round={round} me={me} chosen={chosen} choose={(key) => choose(key, "pin")} />

      {round.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            data-map-from-me
            aria-pressed={me !== null}
            disabled={asking}
            onClick={() => {
              if (me) {
                setMe(null);
                keepPlace(null);
                remember(false);
              } else locate();
            }}
            className={
              "flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-sm font-bold disabled:opacity-60 " +
              (me ? "border-brand bg-brand-50 text-brand" : "border-stone-300 bg-white text-stone-800 active:bg-stone-50")
            }
          >
            <LocateFixed className="size-4" />
            {asking ? "Finding you…" : me ? "Starting from where I am" : "Start from where I am"}
          </button>
          {rounds.map((part) => (
            <a
              key={part.from}
              data-map-route
              href={part.href}
              target="_blank"
              rel="noreferrer"
              className="flex h-10 items-center gap-1.5 rounded-xl bg-[#0e2e2b] px-3 text-sm font-bold text-white active:opacity-90"
            >
              <Route className="size-4" />
              {rounds.length === 1
                ? "Open route in Google Maps"
                : part.from === part.to
                  ? `Google Maps: stop ${part.from}`
                  : `Google Maps: stops ${part.from} to ${part.to}`}
            </a>
          ))}
        </div>
      )}
      {refused && (
        <p className="mt-2 text-xs font-semibold text-rose-700" data-map-refused>
          Your location could not be read. Allow location for this site in your phone&apos;s settings, then tap again.
        </p>
      )}
      {round.length > 1 && (
        <p className="mt-2 text-xs text-stone-600" data-map-hint>
          {me
            ? "The stops are numbered in the order to go to them, starting from where you are."
            : "The stops are numbered in the order that makes the way round shortest. Tap “Start from where I am” to begin with the one nearest to you."}
        </p>
      )}

      {round.length > 0 && (
        <ol ref={list} className="mt-3 space-y-2" data-map-list>
          {round.map((stop, index) => {
            const on = chosen === stop.key;
            return (
              <li
                key={stop.key}
                data-map-stop={stop.key}
                data-map-number={index + 1}
                data-map-name={stop.name}
                className={"rounded-xl border px-3 py-2.5 " + (on ? "border-brand bg-brand-50" : "border-stone-200 bg-white")}
              >
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => choose(stop.key, "list")}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                  >
                    <span
                      className={
                        "flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-1.5 text-sm font-extrabold text-white tabular-nums " +
                        (stop.rough ? "bg-amber-600" : "bg-[#0e2e2b]")
                      }
                    >
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block text-sm leading-7 font-extrabold tracking-tight">
                        {stop.rough ? `${stop.city}: area not on the map` : stop.name}
                        {!stop.rough && stop.name !== stop.city && <span className="font-semibold text-stone-500"> · {stop.city}</span>}
                      </b>
                      <span className="block text-xs text-stone-600" data-map-words>
                        {words(stop)}
                      </span>
                    </span>
                  </button>
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${at(stop)}`}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Drive to ${stop.name} with Google Maps`}
                    className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-stone-200 px-2.5 text-xs font-bold text-stone-700 active:bg-stone-100"
                  >
                    <Navigation className="size-3.5" />
                    Go
                  </a>
                </div>
                <ul className="mt-1.5 space-y-1 pl-[38px]" data-map-orders>
                  {stop.cards.map((card) => (
                    <li key={card.id} className="text-xs leading-5 text-stone-700">
                      <b className="font-bold text-stone-900">{card.name}</b> · {card.customer}
                      {(stop.rough ? [card.area, card.street] : [card.street]).filter(Boolean).length > 0 && (
                        <span className="text-stone-500"> — {(stop.rough ? [card.area, card.street] : [card.street]).filter(Boolean).join(", ")}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {stop.rough && (
                  <p className="mt-1 pl-[38px] text-[11px] text-amber-700">
                    The area written on the order is not in the list of areas, so the pin is in the middle of {stop.city}.
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {off.length > 0 && (
        <div className="mt-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5" data-map-off>
          <b className="block text-sm font-extrabold tracking-tight">Not on the map ({off.length})</b>
          <p className="text-[11px] text-stone-500">The place written on the order is not one the map knows.</p>
          <ul className="mt-1.5 space-y-1">
            {off.map((card) => (
              <li key={card.id} className="text-xs leading-5 text-stone-700">
                <b className="font-bold text-stone-900">{card.name}</b> · {card.customer}
                <span className="text-stone-500"> — {[card.street, card.place].filter(Boolean).join(", ") || "no place written"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {later > 0 && (
        <p className="mt-3 text-xs text-stone-500" data-map-later>
          {later} more {later === 1 ? "is" : "are"} put on another day, and not on today&apos;s route.
        </p>
      )}
    </div>
  );
}

// The street map itself, with the pins and the line of the round.
function StreetsMap({
  round,
  me,
  chosen,
  choose,
}: {
  round: Stop[];
  me: Point | null;
  chosen: string | null;
  choose: (key: string) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const made = useRef<{ L: typeof import("leaflet"); map: StreetMap; layer: LayerGroup } | null>(null);
  const [ready, setReady] = useState(false);
  const pick = useRef(choose);
  useEffect(() => {
    pick.current = choose;
  });
  // The places the map was last fitted round: it is not moved again while
  // only the numbers change.
  const fitted = useRef<string | null>(null);

  useEffect(() => {
    let gone = false;
    let map: StreetMap | null = null;
    import("leaflet").then((leaflet) => {
      if (gone || !holder.current) return;
      const L = (leaflet as { default?: typeof import("leaflet") }).default ?? leaflet;
      map = L.map(holder.current, { zoomControl: true });
      L.tileLayer(MAP_TILES, { maxZoom: MAP_TILES_MAX_ZOOM, attribution: MAP_ATTRIBUTION }).addTo(map);
      map.attributionControl.setPrefix(false);
      made.current = { L, map, layer: L.layerGroup().addTo(map) };
      setReady(true);
    });
    return () => {
      gone = true;
      made.current = null;
      map?.remove();
    };
  }, []);

  useEffect(() => {
    const now = made.current;
    if (!ready || !now) return;
    const { L, map, layer } = now;
    layer.clearLayers();
    const way: [number, number][] = [...(me ? [me] : []), ...round].map((point) => [point.lat, point.lon]);
    if (way.length > 1) {
      L.polyline(way, { color: "#0e2e2b", weight: 3, opacity: 0.55, dashArray: "2 7", lineCap: "round", interactive: false }).addTo(layer);
    }
    if (me) {
      const dot = document.createElement("span");
      dot.dataset.mapMe = "";
      dot.className = "block size-4 rounded-full border-[3px] border-white bg-sky-500 shadow";
      L.marker([me.lat, me.lon], { icon: L.divIcon({ html: dot, className: "", iconSize: [16, 16], iconAnchor: [8, 8] }), keyboard: false, interactive: false }).addTo(layer);
    }
    round.forEach((stop, index) => {
      const on = chosen === stop.key;
      const pin = document.createElement("button");
      pin.type = "button";
      pin.dataset.mapPin = stop.key;
      pin.dataset.mapNumber = String(index + 1);
      pin.dataset.mapCount = String(stop.cards.length);
      pin.dataset.mapName = stop.name;
      pin.setAttribute("aria-label", `Stop ${index + 1}: ${stop.name}, ${stop.cards.length} to deliver`);
      pin.setAttribute("aria-pressed", String(on));
      pin.textContent = String(index + 1);
      pin.className =
        "flex size-[30px] cursor-pointer items-center justify-center rounded-full border-2 border-white text-[13px] font-extrabold text-white tabular-nums shadow-md " +
        (on ? "bg-brand" : stop.rough ? "bg-amber-600" : "bg-[#0e2e2b]");
      pin.addEventListener("click", () => pick.current(stop.key));
      const marker = L.marker([stop.lat, stop.lon], {
        icon: L.divIcon({ html: pin, className: "", iconSize: [30, 30], iconAnchor: [15, 15] }),
        keyboard: false,
        zIndexOffset: on ? 1000 : 0,
      }).addTo(layer);
      if (on) {
        // The name of the place that was tapped, over its pin.
        const name = document.createElement("b");
        name.dataset.mapLabel = "";
        name.textContent = stop.rough ? `${stop.city} (area not on the map)` : stop.name;
        marker.bindTooltip(name, { permanent: true, direction: "top", offset: [0, -16], opacity: 1 }).openTooltip();
      }
    });
    const places = way.map((point) => point.join(",")).sort().join(" ");
    if (places !== fitted.current) {
      fitted.current = places;
      map.invalidateSize();
      if (way.length > 0) map.fitBounds(L.latLngBounds(way), { padding: [34, 34], maxZoom: 14, animate: false });
      // Nothing to show: the whole of the UAE.
      else map.setView([24.9, 55.0], 7, { animate: false });
    }
  }, [ready, round, me, chosen]);

  return (
    <div className="relative isolate overflow-hidden rounded-xl border border-stone-200 bg-[#e8eef2]" data-map data-map-ready={ready || undefined}>
      <div ref={holder} className="h-[300px] w-full sm:h-[400px]" role="application" aria-label="Map of the places to deliver to" />
      {round.length === 0 && (
        <p className="pointer-events-none absolute inset-x-0 bottom-7 z-[1000] mx-auto w-fit rounded-full bg-white/95 px-3 py-1 text-xs font-semibold text-stone-700 shadow-sm">
          No deliveries to show
        </p>
      )}
    </div>
  );
}
