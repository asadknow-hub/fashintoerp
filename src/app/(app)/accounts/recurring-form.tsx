"use client";

import { confirmBox } from "@/components/ask";
import { Pause, Play, Plus, Repeat, Trash2 } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { formatMoney } from "@/lib/format";
import { spendKind } from "@/lib/spend-kinds";
import { deleteRecurring, saveRecurring, stopRecurring } from "./actions";

export type Recurring = {
  id: string;
  name: string;
  amount: string;
  category: string;
  dayOfMonth: number;
  stopped: boolean;
};

const nth = (day: number) =>
  `${day}${day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th"}`;

// A cost that comes back every month, in a column of Accounts: given one,
// its line (which opens it to change, stop or delete); without, the small
// "+" that adds one of that kind.
export function RecurringButton({
  cost,
  kind,
  currency,
  status,
}: {
  cost?: Recurring;
  // This month's bill of it: paid, due or late.
  status?: { text: string; tone: "paid" | "due" | "late" };
  // The kind of spending of the column it is in.
  kind: string;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(saveRecurring.bind(null, cost?.id ?? null), null);
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [, startSend] = useTransition();
  const [busy, startBusy] = useTransition();
  const [said, setSaid] = useState<string | null>(null);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  const start = () => {
    setSaid(null);
    setAtOpen(result);
    setOpen(true);
  };
  const label = spendKind(cost?.category ?? kind).label;

  return (
    <>
      {cost ? (
        <button
          type="button"
          onClick={start}
          data-recurring={cost.name}
          title={`${cost.name}: change, stop or delete`}
          className={
            "flex w-full cursor-pointer items-center gap-2 rounded-lg bg-white/70 px-2 py-1.5 text-left text-xs hover:bg-white " +
            (cost.stopped ? "opacity-60" : "")
          }
        >
          <Repeat className="size-3.5 shrink-0 text-stone-400" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-stone-800">{cost.name}</span>
            <span className="block text-stone-500">
              {cost.stopped ? "Stopped" : `Every month on the ${nth(cost.dayOfMonth)}`}
            </span>
            {status && (
              <span
                data-recurring-status={status.tone}
                className={
                  "block " +
                  (status.tone === "paid"
                    ? "text-emerald-700"
                    : status.tone === "late"
                      ? "font-semibold text-rose-700"
                      : "text-amber-700")
                }
              >
                {status.text}
              </span>
            )}
          </span>
          <b className="shrink-0 text-stone-900 tabular-nums">{formatMoney(cost.amount, currency)}</b>
        </button>
      ) : (
        <button
          type="button"
          onClick={start}
          data-recurring-add={kind}
          aria-label={`Add a monthly ${label} cost`}
          title={`Add a monthly ${label} cost`}
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[0.7rem] font-semibold text-stone-500 hover:bg-white hover:text-brand"
        >
          <Plus className="size-3" /> Add
        </button>
      )}
      {open && (
        <Modal
          title={cost ? "Monthly cost" : `New monthly ${label} cost`}
          subtitle="It comes back every month: each month it is a bill to pay on the left, until it is stopped."
          onClose={() => setOpen(false)}
        >
          <form
            data-recurring-form
            onSubmit={(event) => {
              event.preventDefault();
              if (saving) return;
              setSaid(null);
              const data = new FormData(event.currentTarget);
              startSend(() => save(data));
            }}
          >
            <input type="hidden" name="kind" value={cost?.category ?? kind} />
            <div className="space-y-3 p-4 text-sm">
              <label className="block">
                <span className="label">What it is</span>
                <input
                  name="name"
                  required
                  maxLength={120}
                  data-autofocus
                  defaultValue={cost?.name ?? ""}
                  placeholder="For example: Shopify"
                  autoComplete="off"
                  className="input"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="label">Each month ({currency})</span>
                  <input
                    name="amount"
                    required
                    inputMode="decimal"
                    defaultValue={cost ? Number(cost.amount).toFixed(2) : ""}
                    placeholder="0.00"
                    autoComplete="off"
                    className="input tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="label">Due on day</span>
                  <select name="dayOfMonth" defaultValue={String(cost?.dayOfMonth ?? 1)} className="input">
                    {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                      <option key={day} value={day}>
                        {nth(day)} of the month
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-xs text-stone-500">
                Counted as {label}. {cost ? "A change counts from the next month's bill." : "This month's bill is made at once."}
              </p>
              {(said || (result !== atOpen && result?.error)) && (
                <p role="alert" className="font-semibold text-rose-700">
                  {said ?? (result !== atOpen ? result?.error : null)}
                </p>
              )}
            </div>
            <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              {cost && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    data-recurring-stop
                    onClick={() =>
                      startBusy(async () => {
                        const outcome = await stopRecurring(cost.id, !cost.stopped);
                        if (outcome?.error) setSaid(outcome.error);
                        else setOpen(false);
                      })
                    }
                    className="btn-secondary"
                  >
                    {cost.stopped ? <Play className="size-4" /> : <Pause className="size-4" />}
                    {cost.stopped ? "Start again" : "Stop"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        !(await confirmBox(
                          `Delete "${cost.name}"? Its bills with nothing paid go too; payments made stay.`,
                          { title: "Delete monthly cost", yes: "Delete", danger: true },
                        ))
                      ) {
                        return;
                      }
                      startBusy(async () => {
                        const outcome = await deleteRecurring(cost.id);
                        if (outcome?.error) setSaid(outcome.error);
                        else setOpen(false);
                      });
                    }}
                    className="btn-secondary text-rose-700"
                  >
                    <Trash2 className="size-4" /> Delete
                  </button>
                </>
              )}
              <span className="ml-auto flex gap-2">
                <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
                  Close
                </button>
                <button type="submit" disabled={saving} className="btn px-5" data-recurring-save>
                  {saving ? "Saving…" : "Save"}
                </button>
              </span>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
