"use client";

import { History, Pencil, Plus, Trash2 } from "lucide-react";
import { startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { plainNumber } from "@/lib/format";
import { dayLabel } from "@/lib/salary";
import { deleteMarketingSpend, saveMarketingSpend } from "./actions";

export type SpendLine = {
  id: string;
  // The line of general ads: for no product in particular.
  general?: boolean;
  product: string;
  amount: number;
  since: string | null;
  // Every change of the figure, newest first.
  log: { id: string; day: string; before: number; after: number; by: string }[];
};

const money = (value: number, currency: string) =>
  `${currency} ${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// A product's figure goes up while there are general ads: is that new
// spending, or a part of the general ads being given to the product?
export function NewOrGeneral({
  general,
  currency,
  value,
  onChange,
}: {
  general: number;
  currency: string;
  value: string;
  onChange: (value: "new" | "general") => void;
}) {
  return (
    <fieldset className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950" data-new-or-general>
      <legend className="sr-only">Where this spending comes from</legend>
      <p className="font-semibold">Is this new, or already counted in General ads ({money(general, currency)})?</p>
      {(
        [
          ["new", "New spending: add it to the total"],
          ["general", "Already in General ads: take it out of there, so it counts once"],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="mt-1 flex cursor-pointer items-start gap-2">
          <input
            type="radio"
            name="from"
            value={key}
            required
            checked={value === key}
            onChange={() => onChange(key)}
            className="mt-0.5 size-4 shrink-0 accent-[#5b4fd9]"
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

// The "New" button, and the pencil on a line: what has been spent on
// advertising a product so far. Editing sets the new running figure; the
// pop-up shows every change made to it before.
export function SpendButton({
  line,
  products,
  general,
  currency,
  today,
}: {
  line?: SpendLine;
  // The products that are not on the list yet (for "New").
  products: { id: string; name: string }[];
  // What the general ads come to so far.
  general: number;
  currency: string;
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(saveMarketingSpend.bind(null, line?.id ?? null), null);
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const closed = useRef<typeof result>(null);
  useEffect(() => {
    if (result?.ok && closed.current !== result) {
      closed.current = result;
      setOpen(false);
    }
  }, [result]);
  const [removing, startRemove] = useTransition();
  const [gone, setGone] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [productId, setProductId] = useState("");
  const [from, setFrom] = useState("");
  const start = () => {
    setAmount(line ? String(line.amount) : "");
    setProductId("");
    setFrom("");
    setGone(null);
    // (An old refusal is not shown when the pop-up is opened again.)
    setAtOpen(result);
    setOpen(true);
  };
  // (Read the way the server reads it: "1,200" is 1200.)
  const typed = Number(plainNumber(amount));
  const raised = amount.trim() !== "" && Number.isFinite(typed) && typed - (line?.amount ?? 0) >= 0.005;
  const asks = raised && general >= 0.005 && (line ? !line.general : productId !== "" && productId !== "general");
  const step = line && amount.trim() !== "" && Number.isFinite(typed) ? typed - line.amount : 0;

  return (
    <>
      {line ? (
        <button
          type="button"
          onClick={start}
          aria-label={`Update the spend on ${line.product}`}
          title="Update the amount, or see its history"
          className="btn-secondary btn-sm"
        >
          <Pencil className="size-3.5" /> Update
        </button>
      ) : (
        <button type="button" onClick={start} data-new-spend className="btn">
          <Plus className="size-4" /> New
        </button>
      )}
      {open && (
        <Modal
          title={line ? `Marketing spend: ${line.product}` : "New marketing spend"}
          subtitle={
            line
              ? "Type what has been spent in all until now."
              : "Pick the product and say what has been spent on advertising it so far."
          }
          onClose={() => setOpen(false)}
        >
          <form
            data-spend-form
            // Opened from a table cell: its own text starts on the left.
            className="text-left font-normal whitespace-normal"
            onSubmit={(event) => {
              event.preventDefault();
              if (saving) return;
              const data = new FormData(event.currentTarget);
              startTransition(() => save(data));
            }}
          >
            <div className="space-y-3 p-4 text-sm">
              {!line && (
                <label className="block">
                  <span className="label">Product</span>
                  <select
                    name="productId"
                    required
                    value={productId}
                    onChange={(event) => setProductId(event.target.value)}
                    className="input"
                  >
                    <option value="" disabled>
                      Choose the product…
                    </option>
                    {general < 0.005 && <option value="general">General ads (not for one product)</option>}
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name}
                      </option>
                    ))}
                  </select>
                  {products.length === 0 && (
                    <span className="mt-1 block text-xs text-amber-800">
                      Every product is on the list already. Update its amount there.
                    </span>
                  )}
                </label>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="label">Spent so far, in all ({currency})</span>
                  <input
                    name="amount"
                    inputMode="decimal"
                    required
                    data-autofocus
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    className="input tabular-nums"
                  />
                  {line && step !== 0 && (
                    <span
                      data-spend-step
                      className={
                        "mt-1 block text-xs font-semibold " +
                        (step > 0 ? "text-emerald-700" : "text-amber-800")
                      }
                    >
                      {money(line.amount, currency)} → {money(typed, currency)} (
                      {step > 0 ? "+" : "−"}
                      {money(Math.abs(step), currency)})
                    </span>
                  )}
                </label>
                <label className={line?.general || productId === "general" ? "hidden" : "block"}>
                  <span className="label">Count orders from (optional)</span>
                  <input
                    name="since"
                    type="date"
                    defaultValue={line?.since ?? ""}
                    max={today}
                    className="input"
                  />
                  <span className="mt-1 block text-xs text-stone-500">
                    Leave empty to count every order of the product.
                  </span>
                </label>
              </div>

              {asks && <NewOrGeneral general={general} currency={currency} value={from} onChange={setFrom} />}

              {line && (
                <div data-spend-log>
                  <h3 className="mb-1 flex items-center gap-1.5 text-xs font-bold text-stone-700">
                    <History className="size-3.5" /> History
                  </h3>
                  <ul className="max-h-48 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200 text-xs tabular-nums">
                    {line.log.map((entry) => {
                      const change = entry.after - entry.before;
                      return (
                        <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 px-2.5 py-1.5">
                          <span className="w-24 shrink-0 text-stone-600">{dayLabel(entry.day)}</span>
                          <span className="min-w-0 flex-1">
                            {entry.before === 0 && entry === line.log.at(-1)
                              ? `Started at ${money(entry.after, currency)}`
                              : `${money(entry.before, currency)} → ${money(entry.after, currency)}`}
                          </span>
                          <b className={change >= 0 ? "text-emerald-700" : "text-amber-800"}>
                            {change >= 0 ? "+" : "−"}
                            {money(Math.abs(change), currency)}
                          </b>
                          <span className="text-stone-500">by {entry.by}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {((result !== atOpen && result?.error) || gone) && (
                <p role="alert" className="font-semibold text-rose-700">
                  {(result !== atOpen ? result?.error : null) ?? gone}
                </p>
              )}
            </div>
            <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
              {line && (
                <button
                  type="button"
                  disabled={removing}
                  onClick={async () => {
                    if (
                      !(await confirmBox(
                        `Take ${line.product} off the marketing spend list? Its amount and history are deleted, and no longer count in the reports.`,
                        { title: "Delete marketing spend", yes: "Delete", danger: true },
                      ))
                    ) {
                      return;
                    }
                    const back =
                      !line.general &&
                      line.amount >= 0.005 &&
                      (await confirmBox(
                        `Was this ${money(line.amount, currency)} really spent on ads, only not on ${line.product}?\n\nThen it goes to General ads, and the marketing total stays the same.`,
                        { title: "Where does the money go?", yes: "Yes, put it in General ads", no: "No, it was not spent" },
                      ));
                    startRemove(async () => {
                      const outcome = await deleteMarketingSpend(line.id, back);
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
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="btn">
                  {saving ? "Saving…" : line ? "Update" : "Add"}
                </button>
              </span>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
