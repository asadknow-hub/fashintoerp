"use client";

import {
  ArrowDown10,
  ArrowRight,
  ArrowUp01,
  CircleCheck,
  Inbox,
  LoaderCircle,
  Package,
  SquarePlus,
  Truck,
} from "lucide-react";
import { useState } from "react";
import { confirmBox } from "@/components/ask";
import { setOrderProgress } from "./actions";
import { type Company, type OrderCard, type Stage, StepsModal } from "./order-actions";
import { StockListButton } from "./stock-list";

const columns = [
  {
    stage: "new",
    label: "New",
    pill: "New",
    hint: "Not in a delivery system yet",
    icon: Inbox,
    head: "bg-amber-50 text-amber-900",
    chip: "bg-amber-100 text-amber-900",
  },
  {
    stage: "portal",
    label: "Created in delivery system",
    pill: "Created",
    hint: "With the delivery company",
    icon: SquarePlus,
    head: "bg-brand-50 text-brand-700",
    chip: "bg-brand-100 text-brand-700",
  },
  {
    stage: "dispatched",
    label: "Dispatched",
    pill: "Dispatched",
    hint: "On the way to the customer",
    icon: Truck,
    head: "bg-sky-50 text-sky-800",
    chip: "bg-sky-100 text-sky-800",
  },
  {
    stage: "delivered",
    label: "Delivered",
    pill: "Delivered",
    hint: "Delivered in the last 7 days",
    icon: CircleCheck,
    head: "bg-emerald-50 text-emerald-800",
    chip: "bg-emerald-100 text-emerald-800",
  },
] as const satisfies readonly { stage: Stage; [key: string]: unknown }[];

// The number in an order's name ("FO046" is 46), to put the rows in order.
const numberOf = (card: OrderCard) => {
  const digits = /\d+/.exec(card.name)?.[0];
  return digits ? Number(digits) : card.number;
};

// The orders as short rows in columns, one column per step, each column
// scrolling by itself so the whole board stays on the screen. A row opens
// the order's pop-up: its details (each with a copy button) beside what has
// been done. A row can also be dragged to another column, which opens the
// same pop-up with that step ticked: the company or the delivery charge is
// still asked before anything is saved. An order that is with the delivery
// company has an arrow that marks it Dispatched in one click, for handing a
// pile of parcels over quickly.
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
  const [over, setOver] = useState<Stage | null>(null);
  const [opened, setOpened] = useState<{ id: string; preset?: Stage } | null>(null);
  // Each column lists the highest FO number first, until its sort button
  // is pressed: then the lowest comes first.
  const [lowestFirst, setLowestFirst] = useState<Partial<Record<Stage, boolean>>>({});
  const open = opened ? cards.find((card) => card.id === opened.id) : undefined;
  // Orders being moved to Dispatched by their arrow, until the board shows it.
  const [sending, setSending] = useState<Set<string>>(new Set());
  // The arrow on an order that is with the delivery company: handed over, so
  // it is marked Dispatched there and then, with no pop-up. (An order with
  // no company yet gets the pop-up, to choose one.)
  const handOver = async (card: OrderCard) => {
    if (sending.has(card.id)) return;
    if (!card.companyId && !card.riderId) return setOpened({ id: card.id, preset: "dispatched" });
    setSending((now) => new Set(now).add(card.id));
    try {
      const form = new FormData();
      form.set("was", card.status);
      form.set("dispatched", "on");
      // (It stays with whoever has it: the company, or our own rider.)
      if (card.riderId) {
        form.set("rider", "on");
        form.set("riderId", card.riderId);
      } else {
        form.set("portal", "on");
        form.set("companyId", card.companyId ?? "");
      }
      const result = await setOrderProgress(card.id, null, form);
      if (result?.error) {
        await confirmBox(`Order ${card.name} was not moved. ${result.error}`, {
          title: "Not dispatched",
          yes: "OK",
          no: "Close",
        });
      }
    } catch {
      await confirmBox(`Order ${card.name} was not moved. Check the connection and try again.`, {
        title: "Not dispatched",
        yes: "OK",
        no: "Close",
      });
    } finally {
      setSending((now) => {
        const next = new Set(now);
        next.delete(card.id);
        return next;
      });
    }
  };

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
        {columns.map((column) => {
          const up = lowestFirst[column.stage] === true;
          const mine = cards
            .filter((card) => card.stage === column.stage)
            .sort((a, b) => (numberOf(a) - numberOf(b) || a.number - b.number) * (up ? 1 : -1));
          return (
            <section
              key={column.stage}
              data-column={column.stage}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(column.stage);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const card = cards.find((c) => c.id === dragging);
                setDragging(null);
                setOver(null);
                if (card && card.stage !== column.stage) {
                  setOpened({ id: card.id, preset: column.stage });
                }
              }}
              className={
                "min-w-0 overflow-hidden rounded-xl border bg-white transition " +
                (over === column.stage ? "border-brand ring-2 ring-brand-200" : "border-stone-200")
              }
            >
              <header
                title={column.hint}
                className={"flex items-center gap-2 px-3 py-2.5 " + column.head}
              >
                <column.icon className="size-[18px] shrink-0" strokeWidth={2} />
                <h2 className="min-w-0 flex-1 truncate text-sm font-bold">{column.label}</h2>
                {/* What to take off the shelf for the orders that have not left yet. */}
                {(column.stage === "new" || column.stage === "portal") && mine.length > 0 && (
                  <StockListButton column={column.label} ids={mine.map((card) => card.id)} />
                )}
                <button
                  type="button"
                  data-column-sort={up ? "asc" : "desc"}
                  onClick={() => setLowestFirst((now) => ({ ...now, [column.stage]: !up }))}
                  aria-label={
                    up
                      ? `${column.label}: lowest FO number first. Show the highest first`
                      : `${column.label}: highest FO number first. Show the lowest first`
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
                // inside the column.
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
                      className={
                        "flex items-center " +
                        (dragging === card.id || sending.has(card.id) ? "opacity-50" : "")
                      }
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
                          {card.missing > 0 && card.dispatchedAt === null && (
                            <span
                              data-waiting-stock
                              className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900"
                            >
                              Waiting for stock
                            </span>
                          )}
                        </span>
                        <span
                          className={
                            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold " + column.chip
                          }
                        >
                          {column.pill}
                        </span>
                      </button>
                      {column.stage === "portal" && (
                        <button
                          type="button"
                          data-dispatch={card.number}
                          disabled={sending.has(card.id)}
                          onClick={() => handOver(card)}
                          aria-label={`Mark order ${card.name} as dispatched`}
                          title={
                            card.rider
                              ? `Picked up by ${card.rider}: mark it Dispatched`
                              : "Given to the delivery company: mark it Dispatched"
                          }
                          className="mr-2 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-sky-300 bg-sky-50 text-sky-700 transition hover:border-sky-600 hover:bg-sky-600 hover:text-white disabled:cursor-default"
                        >
                          {sending.has(card.id) ? (
                            <LoaderCircle className="size-4 animate-spin" />
                          ) : (
                            <ArrowRight className="size-4" strokeWidth={2.4} />
                          )}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      {open && (
        <StepsModal
          key={open.id + (opened?.preset ?? "")}
          order={open}
          companies={companies}
          currency={currency}
          preset={opened?.preset}
          limited={limited}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
