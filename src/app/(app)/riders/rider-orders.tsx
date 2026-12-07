"use client";

import { CalendarClock, ListChecks, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import type { ActionState } from "@/components/action-form";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { Badge } from "@/components/ui";
import { StepsModal } from "../orders/order-actions";
import {
  officeClearsFailed,
  officeSchedules,
  officeUndoesPickup,
  type RiderOrderStory,
  riderOrderStory,
} from "./actions";

// An order that is with a rider, as the list shows it (already written out).
export type RiderOrderRow = {
  id: string;
  name: string;
  rider: string;
  customer: string;
  where: string;
  cod: string;
  state: "failed" | "later" | "out" | "pick";
  // Under the state: the rider's reason and when, the day it is put on,
  // since when it is out, when it was given.
  words: string | null;
  // The day it is scheduled for ("2026-12-09"), if it is.
  later: string | null;
};

const stateBadge = {
  failed: <Badge tone="red">Could not deliver</Badge>,
  later: <Badge tone="purple">Scheduled</Badge>,
  out: <Badge tone="blue">Out for delivery</Badge>,
  pick: <Badge tone="amber">To pick up</Badge>,
};

// The list "Orders with riders now". A row opens the order: what the
// rider did on it, and what the office can put right (a wrong "could not
// deliver", another day, a pick-up marked by mistake).
export function RiderOrders({
  rows,
  currency,
  limited,
}: {
  rows: RiderOrderRow[];
  currency: string;
  // For the Logistics Manager: no way into the full order.
  limited: boolean;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const open = opened ? rows.find((row) => row.id === opened) : undefined;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="m-cards w-full" data-rider-orders>
          <thead className="border-b border-stone-200">
            <tr>
              <th className="th">Order</th>
              <th className="th">Rider</th>
              <th className="th">Customer</th>
              <th className="th">Where</th>
              <th className="th text-right">COD</th>
              <th className="th">Status</th>
            </tr>
          </thead>
      <tbody className="divide-y divide-stone-100">
        {rows.map((row) => (
          <tr
            key={row.id}
            data-rider-order={row.name}
            onClick={() => setOpened(row.id)}
            title="See what the rider did on it, and change it"
            className="cursor-pointer hover:bg-brand-50/60"
          >
            <td data-main className="td font-bold whitespace-nowrap">
              <button
                type="button"
                data-rider-order-open
                aria-label={`Open order ${row.name}`}
                className="cursor-pointer font-bold text-brand hover:underline"
              >
                {row.name}
              </button>
            </td>
            <td data-label="Rider" className="td">
              {row.rider}
            </td>
            <td data-label="Customer" className="td">
              {row.customer}
            </td>
            <td data-label="Where" className="td text-stone-600">
              {row.where}
            </td>
            <td data-label="COD" className="td text-right font-semibold whitespace-nowrap tabular-nums">
              {row.cod}
            </td>
            <td data-label="Status" className="td">
              <span className="block" {...(row.later ? { "data-rider-later": row.later } : {})}>
                {stateBadge[row.state]}
                {row.words && (
                  <span className={"mt-0.5 block text-xs " + (row.state === "failed" ? "text-rose-800" : "text-stone-500")}>
                    {row.words}
                  </span>
                )}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
        </table>
      </div>
      {opened && (
        <RiderOrderPeek
          key={opened}
          orderId={opened}
          name={open?.name ?? ""}
          rider={open?.rider ?? ""}
          currency={currency}
          limited={limited}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}

function RiderOrderPeek({
  orderId,
  name,
  rider,
  currency,
  limited,
  onClose,
}: {
  orderId: string;
  name: string;
  rider: string;
  currency: string;
  limited: boolean;
  onClose: () => void;
}) {
  const [story, setStory] = useState<RiderOrderStory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [day, setDay] = useState("");
  const [more, setMore] = useState(false);
  const [working, work] = useTransition();
  // Read when it opens, and again after each change.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let gone = false;
    riderOrderStory(orderId)
      .then((found) => {
        if (gone) return;
        if ("error" in found) {
          setStory(null);
          setError(found.error);
        } else {
          setStory(found);
          setDay(found.later?.day ?? "");
        }
      })
      .catch(() => {
        if (!gone) setError("It could not be loaded. Check the connection and try again.");
      });
    return () => {
      gone = true;
    };
  }, [orderId, turn]);

  const run = (action: () => Promise<ActionState>) =>
    work(async () => {
      setError(null);
      setSaid(null);
      try {
        const result = await action();
        if (result?.error) setError(result.error);
        else setSaid(result?.ok ?? "Saved.");
        setTurn((now) => now + 1);
      } catch {
        setError("That did not go through. Check the connection and try again.");
      }
    });

  // The usual pop-up of an order: another rider, delivered, cancelled.
  if (more && story) {
    return (
      <StepsModal order={story.card} companies={story.companies} currency={currency} limited={limited} onClose={onClose} />
    );
  }

  const fact = "flex justify-between gap-3 border-b border-stone-100 py-1.5 last:border-0";
  return (
    <Modal
      title={`Order ${story?.card.name ?? name}`}
      subtitle={`With ${story?.card.rider ?? rider} — what the rider did, and what you can change`}
      onClose={onClose}
      wide
    >
      <div data-rider-peek={story?.state ?? ""} className="md:grid md:grid-cols-2 md:divide-x md:divide-stone-200">
        {!story ? (
          <p className="p-4 text-sm text-stone-500 md:col-span-2" role={error ? "alert" : undefined}>
            {error ?? "Loading the order…"}
          </p>
        ) : (
          <>
            <div className="space-y-3 p-4 text-sm">
              <h3 className="text-xs font-bold tracking-wide text-stone-500 uppercase">With the rider</h3>
              <dl className="rounded-lg border border-stone-200 px-3 py-1" data-peek-facts>
                <div className={fact}>
                  <dt className="text-stone-500">Customer</dt>
                  <dd className="text-right font-semibold">
                    {story.card.customer}
                    {story.phone && <span className="block text-xs font-normal text-stone-500">{story.phone}</span>}
                  </dd>
                </div>
                <div className={fact}>
                  <dt className="text-stone-500">Where</dt>
                  <dd className="text-right">{story.card.place || "—"}</dd>
                </div>
                <div className={fact}>
                  <dt className="text-stone-500">Items</dt>
                  <dd className="text-right">{story.card.contents || "—"}</dd>
                </div>
                <div className={fact}>
                  <dt className="text-stone-500">COD</dt>
                  <dd className="text-right font-semibold tabular-nums">{story.card.cod}</dd>
                </div>
                <div className={fact}>
                  <dt className="text-stone-500">Given to {story.card.rider}</dt>
                  <dd className="text-right">{story.given ?? "—"}</dd>
                </div>
                <div className={fact}>
                  <dt className="text-stone-500">Picked up</dt>
                  <dd className="text-right">{story.picked ?? "Not yet"}</dd>
                </div>
                {(story.messaged || story.messaged2) && (
                  <div className={fact} data-peek-messaged>
                    <dt className="text-stone-500">Wrote on WhatsApp</dt>
                    <dd className="text-right">
                      {story.messaged}
                      {story.messaged2 && <span className="block">second number: {story.messaged2}</span>}
                    </dd>
                  </div>
                )}
              </dl>

              <h3 className="pt-1 text-xs font-bold tracking-wide text-stone-500 uppercase">What happened on this order</h3>
              {story.history.length === 0 ? (
                <p className="text-xs text-stone-500">Nothing written down yet.</p>
              ) : (
                <ol data-peek-history className="max-h-64 space-y-1.5 overflow-y-auto border-l-2 border-stone-200 pl-3 text-xs">
                  {story.history.map((line, index) => (
                    <li key={index}>
                      <span className="block font-semibold text-stone-800">{line.summary}</span>
                      <span className="text-stone-500">
                        {line.at} · {line.who}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="space-y-3 p-4 text-sm">
              <h3 className="text-xs font-bold tracking-wide text-stone-500 uppercase">Now, and what you can change</h3>

              {/* Where it stands, with the way back from it. */}
              <div
                data-peek-state={story.state}
                className={
                  "rounded-lg border px-3 py-2.5 " +
                  (story.state === "failed"
                    ? "border-rose-200 bg-rose-50"
                    : story.state === "later"
                      ? "border-violet-200 bg-violet-50"
                      : "border-stone-200 bg-stone-50")
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  {stateBadge[story.state]}
                  <span className="text-xs text-stone-600">
                    {story.state === "failed"
                      ? `said ${story.failed?.at}`
                      : story.state === "later"
                        ? `for ${story.later?.words}`
                        : story.state === "out"
                          ? story.picked
                            ? `since ${story.picked}`
                            : ""
                          : story.given
                            ? `given ${story.given}`
                            : ""}
                  </span>
                </div>
                {story.failed && (
                  <p className="mt-1.5 font-semibold text-rose-800" data-peek-reason>
                    {story.card.rider} said: {story.failed.note}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {story.failed && (
                    <button
                      type="button"
                      data-peek-clear
                      disabled={working}
                      onClick={() => run(() => officeClearsFailed(orderId))}
                      className="btn-secondary btn-sm"
                    >
                      <RotateCcw className="size-3.5" /> Take off this report
                    </button>
                  )}
                  {story.later && (
                    <button
                      type="button"
                      data-peek-unschedule
                      disabled={working}
                      onClick={() => run(() => officeSchedules(orderId, ""))}
                      className="btn-secondary btn-sm"
                    >
                      <RotateCcw className="size-3.5" /> Back on today&apos;s list
                    </button>
                  )}
                  {story.card.status === "shipped" && (
                    <button
                      type="button"
                      data-peek-unpick
                      disabled={working}
                      title="The rider marked it picked up by mistake"
                      onClick={() => run(() => officeUndoesPickup(orderId))}
                      className="btn-secondary btn-sm"
                    >
                      <Undo2 className="size-3.5" /> Not picked up yet
                    </button>
                  )}
                </div>
              </div>

              {/* Another day. */}
              <div className="rounded-lg border border-stone-200 px-3 py-2.5">
                <label className="block">
                  <span className="label">
                    {story.later ? "Change the day it is scheduled for" : "Schedule it for another day"}
                  </span>
                  <span className="flex gap-2">
                    <select
                      data-peek-days
                      aria-label="Day to deliver on"
                      value={day}
                      onChange={(event) => setDay(event.target.value)}
                      className="input min-w-0 flex-1"
                    >
                      <option value="">Choose the day</option>
                      {story.days.map((one, index) => (
                        <option key={one.day} value={one.day}>
                          {index === 0 ? `Tomorrow · ${one.words}` : one.words}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-peek-schedule
                      disabled={working || !day || day === story.later?.day}
                      onClick={() => run(() => officeSchedules(orderId, day))}
                      className="btn shrink-0"
                    >
                      <CalendarClock className="size-4" /> Schedule
                    </button>
                  </span>
                </label>
                <p className="mt-1.5 text-xs text-stone-500">
                  The customer asked for another day: it leaves {story.card.rider}&apos;s list of today until then
                  {story.failed ? ", and the report above is taken off" : ""}.
                </p>
              </div>

              {/* Everything else goes through the order's usual pop-up. */}
              <button type="button" data-peek-more onClick={() => setMore(true)} className="btn-secondary w-full">
                <ListChecks className="size-4" /> Another rider, delivered or cancelled…
              </button>

              {said && !error && (
                <p data-peek-said className="text-sm font-semibold text-emerald-700">
                  {said}
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm font-semibold text-rose-700">
                  {error}
                </p>
              )}
            </div>
          </>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
        {!limited && (
          <Link href={`/orders/${orderId}`} onClick={onClose} className="text-xs font-semibold text-brand hover:underline">
            Open the full order
          </Link>
        )}
        <button type="button" onClick={onClose} className="btn-secondary ml-auto">
          Close
        </button>
      </footer>
    </Modal>
  );
}
