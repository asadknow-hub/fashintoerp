"use client";

import { LifeBuoy, MessageCircle, Phone, Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { PinLocation } from "../orders/pin-edit";
import { officeRiderReply } from "./actions";

export type Escalation = {
  id: string;
  name: string;
  rider: string;
  customer: string;
  phones: string[];
  place: string;
  // The place the customer sent on WhatsApp, and its exact point.
  pin: string | null;
  pinAt: { lat: number; lon: number } | null;
  due: string;
  since: string;
  notes: { who: string; body: string; when: string; rider: boolean }[];
};

// A number as WhatsApp wants it: with the country code, digits only.
const forWhatsApp = (phone: string) => {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.startsWith("0") ? "971" + digits.slice(1) : digits;
};

const answers = ["Customer will answer now, call again", "Customer will be home later today", "New address sent on WhatsApp", "Deliver tomorrow"];

// The orders riders escalated to the office ("Customer not answering"):
// someone of the office tries to reach the customer, writes what they found
// out, and hands the order back to the rider.
export function Escalations({ list }: { list: Escalation[] }) {
  if (list.length === 0) return null;
  return (
    <section className="mb-5" data-escalations>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-extrabold tracking-tight">
        <LifeBuoy className="size-4 text-orange-600" />
        Escalated by riders
        <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800 tabular-nums">{list.length}</span>
      </h2>
      <p className="mb-2 text-xs text-stone-500">
        The rider needs help with these. Reach the customer, then hand the order back to the rider with what they said.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {list.map((one) => (
          <EscalationCard key={one.id} one={one} />
        ))}
      </div>
    </section>
  );
}

function EscalationCard({ one }: { one: Escalation }) {
  const [typed, setTyped] = useState("");
  const [busy, start] = useTransition();
  const [said, setSaid] = useState<{ error?: string; ok?: string } | null>(null);
  const send = (handBack: boolean) =>
    start(async () => {
      setSaid(null);
      const result = await officeRiderReply(one.id, typed, handBack).catch(() => ({
        error: "Not sent. Check the connection and try again.",
      }));
      setSaid(result ?? null);
      if (!result?.error) setTyped("");
    });
  return (
    <article className="card border-orange-200 p-4" data-escalation={one.name}>
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">{one.customer}</p>
          <p className="text-xs text-stone-500">
            {one.place || "No place written"} · rider <b className="text-stone-700">{one.rider}</b> · escalated {one.since}
          </p>
          <p className="mt-0.5 text-xs text-stone-600">{one.due}</p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-stone-500" data-escalation-pin>
            Pin location: <PinLocation orderId={one.id} name={one.name} pin={one.pin} exact={one.pinAt} />
          </p>
        </div>
        <Link href={`/orders/${one.id}`} className="shrink-0 text-xl leading-none font-black text-brand tabular-nums hover:underline">
          {one.name}
        </Link>
      </header>
      {one.phones.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {one.phones.map((phone) => (
            <span key={phone} className="flex gap-1.5">
              <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-xs" data-escalation-call>
                <Phone className="size-3.5" /> {phone}
              </a>
              <a
                href={`https://wa.me/${forWhatsApp(phone)}`}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-xs"
              >
                <MessageCircle className="size-3.5" /> WhatsApp
              </a>
            </span>
          ))}
        </div>
      )}
      <ul className="mt-3 space-y-1" data-escalation-notes>
        {one.notes.map((note, index) => (
          <li
            key={index}
            className={"rounded-lg px-2.5 py-1.5 text-xs " + (note.rider ? "bg-orange-50 text-orange-950" : "bg-emerald-50 text-emerald-950")}
          >
            <b>{note.rider ? `Rider · ${note.who}` : note.who}</b>
            <span className="text-stone-500"> · {note.when}</span>
            <span className="block whitespace-pre-line">{note.body}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {answers.map((answer) => (
          <button
            key={answer}
            type="button"
            onClick={() => setTyped(answer)}
            className={
              "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold " +
              (typed === answer ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
            }
          >
            {answer}
          </button>
        ))}
      </div>
      <textarea
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        maxLength={1000}
        rows={2}
        aria-label="What the rider should know"
        placeholder="What did the customer say?"
        className="input mt-2 w-full"
        data-escalation-text
      />
      {said?.error && (
        <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
          {said.error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy || !typed.trim()} onClick={() => send(false)} className="btn-secondary" data-escalation-note>
          Add note
        </button>
        <button type="button" disabled={busy || !typed.trim()} onClick={() => send(true)} className="btn flex items-center gap-1.5" data-escalation-back>
          <Undo2 className="size-4" /> Hand back to {one.rider}
        </button>
      </div>
    </article>
  );
}
