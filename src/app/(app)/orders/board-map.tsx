"use client";

import "leaflet/dist/leaflet.css";
import type { LayerGroup, Map as StreetMap } from "leaflet";
import { Check, Clock, LoaderCircle, MapPinned, MapPinOff, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { awbPicked, setAwbSelect } from "./awb-select";
import { assignFromMap, type BoardMapState, boardMapState, type MapOrder, type MapSpot } from "./board-map-actions";

const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The orders with no place on the map are one group of their own.
const OFF = "off";

// "Map" on the Order Board: the orders nobody has yet (New and On hold for
// packing), each a dot where it goes. A click on a dot lists its orders,
// ticked; the ticked ones are given to a rider or a delivery company from
// here. Only the picture of the streets is fetched from OpenStreetMap; the
// places come from the system itself.
export function BoardMap() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<BoardMapState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: string; errors: string[] } | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // It was opened with orders ticked on the board (said until the ticks are changed).
  const [fromBoard, setFromBoard] = useState(false);
  // The dot that was clicked: only its orders are listed.
  const [spot, setSpot] = useState<string | null>(null);
  const [to, setTo] = useState("");
  // Only the orders whose area and street address do not agree are listed.
  const [doubts, setDoubts] = useState(false);
  const [working, work] = useTransition();

  const load = () =>
    work(async () => {
      try {
        setState(await boardMapState());
      } catch {
        setError("The orders could not be loaded. Check the connection and try again.");
      }
    });
  const show = () => {
    setOpen(true);
    setState(null);
    setError(null);
    setSaid(null);
    // (The orders ticked on the board are ticked here to start with.)
    setTicked(new Set(awbPicked()));
    setFromBoard(awbPicked().length > 0);
    setSpot(null);
    setTo("");
    setDoubts(false);
    load();
  };

  const orders = state?.orders ?? [];
  const spots = state?.spots ?? [];
  const inSpot = (key: string) => orders.filter((order) => (order.spot ?? OFF) === key);
  const tick = (ids: string[], add: boolean) => {
    setSaid(null);
    setFromBoard(false);
    setTicked((now) => {
      const next = new Set(now);
      for (const id of ids) {
        if (add) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  // A dot (or a place of the list) was clicked: its orders are listed, and
  // ticked when none of them was.
  const pick = (key: string) => {
    setDoubts(false);
    setSpot(key);
    const ids = inSpot(key).map((order) => order.id);
    if (!ids.some((id) => ticked.has(id))) tick(ids, true);
  };
  const tickedNow = orders.filter((order) => ticked.has(order.id));
  const clashing = orders.filter((order) => order.clash);
  const onlyDoubts = doubts && clashing.length > 0;

  // The places of the list: the one that was clicked, or all of them (the
  // ones with the most orders first), then the orders not on the map.
  const groups = [
    ...spots
      .map((one) => ({ key: one.key, title: one.rough ? `${one.city} (area not on the map)` : `${one.name}, ${one.city}`, orders: inSpot(one.key) }))
      .sort((a, b) => b.orders.length - a.orders.length || a.title.localeCompare(b.title)),
    { key: OFF, title: "Not on the map", orders: inSpot(OFF) },
  ]
    .map((group) => (onlyDoubts ? { ...group, orders: group.orders.filter((order) => order.clash) } : group))
    .filter((group) => group.orders.length > 0 && (onlyDoubts || !spot || group.key === spot));

  // Where the ticked orders are, place by place ("Dubai Marina 3 · Deira 2").
  const placeOf = (order: MapOrder) => {
    const at = spots.find((one) => one.key === order.spot);
    return at ? (at.rough ? at.city : at.name) : "Not on the map";
  };
  const places = (list: MapOrder[]) => {
    const count = new Map<string, number>();
    for (const order of list) count.set(placeOf(order), (count.get(placeOf(order)) ?? 0) + 1);
    return [...count].map(([name, n]) => `${name} ${n}`).join(" · ");
  };
  // Ticked, but not in the list as it is shown now (ticked at another dot).
  const listed = new Set(groups.flatMap((group) => group.orders.map((order) => order.id)));
  const unseen = tickedNow.filter((order) => !listed.has(order.id));
  const giveTo =
    state?.riders.find((rider) => `r:${rider.id}` === to)?.name ??
    state?.companies.find((company) => `c:${company.id}` === to)?.name ??
    "";

  const assign = async () => {
    const ids = tickedNow.map((order) => order.id);
    // Orders ticked at a place that is not listed now are named first, so
    // that nothing is given out unseen.
    if (
      unseen.length > 0 &&
      !(await confirmBox(
        `${few(unseen.length, "ticked order is", "ticked orders are")} not in the list shown now: ${places(unseen)}.\n\nGive all ${few(ids.length, "ticked order", "ticked orders")} (${places(tickedNow)}) to ${giveTo}?`,
        { title: "Orders ticked at other places", yes: `Give all ${ids.length}`, no: "Go back" },
      ))
    ) {
      return;
    }
    work(async () => {
      setError(null);
      setSaid(null);
      try {
        const result = await assignFromMap(ids, to);
        if ("error" in result) return setError(result.error);
        setSaid({
          ok:
            result.done > 0
              ? `${few(result.done, "order", "orders")} given to ${result.who}.`
              : `No order was given to ${result.who}.`,
          errors: result.errors,
        });
        setTicked(new Set());
        setFromBoard(false);
        // (The board's ticks have done their work.)
        if (result.done > 0) setAwbSelect(false);
        setSpot(null);
        setState(await boardMapState());
      } catch {
        setError("That did not go through. Check the connection and try again.");
      }
    });
  };

  const off = inSpot(OFF).length;

  return (
    <>
      <button type="button" onClick={show} className="btn-secondary shrink-0 whitespace-nowrap" data-board-map>
        <MapPinned className="size-4" />
        Map
      </button>
      {open && (
        <Modal
          title="Map of the orders to give out"
          subtitle="New and On hold for packing. Click a place, tick its orders, and give them to a rider or a delivery company."
          onClose={() => setOpen(false)}
          wide="xl"
        >
          <div className="grid gap-3 p-4 text-sm lg:grid-cols-[minmax(0,1fr)_23rem]" data-board-map-box>
            <div className="min-w-0">
              <Streets
                spots={spots}
                count={(key) => inSpot(key).length}
                tickedIn={(key) => inSpot(key).filter((order) => ticked.has(order.id)).length}
                holdOnly={(key) => inSpot(key).every((order) => order.hold)}
                doubt={(key) => inSpot(key).some((order) => order.clash)}
                shown={spot}
                onPick={pick}
              />
              <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-600" data-map-legend>
                <span className="flex items-center gap-1.5">
                  <span className="size-3 rounded-full bg-amber-500" /> New
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-3 rounded-full bg-red-600" /> On hold for packing
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-3 rounded-full bg-brand" /> Ticked
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="flex size-3.5 items-center justify-center rounded-full bg-amber-400 text-[9px] font-black text-amber-950">
                    !
                  </span>{" "}
                  Address to check
                </span>
                <span>A dot is an area: the number is its orders.</span>
              </p>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              {!state && !error && (
                <p className="flex items-center gap-2 py-6 text-stone-600">
                  <LoaderCircle className="size-4 animate-spin" /> Loading the orders…
                </p>
              )}
              {state && (
                <div className="rounded-xl border border-brand-200 bg-brand-50 p-3" data-map-give>
                  <div className="flex items-baseline gap-2">
                    <b className="min-w-0 flex-1" data-map-chosen>
                      {tickedNow.length === 0 ? "No order ticked yet" : `${few(tickedNow.length, "order", "orders")} ticked`}
                    </b>
                    {tickedNow.length > 0 && (
                      <button
                        type="button"
                        data-map-untick
                        onClick={() => tick([...ticked], false)}
                        className="shrink-0 cursor-pointer text-xs font-bold text-brand hover:underline"
                      >
                        Untick all
                      </button>
                    )}
                  </div>
                  {tickedNow.length > 0 && (
                    <p className="mt-0.5 text-xs text-stone-600" data-map-where>
                      {places(tickedNow)}
                    </p>
                  )}
                  {fromBoard && tickedNow.length > 0 && (
                    <p className="mt-0.5 text-xs font-semibold text-brand-700" data-map-board>
                      These are the orders you ticked on the board.
                    </p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <select
                      aria-label="Give the ticked orders to"
                      data-map-to
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                      className="input min-w-0 flex-1"
                    >
                      <option value="">Give to…</option>
                      {state.riders.length > 0 && (
                        <optgroup label="Our riders">
                          {state.riders.map((rider) => (
                            <option key={rider.id} value={`r:${rider.id}`}>
                              Rider · {rider.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {state.companies.length > 0 && (
                        <optgroup label="Delivery companies">
                          {state.companies.map((company) => (
                            <option key={company.id} value={`c:${company.id}`}>
                              {company.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    <button
                      type="button"
                      data-map-assign
                      disabled={working || tickedNow.length === 0 || !to}
                      onClick={assign}
                      className="btn shrink-0"
                    >
                      {working ? "Working…" : "Assign"}
                    </button>
                  </div>
                </div>
              )}
              {said && (
                <div
                  data-map-said
                  role="status"
                  className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900"
                >
                  <p className="flex items-center gap-1.5">
                    <Check className="size-4 shrink-0" /> {said.ok}
                  </p>
                  {said.errors.map((line) => (
                    <p key={line} className="mt-1 font-semibold text-rose-700" data-map-problem>
                      {line}
                    </p>
                  ))}
                </div>
              )}
              {error && (
                <p role="alert" className="font-semibold text-rose-700" data-map-error>
                  {error}
                </p>
              )}
              {state && orders.length === 0 && (
                <p className="py-6 text-center text-stone-600" data-map-none>
                  Every order has been given out: none is New.
                </p>
              )}
              {state && clashing.length > 0 && (
                <button
                  type="button"
                  data-map-doubts={onlyDoubts ? "on" : "off"}
                  aria-pressed={onlyDoubts}
                  onClick={() => {
                    setSpot(null);
                    setDoubts(!onlyDoubts);
                  }}
                  title={onlyDoubts ? "Show every order again" : "Show only these orders"}
                  className={
                    "flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold " +
                    (onlyDoubts
                      ? "border-amber-500 bg-amber-100 text-amber-950"
                      : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100")
                  }
                >
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    {clashing.length === 1
                      ? "1 order: the area and the street address do not match."
                      : `${clashing.length} orders: the area and the street address do not match.`}{" "}
                    <span className="font-normal">{onlyDoubts ? "Click to show every order again." : "Click to see them."}</span>
                  </span>
                </button>
              )}
              {state && orders.length > 0 && (
                <>
                  <p className="flex items-center gap-2 text-xs text-stone-600" data-map-shown>
                    <span className="min-w-0 flex-1">
                      {onlyDoubts
                        ? "Only the orders to check are listed."
                        : spot
                          ? `Only this place is listed.`
                          : `${few(orders.length, "order", "orders")} in ${few(spots.length, "place", "places")}${off > 0 ? ` · ${off} not on the map` : ""}`}
                    </span>
                    {spot && !onlyDoubts && (
                      <button
                        type="button"
                        data-map-all
                        onClick={() => setSpot(null)}
                        className="shrink-0 cursor-pointer font-semibold text-brand hover:underline"
                      >
                        Show all places
                      </button>
                    )}
                  </p>
                  <ul className="max-h-[calc(100dvh-25rem)] min-h-40 space-y-2 overflow-y-auto max-lg:max-h-[45dvh]" data-map-list>
                    {groups.map((group) => {
                      const ids = group.orders.map((order) => order.id);
                      const here = ids.filter((id) => ticked.has(id)).length;
                      return (
                        <li
                          key={group.key}
                          data-map-group={group.title}
                          className="overflow-hidden rounded-xl border border-stone-200"
                        >
                          <div className="flex items-center gap-2 bg-stone-50 px-3 py-2">
                            {group.key === OFF && <MapPinOff className="size-4 shrink-0 text-stone-500" />}
                            <button
                              type="button"
                              disabled={group.key === OFF}
                              onClick={() => setSpot(spot === group.key ? null : group.key)}
                              title={group.key === OFF ? "Their area is not on the map" : "Show only this place"}
                              className={"min-w-0 flex-1 truncate text-left font-bold " + (group.key === OFF ? "" : "cursor-pointer hover:text-brand")}
                            >
                              {group.title}
                            </button>
                            <span className="shrink-0 text-xs text-stone-600 tabular-nums" data-map-group-count>
                              {here} of {ids.length}
                            </span>
                            <button
                              type="button"
                              data-map-group-tick
                              onClick={() => tick(ids, here < ids.length)}
                              className="shrink-0 cursor-pointer text-xs font-semibold text-brand hover:underline"
                            >
                              {here < ids.length ? "Tick all" : "Untick all"}
                            </button>
                          </div>
                          <ul className="divide-y divide-stone-100">
                            {group.orders.map((order) => (
                              <Row key={order.id} order={order} on={ticked.has(order.id)} onTick={(add) => tick([order.id], add)} />
                            ))}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// One order of the list, with its tick.
function Row({ order, on, onTick }: { order: MapOrder; on: boolean; onTick: (add: boolean) => void }) {
  return (
    <li data-map-order={order.name}>
      <label className={"flex cursor-pointer items-start gap-2.5 px-3 py-2 " + (on ? "bg-brand-50" : "hover:bg-stone-50")}>
        <input
          type="checkbox"
          aria-label={`Order ${order.name}`}
          checked={on}
          onChange={(event) => onTick(event.target.checked)}
          className="mt-0.5 size-[18px] shrink-0 cursor-pointer accent-[#5b4fd9]"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <Link
              href={`/orders/${order.id}`}
              target="_blank"
              title="Open the order in a new tab"
              className="shrink-0 font-bold text-brand tabular-nums hover:underline"
            >
              {order.name}
            </Link>
            <span className="min-w-0 flex-1 truncate font-semibold">{order.customer}</span>
            <b className="shrink-0 whitespace-nowrap tabular-nums">{order.cod}</b>
          </span>
          <span className="block truncate text-xs text-stone-600">
            {[order.place || "no area", order.items].filter(Boolean).join(" · ")}
          </span>
          {order.deliveryTime && (
            <span
              data-map-delivery-time
              className="mt-0.5 mr-1 inline-flex max-w-full items-center gap-1 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-900"
            >
              <Clock className="size-3 shrink-0" />
              <span className="truncate">{order.deliveryTime}</span>
            </span>
          )}
          {order.clash && (
            <span
              data-map-clash
              className="mt-1 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900"
            >
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 whitespace-normal">{order.clash}</span>
            </span>
          )}
          {order.hold && (
            <span
              data-map-hold
              className="mt-0.5 inline-block rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-800"
            >
              On hold for packing
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

// The street map itself: one dot for each area that has orders.
function Streets({
  spots,
  count,
  tickedIn,
  holdOnly,
  doubt,
  shown,
  onPick,
}: {
  spots: MapSpot[];
  count: (key: string) => number;
  tickedIn: (key: string) => number;
  holdOnly: (key: string) => boolean;
  // One of its orders has an area and a street address that do not match.
  doubt: (key: string) => boolean;
  shown: string | null;
  onPick: (key: string) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const made = useRef<{ L: typeof import("leaflet"); map: StreetMap; layer: LayerGroup } | null>(null);
  const [ready, setReady] = useState(false);
  // What the map was last fitted round: it is not moved again when orders
  // are only ticked, so the person looking can zoom in and stay there.
  const fitted = useRef<string | null>(null);
  const picked = useRef(onPick);
  useEffect(() => {
    picked.current = onPick;
  });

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
      // Nothing to show yet: the whole of the UAE.
      map.setView([24.9, 55.0], 7, { animate: false });
      made.current = { L, map, layer: L.layerGroup().addTo(map) };
      setReady(true);
    });
    return () => {
      gone = true;
      made.current = null;
      map?.remove();
    };
  }, []);

  // What the dots say, as one line: they are drawn again only when it changes.
  const drawn = spots
    .map((one) => `${one.key}:${count(one.key)}:${tickedIn(one.key)}:${holdOnly(one.key) ? "h" : "n"}${doubt(one.key) ? "!" : ""}`)
    .join("|");
  useEffect(() => {
    const now = made.current;
    if (!ready || !now) return;
    const { L, map, layer } = now;
    layer.clearLayers();
    const points: [number, number][] = [];
    for (const one of spots) {
      const all = count(one.key);
      if (all === 0) continue;
      const on = tickedIn(one.key);
      points.push([one.lat, one.lon]);
      const dot = document.createElement("button");
      dot.type = "button";
      dot.dataset.mapSpot = one.rough ? one.city : one.name;
      dot.dataset.mapCount = String(all);
      dot.dataset.mapTicked = String(on);
      dot.dataset.mapKind = holdOnly(one.key) ? "hold" : "new";
      dot.title = `${one.rough ? `${one.city} (area not on the map)` : `${one.name}, ${one.city}`}: ${few(all, "order", "orders")}${on > 0 ? `, ${on} ticked` : ""}`;
      dot.textContent = String(all);
      if (doubt(one.key)) {
        dot.dataset.mapDoubt = "true";
        dot.title += ". An address to check";
        const mark = document.createElement("span");
        mark.textContent = "!";
        mark.className =
          "absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-white bg-amber-400 text-[10px] font-black text-amber-950";
        dot.append(mark);
      }
      dot.className =
        "relative flex size-[28px] cursor-pointer items-center justify-center rounded-full border-2 border-white text-xs font-extrabold text-white tabular-nums shadow-md" +
        (shown === one.key ? " ring-4 ring-brand/40" : "");
      dot.style.backgroundColor = on > 0 ? "#5b4fd9" : holdOnly(one.key) ? "#dc2626" : "#f59e0b";
      L.marker([one.lat, one.lon], {
        icon: L.divIcon({ html: dot, className: "", iconSize: [28, 28], iconAnchor: [14, 14] }),
        keyboard: false,
        zIndexOffset: on > 0 ? 500 : 0,
      })
        .on("click", () => picked.current(one.key))
        .addTo(layer);
    }
    const shape = spots.map((one) => `${one.key}:${count(one.key) > 0}`).join("|");
    if (shape !== fitted.current) {
      fitted.current = shape;
      map.invalidateSize();
      if (points.length > 0) map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 13, animate: false });
    }
    // (The dots are read through `drawn`: the functions are new each time.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, drawn, shown]);

  return (
    <div
      className="relative isolate overflow-hidden rounded-xl border border-stone-200 bg-[#e8eef2]"
      data-map
      data-map-ready={ready || undefined}
    >
      <div ref={holder} className="h-[300px] w-full lg:h-[calc(100dvh-16rem)] lg:max-h-[640px] lg:min-h-[420px]" role="application" aria-label="Map of the orders to give out" />
    </div>
  );
}
