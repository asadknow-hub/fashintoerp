"use client";

import {
  ArrowDown10,
  ArrowUp01,
  Barcode,
  Clock,
  Bike,
  CircleCheck,
  Gift,
  Hand,
  Inbox,
  type LucideIcon,
  Package,
  SquarePlus,
  Star,
  Ticket,
  Truck,
} from "lucide-react";
import { Fragment, useEffect, useState, useTransition } from "react";
import { ageShort } from "@/lib/format";
import { setOrderProgress } from "./actions";
import { type Company, type OrderCard, type Stage, StepsModal, type Way } from "./order-actions";
import { awbRound, setAwbPicked, setAwbSelect, useAwbSelect } from "./awb-select";
import { printOwnAwbs } from "./own-awb-actions";
import { StockListButton } from "./stock-list";
import { packable } from "./stock-list-actions";

// One list of the board: a step, or one of the two halves of the step
// "created in a delivery system" (with our riders, with a delivery company).
type Lane = {
  key: string;
  stage: Stage;
  way?: Way;
  // The list of the orders whose packing is on hold, whichever step they
  // are at (before they go out).
  hold?: boolean;
  // The list of the orders that are given to a rider or a delivery company
  // and not packed yet: their airway bills are printed and they are packed
  // from here, and then they are in the list of their rider or company.
  prepare?: boolean;
  label: string;
  hint: string;
  icon: LucideIcon;
  head: string;
};

const NEW: Lane = {
  key: "new",
  stage: "new",
  label: "New",
  hint: "Not in a delivery system yet",
  icon: Inbox,
  head: "bg-amber-50 text-amber-900",
};
const PREPARE: Lane = {
  key: "awb",
  stage: "portal",
  prepare: true,
  label: "Assigned for AWB",
  hint: "Given to a rider or a delivery company, and not packed yet: print its airway bill and pack it. Once it is marked as packed it moves on to its rider's or company's list.",
  icon: Barcode,
  head: "bg-teal-50 text-teal-800",
};
const HOLD: Lane = {
  key: "hold",
  stage: "new",
  hold: true,
  label: "On hold for packing",
  hint: "Not to be packed yet. Untick it in the order to let it go on.",
  icon: Hand,
  head: "bg-red-50 text-red-800",
};
const RIDERS: Lane = {
  key: "riders",
  stage: "portal",
  way: "rider",
  label: "Assigned to Riders",
  hint: "Packed, with one of our own riders, not picked up yet",
  icon: Bike,
  head: "bg-violet-50 text-violet-800",
};
const COMPANY: Lane = {
  key: "company",
  stage: "portal",
  way: "company",
  label: "Assigned to Delivery Companies",
  hint: "Packed, with a delivery company, not handed over yet",
  icon: SquarePlus,
  head: "bg-brand-50 text-brand-700",
};
const DISPATCHED: Lane = {
  key: "dispatched",
  stage: "dispatched",
  label: "Dispatched",
  hint: "On the way to the customer",
  icon: Truck,
  head: "bg-sky-50 text-sky-800",
};
const DELIVERED: Lane = {
  key: "delivered",
  stage: "delivered",
  label: "Delivered",
  hint: "Delivered in the last 7 days",
  icon: CircleCheck,
  head: "bg-emerald-50 text-emerald-800",
};

// How old an order is ("25 m", "7 h", "3 d"): grey on its first day, amber
// on the next two, red after that.
const ageLook = (ms: number) =>
  ms >= 3 * 24 * 3_600_000 ? "text-rose-700" : ms >= 24 * 3_600_000 ? "text-amber-700" : "text-stone-500";

// Who an order in "Assigned for AWB" is with: its delivery company, or our
// own rider. The list is bunched up by it (the companies first, from A; one
// with a starred order before the others).
const withWhom = (card: OrderCard) =>
  card.riderId ? `Rider · ${card.rider ?? "Our rider"}` : (card.company ?? "Delivery company");
const whomOrder = (a: OrderCard, b: OrderCard) =>
  Number(!!a.riderId) - Number(!!b.riderId) ||
  withWhom(a).localeCompare(withWhom(b), undefined, { sensitivity: "base" });

