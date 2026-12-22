"use client";

import { confirmBox } from "@/components/ask";
import { HandCoins, Pencil, Plus, Trash2 } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { formatMoney, plainNumber } from "@/lib/format";
import { PAY_KINDS, spendKind } from "@/lib/spend-kinds";
import { deleteTransaction, savePayment } from "./actions";

export type Line = {
  id: string;
  // As 2026-11-28.
  day: string;
  direction: "out" | "in";
  amount: string;
  purpose: string;
  byUserId: string | null;
  byName: string;
  // What it paid: "bill:<id>", "stock:<id>", "other"; or "in" for money
  // received, "owner" when an owner put in their own.
  pay: string;
  // The kind of spending (src/lib/spend-kinds.ts).
  category: string;
};

// A bill that can be picked under "Pay:", with what is paid on it so far.
export type PayBill = { key: string; name: string; day: string; total: number; paid: number };

const dayText = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const cents = (value: number) => Math.round(value * 100) / 100;

// "Pay": the button that opens the pop-up, or, given a line, the pencil
// that opens it to correct or delete that line. Given a bill (`preset`), it
// is that bill's own Pay button, with the bill already picked.
export function TransactionButton({
  line,
  preset,
  owners,
  me,
  today,
  currency,
  purposes,
  bills: openBills,
  own,
  addFor,
}: {
  line?: Line;
  preset?: string;
  // The "+" of a column of Accounts: a payment of that kind of spending
  // ("stock": one of the stock bills).
  addFor?: string;
  // The Owners and the System Admin: who can have paid.
  owners: { id: string; name: string }[];
  // Who is signed in: a new line starts as theirs.
  me: string;
  // Today as 2026-11-28: a line can't be dated later.
  today: string;
  currency: string;
  // Purposes used before, offered while typing.
  purposes: string[];
  // The bills with something left to pay.
  bills: PayBill[];
  // The bill the line paid, when it is paid in full by now.
  own?: PayBill;
}) {
  const [open, setOpen] = useState(false);
  const bills = own && !openBills.some((one) => one.key === own.key) ? [own, ...openBills] : openBills;
  const [result, save, saving] = useActionState(savePayment.bind(null, line?.id ?? null), null);
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [, startSend] = useTransition();
  const [removing, startRemove] = useTransition();
  const [gone, setGone] = useState<string | null>(null);
  const [what, setWhat] = useState("");
  const [typed, setTyped] = useState("");
  const [by, setBy] = useState("");
  const [spend, setSpend] = useState("misc");
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  const money = (value: number) => formatMoney(value, currency);
  // What is left on a bill, counting this line's own part as not paid yet.
  const leftOf = (bill: PayBill) =>
    cents(bill.total - bill.paid + (line && line.pay === bill.key ? Number(line.amount) : 0));
  const people =
    line?.byUserId && !owners.some((one) => one.id === line.byUserId)
      ? [...owners, { id: line.byUserId, name: line.byName }]
      : owners;
  const start = () => {
    const first = line?.pay ?? preset ?? (addFor && addFor !== "stock" ? "other" : "");
    setWhat(first);
    const bill = bills.find((one) => one.key === first);
    setTyped(line ? Number(line.amount).toFixed(2) : bill ? leftOf(bill).toFixed(2) : "");
    setBy(line?.byUserId ?? (owners.some((one) => one.id === me) ? me : (owners[0]?.id ?? "")));
    const kindNow = line?.category ?? addFor;
    setSpend(kindNow && PAY_KINDS.some((one) => one === kindNow) ? kindNow : "misc");
    setGone(null);
    // (An old refusal is not shown when the pop-up is opened again.)
    setAtOpen(result);
    setOpen(true);
  };
  const picked = bills.find((one) => one.key === what) ?? null;
  const pick = (value: string) => {
    setWhat(value);
    const bill = bills.find((one) => one.key === value);
    if (bill) setTyped(leftOf(bill).toFixed(2));
  };
  const plain = plainNumber(typed.trim());
  const typedAmount = plain === "" ? NaN : Number(plain);
  const left = picked ? leftOf(picked) : 0;
  const after = picked && Number.isFinite(typedAmount) ? cents(left - typedAmount) : null;
  const incoming = what === "in" || what === "owner";
  const stockBills = bills.filter((one) => one.key.startsWith("stock:"));
  const ownBills = bills.filter((one) => one.key.startsWith("bill:"));
  const option = (bill: PayBill) => (
    <option key={bill.key} value={bill.key}>
      {bill.name} · {dayText(bill.day)} — {money(leftOf(bill))} left
    </option>
  );

  return (
    <>
      {line ? (
        <button
          type="button"
          onClick={start}
          aria-label={`Edit: ${line.purpose}`}
          title="Edit or delete"
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded text-stone-400 hover:bg-brand-100 hover:text-brand"
        >
          <Pencil className="size-3.5" />
        </button>
      ) : addFor ? (
        <button
          type="button"
          onClick={start}
          data-kind-add={addFor}
          aria-label={`Add a ${spendKind(addFor).label} payment`}
          title={`Add a ${spendKind(addFor).label} payment`}
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/80 text-stone-600 shadow-sm ring-1 ring-black/5 hover:bg-white hover:text-brand"
        >
          <Plus className="size-4" />
        </button>
      ) : preset ? (
        <button
          type="button"
          onClick={start}
          data-pay-bill={preset}
          className="shrink-0 cursor-pointer rounded bg-brand-50 px-2 py-1 text-xs font-semibold text-brand hover:bg-brand-100"
        >
          Pay
        </button>
      ) : (
        <button type="button" onClick={start} data-pay className="btn">
          <HandCoins className="size-4" /> Pay
        </button>
      )}
      {open && (
        <Modal
          title={line ? (line.direction === "in" ? "Edit money received" : "Edit payment") : "Pay"}
          subtitle="Paid from the money in hand: a bill, stock, or anything else. A bill can be paid in parts."
          onClose={() => setOpen(false)}
        >
          <form
            data-transaction-form
            onSubmit={(event) => {
              event.preventDefault();
              if (saving) return;
              setGone(null);
              const data = new FormData(event.currentTarget);
              startSend(() => save(data));
            }}
          >
            <div className="space-y-3 p-4 text-sm">
              <label className="flex items-center gap-3">
                <span className="text-base font-extrabold">Pay:</span>
                <select
                  name="pay"
                  required
                  value={what}
                  onChange={(event) => pick(event.target.value)}
                  className="input min-w-0 flex-1"
                  data-pay-what
                >
                  <option value="" disabled>
                    Choose which bill
                  </option>
                  {ownBills.length > 0 && <optgroup label="Bills">{ownBills.map(option)}</optgroup>}
                  {stockBills.length > 0 && <optgroup label="Stock bought">{stockBills.map(option)}</optgroup>}
                  <optgroup label="Other">
                    <option value="other">Something else (say what for)</option>
                    <option value="in">Money received (not from an order)</option>
                    <option value="owner">An owner put in their own money</option>
                  </optgroup>
                </select>
              </label>
              {picked && (
                <p className="rounded-lg bg-brand-50 px-3 py-2 tabular-nums" data-pay-bill-sums>
                  {money(picked.total)} in all · {money(cents(picked.total - left))} paid ·{" "}
                  <b>{money(left)} left</b>
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="label">Amount ({currency})</span>
                  <input
                    name="amount"
                    required
                    data-autofocus
                    inputMode="decimal"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    placeholder="0.00"
                    autoComplete="off"
                    className="input tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="label">Date</span>
                  <input
                    type="date"
                    name="day"
                    required
                    defaultValue={line?.day ?? today}
                    max={today}
                    className="input"
                  />
                </label>
              </div>
              {picked && after !== null && typedAmount > 0 && (
                <p
                  className={"text-xs font-semibold " + (after < -0.005 ? "text-rose-700" : "text-stone-600")}
                  data-pay-after
                >
                  {after < -0.005
                    ? `That is more than the ${money(left)} left on this bill.`
                    : after < 0.005
                      ? "This pays the bill in full."
                      : `A part payment: ${money(after)} will still be left to pay.`}
                </p>
              )}
              {what === "owner" && (
                <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-stone-700" data-pay-owner-hint>
                  It is in the hand of who received it, but it is not profit: Reports shows it under the profit.
                </p>
              )}
              {(what === "other" || incoming) && (
                <label className="block">
                  <span className="label">{incoming ? "Where it came from" : "What it was for"}</span>
                  <input
                    name="purpose"
                    required
                    maxLength={200}
                    list="transaction-purposes"
                    defaultValue={line && ["other", "in", "owner"].includes(line.pay) ? line.purpose : ""}
                    placeholder={
                      what === "owner"
                        ? "For example: for new stock"
                        : incoming
                          ? "For example: sold old shelves"
                          : "For example: packaging"
                    }
                    autoComplete="off"
                    className="input"
                  />
                  <datalist id="transaction-purposes">
                    {purposes.map((purpose) => (
                      <option key={purpose} value={purpose} />
                    ))}
                  </datalist>
                </label>
              )}
              {what === "other" && (
                <fieldset>
                  <legend className="label">Kind of spending</legend>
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
              )}
              <fieldset>
                <legend className="label">{incoming ? "Received by" : "Paid by"}</legend>
                <div className="flex flex-wrap gap-1.5" data-by-pills>
                  {people.map((person) => (
                    <label
                      key={person.id}
                      data-by-pill={person.name}
                      className={
                        "cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold has-focus-visible:ring-2 has-focus-visible:ring-brand/40 " +
                        (by === person.id
                          ? "border-brand bg-brand text-white"
                          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
                      }
                    >
                      <input
                        type="radio"
                        name="by"
                        value={person.id}
                        checked={by === person.id}
                        onChange={() => setBy(person.id)}
                        className="sr-only"
                      />
                      {person.name}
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
              {line && (
                <button
                  type="button"
                  disabled={removing}
                  onClick={async () => {
                    if (
                      !(await confirmBox(`Delete "${line.purpose}" from the accounts?`, {
                        title: line.direction === "in" ? "Delete money received" : "Delete payment",
                        yes: "Delete",
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    startRemove(async () => {
                      const outcome = await deleteTransaction(line.id);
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
                <button type="submit" disabled={saving} className="btn px-5" data-pay-save>
                  {saving ? "Saving…" : line ? "Save" : incoming ? "Save" : "Pay"}
                </button>
              </span>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
