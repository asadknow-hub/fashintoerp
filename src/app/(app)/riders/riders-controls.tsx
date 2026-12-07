"use client";

import { Check, HandCoins, PackageCheck, PackageX, X } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { formatMoney } from "@/lib/format";
import { type Bill, confirmHandover, receiveCash, rejectHandover } from "./actions";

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

// "Receive cash" on a rider's card: the trip is settled. It lists what the
// rider delivered with their rate for each, and the cancelled orders they
// brought back, each to pay or not; it says what the rider keeps and what
// comes to the company. Once confirmed, the final bill is shown.
export type SettleDelivery = { id: string; name: string; customer: string; cash: number; fee: number };
export type SettleCancelled = { id: string; name: string; customer: string; when: string };

const cents = (value: number) => Math.round(value * 100) / 100;

export function ReceiveCash({
  riderId,
  rider,
  holds,
  fee,
  deliveries,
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
  cancelled: SettleCancelled[];
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [bill, setBill] = useState<Bill | null>(null);
  // The cancelled orders ticked "pay", and the amount if it was changed.
  const [pay, setPay] = useState<string[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const [result, save, saving] = useActionState(receiveCash.bind(null, riderId), null);
  const [seen, setSeen] = useState(result);
  if (result !== seen) {
    setSeen(result);
    if (result?.bill) {
      setOpen(false);
      setBill(result.bill);
      setPay([]);
      setTyped(null);
    }
  }
  const money = (value: number) => formatMoney(value, currency);
  const rate = fee ?? 0;
  const paid = cancelled.filter((one) => pay.includes(one.id));
  const tripCash = cents(deliveries.reduce((sum, one) => sum + one.cash, 0));
  const tripFees = cents(deliveries.reduce((sum, one) => sum + one.fee, 0));
  const cancelPay = cents(rate * paid.length);
  const commission = cents(tripFees + cancelPay);
  // Cash from before this trip that is still with them (or owed to them).
  const before = cents(holds - tripCash);
  const due = Math.max(cents(holds - commission), 0);
  const owed = Math.max(cents(commission - holds), 0);
  const something = deliveries.length > 0 || cancelled.length > 0 || holds > 0.004;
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
          subtitle="What he delivered, his commission, and what comes to the company"
          onClose={() => setOpen(false)}
          wide
        >
          <form action={save} data-receive-form>
            <input type="hidden" name="held" value={holds.toFixed(2)} />
            <input type="hidden" name="commission" value={commission.toFixed(2)} />
            {cancelled.map((one) => (
              <input key={one.id} type="hidden" name="shown" value={one.id} />
            ))}
            {paid.map((one) => (
              <input key={one.id} type="hidden" name="pay" value={one.id} />
            ))}
            <div className="space-y-4 p-4 text-sm">
              <section data-settle-delivered>
                <h3 className="mb-1 flex items-center gap-2 text-sm font-bold">
                  <PackageCheck className="size-4 text-emerald-700" /> Delivered this trip
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900 tabular-nums">
                    {deliveries.length}
                  </span>
                </h3>
                {deliveries.length === 0 ? (
                  <p className="rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600">
                    Nothing delivered since he last gave back cash.
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto rounded-lg border border-stone-200">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-stone-50 text-xs text-stone-600">
                        <tr>
                          <th className="px-3 py-1.5 text-left font-semibold">Order</th>
                          <th className="px-3 py-1.5 text-right font-semibold">Cash collected</th>
                          <th className="px-3 py-1.5 text-right font-semibold">His rate</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {deliveries.map((one) => (
                          <tr key={one.id} data-settle-order={one.name}>
                            <td className="px-3 py-1.5">
                              <b>{one.name}</b> <span className="text-stone-600">{one.customer}</span>
                            </td>
                            <td className="px-3 py-1.5 text-right whitespace-nowrap tabular-nums">{money(one.cash)}</td>
                            <td className="px-3 py-1.5 text-right font-semibold whitespace-nowrap text-amber-800 tabular-nums">
                              {money(one.fee)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="sticky bottom-0 border-t border-stone-200 bg-stone-50 font-bold">
                        <tr>
                          <td className="px-3 py-1.5">Total</td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap tabular-nums">{money(tripCash)}</td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap text-amber-800 tabular-nums">
                            {money(tripFees)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </section>

              {cancelled.length > 0 && (
                <section data-settle-cancelled>
                  <h3 className="mb-1 flex items-center gap-2 text-sm font-bold">
                    <PackageX className="size-4 text-rose-700" /> Cancelled, he brought them back
                    <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-bold text-rose-800 tabular-nums">
                      {cancelled.length}
                    </span>
                  </h3>
                  <p className="mb-1.5 text-xs text-stone-600">
                    {rate > 0
                      ? `He went to the door and the order was cancelled. Choose for each one whether he is paid his rate of ${money(rate)}.`
                      : "His fee is not set (Staff → his details), so there is nothing to pay for these."}
                  </p>
                  <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
                    {cancelled.map((one) => {
                      const on = pay.includes(one.id);
                      const choose = (yes: boolean) =>
                        setPay((was) => (yes ? [...was.filter((id) => id !== one.id), one.id] : was.filter((id) => id !== one.id)));
                      return (
                        <li
                          key={one.id}
                          data-settle-cancelled-order={one.name}
                          data-paid={on}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5"
                        >
                          <span className="min-w-0 flex-1">
                            <b>{one.name}</b> <span className="text-stone-600">{one.customer}</span>
                            <span className="block text-xs text-stone-500">cancelled {one.when}</span>
                          </span>
                          {rate > 0 && (
                            <span className="flex overflow-hidden rounded-lg border border-stone-300 text-xs font-bold">
                              <button
                                type="button"
                                data-settle-pay
                                aria-pressed={on}
                                onClick={() => choose(true)}
                                className={"cursor-pointer px-2.5 py-1.5 " + (on ? "bg-amber-500 text-white" : "bg-white text-stone-700 hover:bg-stone-100")}
                              >
                                Pay {money(rate)}
                              </button>
                              <button
                                type="button"
                                data-settle-no-pay
                                aria-pressed={!on}
                                onClick={() => choose(false)}
                                className={"cursor-pointer border-l border-stone-300 px-2.5 py-1.5 " + (!on ? "bg-stone-700 text-white" : "bg-white text-stone-700 hover:bg-stone-100")}
                              >
                                Don&apos;t pay
                              </button>
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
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
                    <span className="text-xs">
                      ({deliveries.length} {deliveries.length === 1 ? "delivery" : "deliveries"}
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
                  <input name="note" maxLength={200} className="input" />
                </label>
              </div>
              <p className="text-xs text-stone-500">
                He keeps his commission out of the cash. It is recorded as received by you, today, and his trip ends.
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
              <button type="submit" disabled={saving} data-settle-confirm className="btn px-5">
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
