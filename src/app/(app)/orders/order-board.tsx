"use client";

import {
  ArrowDown10,
  ArrowUp01,
  Bike,
  CircleCheck,
  Inbox,
  type LucideIcon,
  Package,
  SquarePlus,
  Truck,
} from "lucide-react";
import { useState } from "react";
import { type Company, type OrderCard, type Stage, StepsModal, type Way } from "./order-actions";
import { StockListButton } from "./stock-list";

// One list of the board: a step, or one of the two halves of the step
// "created in a delivery system" (with our riders, with a delivery company).
type Lane = {
  key: string;
  stage: Stage;
  way?: Way;
  label: string;
  // The small word on each of its rows (none on the two halves).
  pill: string | null;
  hint: string;
  icon: LucideIcon;
  head: string;
  chip: string;
};

const NEW: Lane = {
  key: "new",
  stage: "new",
  label: "New",
  pill: "New",
  hint: "Not in a delivery system yet",
  icon: Inbox,
  head: "bg-amber-50 text-amber-900",
  chip: "bg-amber-100 text-amber-900",
};
const RIDERS: Lane = {
  key: "riders",
  stage: "portal",
  way: "rider",
  label: "Assigned to Riders",
  pill: null,
  hint: "With one of our own riders, not picked up yet",
  icon: Bike,
  head: "bg-violet-50 text-violet-800",
  chip: "",
};
const COMPANY: Lane = {
  key: "company",
  stage: "portal",
  way: "company",
  label: "Created in delivery system",
  pill: null,
  hint: "With the delivery company, not handed over yet",
  icon: SquarePlus,
  head: "bg-brand-50 text-brand-700",
  chip: "",
};
const DISPATCHED: Lane = {
  key: "dispatched",
  stage: "dispatched",
  label: "Dispatched",
  pill: "Dispatched",
  hint: "On the way to the customer",
  icon: Truck,
  head: "bg-sky-50 text-sky-800",
  chip: "bg-sky-100 text-sky-800",
};
const DELIVERED: Lane = {
  key: "delivered",
  stage: "delivered",
  label: "Delivered",
  pill: "Delivered",
  hint: "Delivered in the last 7 days",
  icon: CircleCheck,
  head: "bg-emerald-50 text-emerald-800",
  chip: "bg-emerald-100 text-emerald-800",
};

// The number in an order's name ("FO046" is 46), to put the rows in order.
const numberOf = (card: OrderCard) => {
  const digits = /\d+/.exec(card.name)?.[0];
  return digits ? Number(digits) : card.number;
};

// Which way an order goes out: with one of our riders, or a delivery company.
const wayOf = (card: OrderCard): Way => (card.riderId ? "rider" : "company");

