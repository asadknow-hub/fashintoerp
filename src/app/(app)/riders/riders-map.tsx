"use client";

import "leaflet/dist/leaflet.css";
import type { LayerGroup, Map as StreetMap } from "leaflet";
import { Bike, ExternalLink, LocateOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

// The office's map of the riders: a named pin where each rider is (the last
// place their phone shared), and a dot for each place they still have
// orders for, in the rider's own colour. Picking a rider in the list shows
// only them. Only the picture of the streets is fetched from OpenStreetMap;
// the places come from the system itself.

export type MapRider = {
  id: string;
  name: string;
  colour: string;
  active: boolean;
  // Where their phone last said they are. Empty: they are not sharing it.
  place: { lat: number; lon: number; accuracy: number | null; seen: string; fresh: boolean } | null;
  out: number;
  toPick: number;
  // Orders whose area is not on the map.
  off: number;
  stops: {
    key: string;
    lat: number;
    lon: number;
    name: string;
    city: string;
    rough: boolean;
    orders: { id: string; name: string; customer: string; out: boolean; failed: boolean }[];
  }[];
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function RidersMap({ riders }: { riders: MapRider[] }) {
  // The rider picked in the list: only they are on the map.
  const [only, setOnly] = useState<string | null>(null);
  const picked = only && riders.some((rider) => rider.id === only) ? only : null;
  const onMap = picked ? riders.filter((rider) => rider.id === picked) : riders;
  const sharing = riders.filter((rider) => rider.place).length;

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]" data-riders-map>
      <Streets riders={onMap} focus={picked} />
      <div>
        <p className="mb-2 text-xs text-stone-600" data-map-sharing>
          {riders.length === 0
            ? "There are no riders yet."
            : sharing === 0
              ? "No rider is sharing his location right now. A rider turns it on with “Share my location” on his own screen; it is sent while that screen is open on his phone."
              : `${count(sharing, "rider is", "riders are")} sharing ${sharing === 1 ? "his" : "their"} location. A place is sent while the rider's screen is open on his phone; after that the last place and its time stay.`}
        </p>
        <ul className="space-y-2" data-map-riders>
          {riders.map((rider) => {
            const on = picked === rider.id;
            return (
              <li key={rider.id}>
                <div
                  data-map-rider={rider.name}
                  data-sharing={rider.place ? (rider.place.fresh ? "now" : "before") : "no"}
                  className={"card p-3 " + (on ? "ring-2 ring-brand" : "")}
                >
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => setOnly(on ? null : rider.id)}
                    className="flex w-full cursor-pointer items-center gap-2.5 text-left"
                    title={on ? "Show all riders" : `Show only ${rider.name}`}
                  >
                    <span
                      className="flex size-8 shrink-0 items-center justify-center rounded-full text-white"
                      style={{ backgroundColor: rider.colour }}
                    >
                      <Bike className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-sm">{rider.name}</b>
                      <span className="block text-xs text-stone-600" data-map-rider-orders>
                        {rider.out} out · {rider.toPick} to pick up
                        {rider.off > 0 && ` · ${count(rider.off, "order", "orders")} not on the map`}
                      </span>
                    </span>
                  </button>
                  <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-map-rider-seen>
                    {rider.place ? (
                      <>
                        <span
                          className={
                            "rounded-full px-2 py-0.5 font-semibold " +
                            (rider.place.fresh ? "bg-emerald-100 text-emerald-800" : "bg-stone-100 text-stone-700")
                          }
                        >
                          {rider.place.fresh ? "Here now" : `Last seen ${rider.place.seen}`}
                        </span>
                        {rider.place.accuracy !== null && rider.place.accuracy > 150 && (
                          <span className="text-stone-500">within about {Math.round(rider.place.accuracy / 50) * 50} m</span>
                        )}
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${rider.place.lat.toFixed(6)},${rider.place.lon.toFixed(6)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="ml-auto flex items-center gap-1 font-semibold text-brand hover:underline"
                        >
                          Google Maps <ExternalLink className="size-3" />
                        </a>
                      </>
                    ) : (
                      <span className="flex items-center gap-1 text-stone-500">
                        <LocateOff className="size-3.5" /> Not sharing his location
                      </span>
                    )}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

// The street map itself.
function Streets({ riders, focus }: { riders: MapRider[]; focus: string | null }) {
  const holder = useRef<HTMLDivElement>(null);
  const made = useRef<{ L: typeof import("leaflet"); map: StreetMap; layer: LayerGroup } | null>(null);
  const [ready, setReady] = useState(false);
  // What the map was last fitted round: it is not moved again while a rider
  // only moves on, so the person looking can zoom in and stay there.
  const fitted = useRef<string | null>(null);

  useEffect(() => {
    let gone = false;
    let map: StreetMap | null = null;
    import("leaflet").then((leaflet) => {
      if (gone || !holder.current) return;
      const L = (leaflet as { default?: typeof import("leaflet") }).default ?? leaflet;
      map = L.map(holder.current, { zoomControl: true });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
      }).addTo(map);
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
    const points: [number, number][] = [];
    for (const rider of riders) {
      for (const stop of rider.stops) {
        points.push([stop.lat, stop.lon]);
        const out = stop.orders.filter((order) => order.out).length;
        const dot = document.createElement("span");
        dot.dataset.mapStop = stop.name;
        dot.dataset.mapStopRider = rider.name;
        dot.dataset.mapCount = String(stop.orders.length);
        dot.textContent = String(stop.orders.length);
        dot.className =
          "flex size-[24px] items-center justify-center rounded-full border-2 text-[11px] font-extrabold tabular-nums shadow";
        // Out for delivery: filled. Only waiting to be picked up: an outline.
        dot.style.borderColor = out > 0 ? "#ffffff" : rider.colour;
        dot.style.backgroundColor = out > 0 ? rider.colour : "#ffffff";
        dot.style.color = out > 0 ? "#ffffff" : rider.colour;
        const said = document.createElement("div");
        const title = document.createElement("b");
        title.textContent = stop.rough ? `${stop.city} (area not on the map)` : `${stop.name}, ${stop.city}`;
        const who = document.createElement("div");
        who.textContent = `${rider.name}: ${count(stop.orders.length, "order", "orders")}`;
        said.append(title, who);
        for (const order of stop.orders) {
          const line = document.createElement("div");
          const link = document.createElement("a");
          link.href = `/orders/${order.id}`;
          link.textContent = order.name;
          line.append(link, ` ${order.customer} · ${order.failed ? "could not deliver" : order.out ? "out" : "to pick up"}`);
          said.append(line);
        }
        L.marker([stop.lat, stop.lon], {
          icon: L.divIcon({ html: dot, className: "", iconSize: [24, 24], iconAnchor: [12, 12] }),
          keyboard: false,
        })
          .bindPopup(said, { maxWidth: 260 })
          .addTo(layer);
      }
    }
    // (The riders themselves last, over their stops.)
    for (const rider of riders) {
      if (!rider.place) continue;
      points.push([rider.place.lat, rider.place.lon]);
      const pin = document.createElement("span");
      pin.dataset.riderPin = rider.name;
      pin.dataset.fresh = String(rider.place.fresh);
      pin.textContent = rider.name;
      pin.className =
        "block w-max -translate-x-1/2 rounded-full border-2 border-white px-2.5 py-1 text-xs font-extrabold whitespace-nowrap text-white shadow-md" +
        (rider.place.fresh ? "" : " opacity-60");
      pin.style.backgroundColor = rider.colour;
      const said = document.createElement("div");
      const title = document.createElement("b");
      title.textContent = rider.name;
      const when = document.createElement("div");
      when.textContent = rider.place.fresh ? "Here now" : `Last seen ${rider.place.seen}`;
      said.append(title, when);
      L.marker([rider.place.lat, rider.place.lon], {
        icon: L.divIcon({ html: pin, className: "", iconSize: [0, 0], iconAnchor: [0, 13] }),
        keyboard: false,
        zIndexOffset: 1000,
      })
        .bindPopup(said)
        .addTo(layer);
    }
    const shape =
      (focus ?? "all") +
      "|" +
      riders.map((rider) => `${rider.id}:${rider.place ? "here" : "-"}:${rider.stops.map((stop) => stop.key).join(";")}`).join("|");
    if (shape !== fitted.current) {
      fitted.current = shape;
      map.invalidateSize();
      if (points.length > 0) map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 14, animate: false });
      // Nothing to show: the whole of the UAE.
      else map.setView([24.9, 55.0], 7, { animate: false });
    }
  }, [ready, riders, focus]);

  return (
    <div
      className="relative isolate overflow-hidden rounded-xl border border-stone-200 bg-[#e8eef2]"
      data-map
      data-map-ready={ready || undefined}
    >
      <div ref={holder} className="h-[360px] w-full sm:h-[520px]" role="application" aria-label="Map of the riders" />
    </div>
  );
}
