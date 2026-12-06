"use client";

import { Banknote, Check, MapPin, MessageCircle, PackageCheck, Phone, Truck, Undo2, X } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { riderCouldNot, riderDelivered, riderHandsOver, riderPickedUp, riderTakesBack } from "./actions";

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
  street: string | null;
  instruction: string | null;
  // It replaces an earlier order: the old pieces come back with the rider.
  exchange: boolean;
  items: string[];
  // The message the WhatsApp button opens the chat with.
  hello: string;
  // What to collect at the door (0 when it was paid beforehand).
  due: number;
  dueText: string;
  // waiting – to pick up; out – picked up, on its way; delivered; back –
  // cancelled after it was picked up, to bring back.
  state: "waiting" | "out" | "delivered" | "back";
  // What the rider said when a try failed.
  problem: string | null;
  // The cash collected, once delivered.
  cashText: string | null;
  when: string;
};

export type Handover = { id: string; amount: string; to: string; day: string; confirmed: boolean };

// A number as WhatsApp wants it: with the country code, digits only. (A
// local number starting with 0 is taken to be of the Emirates.)
function forWhatsApp(phone: string) {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.startsWith("0") ? "971" + digits.slice(1) : digits;
}

const reasons = ["Customer not answering", "Customer refused", "Wrong address", "Asked for another day"];

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

export function RiderOrder({ order, currency }: { order: RiderOrderCard; currency: string }) {
  const [working, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Which question is open under the buttons.
  const [asking, setAsking] = useState<"delivered" | "failed" | null>(null);
  const [cash, setCash] = useState(order.due.toFixed(2));
  const [reason, setReason] = useState("");
  const run = (action: () => Promise<{ error?: string } | null>) =>
    start(async () => {
      setError(null);
      try {
        const result = await action();
        if (result?.error) setError(result.error);
        else setAsking(null);
      } catch {
        setError("Not saved. Check the connection and try again.");
      }
    });

  const phones = [order.phone, order.phone2].filter((one): one is string => !!one);
  const where = [order.street, order.place].filter(Boolean).join(", ");
  const link = "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2 py-2 text-xs font-bold text-stone-800 active:bg-stone-100";
  const big = "flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-3 text-sm font-extrabold text-white disabled:opacity-60";

  return (
    <li
      data-rider-order={order.name}
      data-state={order.state}
      className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm"
    >
      <div className="flex items-start gap-3 px-3.5 pt-3">
        <div className="min-w-0 flex-1">
          <p className="text-base leading-tight font-extrabold tabular-nums">
            {order.name}
            {order.exchange && (
              <span className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 align-middle text-[11px] font-bold text-violet-800">
                Exchange
              </span>
            )}
          </p>
          <p className="truncate text-sm font-semibold text-stone-700">{order.customer}</p>
        </div>
        <div className="shrink-0 text-right" data-rider-due>
          {order.state === "delivered" ? (
            <>
              <p className="text-[11px] font-semibold text-stone-500 uppercase">Collected</p>
              <p className="text-base font-extrabold text-emerald-700 tabular-nums">{order.cashText ?? "—"}</p>
            </>
          ) : order.state === "back" ? (
            <p className="rounded-lg bg-rose-100 px-2 py-1 text-xs font-bold text-rose-800">Cancelled</p>
          ) : order.due > 0 ? (
            <>
              <p className="text-[11px] font-semibold text-stone-500 uppercase">Collect</p>
              <p className="text-base font-extrabold tabular-nums">{order.dueText}</p>
            </>
          ) : (
            <p className="rounded-lg bg-emerald-100 px-2 py-1 text-xs font-bold text-emerald-800">
              Paid · collect nothing
            </p>
          )}
        </div>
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
        {order.problem && (
          <p data-rider-said className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-900">
            You reported: {order.problem}. The office will tell you what to do next.
          </p>
        )}
        {order.when && order.state !== "waiting" && (
          <p className="text-[11px] text-stone-500">
            {order.state === "delivered" ? "Delivered" : order.state === "out" ? "Picked up" : "Given to you"} {order.when}
          </p>
        )}
      </div>

      {order.state !== "delivered" && (
        <div className="flex gap-1.5 px-3.5 pt-2.5">
          {phones.map((phone) => (
            <a key={"call" + phone} href={`tel:${phone.replace(/[^\d+]/g, "")}`} className={link} data-rider-call>
              <Phone className="size-3.5" /> {phones.length > 1 ? phone : "Call"}
            </a>
          ))}
          {phones[0] && (
            <a
              // Opens the chat with the message written, ready to send.
              href={`https://wa.me/${forWhatsApp(phones[0])}?text=${encodeURIComponent(order.hello)}`}
              target="_blank"
              rel="noreferrer"
              data-rider-whatsapp
              className={link}
            >
              <MessageCircle className="size-3.5" /> WhatsApp
            </a>
          )}
          {where && (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`}
              target="_blank"
              rel="noreferrer"
              className={link}
            >
              <MapPin className="size-3.5" /> Map
            </a>
          )}
        </div>
      )}

      <div className="space-y-2 px-3.5 pt-3 pb-3.5">
        {order.state === "waiting" && (
          <button
            type="button"
            data-rider-pick
            disabled={working}
            onClick={() => run(() => riderPickedUp(order.id))}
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
              onClick={() => {
                setError(null);
                setAsking("delivered");
              }}
              className={big + " bg-emerald-600 active:bg-emerald-700"}
            >
              <PackageCheck className="size-4" /> Delivered
            </button>
            <button
              type="button"
              data-rider-fail
              onClick={() => {
                setError(null);
                setAsking("failed");
              }}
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
              if (!working) run(() => riderDelivered(order.id, cash));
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
            <div className="mt-2.5 grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => setAsking(null)}
                className="cursor-pointer rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-bold text-stone-700"
              >
                Back
              </button>
              <button type="submit" disabled={working} className={big + " bg-emerald-600 py-2.5"}>
                <Check className="size-4" /> {working ? "Saving…" : "Confirm delivered"}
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
              if (!working) run(() => riderCouldNot(order.id, reason));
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

        {error && (
          <p role="alert" className="text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

// The cash the rider holds, and handing it over: how much, and to whom.
export function CashBox({
  currency,
  holds,
  holdsText,
  waitingText,
  todayText,
  people,
  handovers,
}: {
  currency: string;
  holds: number;
  holdsText: string;
  // Handed over by the rider's own word, not confirmed by the office yet.
  waitingText: string | null;
  todayText: string;
  people: { id: string; name: string }[];
  handovers: Handover[];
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
          Collected today
          <b className="block text-sm text-white tabular-nums" data-rider-today>
            {todayText}
          </b>
        </div>
      </div>
      {waitingText && (
        <p className="px-4 pt-1.5 text-xs text-amber-200" data-rider-waiting>
          {waitingText} handed over, waiting for the office to confirm.
        </p>
      )}
      <div className="px-4 pt-3 pb-4">
        {!open ? (
          <button
            type="button"
            data-rider-handover
            disabled={holds <= 0}
            onClick={() => {
              setAmount(holds.toFixed(2));
              setOpen(true);
            }}
            className="w-full cursor-pointer rounded-xl bg-white px-3 py-3 text-sm font-extrabold text-[#0e2e2b] disabled:cursor-default disabled:bg-white/20 disabled:text-white/60"
          >
            {holds > 0 ? "Hand over cash" : "No cash to hand over"}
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
                <b className="tabular-nums">{one.amount}</b> to {one.to} · {dayWords(one.day)}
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
