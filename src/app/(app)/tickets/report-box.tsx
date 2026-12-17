"use client";

import { Check, ClipboardList, LoaderCircle } from "lucide-react";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { reportPicks } from "@/lib/ticket-words";
import { addTicketReport } from "./actions";

// Today's daily report on a ticket: press one or more of the usual words
// ("Still no answer"), write more if there is more, and save. Opened from
// the ticket, and straight from "My Actions" when one is due.
export function ReportBox({
  ticketId,
  name,
  about,
  onClose,
  onSaved,
}: {
  ticketId: string;
  // "T-12", and what it is about ("FO046 · Sara Khan").
  name: string;
  about?: string | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const ready = picked.length > 0 || typed.trim() !== "";
  return (
    <Modal title={`Daily report · ${name}`} subtitle={about ?? "Where does it stand today?"} onClose={onClose}>
      <form
        data-report-box={name}
        className="space-y-3 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (working || !ready) return;
          work(async () => {
            setError(null);
            const done = await addTicketReport(ticketId, picked, typed).catch(() => ({
              error: "Not saved. Check the connection and try again.",
            }));
            if ("error" in done && done.error) return setError(done.error);
            onSaved?.();
            onClose();
          });
        }}
      >
        <div>
          <span className="label">Where does it stand today?</span>
          <div className="flex flex-wrap gap-1.5" data-report-picks>
            {reportPicks.map((one) => {
              const on = picked.includes(one);
              return (
                <button
                  key={one}
                  type="button"
                  aria-pressed={on}
                  data-report-pick={one}
                  onClick={() => setPicked(on ? picked.filter((x) => x !== one) : [...picked, one])}
                  className={
                    "inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold transition " +
                    (on ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
                  }
                >
                  {on && <Check className="size-3.5" />}
                  {one}
                </button>
              );
            })}
          </div>
        </div>
        <label className="block">
          <span className="label">Anything else? (optional)</span>
          <textarea
            data-report-text
            value={typed}
            rows={3}
            maxLength={2000}
            placeholder="What was done today, what happens next…"
            onChange={(event) => setTyped(event.target.value)}
            className="input"
          />
        </label>
        {error && (
          <p role="alert" className="font-semibold text-rose-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary">
            Later
          </button>
          <button type="submit" disabled={working || !ready} className="btn" data-report-save>
            {working ? <LoaderCircle className="size-4 animate-spin" /> : <ClipboardList className="size-4" />} Save report
          </button>
        </div>
      </form>
    </Modal>
  );
}