// The number in an order's name ("FO046" is 46), to put the rows in order.
const numberOf = (card: OrderCard) => {
  const digits = /\d+/.exec(card.name)?.[0];
  return digits ? Number(digits) : card.number;
};

// The small ribbon on a row: green once the parcel is packed, yellow while
// only its airway bill is printed. No words on it (they are in its hint).
const ribbonOf = (card: OrderCard): { key: "packed" | "awb"; look: string; words: string } | null => {
  if (card.packing?.packedAt) {
    return { key: "packed", look: "bg-emerald-500", words: `Packed ${card.packing.packedAt}` };
  }
  if (card.ownAwb?.printed) return { key: "awb", look: "bg-yellow-400", words: card.ownAwb.words };
  return null;
};

// Starred, the highest priority: said until the parcel is delivered.
const starred = (card: OrderCard) => !!card.star && card.stage !== "delivered";

// On hold for packing: said until the parcel has gone out.
const heldBack = (card: OrderCard) =>
  (card.stage === "new" || card.stage === "portal") && !!card.packing?.holdAt;

// Given to a rider or a delivery company, and not packed yet: it waits in
// "Assigned for AWB" (unless its packing is on hold).
const toPrepare = (card: OrderCard) => card.stage === "portal" && !card.packing?.packedAt;

const NONE: Set<string> = new Set();

// Our own airway bill can be printed for it from the board: it is still New,
// or with one of our riders and not gone out yet.
const canTick = (card: OrderCard) => card.stage === "new" || (!!card.riderId && card.stage === "portal");

// What is in an order, as pictures in the row's picture holder: each one
// whole (nothing cut off), one on top of the other when there are two, in
// two rows when there are more. A product with no photo yet has the
// parcel icon.
function Pictures({ of }: { of: NonNullable<OrderCard["pictures"]> }) {
  if (!of.some((one) => one.src)) {
    return (
      <span className="flex w-10 shrink-0 items-center justify-center" data-card-pictures="0">
        <span className="flex size-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <Package className="size-4" />
        </span>
      </span>
    );
  }
  const shown = of.length > 4 ? of.slice(0, 3) : of;
  const more = of.length - shown.length;
  const cells = shown.length + (more ? 1 : 0);
  return (
    <span
      data-card-pictures={of.length}
      title={of.map((one) => one.name).join(", ")}
      className={
        "grid min-h-10 w-10 shrink-0 self-stretch overflow-hidden rounded-lg border border-stone-200 bg-white " +
        (cells > 2 ? "grid-cols-2 grid-rows-2" : cells === 2 ? "grid-rows-2" : "")
      }
    >
      {shown.map((one, at) => (
        // (With three, the last one takes the whole bottom row.)
        <span key={at} className={"relative min-h-0 min-w-0" + (cells === 3 && at === 2 ? " col-span-2" : "")}>
          {one.src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={one.src}
              alt={one.name}
              loading="lazy"
              draggable={false}
              className="absolute inset-0 size-full object-contain"
            />
          ) : (
            <Package className="absolute inset-0 m-auto size-3.5 text-brand" aria-label={one.name} />
          )}
        </span>
      ))}
      {more > 0 && (
        <span className="flex items-center justify-center text-[10px] font-bold text-stone-600">+{more}</span>
      )}
    </span>
  );
}

// Which way an order goes out: with one of our riders, or a delivery company.
const wayOf = (card: OrderCard): Way => (card.riderId ? "rider" : "company");

