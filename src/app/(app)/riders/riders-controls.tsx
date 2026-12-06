"use client";

import { Check, HandCoins, X } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { confirmHandover, receiveCash, rejectHandover } from "./actions";

// "Received" and "Not received" beside a handover a rider wrote down (or,
// for one already confirmed, "Take out" for an Owner or the System Admin).
export function HandoverButtons({
  id,
  what,
  confirmed,
}: {
  id: string;
  // "AED 500.00 from Ali"
  what: string;
  confirmed: boolean;
}) {
  const [working, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<{ error?: string } | null>) =>
    start(async () => {
      const result = await action();
      setError(result?.error ?? null);
    });
  return (
    <span className="flex flex-wrap items-center justify-end gap-1.5">
      {!confirmed && (
        <button
          type="button"
          data-handover-confirm
          disabled={working}
          onClick={() => run(() => confirmHandover(id))}
          className="btn btn-sm"
        >
          <Check className="size-3.5" /> Received
        </button>
      )}
      <button
        type="button"
        data-handover-reject
        disabled={working}
        onClick={async () => {
          const sure = await confirmBox(
            confirmed
              ? `Take out the handover of ${what}?\nOnly if it was written by mistake: the cash counts as with the rider again.`
              : `${what}: not received?\nThe line is removed and the cash counts as with the rider again.`,
            { title: confirmed ? "Take out handover" : "Not received", yes: confirmed ? "Take it out" : "Not received", danger: true },
          );
          if (sure) run(() => rejectHandover(id));
        }}
        className="btn-secondary btn-sm text-rose-700"
      >
        <X className="size-3.5" /> {confirmed ? "Take out" : "Not received"}
      </button>
      {error && (
        <span role="alert" className="w-full text-right text-xs font-semibold text-rose-700">
          {error}
        </span>
      )}
    </span>
  );
}

// "Receive cash" on a rider's card: someone of the office takes the cash
// and writes it down in their own name.
export function ReceiveCash({
  riderId,
  rider,
  holds,
  holdsText,
  currency,
}: {
  riderId: string;
  rider: string;
  holds: number;
  holdsText: string;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(receiveCash.bind(null, riderId), null);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  return (
    <>
      <button
        type="button"
        data-receive-cash
        disabled={holds <= 0}
        onClick={() => setOpen(true)}
        className="btn-secondary btn-sm"
        title={holds > 0 ? `Take cash from ${rider} and write it down` : `${rider} holds no cash`}
      >
        <HandCoins className="size-3.5" /> Receive cash
      </button>
      {open && (
        <Modal title={`Cash from ${rider}`} subtitle={`${rider} holds ${holdsText}`} onClose={() => setOpen(false)}>
          <form action={save} data-receive-form>
            <div className="space-y-3 p-4 text-sm">
              <label className="block">
                <span className="label">How much did you receive? ({currency})</span>
                <input
                  name="amount"
                  defaultValue={holds.toFixed(2)}
                  inputMode="decimal"
                  aria-label="Amount received"
                  className="input max-w-48 tabular-nums"
                />
              </label>
              <label className="block">
                <span className="label">Note (optional)</span>
                <input name="note" maxLength={200} className="input" />
              </label>
              <p className="text-xs text-stone-500">
                It is recorded as received by you, today.
              </p>
              {result?.error && (
                <p role="alert" className="text-sm font-semibold text-rose-700">
                  {result.error}
                </p>
              )}
            </div>
            <footer className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="btn px-5">
                {saving ? "Saving…" : "I received it"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