// The orders as short rows in lists, one list per step, each list scrolling
// by itself so the whole board stays on the screen. The step "created in a
// delivery system" is two lists side by side with a heavy line between
// them: the orders given to our own riders, and the ones created with the
// delivery company. A row opens the order's pop-up: its details (each with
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
  const [opened, setOpened] = useState<{ id: string; preset?: Stage; way?: Way } | null>(null);
  // Each list has the highest FO number first, until its sort button is
  // pressed: then the lowest comes first.
  const [lowestFirst, setLowestFirst] = useState<Record<string, boolean>>({});
  const open = opened ? cards.find((card) => card.id === opened.id) : undefined;

  const inLane = (lane: Lane) =>
    cards.filter((card) => card.stage === lane.stage && (!lane.way || wayOf(card) === lane.way));
  // The delivery companies the waiting orders are with (else the ones that
  // can be chosen): one or two are named on top of their list.
  const waitingWith = [
    ...new Set(
      inLane(COMPANY)
        .filter((card) => card.companyId)
        .map((card) => card.company ?? ""),
    ),
  ].filter(Boolean);
  const companyNames = waitingWith.length > 0 ? waitingWith : companies.map((company) => company.name);
  const company: Lane = {
    ...COMPANY,
    label:
      companyNames.length === 1 || companyNames.length === 2
        ? `Created in ${companyNames.join(" / ")}`
        : COMPANY.label,
  };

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
      if (card && (card.stage !== lane.stage || (lane.way && wayOf(card) !== lane.way))) {
        setOpened({ id: card.id, preset: lane.stage, way: lane.way });
      }
    },
  });

  // A list: its heading (name, stock list, sort, how many) and its rows.
  const list = (lane: Lane) => {
    const up = lowestFirst[lane.key] === true;
    const mine = inLane(lane).sort(
      (a, b) => (numberOf(a) - numberOf(b) || a.number - b.number) * (up ? 1 : -1),
    );
    return (
      <>
        <header title={lane.hint} className={"flex items-center gap-2 px-3 py-2.5 " + lane.head}>
          <lane.icon className="size-[18px] shrink-0" strokeWidth={2} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-bold" title={lane.label}>
            {lane.label}
          </h2>
          {/* What to take off the shelf for the orders that have not left yet. */}
          {(lane.stage === "new" || lane.stage === "portal") && mine.length > 0 && (
            <StockListButton column={lane.label} ids={mine.map((card) => card.id)} />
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
        {mine.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs text-stone-500">Nothing here</p>
        ) : (
          // As tall as the screen leaves room for, down to its bottom edge
          // (above the tab bar on a phone): what is over that scrolls
          // inside the list.
          <ul className="max-h-[calc(100dvh-11.5rem)] min-h-24 divide-y divide-stone-100 overflow-y-auto max-md:max-h-[calc(100dvh-22rem)]">
            {mine.map((card) => (
              <li
                key={card.id}
                data-card={card.number}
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
                className={"flex items-center " + (dragging === card.id ? "opacity-50" : "")}
              >
                <button
                  type="button"
                  onClick={() => setOpened({ id: card.id })}
                  aria-label={`Open order ${card.name}`}
                  title="See its details and update it"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-stone-50"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand">
                    <Package className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5">
                      <b className="text-sm leading-tight tabular-nums">{card.name}</b>
                      {card.exchangeOf && (
                        <span
                          data-exchange-of={card.exchangeOf}
                          title={`Exchange of ${card.exchangeOf}`}
                          className="truncate text-[11px] font-semibold text-violet-700"
                        >
                          Exchange of {card.exchangeOf}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-stone-600">
                      {card.customer} • {card.cod === "Paid" ? "Paid" : `COD: ${card.cod}`}
                    </span>
                    {/* With more than one delivery company in the list: which one. */}
                    {lane.way === "company" && waitingWith.length > 1 && card.companyId && card.company && (
                      <span
                        data-card-company
                        className="mt-0.5 mr-1 inline-block max-w-full truncate rounded bg-brand-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold text-brand-700"
                      >
                        {card.company}
                      </span>
                    )}
                    {card.exported && (
                      <span
                        data-exported
                        title="In the file for the delivery company's system. Confirm the upload to move it on."
                        className="mt-0.5 mr-1 inline-block rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800"
                      >
                        Exported, to confirm
                      </span>
                    )}
                    {card.ownAwb && (
                      <span
                        data-own-awb={card.ownAwb.printed ? "printed" : "missing"}
                        title={card.ownAwb.words}
                        className={
                          "mt-0.5 mr-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold " +
                          (card.ownAwb.printed ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-700")
                        }
                      >
                        {card.ownAwb.printed ? "AWB printed" : "AWB not printed"}
                      </span>
                    )}
                    {(card.stage === "new" || card.stage === "portal") && card.packing?.packedAt && (
                      <span
                        data-packed
                        title={`Packed ${card.packing.packedAt}`}
                        className="mt-0.5 mr-1 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800"
                      >
                        Packed
                      </span>
                    )}
                    {(card.stage === "new" || card.stage === "portal") && card.packing?.holdAt && (
                      <span
                        data-pack-hold
                        title={`On hold for packing ${card.packing.holdAt}`}
                        className="mt-0.5 mr-1 inline-block rounded bg-amber-200 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900"
                      >
                        On hold for packing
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
                  {lane.pill && (
                    <span className={"shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold " + lane.chip}>
                      {lane.pill}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  };

  // A step with one list.
  const column = (lane: Lane) => (
    <section
      key={lane.key}
      data-column={lane.stage}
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
      <div
        data-board
        className="grid grid-flow-col auto-cols-[minmax(15.5rem,1fr)] items-start gap-3 overflow-x-auto pb-2"
      >
        {column(NEW)}
        {/* Two lists in one frame, with a heavy line between them. */}
        <section
          data-column="portal"
          className="col-span-2 grid min-w-0 grid-cols-2 overflow-hidden rounded-xl border border-stone-200 bg-white"
        >
          {[RIDERS, company].map((lane) => (
            <div
              key={lane.key}
              data-lane={lane.key}
              {...zone(lane)}
              className={
                "min-w-0 transition " +
                (lane.way === "company" ? "border-l-[5px] border-stone-700 " : "") +
                (over === lane.key ? "bg-brand-50/50 ring-2 ring-brand-300 ring-inset" : "")
              }
            >
              {list(lane)}
            </div>
          ))}
        </section>
        {column(DISPATCHED)}
        {column(DELIVERED)}
      </div>
      {open && (
        <StepsModal
          key={open.id + (opened?.preset ?? "") + (opened?.way ?? "")}
          order={open}
          companies={companies}
          currency={currency}
          preset={opened?.preset}
          way={opened?.way}
          limited={limited}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