// The orders as short rows in lists, one list per step, each list scrolling
// by itself so the whole board stays on the screen. The step "created in a
// delivery system" is two lists side by side: the orders given to our own
// riders, and the ones created with the delivery company. Before them is
// the list of the orders whose packing is on hold: they wait there, and go
// back to their own list once the hold is taken off.
// A row opens the order's pop-up: its details (each with
// a copy button) beside what has been done. A row can also be dragged to
// another list, which opens the same pop-up with that step ticked: the
// company, the rider or the delivery charge is still asked before anything
// is saved.
export function OrderBoard({
  cards,
  companies,
  currency,
  hidden = 0,
  limited = false,
}: {
  // Orders that did not fit on the board (the newest delivered ones go first).
  hidden?: number;
  // For the Logistics Manager (see StepsModal).
  limited?: boolean;
  cards: OrderCard[];
  companies: Company[];
  currency: string;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [opened, setOpened] = useState<{
    id: string;
    preset?: Stage;
    way?: Way;
    hold?: boolean;
    packed?: boolean;
  } | null>(null);
  // Each list has the highest FO number first, until its sort button is
  // pressed: then the lowest comes first.
  const [lowestFirst, setLowestFirst] = useState<Record<string, boolean>>({});
  // "Select Orders for AWB" (under the arrow beside Create AWB): the
  // pictures on the rows turn into tick boxes, and the ticked orders' airway
  // bills (our own labels) are printed from here.
  const round = useAwbSelect();
  const selecting = round > 0;
  // Leaving the board ends it.
  useEffect(() => () => setAwbSelect(false), []);
  // (The ticks belong to the time selecting was turned on: turned on again,
  // it starts with none.)
  const [ticks, setTicks] = useState<{ round: number; ids: Set<string> }>({ round: 0, ids: NONE });
  const ticked = ticks.round === round ? ticks.ids : NONE;
  const [printError, setPrintError] = useState<string | null>(null);
  // While selecting: which orders can be packed from what is on the shelf,
  // and which cannot, so the ticks are not put blind. Asked each time
  // selecting is turned on.
  const [shelf, setShelf] = useState<{ round: number; ready: Set<string>; short: Set<string> } | null>(null);
  useEffect(() => {
    if (round === 0) return;
    let gone = false;
    packable()
      .then((found) => {
        if (!gone) setShelf({ round, ready: new Set(found.ready), short: new Set(found.short) });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [round]);
  const shelfNow = shelf && shelf.round === round ? shelf : null;
  const packOf = (card: OrderCard): "ready" | "short" | null =>
    !shelfNow || card.packing?.packedAt
      ? null
      : shelfNow.ready.has(card.id)
        ? "ready"
        : shelfNow.short.has(card.id)
          ? "short"
          : null;
  // A row dropped on "New": what came of it.
  const [moved, setMoved] = useState<{ ok?: string; error?: string } | null>(null);
  const [moving, move] = useTransition();
  const [printing, print] = useTransition();
  const tick = (ids: string[], add: boolean) => {
    setPrintError(null);
    setTicks((now) => {
      const next = new Set(now.round === round ? now.ids : NONE);
      for (const id of ids) {
        if (add) next.add(id);
        else next.delete(id);
      }
      return { round, ids: next };
    });
  };
  // From "What can be packed": selecting is turned on (if it is not), and
  // those orders are ticked, on top of what is ticked already.
  const tickForAwb = (ids: string[]) => {
    setAwbSelect(true);
    const now = awbRound();
    setPrintError(null);
    setTicks((was) => ({ round: now, ids: new Set([...(was.round === now ? was.ids : []), ...ids]) }));
  };
  // Their labels open in a new tab, ready to print. The tab is opened at
  // once, while the click still counts as the person's own.
  const printTicked = (ids: string[]) => {
    const tab = window.open("", "_blank");
    print(async () => {
      setPrintError(null);
      try {
        const result = await printOwnAwbs(ids);
        if ("error" in result) {
          tab?.close();
          return setPrintError(result.error);
        }
        if (tab) tab.location.href = result.url;
        else window.location.href = result.url;
        setAwbSelect(false);
      } catch {
        tab?.close();
        setPrintError("That did not go through. Check the connection and try again.");
      }
    });
  };
  const open = opened ? cards.find((card) => card.id === opened.id) : undefined;
  // The time, for the age on each row: it moves on every minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const inLane = (lane: Lane) =>
    cards.filter((card) =>
      lane.hold
        ? heldBack(card)
        : !heldBack(card) &&
          card.stage === lane.stage &&
          (lane.stage !== "portal" || toPrepare(card) === !!lane.prepare) &&
          (!lane.way || wayOf(card) === lane.way),
    );
  // The delivery companies the waiting orders are with: with more than one
  // (or more than one to choose from), each row says which.
  const waitingWith = [
    ...new Set(
      inLane(COMPANY)
        .filter((card) => card.companyId)
        .map((card) => card.company ?? ""),
    ),
  ].filter(Boolean);
  const company = COMPANY;
  const nameCompany = waitingWith.length > 1 || companies.length > 1;

  // The ticked orders a label can still be printed for, as the board has
  // them: list by list, each from its top.
  const laneOrder = (lane: Lane) => {
    const up = lowestFirst[lane.key] === true;
    // The starred orders (highest priority) first, whichever way it is sorted.
    const mine = inLane(lane);
    // (A company or rider with a starred order comes before the others.)
    const urgent = new Set(lane.prepare ? mine.filter(starred).map(withWhom) : []);
    return mine.sort(
      (a, b) =>
        (lane.prepare ? Number(urgent.has(withWhom(b))) - Number(urgent.has(withWhom(a))) || whomOrder(a, b) : 0) ||
        Number(starred(b)) - Number(starred(a)) ||
        (numberOf(a) - numberOf(b) || a.number - b.number) * (up ? 1 : -1),
    );
  };
  const tickedNow = selecting
    ? [NEW, PREPARE, HOLD, RIDERS].flatMap(laneOrder).filter((card) => canTick(card) && ticked.has(card.id))
    : [];
  // The board's other tools (Export for AWB, the Map) open with these.
  const tickedKey = tickedNow.map((card) => card.id).join(",");
  useEffect(() => {
    setAwbPicked(tickedKey ? tickedKey.split(",") : []);
  }, [tickedKey]);

  // What a list answers when a row is dragged over it and dropped on it.
  const zone = (lane: Lane) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!dragging) return;
      event.preventDefault();
      setOver(lane.key);
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      const card = cards.find((c) => c.id === dragging);
      setDragging(null);
      setOver(null);
      if (!card) return;
      // Onto "On hold for packing": the pop-up opens with that ticked (a
      // parcel that has gone out can't be held back).
      if (lane.hold) {
        if (!heldBack(card) && (card.stage === "new" || card.stage === "portal")) {
          setOpened({ id: card.id, hold: true });
        }
        return;
      }
      // Out of it: the hold is unticked, whichever list it is dropped on.
      const held = heldBack(card);
      // Onto "New" from a list before the parcel went out: it goes back at
      // once, with no pop-up (nothing has to be chosen for it). Its rider or
      // delivery company, and a hold on its packing, are taken off.
      if (lane.key === "new" && (card.stage === "new" || card.stage === "portal")) {
        if (card.stage === "new" && !held) return;
        const data = new FormData();
        data.set("was", card.status);
        if (card.packing) {
          data.set("packing", "1");
          if (card.packing.packedAt) data.set("packed", "on");
        }
        move(async () => {
          setMoved(null);
          try {
            const result = await setOrderProgress(card.id, null, data);
            setMoved(result?.error ? { error: `${card.name}: ${result.error}` } : { ok: `${card.name} is back in New.` });
          } catch {
            setMoved({ error: "That did not go through. Check the connection and try again." });
          }
        });
        return;
      }
      // Onto "Assigned for AWB": an order nobody has yet is given to someone
      // (the pop-up asks to whom); one that is packed, or on hold, opens
      // with that unticked.
      if (lane.prepare) {
        if (card.stage !== "portal") {
          setOpened({ id: card.id, preset: "portal", hold: held ? false : undefined });
        } else if (held || card.packing?.packedAt) {
          setOpened({ id: card.id, hold: held ? false : undefined, packed: false });
        }
        return;
      }
      // From "Assigned for AWB" onto its rider's or company's list: the
      // pop-up opens with "Packed" ticked, which is what moves it there.
      const packs = lane.stage === "portal" && toPrepare(card);
      if (held || packs || card.stage !== lane.stage || (lane.way && wayOf(card) !== lane.way)) {
        setOpened({
          id: card.id,
          preset: lane.stage,
          way: lane.way,
          hold: held ? false : undefined,
          packed: packs ? true : undefined,
        });
      }
    },
  });

  // A list: its heading (name, stock list, sort, how many) and its rows.
  const list = (lane: Lane) => {
    const up = lowestFirst[lane.key] === true;
    const mine = laneOrder(lane);
    // While orders are being selected for their airway bills: the rows a
    // label can be printed for have a tick.
    const choices = selecting ? mine.filter(canTick) : [];
    const picked = choices.filter((card) => ticked.has(card.id));
    // The ones of them whose pieces are all on the shelf.
    const canPack = choices.filter((card) => packOf(card) === "ready");
    const onlyThose = canPack.length === picked.length && canPack.every((card) => ticked.has(card.id));
    const tickable = mine.filter(canTick).map((card) => card.id);
    return (
      <>
        <header title={lane.hint} className={"flex min-h-[3.25rem] items-center gap-2 px-3 py-2 " + lane.head}>
          <lane.icon className="size-[18px] shrink-0" strokeWidth={2} />
          {/* A long name takes two or three lines, so it is read in full. */}
          <h2 className="line-clamp-3 min-w-0 flex-1 text-sm leading-[1.15rem] font-bold" title={lane.label}>
            {lane.label}
          </h2>
          {/* What to take off the shelf for the orders that have not left yet. */}
          {(lane.stage === "new" || lane.stage === "portal") &&
            (mine.length > 0 || (lane.prepare && inLane(RIDERS).length + inLane(COMPANY).length > 0)) && (
            <StockListButton
              column={lane.label}
              // ("Assigned for AWB" counts the ones that were packed from it
              // too: they are in their rider's or company's list by now.)
              ids={(lane.prepare ? [...mine, ...inLane(RIDERS), ...inLane(COMPANY)] : mine).map((card) => card.id)}
              // (With orders of it ticked on the board, it is about those.)
              picked={(lane.prepare ? [...mine, ...inLane(RIDERS), ...inLane(COMPANY)] : mine)
                .filter((card) => selecting && canTick(card) && ticked.has(card.id))
                .map((card) => card.id)}
              onTick={
                tickable.length > 0
                  ? (ids) => tickForAwb(ids.filter((id) => tickable.includes(id)))
                  : undefined
              }
            />
          )}
          <button
            type="button"
            data-column-sort={up ? "asc" : "desc"}
            onClick={() => setLowestFirst((now) => ({ ...now, [lane.key]: !up }))}
            aria-label={
              up
                ? `${lane.label}: lowest FO number first. Show the highest first`
                : `${lane.label}: highest FO number first. Show the lowest first`
            }
            title={up ? "Lowest FO number first. Click for the highest first." : "Highest FO number first. Click for the lowest first."}
            className="-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-white/70 text-stone-700 shadow-sm hover:bg-white hover:text-stone-900"
          >
            {up ? <ArrowUp01 className="size-4" /> : <ArrowDown10 className="size-4" />}
          </button>
          <span
            data-column-count
            className="rounded-full bg-white px-2 py-0.5 text-xs font-bold text-stone-800 tabular-nums shadow-sm"
          >
            {mine.length}
          </span>
        </header>
        {/* Selecting for airway bills: this list's ticks, all at once. */}
        {choices.length > 0 && (
          <div
            data-board-ticks
            className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-brand-100 bg-brand-50 px-3 py-1.5 text-xs"
          >
            <b className="tabular-nums" data-board-ticks-count>
              {picked.length} of {choices.length} ticked
            </b>
            <span className="ml-auto flex items-center gap-3">
              {picked.length < choices.length && (
                <button
                  type="button"
                  data-board-ticks-all
                  onClick={() => tick(choices.map((card) => card.id), true)}
                  className="cursor-pointer font-semibold text-brand hover:underline"
                >
                  Tick all
                </button>
              )}
              {picked.length > 0 && (
                <button
                  type="button"
                  data-board-ticks-none
                  onClick={() => tick(choices.map((card) => card.id), false)}
                  className="cursor-pointer font-semibold text-brand hover:underline"
                >
                  Untick all
                </button>
              )}
            </span>
            {/* Only the ones whose pieces are all on the shelf. */}
            {canPack.length > 0 && !onlyThose && (
              <button
                type="button"
                data-board-ticks-ready
                title="Tick only the orders whose pieces are all on the shelf"
                onClick={() => {
                  tick(choices.map((card) => card.id), false);
                  tick(canPack.map((card) => card.id), true);
                }}
                className="w-full cursor-pointer text-left font-semibold text-emerald-800 hover:underline"
              >
                Tick the {canPack.length} that can be packed
              </button>
            )}
          </div>
        )}
        {mine.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs text-stone-500">Nothing here</p>
        ) : (
          // As tall as the screen leaves room for, down to its bottom edge
          // (above the tab bar on a phone): what is over that scrolls
          // inside the list.
          <ul className="max-h-[calc(100dvh-11.5rem)] min-h-24 divide-y divide-stone-100 overflow-y-auto max-md:max-h-[calc(100dvh-22rem)]">
            {mine.map((card, at) => {
              const ribbon = ribbonOf(card);
              // Its picture is a tick box while orders are being selected.
              const picks = selecting && canTick(card);
              // "Assigned for AWB" is bunched up by company and rider: the
              // first row of each has its name over it.
              const whom = lane.prepare ? withWhom(card) : null;
              const heads = whom !== null && (at === 0 || withWhom(mine[at - 1]) !== whom);
              const age = card.madeAt !== undefined && card.stage !== "delivered" ? now - card.madeAt : null;
              return (
              <Fragment key={card.id}>
              {heads && (
                <li
                  data-awb-group={whom}
                  className="sticky top-0 z-20 flex items-center gap-2 bg-stone-100 px-3 py-1 text-[11px] font-bold tracking-wide text-stone-700 uppercase"
                >
                  <span className="min-w-0 flex-1 truncate">{whom}</span>
                  <span className="tabular-nums" data-awb-group-count>
                    {mine.filter((one) => withWhom(one) === whom).length}
                  </span>
                </li>
              )}
              <li
                data-card={card.number}
                data-tone={ribbon?.key ?? ""}
                title={ribbon?.words}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", String(card.number));
                  setDragging(card.id);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setOver(null);
                }}
                className={
                  "relative flex items-center" +
                  (dragging === card.id ? " opacity-50" : "") +
                  (picks && ticked.has(card.id) ? " bg-brand-50" : starred(card) ? " bg-amber-50" : "")
                }
              >
                {picks && (
                  <label
                    title="Tick to print its airway bill"
                    className="flex w-[3.25rem] shrink-0 cursor-pointer items-center justify-center self-stretch py-2 pl-3"
                  >
                    <input
                      type="checkbox"
                      data-card-tick
                      aria-label={`Tick order ${card.name} to print its airway bill`}
                      checked={ticked.has(card.id)}
                      onChange={(event) => tick([card.id], event.target.checked)}
                      className="size-5 cursor-pointer accent-[#5b4fd9]"
                    />
                  </label>
                )}
                {ribbon && (
                  <span
                    data-ribbon={ribbon.key}
                    role="img"
                    aria-label={ribbon.words}
                    className={"pointer-events-none absolute top-0 right-3 h-6 w-3.5 shadow-sm " + ribbon.look}
                    style={{ clipPath: "polygon(0 0, 100% 0, 100% 100%, 50% 76%, 0 100%)" }}
                  />
                )}
                <button
                  type="button"
                  // (While selecting, a click anywhere on the row ticks it.)
                  onClick={() => (picks ? tick([card.id], !ticked.has(card.id)) : setOpened({ id: card.id }))}
                  aria-label={picks ? `Tick order ${card.name}` : `Open order ${card.name}`}
                  title={ribbon ? undefined : picks ? "Tick it to print its airway bill" : "See its details and update it"}
                  className={
                    "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 pr-3 text-left hover:bg-black/5 " +
                    (picks ? "pl-2.5" : "pl-3")
                  }
                >
                  {/* What is in it, as pictures (the tick box takes their place). */}
                  {!picks && <Pictures of={card.pictures ?? []} />}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5">
                      {starred(card) && (
                        <span data-card-star title={card.star ?? undefined} className="shrink-0 self-center">
                          <Star className="size-4 fill-amber-400 text-amber-500" aria-label="Starred: highest priority" />
                        </span>
                      )}
                      <b className="text-sm leading-tight tabular-nums">{card.name}</b>
                      {card.gift && (
                        <span data-card-gift title={`Gift: ${card.gift}`} className="shrink-0 self-center text-pink-600">
                          <Gift className="size-4" aria-label={`Gift: ${card.gift}`} />
                        </span>
                      )}
                      {card.exchangeOf && (
                        <span
                          data-exchange-of={card.exchangeOf}
                          title={`Exchange of ${card.exchangeOf}`}
                          className="truncate text-[11px] font-semibold text-violet-700"
                        >
                          Exchange of {card.exchangeOf}
                        </span>
                      )}
                      {/* How long ago it was made (beside the ribbon, where there is one). */}
                      {age !== null && (
                        <span
                          suppressHydrationWarning
                          data-card-age={ageShort(age)}
                          role="img"
                          aria-label={`Made ${ageShort(age)} ago`}
                          title={`Made ${ageShort(age)} ago${card.facts?.date ? ` (${card.facts.date})` : ""}`}
                          className={
                            "ml-auto shrink-0 pl-1 text-[11px] font-semibold tabular-nums after:content-[attr(data-card-age)] " +
                            ageLook(age) +
                            (ribbon ? " mr-5" : "")
                          }
                        />
                      )}
                    </span>
                    <span className="block truncate text-xs text-stone-600">
                      {card.customer} • {card.cod === "Paid" ? "Paid" : `COD: ${card.cod}`}
                    </span>
                    {/* When the customer wants it, until it is delivered. */}
                    {card.deliveryTime && card.stage !== "delivered" && (
                      <span
                        data-card-delivery-time
                        title={`Customer's delivery time: ${card.deliveryTime}`}
                        className="mt-0.5 mr-1 inline-flex max-w-full items-center gap-1 rounded bg-sky-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold text-sky-900"
                      >
                        <Clock className="size-3 shrink-0" />
                        <span className="truncate">{card.deliveryTime}</span>
                      </span>
                    )}
                    {/* With more than one delivery company: which one. */}
                    {lane.way === "company" && nameCompany && card.companyId && card.company && (
                      <span
                        data-card-company
                        className="mt-0.5 mr-1 inline-block max-w-full truncate rounded bg-brand-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold text-brand-700"
                      >
                        {card.company}
                      </span>
                    )}
                    {/* While selecting: what the shelf says about it. */}
                    {picks && packOf(card) && (
                      <span
                        data-card-pack={packOf(card)}
                        title={
                          packOf(card) === "ready"
                            ? "Every piece of it is on the shelf"
                            : "Not every piece of it is on the shelf (orders with an airway bill, then the oldest, come first)"
                        }
                        className={
                          "mt-0.5 mr-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold " +
                          (packOf(card) === "ready" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800")
                        }
                      >
                        {packOf(card) === "ready" ? "Can be packed" : "Not enough stock"}
                      </span>
                    )}
                    {/* A ticket about it that is not done yet. */}
                    {(card.tickets ?? []).map((ticket) => (
                      <span
                        key={ticket.id}
                        data-card-ticket={ticket.name}
                        title={`Ticket ${ticket.name}: ${ticket.words}`}
                        className="mt-0.5 mr-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold text-amber-900"
                      >
                        <Ticket className="size-3" /> {ticket.name}
                      </span>
                    ))}
                    {card.exported && (
                      <span
                        data-exported
                        title="In the file for the delivery company's system. Confirm the upload to move it on."
                        className="mt-0.5 mr-1 inline-block rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800"
                      >
                        Exported, to confirm
                      </span>
                    )}
                    {/* (Printed and packed are said by the ribbon on the row.) */}
                    {card.ownAwb && !card.ownAwb.printed && (
                      <span
                        data-own-awb="missing"
                        title={card.ownAwb.words}
                        className="mt-0.5 mr-1 inline-block rounded bg-stone-200 px-1.5 py-0.5 text-[11px] font-semibold text-stone-700"
                      >
                        AWB not printed
                      </span>
                    )}
                    {card.rider && (
                      <span
                        data-rider={card.rider}
                        title={
                          card.riderNote
                            ? `${card.rider} could not deliver it: ${card.riderNote}`
                            : `With your own rider, ${card.rider}`
                        }
                        className={
                          "mt-0.5 mr-1 inline-block max-w-full truncate rounded px-1.5 py-0.5 align-bottom text-[11px] font-semibold " +
                          (card.riderNote ? "bg-rose-100 text-rose-800" : "bg-violet-100 text-violet-800")
                        }
                      >
                        {card.riderNote
                          ? `Not delivered · ${card.rider}`
                          : card.riderLater
                            ? `Scheduled ${card.riderLater} · ${card.rider}`
                            : `Rider · ${card.rider}`}
                      </span>
                    )}
                  </span>
                </button>
              </li>
              </Fragment>
              );
            })}
          </ul>
        )}
      </>
    );
  };

  // A step with one list.
  const column = (lane: Lane) => (
    <section
      key={lane.key}
      data-column={lane.hold ? "hold" : lane.prepare ? "awb" : lane.stage}
      {...zone(lane)}
      className={
        "min-w-0 overflow-hidden rounded-xl border bg-white transition " +
        (over === lane.key ? "border-brand ring-2 ring-brand-200" : "border-stone-200")
      }
    >
      {list(lane)}
    </section>
  );

  return (
    <>
      {hidden > 0 && (
        <p
          data-board-more
          className="card mb-2 border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {hidden} more {hidden === 1 ? "order is" : "orders are"} not shown here: the board holds
          the orders still on their way first. Use the list to see everything.
        </p>
      )}
      {(moving || moved) && (
        <p
          data-board-moved
          role={moved?.error ? "alert" : "status"}
          className={
            "mb-2 rounded-lg px-3 py-1.5 text-xs font-semibold " +
            (moved?.error ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-900")
          }
        >
          {moving ? "Moving it back to New…" : (moved?.error ?? moved?.ok)}
        </p>
      )}
      <div
        data-board
        className="grid grid-flow-col auto-cols-[minmax(15.5rem,1fr)] items-start gap-3 overflow-x-auto pb-2"
      >
        {column(NEW)}
        {column(PREPARE)}
        {column(HOLD)}
        {/* Two lists side by side, each a column like the others. */}
        <section data-column="portal" className="col-span-2 grid min-w-0 grid-cols-2 items-start gap-3">
          {[RIDERS, company].map((lane) => (
            <div
              key={lane.key}
              data-lane={lane.key}
              {...zone(lane)}
              className={
                "min-w-0 overflow-hidden rounded-xl border bg-white transition " +
                (over === lane.key ? "border-brand ring-2 ring-brand-200" : "border-stone-200")
              }
            >
              {list(lane)}
            </div>
          ))}
        </section>
        {column(DISPATCHED)}
        {column(DELIVERED)}
      </div>
      {/* Selecting orders for their airway bills: how many are ticked, and
          the button that prints them. It floats over the bottom of the board. */}
      {selecting && (
        <div
          data-board-print
          className="fixed bottom-5 left-1/2 z-40 w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 rounded-2xl border border-brand-200 bg-white px-4 py-2.5 text-sm shadow-2xl max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="min-w-0">
              <b className="block">Select Orders for AWB</b>
              <span className="block text-xs text-stone-600" data-board-print-count>
                {tickedNow.length === 0
                  ? "Tick the orders on the board."
                  : `${tickedNow.length} ${tickedNow.length === 1 ? "order" : "orders"} ticked`}
              </span>
              {tickedNow.length > 0 && (
                <span className="block text-[11px] text-stone-500 max-md:hidden" data-board-print-also>
                  Export for AWB, Map and the stock lists open with these.
                </span>
              )}
            </span>
            <span className="ml-auto flex items-center gap-2">
              <button
                type="button"
                data-board-print-go
                disabled={printing || tickedNow.length === 0}
                onClick={() => printTicked(tickedNow.map((card) => card.id))}
                className="btn"
              >
                <Barcode className="size-4" /> {printing ? "Working…" : "Print AWB"}
              </button>
              <button
                type="button"
                data-board-print-done
                onClick={() => {
                  setAwbSelect(false);
                  setPrintError(null);
                }}
                className="btn-secondary"
              >
                Done
              </button>
            </span>
          </div>
          {printError && (
            <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
              {printError}
            </p>
          )}
        </div>
      )}
      {open && (
        <StepsModal
          key={open.id + (opened?.preset ?? "") + (opened?.way ?? "") + (opened?.hold ?? "") + (opened?.packed ?? "")}
          order={open}
          companies={companies}
          currency={currency}
          preset={opened?.preset}
          way={opened?.way}
          hold={opened?.hold}
          packed={opened?.packed}
          limited={limited}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
