"use client";

import { Bike, Check, HandCoins, PackageCheck, PackageX, X } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { formatMoney } from "@/lib/format";
import { type Bill, confirmHandover, payRider, receiveCash, rejectHandover } from "./actions";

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

// "Receive cash" on a rider's card: the trip is settled. It lists every
// order the rider had: what they marked as delivered, what is still with
// them, and the cancelled ones they brought back. For each the office says
// what it really is and what the rider is paid for it; the pop-up says what
// the rider keeps and what comes to the company. Once confirmed, the final
// bill is shown.
export type SettleDelivery = {
  id: string;
  name: string;
  customer: string;
  cash: number;
  fee: number;
  // Returned since: it stays as it is here.
  fixed?: boolean;
  // How much less than the COD was taken, and why, while nobody said yet
  // what it is.
  missing: number;
  why: string | null;
  // Of the cash: what he did not collect, and an Owner said he owes.
  owes: number;
};
export type SettleCancelled = { id: string; name: string; customer: string; when: string };
// An order that is still with the rider: where it stands, whether it left
// the office with them, and what the customer owes at the door.
export type SettleWith = { id: string; name: string; customer: string; state: string; picked: boolean; due: number };

const cents = (value: number) => Math.round(value * 100) / 100;

type Was = "delivered" | "with" | "back";
type To = "delivered" | "with" | "opened" | "cancelled";
const toLabel: Record<To, string> = {
  delivered: "Delivered",
  with: "Still with him",
  opened: "Opened, then cancelled",
  cancelled: "Cancelled",
};
const toTone: Record<To, string> = {
  delivered: "border-emerald-300 bg-emerald-50 text-emerald-900",
  with: "border-stone-300 bg-white text-stone-800",
  opened: "border-amber-300 bg-amber-50 text-amber-900",
  cancelled: "border-rose-300 bg-rose-50 text-rose-900",
};
type Line = {
  id: string;
  name: string;
  customer: string;
  was: Was;
  // Under the name: where it stands.
  note: string;
  // What it can be set to.
  choices: To[];
  // What is recorded: the cash (for one still with him, what the customer
  // owes) and his pay.
  cash: number;
  rate: number;
  fixed: boolean;
  // What the customer owed at the door (less what is settled already), and
  // why less was taken.
  due: number;
  why: string | null;
  // The part of the cash he did not collect but owes.
  owes: number;
};
// A number typed into a box: null when it is not one.
const typedNumber = (typed: string) => {
  const value = typed.trim().replace(",", ".");
  if (value === "") return 0;
  return /^\d{1,8}(\.\d{0,2})?$/.test(value) ? Number(value) : null;
};

