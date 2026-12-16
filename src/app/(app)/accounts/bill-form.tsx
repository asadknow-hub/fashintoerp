"use client";

import { confirmBox } from "@/components/ask";
import { Plus, Trash2 } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { PAY_KINDS, spendKind } from "@/lib/spend-kinds";
import { deleteBill, saveBill } from "./actions";

export type OwnBill = { id: string; name: string; total: string; day: string; category: string };

// "New bill" (rent, packaging, a supplier's invoice…), or, given a bill,
// its name, which opens the same pop-up to correct or delete it.
export function BillButton({ bill, today, currency }: { bill?: OwnBill; today: string; currency: string }) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(saveBill.bind(null, bill?.id ?? null), null);
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [, startSend] = useTransition();
  const [removing, startRemove] = useTransition();
  const [gone, setGone] = useState<string | null>(null);
  const [spend, setSpend] = useState("misc");
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  const start = () => {
    setGone(null);
    setSpend(bill && PAY_KINDS.some((one) => one === bill.category) ? bill.category : "misc");
    setAtOpen(result);
    setOpen(true);
  };

  return (
    <>
      {bill ? (
        <button
          type="button"
          onClick={start}
          title={`${bill.name}: edit or delete`}
          data-edit-bill={bill.name}
          className="min-w-0 cursor-pointer truncate text-left font-semibold hover:text-brand hover:underline"
        >
          {bill.name}
        </button>
      ) : (
        <button
          type="button"
          onClick={start}
          data-new-bill
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-brand-50 px-2 py-1 text-xs font-semibold whitespace-nowrap text-brand hover:bg-brand-100"
        >
          <Plus className="size-3.5" /> New bill
        </button>
      )}
      {open && (
        <Modal
          title={bill ? "Edit bill" : "New bill"}
          subtitle="Something to pay that is not stock: rent, packaging, a supplier's invoice… Pay it all at once or in parts."
          onClose={() => setOpen(false)}
        >
          <form
            data-bill-form
            onSubmit={(event) => {
              event.preventDefault();
              if (saving) return;
              setGone(null);
              const data = new FormData(event.currentTarget);
              startSend(() => save(data));
            }}
          >
            <div className="space-y-3 p-4 text-sm">
              <label className="block">
                <span className="label">Bill</span>
                <input
                  name="name"
                  required
                  maxLength={120}
                  data-autofocus
                  defaultValue={bill?.name ?? ""}
                  placeholder="For example: Rent December"
                  autoComplete="off"
                  className="input"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="label">Total ({currency})</span>
                  <input
                    name="total"
                    required
                    inputMode="decimal"
                    defaultValue={bill ? Number(bill.total).toFixed(2) : ""}
                    placeholder="0.00"
                    autoComplete="off"
                    className="input tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="label">Date of the bill</span>
                  <input type="date" name="day" required defaultValue={bill?.day ?? today} className="input" />
                </label>
              </div>
              <fieldset>
                <legend className="label">Kind of bill</legend>
                <div className="flex flex-wrap gap-1.5" data-kind-pills>
                  {PAY_KINDS.map((key) => (
                    <label
                      key={key}
                      data-kind-pill={key}
                      className={
                        "cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold has-focus-visible:ring-2 has-focus-visible:ring-brand/40 " +
                        (spend === key
                          ? "border-brand bg-brand text-white"
                          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
                      }
                    >
                      <input
                        type="radio"
                        name="kind"
                        value={key}
                        checked={spend === key}
                        onChange={() => setSpend(key)}
                        className="sr-only"
                      />
                      {spendKind(key).label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {(gone || (result !== atOpen && result?.error)) && (
                <p role="alert" className="font-semibold text-rose-700">
                  {gone ?? (result !== atOpen ? result?.error : null)}
                </p>
              )}
            </div>
            <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              {bill && (
                <button
                  type="button"
                  disabled={removing}
                  onClick={async () => {
                    if (
                      !(await confirmBox(`Delete the bill "${bill.name}"?`, {
                        title: "Delete bill",
                        yes: "Delete",
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    startRemove(async () => {
                      const outcome = await deleteBill(bill.id);
                      if (outcome?.error) setGone(outcome.error);
                      else setOpen(false);
                    });
                  }}
                  className="btn-secondary text-rose-700"
                >
                  <Trash2 className="size-4" /> {removing ? "Deleting…" : "Delete"}
                </button>
              )}
              <span className="ml-auto flex gap-2">
                <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
                  Close
                </button>
                <button type="submit" disabled={saving} className="btn px-5" data-bill-save>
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
