"use client";

import { MapPinned } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RiderOrderCard } from "./rider-screen";

// A thin strip down the left of the rider's screen that stays where it is:
// every order still to do, as a small button with its number.
//   - a tap goes to that order's card;
//   - held for a moment, a button is picked up and moved up or down, and
//     the orders are kept in that order (within their own list).
//
// The strip is wide enough for a thumb and no more; the page makes room for
// it (see the rider's layout).

export type RailGroup = { key: RiderOrderCard["state"]; title: string; tone: string; cards: RiderOrderCard[] };

// How long a finger rests on a button before it is picked up, and how far
// it may stray meanwhile (farther is a scroll of the strip).
const HOLD_MS = 280;
const STRAY = 8;

type Drag = {
  id: string;
  group: RiderOrderCard["state"];
  // The buttons of its list as they were, and where it started among them.
  ids: string[];
  from: number;
  // Where it is now, and how far the finger has moved it.
  to: number;
  moved: number;
  // A button's height with the gap under it.
  step: number;
};

export function RiderRail({
  groups,
  onSort,
  route,
  onRoute,
}: {
  groups: RailGroup[];
  // The orders of one list in their new order.
  onSort: (group: RiderOrderCard["state"], ids: string[], moved: string) => void;
  // The orders are in map order (the button at the top turns it on and off):
  // then they can't be moved by hand.
  route: boolean;
  onRoute: () => void;
}) {
  const rail = useRef<HTMLElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const live = useRef<Drag | null>(null);
  // The order whose card is at the top of the screen.
  const [here, setHere] = useState<string | null>(null);
  // A drag just ended: the tap that follows it is not a tap.
  const dragged = useRef(false);
  const sort = useRef(onSort);
  useEffect(() => {
    sort.current = onSort;
  });

  const ids = groups.flatMap((group) => group.cards.map((card) => card.id)).join(",");

  // Which card is being looked at, as the page moves.
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      // The first card that has not gone up past the top of the screen.
      let best: string | null = null;
      for (const id of ids ? ids.split(",") : []) {
        const card = document.querySelector<HTMLElement>(`[data-rider-card="${id}"]`);
        if (card && card.getBoundingClientRect().bottom > 72) {
          best = id;
          break;
        }
      }
      setHere(best);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(look);
    };
    later();
    window.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
    };
  }, [ids]);

  // Its button is kept in sight in the strip.
  useEffect(() => {
    if (!here || live.current) return;
    rail.current?.querySelector<HTMLElement>(`[data-rail-pill="${here}"]`)?.scrollIntoView({ block: "nearest" });
  }, [here]);

  // While a button is held, the finger moves it and not the strip.
  useEffect(() => {
    const strip = rail.current;
    if (!strip) return;
    const hold = (event: TouchEvent) => {
      if (live.current && event.cancelable) event.preventDefault();
    };
    strip.addEventListener("touchmove", hold, { passive: false });
    return () => strip.removeEventListener("touchmove", hold);
  }, []);

  const go = (id: string) => {
    const card = document.querySelector<HTMLElement>(`[data-rider-card="${id}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    // A ring round it for a moment, so the eye lands on the right card.
    card.animate([{ boxShadow: "0 0 0 3px rgba(91, 79, 217, 0.75)" }, { boxShadow: "0 0 0 0 rgba(91, 79, 217, 0)" }], { duration: 1400 });
  };

  const press = (event: React.PointerEvent<HTMLButtonElement>, group: RailGroup, id: string) => {
    if (event.button !== 0 || live.current || route) return;
    const strip = rail.current;
    const pill = event.currentTarget;
    if (!strip) return;
    const pointer = event.pointerId;
    const startY = event.clientY;
    const startX = event.clientX;
    const startScroll = strip.scrollTop;
    const order = group.cards.map((card) => card.id);
    const from = order.indexOf(id);
    let lastY = startY;
    let timer = 0;
    let frame = 0;

    const pickUp = () => {
      timer = 0;
      const pills = [...strip.querySelectorAll<HTMLElement>(`[data-rail-group="${group.key}"]`)];
      const step = pills.length > 1 ? pills[1].offsetTop - pills[0].offsetTop : pill.offsetHeight + 6;
      live.current = { id, group: group.key, ids: order, from, to: from, moved: 0, step };
      setDrag(live.current);
      try {
        navigator.vibrate?.(12);
      } catch {
        // No buzz on this phone.
      }
      frame = requestAnimationFrame(edge);
    };
    const place = () => {
      const now = live.current;
      if (!now) return;
      // It stays within its own list.
      const least = -now.from * now.step;
      const most = (now.ids.length - 1 - now.from) * now.step;
      const moved = Math.min(most, Math.max(least, lastY - startY + (strip.scrollTop - startScroll)));
      const to = now.from + Math.round(moved / now.step);
      live.current = { ...now, moved, to };
      setDrag(live.current);
    };
    // Near the top or the bottom of the strip, the strip moves on by itself.
    const edge = () => {
      frame = 0;
      if (!live.current) return;
      const box = strip.getBoundingClientRect();
      const speed = lastY < box.top + 56 ? -6 : lastY > box.bottom - 56 ? 6 : 0;
      if (speed) {
        const before = strip.scrollTop;
        strip.scrollTop += speed;
        if (strip.scrollTop !== before) place();
      }
      frame = requestAnimationFrame(edge);
    };
    const move = (moving: PointerEvent) => {
      if (moving.pointerId !== pointer) return;
      lastY = moving.clientY;
      if (live.current) {
        place();
        return;
      }
      const strayed = Math.hypot(moving.clientX - startX, moving.clientY - startY) > STRAY;
      if (!strayed) return;
      // With a mouse there is nothing to scroll by dragging: it is picked up at once.
      if (moving.pointerType === "mouse") {
        if (timer) clearTimeout(timer);
        pickUp();
        place();
      } else done();
    };
    const done = () => {
      if (timer) clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      timer = 0;
      frame = 0;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const up = (ending: PointerEvent) => {
      if (ending.pointerId !== pointer) return;
      const now = live.current;
      done();
      if (!now) return;
      live.current = null;
      setDrag(null);
      dragged.current = true;
      setTimeout(() => (dragged.current = false), 350);
      if (now.to !== now.from) {
        const next = now.ids.filter((one) => one !== now.id);
        next.splice(now.to, 0, now.id);
        sort.current(now.group, next, now.id);
      }
    };
    const cancel = (ending: PointerEvent) => {
      if (ending.pointerId !== pointer) return;
      done();
      live.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    if (event.pointerType !== "mouse" && order.length > 1) timer = window.setTimeout(pickUp, HOLD_MS);
  };

  // How far a button is moved aside while another is dragged past it.
  const shift = (group: RiderOrderCard["state"], index: number) => {
    if (!drag || drag.group !== group) return 0;
    if (index === drag.from) return drag.moved;
    if (drag.to > drag.from && index > drag.from && index <= drag.to) return -drag.step;
    if (drag.to < drag.from && index < drag.from && index >= drag.to) return drag.step;
    return 0;
  };

  const shown = groups.filter((group) => group.cards.length > 0);
  if (shown.length === 0) return null;
  return (
    <nav
      ref={rail}
      data-rider-rail
      aria-label="My orders"
      onContextMenu={(event) => event.preventDefault()}
      className="fixed top-0 bottom-0 left-0 z-30 w-[54px] overflow-x-hidden overflow-y-auto overscroll-contain border-r border-stone-200 bg-white pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] [scrollbar-width:none] select-none [-webkit-touch-callout:none]"
    >
      <div className="mb-2 px-1">
        <button
          type="button"
          data-rail-route
          aria-pressed={route}
          aria-label={route ? "In map order. Tap to go back to your own order." : "Put the orders in map order, nearest stop first"}
          title={route ? "Back to my order" : "Map order"}
          onClick={onRoute}
          className={
            "flex w-full cursor-pointer flex-col items-center gap-0.5 rounded-xl border py-1.5 text-[9.5px] leading-none font-extrabold " +
            (route ? "border-[#0e2e2b] bg-[#0e2e2b] text-white" : "border-stone-300 bg-[#fdf4ce] text-[#0e2e2b] active:bg-amber-100")
          }
        >
          <MapPinned className="size-4" />
          {route ? "Map ✓" : "Map"}
        </button>
      </div>
      {shown.map((group) => (
        <div key={group.key} data-rail-list={group.key} className="mb-2 px-1">
          <p className="mb-1 flex items-center justify-center gap-1 text-[10px] font-bold text-stone-500 tabular-nums" title={group.title}>
            <span className={"size-2 rounded-full " + group.tone} />
            {group.cards.length}
          </p>
          <ul className="space-y-1.5">
            {group.cards.map((card, index) => {
              const held = drag?.id === card.id;
              const moved = shift(group.key, index);
              return (
                <li key={card.id} style={{ transform: moved ? `translateY(${moved}px)` : undefined }} className={held ? "relative z-10" : drag ? "transition-transform duration-150" : ""}>
                  <button
                    type="button"
                    data-rail-pill={card.id}
                    data-rail-group={group.key}
                    data-rail-name={card.name}
                    data-held={held ? "" : undefined}
                    aria-current={here === card.id ? "true" : undefined}
                    aria-label={`${card.name}, ${group.title}. Tap to go to it${route ? "" : "; hold and move to change its place"}.`}
                    onPointerDown={(event) => press(event, group, card.id)}
                    onClick={() => {
                      if (!dragged.current) go(card.id);
                    }}
                    className={
                      "block h-8 w-full cursor-pointer touch-pan-y truncate rounded-full border px-0.5 text-center text-[10.5px] leading-none font-extrabold tabular-nums " +
                      (held
                        ? "scale-110 border-brand bg-brand text-white shadow-lg"
                        : here === card.id
                          ? "border-[#0e2e2b] bg-[#0e2e2b] text-white"
                          : card.saving
                            ? "border-stone-200 bg-stone-100 text-stone-400"
                            : "border-stone-300 bg-white text-stone-800 active:bg-stone-100")
                    }
                  >
                    {card.name}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