export function ReceiveCash({
  riderId,
  rider,
  holds,
  fee,
  deliveries,
  inHand,
  cancelled,
  currency,
}: {
  riderId: string;
  rider: string;
  // The cash with the rider now (less than 0: owed to them).
  holds: number;
  // Their rate for one order. Empty: not set.
  fee: number | null;
  deliveries: SettleDelivery[];
  inHand: SettleWith[];
  cancelled: SettleCancelled[];
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [bill, setBill] = useState<Bill | null>(null);
  // What was chosen or typed for an order: where nothing was, the line
  // shows what is recorded.
  const [said, setSaid] = useState<Record<string, { to?: To; rate?: string; cash?: string }>>({});
  const [typed, setTyped] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [result, save, saving] = useActionState(receiveCash.bind(null, riderId), null);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.bill) {
      setOpen(false);
      setBill(result.bill);
      setSaid({});
      setTyped(null);
      setNote("");
    }
  }
  const money = (value: number) => formatMoney(value, currency);
  const rate = fee ?? 0;
  const lines: Line[] = [
    ...deliveries.map(
      (one): Line => ({
        id: one.id,
        name: one.name,
        customer: one.customer,
        was: "delivered",
        note: one.fixed ? "Delivered, returned since" : "He marked it as delivered",
        choices: one.fixed ? ["delivered"] : ["delivered", "opened", "cancelled"],
        cash: one.cash,
        rate: one.fee,
        fixed: one.fixed === true,
        due: cents(one.cash + one.missing),
        why: one.why,
        owes: one.owes,
      }),
    ),
    ...inHand.map(
      (one): Line => ({
        id: one.id,
        name: one.name,
        customer: one.customer,
        was: "with",
        note: one.state,
        choices: one.picked ? ["with", "delivered", "opened", "cancelled"] : ["with", "delivered", "cancelled"],
        cash: one.due,
        rate,
        fixed: false,
        due: one.due,
        why: null,
        owes: 0,
      }),
    ),
    ...cancelled.map(
      (one): Line => ({
        id: one.id,
        name: one.name,
        customer: one.customer,
        was: "back",
        note: `Cancelled ${one.when}, he brought it back`,
        choices: ["cancelled", "opened"],
        cash: 0,
        rate: 0,
        fixed: false,
        due: 0,
        why: null,
        owes: 0,
      }),
    ),
  ];
  // What a line is set to, and the numbers that go with it.
  const read = (line: Line) => {
    const mine = said[line.id] ?? {};
    const to: To = mine.to && line.choices.includes(mine.to) ? mine.to : line.choices[0];
    // His pay as it stands when nothing is typed: what is recorded for a
    // delivery he marked, his rate for a delivery or an opened parcel,
    // nothing for an order that was simply cancelled.
    const usual =
      to === "delivered" ? (line.was === "delivered" ? line.rate : rate) : to === "opened" ? rate : 0;
    const rateText = mine.rate ?? usual.toFixed(2);
    const cashText = mine.cash ?? line.cash.toFixed(2);
    const pay = to === "with" ? 0 : typedNumber(rateText);
    const cash = to === "delivered" ? (line.fixed ? line.cash : typedNumber(cashText)) : 0;
    // Less than the COD: shown here, and an Owner is asked about it.
    const short = to === "delivered" && cash !== null ? Math.max(cents(line.due - cash), 0) : 0;
    return { to, rateText, cashText, pay, cash, short };
  };
  const set = (id: string, change: { to?: To; rate?: string; cash?: string }) =>
    setSaid((was) => ({
      ...was,
      // Another outcome starts from its usual pay again.
      [id]: change.to ? { cash: was[id]?.cash, to: change.to } : { ...was[id], ...change },
    }));
  const rows = lines.map((line) => ({ line, ...read(line) }));
  const wrong = rows.some((row) => row.pay === null || row.cash === null);
  const settled = rows.filter((row) => row.to !== "with");
  const delivered = settled.filter((row) => row.to === "delivered");
  const stopped = settled.filter((row) => row.to !== "delivered");
  const paid = stopped.filter((row) => (row.pay ?? 0) > 0);
  const tripCash = cents(delivered.reduce((sum, row) => sum + (row.cash ?? 0), 0));
  const short = cents(delivered.reduce((sum, row) => sum + row.short, 0));
  const commission = cents(settled.reduce((sum, row) => sum + (row.pay ?? 0), 0));
  // The cash with him once the list is as it is set here: an order marked
  // as delivered here adds its cash, one that was not delivered takes it off.
  const cashWas = cents(deliveries.reduce((sum, one) => sum + one.cash, 0));
  const held = cents(holds - cashWas + tripCash);
  // Cash from before this trip that is still with them (or owed to them).
  const before = cents(holds - cashWas);
  const due = Math.max(cents(held - commission), 0);
  const owed = Math.max(cents(commission - held), 0);
  const something = lines.length > 0 || holds > 0.004;
  // What is sent: every delivery and every cancelled order of the list, and
  // of the orders still with him only those said to be something else.
  const sent = rows
    .filter((row) => row.line.was !== "with" || row.to !== "with")
    .map((row) => ({ id: row.line.id, was: row.line.was, to: row.to, rate: row.pay ?? 0, cash: row.cash ?? 0 }));
  const groups: { was: Was; title: string; hint: string; icon: typeof PackageCheck; tone: string }[] = [
    {
      was: "delivered",
      title: "Delivered this trip",
      hint: "What he marked as delivered since he last gave back cash. If one was not delivered after all, say so.",
      icon: PackageCheck,
      tone: "text-emerald-700",
    },
    {
      was: "with",
      title: "Still with him",
      hint: "Not marked by him yet. If he delivered one, or it was cancelled, say so here: it is saved with this cash.",
      icon: Bike,
      tone: "text-sky-700",
    },
    {
      was: "back",
      title: "Cancelled, he brought them back",
      hint: "He went to the door and the order was cancelled. Type what he is paid for the trip (0: nothing).",
      icon: PackageX,
      tone: "text-rose-700",
    },
  ];
  const box = "input h-8 w-full px-2 py-1 text-right text-sm tabular-nums";
  return (
    <>
      <button
        type="button"
        data-receive-cash
        disabled={!something}
        onClick={() => setOpen(true)}
        className="btn-secondary btn-sm"
        title={something ? `Take the cash of ${rider} and settle the trip` : `${rider} has nothing to settle`}
      >
        <HandCoins className="size-3.5" /> Receive cash
      </button>
      {open && (
        <Modal
          title={`Cash from ${rider}`}
          subtitle="Every order he had: what became of it, his pay for it, and what comes to the company"
          onClose={() => setOpen(false)}
          wide
        >
          <form
            action={save}
            data-receive-form
            // Enter in a box must never confirm the cash by accident: only
            // the Confirm button does.
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
            }}
          >
            <input type="hidden" name="held" value={holds.toFixed(2)} />
            <input type="hidden" name="rows" value={JSON.stringify(sent)} />
            <div className="space-y-4 p-4 text-sm">
              {lines.length === 0 && (
                <p className="rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600" data-settle-none>
                  Nothing delivered since he last gave back cash, and no order is with him.
                </p>
              )}
              {groups.map((group) => {
                const mine = rows.filter((row) => row.line.was === group.was);
                if (mine.length === 0) return null;
                return (
                  <section key={group.was} data-settle-group={group.was}>
                    <h3 className="mb-0.5 flex items-center gap-2 text-sm font-bold">
                      <group.icon className={"size-4 " + group.tone} /> {group.title}
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-bold text-stone-700 tabular-nums">
                        {mine.length}
                      </span>
                    </h3>
                    <p className="mb-1.5 text-xs text-stone-600">{group.hint}</p>
                    <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 sm:max-h-80 sm:overflow-y-auto">
                      <li className="sticky top-0 z-[1] hidden grid-cols-[minmax(0,1fr)_14rem_6.5rem_6.5rem] gap-2 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-600 sm:grid">
                        <span>Order</span>
                        <span>What happened</span>
                        <span className="text-right">Cash collected</span>
                        <span className="text-right">His pay</span>
                      </li>
                      {mine.map((row) => {
                        const { line } = row;
                        const marker =
                          line.was === "delivered"
                            ? { "data-settle-order": line.name }
                            : line.was === "with"
                              ? { "data-settle-with-order": line.name }
                              : { "data-settle-cancelled-order": line.name };
                        return (
                          <li
                            key={line.id}
                            {...marker}
                            data-to={row.to}
                            data-paid={row.to !== "with" && (row.pay ?? 0) > 0}
                            className="grid grid-cols-2 items-center gap-x-2 gap-y-1.5 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_14rem_6.5rem_6.5rem]"
                          >
                            <span className="col-span-2 min-w-0 sm:col-span-1">
                              <b>{line.name}</b> <span className="text-stone-600">{line.customer}</span>
                              <span className="block text-xs text-stone-500">{line.note}</span>
                              {row.to === "delivered" && line.owes >= 0.01 && (
                                <span className="block text-xs font-semibold text-amber-800" data-settle-owes>
                                  {money(line.owes)} of it was not collected: an Owner said he owes it. Leave the{" "}
                                  {money(line.cash)} as it is, and type below the cash he really gives.
                                </span>
                              )}
                              {row.short >= 0.01 && (
                                <span className="block text-xs font-semibold text-rose-700" data-settle-short-of>
                                  {money(row.short)} less than the COD{line.why ? `: ${line.why}` : ""}
                                </span>
                              )}
                            </span>
                            <select
                              data-settle-outcome
                              aria-label={`What happened to ${line.name}`}
                              value={row.to}
                              disabled={line.choices.length < 2}
                              onChange={(event) => set(line.id, { to: event.target.value as To })}
                              className={
                                "col-span-2 h-8 w-full cursor-pointer rounded-lg border px-2 text-sm font-semibold sm:col-span-1 " +
                                toTone[row.to]
                              }
                            >
                              {line.choices.map((choice) => (
                                <option key={choice} value={choice}>
                                  {toLabel[choice]}
                                </option>
                              ))}
                            </select>
                            <label className={row.to === "delivered" ? "block" : "hidden sm:block"}>
                              <span className="label mb-0.5 text-[11px] sm:hidden">Cash collected</span>
                              {row.to === "delivered" ? (
                                <input
                                  data-settle-cash-of
                                  aria-label={`Cash collected for ${line.name}`}
                                  inputMode="decimal"
                                  value={row.cashText}
                                  readOnly={line.fixed}
                                  onChange={(event) => set(line.id, { cash: event.target.value })}
                                  className={box + (row.cash === null ? " border-rose-500" : "")}
                                />
                              ) : (
                                <span className="block text-right text-stone-400">—</span>
                              )}
                            </label>
                            <label className={row.to === "with" ? "hidden sm:block" : row.to === "delivered" ? "block" : "col-span-2 block sm:col-span-1"}>
                              <span className="label mb-0.5 text-[11px] sm:hidden">His pay</span>
                              {row.to === "with" ? (
                                <span className="block text-right text-stone-400">—</span>
                              ) : (
                                <input
                                  data-settle-rate
                                  aria-label={`His pay for ${line.name}`}
                                  inputMode="decimal"
                                  value={row.rateText}
                                  onChange={(event) => set(line.id, { rate: event.target.value })}
                                  className={box + " font-semibold text-amber-800" + (row.pay === null ? " border-rose-500" : "")}
                                />
                              )}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
              {fee === null && lines.length > 0 && (
                <p className="text-xs text-stone-500" data-settle-no-fee>
                  His fee is not set (Staff → his details), so his pay starts at 0: type it where he is paid.
                </p>
              )}

              <dl className="space-y-1.5 rounded-xl bg-stone-50 px-4 py-3" data-settle-bill>
                <div className="flex items-baseline justify-between gap-3">
                  <dt>Cash he collected this trip</dt>
                  <dd className="font-semibold tabular-nums" data-settle-cash>
                    {money(tripCash)}
                  </dd>
                </div>
                {Math.abs(before) > 0.004 && (
                  <div className="flex items-baseline justify-between gap-3" data-settle-before>
                    <dt>{before > 0 ? "Still with him from before" : "Owed to him from before"}</dt>
                    <dd className="font-semibold tabular-nums">
                      {before > 0 ? money(before) : "− " + money(-before)}
                    </dd>
                  </div>
                )}
                <div className="flex items-baseline justify-between gap-3 text-amber-900">
                  <dt>
                    His commission{" "}
                    <span className="text-xs" data-settle-counts>
                      ({delivered.length} {delivered.length === 1 ? "delivery" : "deliveries"}
                      {paid.length > 0 && ` + ${paid.length} cancelled`})
                    </span>
                  </dt>
                  <dd className="font-bold tabular-nums" data-settle-commission>
                    − {money(commission)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 border-t border-stone-300 pt-1.5 text-base">
                  <dt className="font-bold">Comes to the company</dt>
                  <dd className="font-extrabold text-brand tabular-nums" data-settle-due>
                    {money(due)}
                  </dd>
                </div>
                {short >= 0.01 && (
                  <p className="text-xs font-semibold text-rose-700" data-settle-short>
                    {money(short)} less than the COD of these orders was collected. It goes on the list
                    &quot;Cash missing&quot; on this page, for an Owner to say what it is.
                  </p>
                )}
                {owed > 0 && (
                  <p className="text-xs font-semibold text-rose-700" data-settle-owed>
                    His commission is more than the cash he holds: {money(owed)} stays owed to him, and comes off his
                    next cash.
                  </p>
                )}
              </dl>

              <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
                <label className="block">
                  <span className="label">Cash you receive now ({currency})</span>
                  <input
                    name="amount"
                    value={typed ?? due.toFixed(2)}
                    onChange={(event) => setTyped(event.target.value)}
                    inputMode="decimal"
                    aria-label="Amount received"
                    className="input tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="label">Note (optional)</span>
                  {/* (Kept as typed when the server says no.) */}
                  <input
                    name="note"
                    maxLength={200}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    className="input"
                  />
                </label>
              </div>
              <p className="text-xs text-stone-500">
                He keeps his commission out of the cash. It is recorded as received by you, today, and his trip ends.
                {stopped.some((row) => row.line.was !== "back") &&
                  " The orders set as cancelled here are cancelled when you confirm."}
              </p>
              {wrong && (
                <p className="text-xs font-semibold text-rose-700" data-settle-wrong>
                  A number in the list is not right (marked in red): type an amount, 0 or more.
                </p>
              )}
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
              <button type="submit" disabled={saving || wrong} data-settle-confirm className="btn px-5">
                {saving ? "Saving…" : "Confirm"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {bill && (
        <Modal title={`Final bill: ${bill.rider}`} subtitle="Recorded. His trip is closed." onClose={() => setBill(null)}>
          <div className="space-y-3 p-4 text-sm" data-final-bill>
            <div className="rounded-xl bg-amber-50 px-4 py-3 text-amber-900">
              <p className="text-xs font-semibold uppercase">{bill.rider} gets (his commission)</p>
              <p className="text-2xl font-extrabold tabular-nums" data-bill-commission>
                {money(bill.commission)}
              </p>
              <p className="text-xs">
                {bill.delivered} {bill.delivered === 1 ? "delivery" : "deliveries"}
                {bill.paid > 0 && ` · ${bill.paid} cancelled paid`}
                {bill.unpaid > 0 && ` · ${bill.unpaid} cancelled not paid`}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 px-4 py-3 text-emerald-900">
              <p className="text-xs font-semibold uppercase">The company gets</p>
              <p className="text-2xl font-extrabold tabular-nums" data-bill-amount>
                {money(bill.amount)}
              </p>
              <p className="text-xs">in cash, received now</p>
            </div>
            {bill.left > 0.004 && (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800" data-bill-left>
                {money(bill.left)} is still with {bill.rider}: it was not received yet.
              </p>
            )}
            {bill.left < -0.004 && (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800" data-bill-owed>
                {money(-bill.left)} of his commission is still owed to {bill.rider}: it comes off his next cash.
              </p>
            )}
          </div>
          <footer className="flex justify-end border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" data-bill-done data-autofocus onClick={() => setBill(null)} className="btn px-6">
              Done
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

// "Pay the rider" in the red "Owed to the rider" box of a card: the office
// gives the rider what it owes them. The amount starts at all of it.
export function PayRider({
  riderId,
  rider,
  owed,
  currency,
}: {
  riderId: string;
  rider: string;
  owed: number;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, save, saving] = useActionState(payRider.bind(null, riderId), null);
  const [atOpen, setAtOpen] = useState<typeof result>(null);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.ok) setOpen(false);
  }
  const said = result !== atOpen ? result : null;
  return (
    <>
      <button
        type="button"
        data-pay-rider
        onClick={() => {
          setAtOpen(result);
          setOpen(true);
        }}
        className="btn btn-sm"
      >
        <HandCoins className="size-3.5" /> Pay the rider
      </button>
      {open && (
        <Modal
          title={`Pay ${rider}`}
          subtitle={`The business owes ${rider} ${formatMoney(owed, currency)}: their pay was more than the cash they collected.`}
          onClose={() => setOpen(false)}
        >
          <form action={save} className="space-y-3 text-sm" data-pay-rider-form>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-stone-600">Amount paid</span>
              <input
                name="amount"
                inputMode="decimal"
                defaultValue={owed.toFixed(2)}
                className="input w-full tabular-nums"
                data-pay-rider-amount
                required
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-stone-600">Note (optional)</span>
              <input name="note" maxLength={200} placeholder="Cash from the office" className="input w-full" />
            </label>
            {said?.error && (
              <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-rose-800">
                {said.error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" disabled={saving} data-pay-rider-save>
                {saving ? "Saving…" : "Paid"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
