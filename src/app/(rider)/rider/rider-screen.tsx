"use client";

import {
  Banknote,
  CalendarClock,
  Check,
  CheckCheck,
  LifeBuoy,
  MapPin,
  MessageCircle,
  PackageCheck,
  Phone,
  ScanBarcode,
  Star,
  StickyNote,
  Truck,
  Undo2,
  X,
} from "lucide-react";
import { useActionState, useOptimistic, useState, useSyncExternalStore, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { Scanner } from "@/components/scanner";
import { formatMoney, plainNumber } from "@/lib/format";
import { SHORT_REASONS } from "@/lib/rider-short";
import {
  riderCouldNot,
  riderDelivered,
  riderHandsOver,
  riderMessaged,
  riderNote,
  riderPickedUp,
  riderScan,
  riderSchedules,
  riderSorts,
  riderTakesBack,
} from "./actions";
import { RiderLocation } from "./rider-location";
import { lastPlace, RiderMap, routeRanks } from "./rider-map";
import { RiderRail } from "./rider-rail";

// An order as the rider sees it: who, where, what is in the parcel and what
// to collect. (No prices of the pieces, and nothing of any other order.)
export type RiderOrderCard = {
  id: string;
  name: string;
  customer: string;
  phone: string | null;
  phone2: string | null;
  // "Khalifa City, Abu Dhabi", and the street or building.
  place: string;
  city: string | null;
  area: string | null;
  street: string | null;
  // Where it is on the map: its area, found in the system's list of the
  // areas of the UAE (the middle of the city, `rough`, when the area is not
  // in it). Nothing when even the city is not known.
  spot: { lat: number; lon: number; name: string; city: string; rough: boolean } | null;
  // The place the customer sent on WhatsApp, ready to open in Google Maps.
  pin: string | null;
  instruction: string | null;
  // When the customer wants the parcel, as the office wrote it.
  deliveryTime: string | null;
  // It replaces an earlier order: the old pieces come back with the rider.
  exchange: boolean;
  // Starred by the office: the highest priority, first in its list.
  star: boolean;
  items: string[];
  // The message the WhatsApp button opens the chat with.
  hello: string;
  // What to collect at the door (0 when it was paid beforehand).
  due: number;
  dueText: string;
  // waiting – to pick up; out – picked up, on its way; later – put on
  // another day by the rider; delivered; back – cancelled after it was
  // picked up, to bring back.
  state: "waiting" | "out" | "later" | "delivered" | "back";
  // Where it is when it is not put on another day.
  base: "waiting" | "out";
  // The day it was put on ("Tue, Dec 8"), while that day is still to come.
  later: string | null;
  // It was put on today (or a day now past): due now.
  planned: boolean;
  // WhatsApp was opened for the first / the second number.
  messaged: boolean;
  messaged2: boolean;
  // What the rider said when a try failed.
  problem: string | null;
  // The rider asked the office for help with it, and it is not handed back yet.
  escalated: boolean;
  // The notes between the rider and the office, oldest first.
  notes: { body: string; who: string; mine: boolean; when: string }[];
  // The cash collected, once delivered; and, when it was less than the COD,
  // what became of the rest.
  cashText: string | null;
  short: string | null;
  when: string;
  // Shown ahead of the office's answer: the tap is still being saved.
  saving?: boolean;
};

// What a tap does to a card, shown at once (the office's answer follows).
type Change = {
  id: string;
  state: RiderOrderCard["state"];
  cash?: number;
  problem?: string | null;
  later?: string | null;
};
// The rider's orders in the order they put them in.
type Moved = { order: string[] };
export type Day = { value: string; label: string; words: string };
type Act = (change: Change | null, id: string, action: () => Promise<{ error?: string } | null>) => void;
// What the rider typed about a delivery (the cash, and why it was less): kept
// until it is saved, so it is still there when the saving failed.
type Typed = { cash: string | null; reason: string; note: string };

export type Handover = { id: string; amount: string; to: string; day: string; confirmed: boolean; paid: boolean };

// A number as WhatsApp wants it: with the country code, digits only. (A
// local number starting with 0 is taken to be of the Emirates.)
function forWhatsApp(phone: string) {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.startsWith("0") ? "971" + digits.slice(1) : digits;
}

const reasons = ["Customer not answering", "Customer refused", "Wrong address", "Asked for another day"];

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

function RiderOrder({
  order,
  currency,
  days,
  error,
  typed,
  onType,
  act,
}: {
  order: RiderOrderCard;
  currency: string;
  // The days an order can be put on.
  days: Day[];
  // What the office answered when the last tap could not be saved.
  error: string | null;
  // What was typed for a delivery that is not saved yet. (The card moves to
  // another list ahead of the saving, and is a new one when it comes back.)
  typed: Typed | null;
  onType: (typed: Typed | null) => void;
  act: Act;
}) {
  const working = order.saving === true;
  // Which question is open under the buttons.
  const [asking, setAsking] = useState<"delivered" | "failed" | "later" | null>(typed ? "delivered" : null);
  // WhatsApp opened from this screen just now (the office hears of it too).
  const [written, setWritten] = useState({ first: false, second: false });
  const messaged = order.messaged || written.first;
  const messaged2 = order.messaged2 || written.second;
  // Starts as what the order asks for at the door, and follows it while the
  // rider has not typed (the office may correct the COD meanwhile).
  const [cashTyped, setCash] = useState<string | null>(typed?.cash ?? null);
  const cash = cashTyped ?? order.due.toFixed(2);
  const [reason, setReason] = useState("");
  // Less than the COD was typed: the rider says why before it is saved.
  const typedCash = Number(plainNumber(cash.trim()) || NaN);
  const less =
    Number.isFinite(typedCash) && typedCash >= 0 ? Math.max(Math.round((order.due - typedCash) * 100) / 100, 0) : 0;
  const [shortReason, setShortReason] = useState(typed?.reason ?? "");
  const [shortNote, setShortNote] = useState(typed?.note ?? "");
  const [shortAsk, setShortAsk] = useState<string | null>(null);
  // The card changes at once; the saving goes on behind it.
  const run = (change: Change | null, action: () => Promise<{ error?: string } | null>) => {
    setAsking(null);
    onType(null);
    act(change, order.id, action);
  };

  const phones = [order.phone, order.phone2].filter((one): one is string => !!one);
  const where = [order.street, order.place].filter(Boolean).join(", ");
  const link = "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2 py-2 text-xs font-bold text-stone-800 active:bg-stone-100";
  const linkUsed =
    "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-600 px-2 py-2 text-xs font-bold text-white active:bg-emerald-700";
  // The customer's own pin when they sent one: the exact place.
  const map = order.pin ? (
    <a href={order.pin} target="_blank" rel="noreferrer" data-rider-pin className={linkUsed}>
      <MapPin className="size-3.5" /> Pin
    </a>
  ) : (
    <a
      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`}
      target="_blank"
      rel="noreferrer"
      className={link}
    >
      <MapPin className="size-3.5" /> Map
    </a>
  );
  const big = "flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-3 text-sm font-extrabold text-white disabled:opacity-60";

  return (
    <li
      data-rider-order={order.name}
      data-rider-card={order.id}
      data-state={order.state}
      data-saving={working ? "" : undefined}
      className={
        "scroll-mt-3 overflow-hidden rounded-2xl border bg-white shadow-sm " +
        (order.state === "delivered"
          ? "border-emerald-500"
          : order.star
            ? "border-amber-400 ring-2 ring-amber-200"
            : order.escalated
              ? "border-orange-300"
              : "border-stone-200")
      }
    >
      {order.state === "delivered" && (
        <p
          data-rider-done
          className="flex items-center gap-1.5 bg-emerald-600 px-3.5 py-1.5 text-xs font-extrabold tracking-wide text-white uppercase"
        >
          <Check className="size-3.5" /> Delivered
        </p>
      )}
      <div className="flex items-start gap-3 px-3.5 pt-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base leading-tight font-extrabold">{order.customer}</p>
          {(order.star || order.exchange || order.escalated) && (
            <p className="mt-1 flex flex-wrap gap-1.5">
              {order.star && (
                <span
                  data-rider-star
                  className="inline-flex items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-extrabold text-amber-950"
                >
                  <Star className="size-3 fill-amber-950" /> Priority
                </span>
              )}
              {order.exchange && (
                <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-bold text-violet-800">Exchange</span>
              )}
              {order.escalated && (
                <span
                  data-rider-escalated
                  className="inline-flex items-center gap-1 rounded bg-orange-100 px-1.5 py-0.5 text-[11px] font-bold text-orange-800"
                >
                  <LifeBuoy className="size-3" /> Escalated
                </span>
              )}
            </p>
          )}
          <div className="mt-1.5" data-rider-due>
            {order.state === "delivered" ? (
              <p className="text-sm text-stone-600">
                Collected <b className="font-extrabold text-emerald-700 tabular-nums">{order.cashText ?? "—"}</b>
                {order.short && (
                  <span className="mt-0.5 block text-xs font-semibold text-amber-800" data-rider-short-said>
                    {order.short}
                  </span>
                )}
              </p>
            ) : order.state === "back" ? (
              <p className="w-fit rounded-lg bg-rose-100 px-2 py-1 text-xs font-bold text-rose-800">Cancelled</p>
            ) : order.due > 0 ? (
              <p className="text-sm text-stone-600">
                Collect <b className="text-base font-extrabold text-stone-900 tabular-nums">{order.dueText}</b>
              </p>
            ) : (
              <p className="w-fit rounded-lg bg-emerald-100 px-2 py-1 text-xs font-bold text-emerald-800">
                Paid · collect nothing
              </p>
            )}
          </div>
        </div>
        <p
          data-rider-number
          className="shrink-0 text-right text-2xl leading-none font-black tracking-tight text-stone-900 tabular-nums"
        >
          {order.name}
        </p>
      </div>

      <div className="space-y-1.5 px-3.5 pt-2 text-sm">
        {where && (
          <p className="flex gap-1.5 text-stone-800">
            <MapPin className="mt-0.5 size-4 shrink-0 text-stone-400" />
            <span className="min-w-0">
              {order.place && <b className="font-semibold">{order.place}</b>}
              {order.street && <span className="block text-stone-600">{order.street}</span>}
            </span>
          </p>
        )}
        <ul className="text-stone-700" data-rider-items>
          {order.items.map((item, index) => (
            <li key={index} className="flex gap-1.5">
              <span className="text-stone-400">•</span>
              {item}
            </li>
          ))}
        </ul>
        {order.deliveryTime && (
          <p
            className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-900"
            data-rider-delivery-time
          >
            Deliver: {order.deliveryTime}
          </p>
        )}
        {order.instruction && (
          <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900">
            {order.instruction}
          </p>
        )}
        {order.exchange && order.state !== "delivered" && order.state !== "back" && (
          <p className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-xs font-semibold text-violet-900">
            Exchange: take the old pieces back from the customer and bring them to the office.
          </p>
        )}
        {order.state === "back" && (
          <p className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-900">
            This order was cancelled. Bring the parcel back to the office.
          </p>
        )}
        {order.planned && (order.state === "waiting" || order.state === "out") && (
          <p data-rider-planned className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-xs font-bold text-violet-900">
            <CalendarClock className="mr-1 inline size-3.5 align-text-bottom" /> The customer asked for today
          </p>
        )}
        {order.problem && (
          <p data-rider-said className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-900">
            You reported: {order.problem}. The office will tell you what to do next.
          </p>
        )}
        {order.when && order.state !== "waiting" && (
          <p className="text-[11px] text-stone-500">
            {order.state === "delivered"
              ? "Delivered"
              : order.state === "out" || (order.state === "later" && order.base === "out")
                ? "Picked up"
                : "Given to you"}{" "}
            {order.when}
          </p>
        )}
      </div>

      {order.state !== "delivered" && (
        // With a second number: two rows, calls and the map above, a
        // WhatsApp button for each number below.
        <div className={(phones.length > 1 ? "grid grid-cols-2" : "flex") + " gap-1.5 px-3.5 pt-2.5"}>
          {phones[0] && (
            <a href={`tel:${phones[0].replace(/[^\d+]/g, "")}`} className={link} data-rider-call>
              <Phone className="size-3.5" /> Call
            </a>
          )}
          {phones.length > 1 && where && map}
          {phones.map((phone, index) => {
            const sent = index === 0 ? messaged : messaged2;
            return (
              <a
                key={phone}
                // Opens the chat with the message written, ready to send.
                href={`https://wa.me/${forWhatsApp(phone)}?text=${encodeURIComponent(order.hello)}`}
                target="_blank"
                rel="noreferrer"
                data-rider-whatsapp={index === 0 ? "first" : "second"}
                data-messaged={sent ? "" : undefined}
                title={sent ? "You opened WhatsApp for this number" : undefined}
                // Marked once used, so it is plain who has been written to.
                onClick={() => {
                  setWritten((was) => (index === 0 ? { ...was, first: true } : { ...was, second: true }));
                  if (!sent) void riderMessaged(order.id, index === 1).catch(() => {});
                }}
                className={sent ? linkUsed : link}
              >
                {sent ? <CheckCheck className="size-3.5" /> : <MessageCircle className="size-3.5" />}
                {phones.length > 1 ? (index === 0 ? "WhatsApp 1" : "WhatsApp 2") : "WhatsApp"}
              </a>
            );
          })}
          {phones.length < 2 && where && map}
        </div>
      )}

      <div className="space-y-2 px-3.5 pt-3 pb-3.5">
        {order.state === "waiting" && (
          <button
            type="button"
            data-rider-pick
            disabled={working}
            onClick={() => run({ id: order.id, state: "out" }, () => riderPickedUp(order.id))}
            className={big + " bg-amber-500 active:bg-amber-600"}
          >
            <Truck className="size-4" /> {working ? "Saving…" : "Picked up"}
          </button>
        )}

        {order.state === "out" && asking === null && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              data-rider-deliver
              onClick={() => setAsking("delivered")}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-3 text-sm font-extrabold text-emerald-800 active:bg-emerald-100"
            >
              <PackageCheck className="size-4" /> Delivery
            </button>
            <button
              type="button"
              data-rider-fail
              onClick={() => setAsking("failed")}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-rose-300 bg-white px-3 py-3 text-sm font-extrabold text-rose-700 active:bg-rose-50"
            >
              <Undo2 className="size-4" /> Not delivered
            </button>
          </div>
        )}

        {order.state === "out" && asking === "delivered" && (
          <form
            data-rider-delivered-form
            className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (working) return;
              const sum = Number(plainNumber(cash.trim()));
              if (less >= 0.01 && !shortReason) return setShortAsk("Say why you took less.");
              if (less >= 0.01 && shortReason === "other" && !shortNote.trim()) {
                return setShortAsk("Write in a few words why.");
              }
              setShortAsk(null);
              run(
                // (An amount that can't be read is left for the office to refuse.)
                cash.trim() !== "" && Number.isFinite(sum) && sum >= 0
                  ? { id: order.id, state: "delivered", cash: sum }
                  : null,
                async () => {
                  const answer = await riderDelivered(
                    order.id,
                    cash,
                    less >= 0.01 ? { reason: shortReason, note: shortNote } : undefined,
                  );
                  if (!answer?.error) onType(null);
                  return answer;
                },
              );
              onType({ cash: cashTyped, reason: shortReason, note: shortNote });
            }}
          >
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-emerald-900">
                Cash you collected ({currency})
              </span>
              <input
                value={cash}
                onChange={(event) => setCash(event.target.value)}
                inputMode="decimal"
                aria-label="Cash you collected"
                className="w-full rounded-lg border border-emerald-300 bg-white px-3 py-2.5 text-lg font-extrabold tabular-nums outline-none focus:border-emerald-600"
              />
            </label>
            <p className="mt-1 text-[11px] text-emerald-900">
              {order.due > 0
                ? `The customer owes ${order.dueText}. Change the amount only if you took something else.`
                : "This order was paid beforehand: nothing to collect."}
            </p>
            {less >= 0.01 && (
              <fieldset className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 p-2.5" data-rider-short>
                <legend className="px-1 text-xs font-extrabold text-amber-900">
                  {formatMoney(less, currency)} less. Why?
                </legend>
                <div className="space-y-1">
                  {SHORT_REASONS.map((one) => (
                    <label
                      key={one.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2.5 py-2 text-xs font-semibold text-stone-800"
                    >
                      <input
                        type="radio"
                        name={`short-${order.id}`}
                        value={one.key}
                        checked={shortReason === one.key}
                        onChange={() => {
                          setShortReason(one.key);
                          setShortAsk(null);
                        }}
                        className="size-4 accent-emerald-600"
                      />
                      {one.label}
                    </label>
                  ))}
                </div>
                {shortReason && (
                  <input
                    value={shortNote}
                    onChange={(event) => setShortNote(event.target.value)}
                    maxLength={200}
                    aria-label="More about why"
                    placeholder={
                      shortReason === "agreed"
                        ? "Who agreed? (if you know)"
                        : shortReason === "other"
                          ? "Write why"
                          : "Anything to add? (not needed)"
                    }
                    data-rider-short-note
                    className="mt-1.5 w-full rounded-lg border border-amber-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600"
                  />
                )}
                <p className="mt-1.5 text-[11px] text-amber-900">
                  The office sees this. If nothing was agreed, the missing cash can be put on you.
                </p>
              </fieldset>
            )}
            {shortAsk && (
              <p role="alert" className="mt-2 text-xs font-bold text-rose-700" data-rider-short-ask>
                {shortAsk}
              </p>
            )}
            <div className="mt-2.5 grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => setAsking(null)}
                className="cursor-pointer rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-bold text-stone-700"
              >
                Back
              </button>
              <button type="submit" disabled={working} className={big + " bg-emerald-600 py-2.5"}>
                <Check className="size-4" /> {working ? "Saving…" : "Mark as Delivered"}
              </button>
            </div>
          </form>
        )}

        {order.state === "out" && asking === "failed" && (
          <form
            data-rider-failed-form
            className="rounded-xl border border-rose-200 bg-rose-50 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!working) {
                run({ id: order.id, state: "out", problem: reason.trim() }, () => riderCouldNot(order.id, reason));
              }
            }}
          >
            <p className="mb-1.5 text-xs font-bold text-rose-900">Why could it not be delivered?</p>
            <div className="flex flex-wrap gap-1.5">
              {reasons.map((one) => (
                <button
                  key={one}
                  type="button"
                  onClick={() => setReason(one)}
                  className={
                    "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold " +
                    (reason === one
                      ? "border-rose-600 bg-rose-600 text-white"
                      : "border-rose-200 bg-white text-rose-800")
                  }
                >
                  {one}
                </button>
              ))}
            </div>
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              placeholder="Or type what happened"
              aria-label="Why it could not be delivered"
              className="mt-2 w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm outline-none focus:border-rose-600"
            />
            <div className="mt-2.5 grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => setAsking(null)}
                className="cursor-pointer rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-bold text-stone-700"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={working || reason.trim() === ""}
                className={big + " bg-rose-600 py-2.5"}
              >
                {working ? "Saving…" : "Tell the office"}
              </button>
            </div>
          </form>
        )}

        {/* The customer wants it another day: off today's lists until then. */}
        {(order.state === "waiting" || order.state === "out") && asking === null && (
          <button
            type="button"
            data-rider-later
            disabled={working}
            onClick={() => setAsking("later")}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs font-bold text-stone-700 active:bg-stone-100"
          >
            <CalendarClock className="size-3.5" /> Customer wants another day
          </button>
        )}
        {(order.state === "waiting" || order.state === "out") && asking === "later" && (
          <div data-rider-later-form className="rounded-xl border border-violet-200 bg-violet-50 p-3">
            <p className="mb-1.5 text-xs font-bold text-violet-900">Which day did the customer ask for?</p>
            <div className="grid grid-cols-2 gap-1.5">
              {days.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  data-rider-day={day.value}
                  onClick={() =>
                    run({ id: order.id, state: "later", later: day.words }, () => riderSchedules(order.id, day.value))
                  }
                  className="cursor-pointer rounded-lg border border-violet-200 bg-white px-2 py-2 text-xs font-bold text-violet-900 active:bg-violet-100"
                >
                  {day.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setAsking(null)}
              className="mt-2 w-full cursor-pointer rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-bold text-stone-700"
            >
              Back
            </button>
          </div>
        )}
        {order.state === "later" && (
          <>
            <p data-rider-scheduled className="rounded-lg bg-violet-50 px-2.5 py-2 text-sm font-bold text-violet-900">
              <CalendarClock className="mr-1 inline size-4 align-text-bottom" /> Scheduled for {order.later}
            </p>
            <button
              type="button"
              data-rider-today
              disabled={working}
              onClick={() => run({ id: order.id, state: order.base, later: null }, () => riderSchedules(order.id, ""))}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm font-bold text-stone-800 active:bg-stone-100"
            >
              <Undo2 className="size-4" /> {working ? "Saving…" : "Back to today's list"}
            </button>
          </>
        )}

        {order.state !== "delivered" && order.state !== "back" && <RiderTalk order={order} />}

        {error && (
          <p role="alert" className="text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

const helpReasons = ["Customer not answering", "Phone switched off", "Wrong or no address", "Customer asked to call later"];

// The notes between the rider and the office on an order, and the two
// buttons under them: "Note" (just a note) and "Escalate" (the office is
// asked to reach the customer, and hands the order back with what it found).
function RiderTalk({ order }: { order: RiderOrderCard }) {
  const [asking, setAsking] = useState<"note" | "escalate" | null>(null);
  const [typed, setTyped] = useState("");
  const [sending, send] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const submit = () => {
    const escalate = asking === "escalate";
    setProblem(null);
    send(async () => {
      const result = await riderNote(order.id, typed, escalate).catch(() => ({
        error: "Not sent. Check the connection and try again.",
      }));
      if (result?.error) setProblem(result.error);
      else {
        setTyped("");
        setAsking(null);
      }
    });
  };
  return (
    <div className="space-y-2" data-rider-talk>
      {order.escalated && (
        <p className="rounded-lg bg-orange-50 px-2.5 py-1.5 text-xs font-semibold text-orange-900" data-rider-escalated-note>
          Escalated: the office is trying to reach the customer, and will hand it back to you.
        </p>
      )}
      {order.notes.length > 0 && (
        <ul className="space-y-1" data-rider-notes>
          {order.notes.map((note, index) => (
            <li
              key={index}
              data-rider-note-line={note.mine ? "mine" : "office"}
              className={
                "rounded-lg px-2.5 py-1.5 text-xs " +
                (note.mine ? "bg-stone-100 text-stone-800" : "bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200")
              }
            >
              <b className="font-bold">{note.mine ? "You" : `Office · ${note.who}`}</b>
              <span className="text-stone-500"> · {note.when}</span>
              <span className="block whitespace-pre-line">{note.body}</span>
            </li>
          ))}
        </ul>
      )}
      {asking === null ? (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-rider-note
            onClick={() => setAsking("note")}
            className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 active:bg-stone-100"
          >
            <StickyNote className="size-3.5" /> Note
          </button>
          <button
            type="button"
            data-rider-escalate
            disabled={order.escalated}
            onClick={() => setAsking("escalate")}
            className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-orange-300 bg-orange-50 px-3 py-2 text-xs font-bold text-orange-800 active:bg-orange-100 disabled:cursor-default disabled:opacity-60"
          >
            <LifeBuoy className="size-3.5" /> {order.escalated ? "Escalated" : "Escalate"}
          </button>
        </div>
      ) : (
        <form
          data-rider-talk-form={asking}
          className={
            "rounded-xl border p-3 " + (asking === "escalate" ? "border-orange-200 bg-orange-50" : "border-stone-200 bg-stone-50")
          }
          onSubmit={(event) => {
            event.preventDefault();
            if (!sending) submit();
          }}
        >
          <p className="mb-1.5 text-xs font-bold text-stone-800">
            {asking === "escalate"
              ? "Ask the office for help: they will contact the customer and hand it back to you."
              : "A note on this order (the office sees it)."}
          </p>
          {asking === "escalate" && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {helpReasons.map((one) => (
                <button
                  key={one}
                  type="button"
                  data-rider-help={one}
                  onClick={() => setTyped(one)}
                  className={
                    "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold " +
                    (typed === one ? "border-orange-600 bg-orange-600 text-white" : "border-orange-200 bg-white text-orange-900")
                  }
                >
                  {one}
                </button>
              ))}
            </div>
          )}
          <textarea
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            maxLength={1000}
            rows={2}
            aria-label={asking === "escalate" ? "What the office should know" : "Your note"}
            placeholder={asking === "escalate" ? "Or type what happened" : "For example: tried twice, no answer"}
            className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand"
          />
          {problem && (
            <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
              {problem}
            </p>
          )}
          <div className="mt-2 grid grid-cols-[auto_1fr] gap-2">
            <button
              type="button"
              onClick={() => {
                setAsking(null);
                setProblem(null);
              }}
              className="cursor-pointer rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-bold text-stone-700"
            >
              Back
            </button>
            <button
              type="submit"
              data-rider-talk-send
              disabled={sending || typed.trim() === ""}
              className={
                "flex cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-extrabold text-white disabled:opacity-60 " +
                (asking === "escalate" ? "bg-orange-600" : "bg-[#0e2e2b]")
              }
            >
              {sending ? "Sending…" : asking === "escalate" ? "Escalate to the office" : "Add note"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// "In map order": the rider's lists follow the round on the map, nearest
// stop first; off again, they are back in the rider's own order. Kept on the
// phone, so it stays as the rider left it.
const ROUTE = "rider-route-order";
const routeStore = {
  subscribe(changed: () => void) {
    window.addEventListener("storage", changed);
    window.addEventListener(ROUTE, changed);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(ROUTE, changed);
    };
  },
  now() {
    try {
      return window.localStorage.getItem(ROUTE) === "1";
    } catch {
      return false;
    }
  },
  set(on: boolean) {
    try {
      if (on) window.localStorage.setItem(ROUTE, "1");
      else window.localStorage.removeItem(ROUTE);
    } catch {
      // Nothing to keep it in: it lasts until the page is left.
    }
    window.dispatchEvent(new Event(ROUTE));
  },
};

type List = { key: RiderOrderCard["state"]; title: string; empty: string; tone: string };

// The rider's whole screen under their name: the cash, and the orders in
// their lists. A tap shows at once: the card moves to its next list and the
// cash goes up while the office is still being told. If the office says no
// (or there is no signal), the card goes back and says why.
export function RiderHome({
  cards,
  lists,
  days,
  currency,
  holds,
  commission,
  today,
  waitingText,
  people,
  handovers,
  added,
}: {
  cards: RiderOrderCard[];
  lists: readonly List[];
  days: Day[];
  currency: string;
  // The cash with the rider, and what they collected on the trip that is going.
  holds: number;
  // Their commission on the deliveries of this trip: kept out of the cash.
  commission: number;
  today: number;
  waitingText: string | null;
  people: { id: string; name: string }[];
  handovers: Handover[];
  // Orders of past trips whose missing cash the office put on them since
  // they last gave cash: "FO12: AED 50.00".
  added: string[];
}) {
  const [, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  // The pop-up that reads a parcel's barcode with the camera.
  const [scanning, setScanning] = useState(false);
  const [now, show] = useOptimistic({ cards, extra: 0 }, (was, one: Change | Moved) => {
    // The rider moved an order up or down: the cards follow at once.
    if ("order" in one) {
      const place = new Map(one.order.map((id, index) => [id, index]));
      return {
        ...was,
        cards: [...was.cards].sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity)),
      };
    }
    return {
    cards: was.cards.map((card) =>
      card.id === one.id
        ? {
            ...card,
            state: one.state,
            saving: true,
            cashText: one.cash === undefined ? card.cashText : formatMoney(one.cash, currency),
            problem: one.problem === undefined ? (one.state === "out" ? card.problem : null) : one.problem,
            later: one.later === undefined ? card.later : one.later,
          }
        : card,
    ),
    extra: was.extra + (one.cash ?? 0),
    };
  });
  const say = (id: string, message: string | null) =>
    setErrors((was) => {
      const next = { ...was };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });
  const keep = (id: string, what: Typed | null) =>
    setTyped((was) => {
      const next = { ...was };
      if (what) next[id] = what;
      else delete next[id];
      return next;
    });
  const act: Act = (change, id, action) => {
    say(id, null);
    start(async () => {
      if (change) show(change);
      try {
        const result = await action();
        if (result?.error) say(id, result.error);
      } catch {
        say(id, "Not saved. Check the connection and try again.");
      }
    });
  };
  const routeOn = useSyncExternalStore(routeStore.subscribe, routeStore.now, () => false);
  // In map order: the orders of each list as the map's round goes.
  const ranks = routeOn ? routeRanks(now.cards, lastPlace()) : null;
  const rank = (card: RiderOrderCard) => ranks?.get(card.id) ?? Infinity;
  // The starred orders (the office's highest priority) are first in their
  // list, wherever the rider put them.
  const shown = [...now.cards].sort((a, b) => Number(b.star) - Number(a.star) || (ranks ? rank(a) - rank(b) : 0));
  // The lists of what is still to do, for the strip of orders at the side.
  const todo = lists
    .filter((list) => list.key !== "delivered")
    .map((list) => ({ ...list, cards: shown.filter((one) => one.state === list.key) }));
  // One list was put in a new order: the whole of the rider's orders is
  // kept in the order it is now shown in.
  const sorted = (key: RiderOrderCard["state"], ids: string[], moved: string) => {
    const order = lists.flatMap((list) =>
      list.key === key ? ids : shown.filter((one) => one.state === list.key).map((one) => one.id),
    );
    say(moved, null);
    start(async () => {
      show({ order });
      try {
        const result = await riderSorts(order);
        if (result?.error) say(moved, result.error);
      } catch {
        say(moved, "The new order of the list was not saved. Check the connection and try again.");
      }
    });
  };
  return (
    <>
      <RiderRail groups={todo} onSort={sorted} route={routeOn} onRoute={() => routeStore.set(!routeOn)} />
      <CashBox
        currency={currency}
        holds={Math.round((holds + now.extra) * 100) / 100}
        commission={commission}
        waitingText={waitingText}
        todayText={formatMoney(today + now.extra, currency)}
        people={people}
        handovers={handovers}
        added={added}
      />
      <button
        type="button"
        data-rider-scan
        onClick={() => setScanning(true)}
        className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-3 text-sm font-extrabold text-white shadow-sm active:opacity-90"
      >
        <ScanBarcode className="size-5" />
        Scan a parcel to pick it up
      </button>
      {scanning && (
        <Modal
          title="Scan a parcel"
          subtitle="Point the camera at the barcode on the parcel's AWB: it is marked as picked up."
          onClose={() => setScanning(false)}
        >
          <Scanner
            onScan={riderScan}
            doneWord="picked up"
            onShow={(id) => {
              setScanning(false);
              // (Once the pop-up is gone and the page can move again.)
              setTimeout(() => {
                const card = document.querySelector<HTMLElement>(`main [data-rider-card="${id}"]`);
                card?.scrollIntoView({ behavior: "smooth", block: "center" });
              }, 80);
            }}
          />
        </Modal>
      )}
      <RiderLocation />
      <RiderMap cards={shown} />
      {routeOn && (
        <p className="mt-2 flex items-center gap-2 rounded-xl bg-[#fdf4ce] px-3 py-2 text-xs font-semibold text-[#0e2e2b]" data-route-on>
          Your orders are in map order: nearest stop first.
          <button
            type="button"
            onClick={() => routeStore.set(false)}
            className="ml-auto shrink-0 cursor-pointer font-extrabold underline"
          >
            Back to my order
          </button>
        </p>
      )}
      {lists.map((list) => {
        const mine = shown.filter((one) => one.state === list.key);
        if (mine.length === 0 && !list.empty) return null;
        return (
          <section key={list.key} className="mt-5" data-rider-list={list.key}>
            <h2 className="mb-2 flex items-center gap-2 text-sm font-extrabold tracking-tight">
              <span className={"size-2.5 rounded-full " + list.tone} />
              {list.title}
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-bold text-stone-600 tabular-nums">
                {mine.length}
              </span>
            </h2>
            {mine.length === 0 ? (
              <p className="rounded-xl border border-dashed border-stone-300 px-3 py-4 text-center text-sm text-stone-500">
                {list.empty}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {mine.map((one) => (
                  <RiderOrder
                    key={one.id}
                    order={one}
                    currency={currency}
                    days={days}
                    error={errors[one.id] ?? null}
                    typed={typed[one.id] ?? null}
                    onType={(what) => keep(one.id, what)}
                    act={act}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

// The cash the rider holds, and handing it over: how much, and to whom.
function CashBox({
  currency,
  holds,
  commission,
  waitingText,
  todayText,
  people,
  handovers,
  added,
}: {
  currency: string;
  // Less than nothing: their pay was more than the cash they collected, and
  // the office owes them the rest.
  holds: number;
  commission: number;
  // Handed over by the rider's own word, not confirmed by the office yet.
  waitingText: string | null;
  todayText: string;
  people: { id: string; name: string }[];
  handovers: Handover[];
  added: string[];
}) {
  const [open, setOpen] = useState(false);
  const [result, send, sending] = useActionState(riderHandsOver, null);
  const [seen, setSeen] = useState(result);
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  // Kept here, so what was typed stays when the office's answer is "no".
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState(people.length === 1 ? people[0].id : "");
  const [note, setNote] = useState("");
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) {
      setOpen(false);
      setNote("");
    }
  }
  // What is theirs to hand over: the cash, less their commission.
  const due = Math.max(Math.round((holds - commission) * 100) / 100, 0);
  const holdsText = formatMoney(Math.max(holds, 0), currency);
  return (
    <section data-rider-cash className="overflow-hidden rounded-2xl bg-[#0e2e2b] text-white shadow-sm">
      <div className="flex items-end gap-3 px-4 pt-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100/80 uppercase">
            <Banknote className="size-4" /> Cash with you
          </p>
          <p className="text-3xl leading-tight font-extrabold tabular-nums" data-rider-holds>
            {holdsText}
          </p>
        </div>
        <div className="shrink-0 pb-1 text-right text-xs text-emerald-100/80">
          Collected this trip
          <b className="block text-sm text-white tabular-nums" data-rider-today>
            {todayText}
          </b>
        </div>
      </div>
      {holds < -0.004 ? (
        <p className="px-4 pt-1.5 text-xs text-emerald-100" data-rider-owed>
          The office owes you <b className="text-white">{formatMoney(-holds, currency)}</b> of your commission.
        </p>
      ) : (
        commission > 0 && (
          <p className="px-4 pt-1.5 text-xs text-emerald-100" data-rider-commission>
            Your commission this trip: <b className="text-white">{formatMoney(commission, currency)}</b>, yours to
            keep. To hand over: <b className="text-white" data-rider-due>{formatMoney(due, currency)}</b>
          </p>
        )
      )}
      {waitingText && (
        <p className="px-4 pt-1.5 text-xs text-amber-200" data-rider-waiting>
          {waitingText} handed over, waiting for the office to confirm.
        </p>
      )}
      {added.length > 0 && (
        <p className="px-4 pt-1.5 text-xs text-amber-200" data-rider-added>
          With cash that was not collected on earlier orders, which the office says you owe: {added.join(", ")}.
        </p>
      )}
      <div className="px-4 pt-3 pb-4">
        {!open ? (
          <button
            type="button"
            data-rider-handover
            disabled={due <= 0}
            onClick={() => {
              setAmount(due.toFixed(2));
              setOpen(true);
            }}
            className="w-full cursor-pointer rounded-xl bg-white px-3 py-3 text-sm font-extrabold text-[#0e2e2b] disabled:cursor-default disabled:bg-white/20 disabled:text-white/60"
          >
            {due > 0 ? "Hand over cash" : "No cash to hand over"}
          </button>
        ) : (
          <form
            data-rider-handover-form
            className="rounded-xl bg-white p-3 text-stone-900"
            // Sent by hand, so the form is not emptied when the answer is "no".
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              if (!sending) start(() => send(form));
            }}
          >
            <label className="block">
              <span className="mb-1 block text-xs font-bold">How much are you handing over? ({currency})</span>
              <input
                name="amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                inputMode="decimal"
                aria-label="Amount handed over"
                className="w-full rounded-lg border border-stone-300 px-3 py-2.5 text-lg font-extrabold tabular-nums outline-none focus:border-brand"
              />
            </label>
            <label className="mt-2.5 block">
              <span className="mb-1 block text-xs font-bold">Given to</span>
              <select
                name="to"
                required
                value={to}
                onChange={(event) => setTo(event.target.value)}
                aria-label="Given to"
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm font-semibold outline-none focus:border-brand"
              >
                <option value="">Choose who took the cash</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="mt-2.5 block">
              <span className="mb-1 block text-xs font-bold">Note (optional)</span>
              <input
                name="note"
                maxLength={200}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-brand"
              />
            </label>
            {result?.error && (
              <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">
                {result.error}
              </p>
            )}
            <div className="mt-3 grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-bold text-stone-700"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={sending}
                className="cursor-pointer rounded-xl bg-[#0e2e2b] px-3 py-2.5 text-sm font-extrabold text-white disabled:opacity-60"
              >
                {sending ? "Saving…" : "I handed it over"}
              </button>
            </div>
          </form>
        )}
        {result?.ok && !open && (
          <p role="status" className="mt-2 text-xs text-emerald-100">
            {result.ok}
          </p>
        )}
      </div>
      {handovers.length > 0 && (
        <ul className="divide-y divide-white/10 border-t border-white/10 text-xs" data-rider-handovers>
          {handovers.map((one) => (
            <li key={one.id} className="flex items-center gap-2 px-4 py-2">
              <span className="min-w-0 flex-1 truncate">
                {one.paid ? (
                  <>
                    <b className="tabular-nums">{one.amount}</b> paid to you by {one.to} · {dayWords(one.day)}
                  </>
                ) : (
                  <>
                    <b className="tabular-nums">{one.amount}</b> to {one.to} · {dayWords(one.day)}
                  </>
                )}
              </span>
              {one.confirmed ? (
                <span className="flex shrink-0 items-center gap-1 font-semibold text-emerald-300">
                  <Check className="size-3.5" /> Received
                </span>
              ) : (
                <>
                  <span className="shrink-0 font-semibold text-amber-200">Waiting</span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Remove the handover of ${one.amount}`}
                    title="Written by mistake: remove it"
                    onClick={async () => {
                      if (
                        !(await confirmBox(`Remove the handover of ${one.amount} to ${one.to}?\nOnly if you wrote it by mistake: the cash counts as with you again.`, {
                          title: "Remove handover",
                          yes: "Remove",
                          danger: true,
                        }))
                      ) {
                        return;
                      }
                      start(async () => {
                        const answer = await riderTakesBack(one.id);
                        setProblem(answer?.error ?? null);
                      });
                    }}
                    className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white"
                  >
                    <X className="size-3.5" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p role="alert" className="px-4 pb-3 text-xs font-semibold text-rose-200">
          {problem}
        </p>
      )}
    </section>
  );
}
