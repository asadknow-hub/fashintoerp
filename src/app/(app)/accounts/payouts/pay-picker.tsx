"use client";

import { formatMoney, plainNumber } from "@/lib/format";
import { cents, type MatchPurpose } from "@/lib/payout-math";
import type { TypedSalary } from "@/lib/payout-pays";
import { advanceOff, dayLabel, leftToPay, monthChoices, monthLabel, monthToGive, type PayPerson, restOf } from "@/lib/salary";

// What a payout For Stock or For Salaries pays: the open stock bills, or the
// people with what is left of their salary, to tick. A ticked one shows how
// much of the payout is for it: all that is left on it to begin with, less
// for a part payment. Used when the payout is made, and later on one nobody
// said it for.

// A stock purchase with something left to pay, for "For Stock".
export type StockBill = { id: string; name: string; left: number };

export type Payable = { bills: StockBill[]; people: PayPerson[]; typed: TypedSalary[]; today: string };

// Ticked: how much for each, as typed, and for a salary which month, what
// was paid for that month already as it is shown here, and whether this is
// all for it.
type Pick = { amount: string; month?: string; was?: number; done?: boolean };
export type Picked = Record<string, Pick>;
type Sent = { key: string; amount: number; month?: string; was?: number; done?: boolean };

const read = (typed: string) => {
  const plain = plainNumber(typed.trim());
  return plain === "" ? NaN : cents(Number(plain));
};

// The ticked ones as the server wants them, or what is wrong with them.
export function paysOf(picked: Picked): { pays: Sent[]; sum: number; bad: boolean } {
  const pays = Object.entries(picked).map(([key, one]) => ({ ...one, key, amount: read(one.amount) }));
  const bad = pays.some((one) => !Number.isFinite(one.amount) || one.amount < 0.01);
  return { pays, sum: cents(pays.reduce((sum, one) => sum + (Number.isFinite(one.amount) ? one.amount : 0), 0)), bad };
}

// People who would be paid more than the salary of the month: "Ali (December
// 2026: AED 200.00 more)". A bonus, or a mistake: it is asked before saving.
export function overpaid(picked: Picked, people: PayPerson[], currency: string): string[] {
  return people.flatMap((one) => {
    const pick = picked[`staff:${one.id}`];
    if (!pick?.month) return [];
    const rest = restOf(one, pick.month);
    const more = cents(read(pick.amount) - (rest ?? Infinity));
    return more >= 0.01 ? [`${one.name} (${monthLabel(pick.month)}: ${formatMoney(more, currency)} more)`] : [];
  });
}

export function PayPicker({
  purpose,
  payable,
  picked,
  onChange,
  room,
  currency,
}: {
  purpose: MatchPurpose;
  payable: Payable;
  picked: Picked;
  onChange: (next: Picked) => void;
  // How much of the payout there is to give out (none while it is being
  // made: its amount follows what is ticked).
  room?: number;
  currency: string;
}) {
  const money = (value: number) => formatMoney(value, currency);
  const given = paysOf(picked).sum;
  // What a newly ticked one starts with: all that is left on it, or what is
  // left of the payout when that is less.
  const start = (left: number) => {
    const free = room === undefined ? left : Math.min(left, Math.max(0, cents(room - given)));
    return free >= 0.01 ? free.toFixed(2) : "";
  };
  const tick = (key: string, value: Pick) => {
    if (key in picked) onChange(Object.fromEntries(Object.entries(picked).filter(([one]) => one !== key)));
    else onChange({ ...picked, [key]: value });
  };
  const row = "flex cursor-pointer items-center gap-2.5 px-3 py-2 ";
  const box = "size-4 shrink-0 accent-brand";
  const list = "max-h-60 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-300 bg-white";
  const amountBox = (key: string, left: number | null) => {
    const one = picked[key];
    const amount = read(one.amount);
    return (
      <span className="flex flex-wrap items-center justify-end gap-2 px-3 pb-2 text-xs text-stone-600">
        {left !== null && Number.isFinite(amount) && left - amount >= 0.01 && (
          <span data-pays-rest>{money(cents(left - amount))} stays open</span>
        )}
        {left !== null && Number.isFinite(amount) && amount - left >= 0.01 && (
          <span className="font-semibold text-rose-700">
            {left >= 0.01 ? `${money(cents(amount - left))} more than is left` : "Nothing is left to pay on it"}
          </span>
        )}
        <span>{currency}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={one.amount}
          onChange={(event) => onChange({ ...picked, [key]: { ...one, amount: event.target.value } })}
          aria-label="How much of the payout is for it"
          data-pays-amount={key}
          className="w-28 rounded-lg border border-stone-300 px-2 py-1 text-right text-sm font-bold tabular-nums outline-none focus:border-brand"
        />
      </span>
    );
  };

  if (purpose === "stock") {
    return (
      <>
      <ul className={list} data-payout-bills>
        {payable.bills.length === 0 && <li className="px-3 py-2 text-stone-600">No stock bill is open.</li>}
        {payable.bills.map((one) => {
          const key = `stock:${one.id}`;
          const on = key in picked;
          return (
            <li key={key} className={on ? "bg-brand-50" : ""}>
              <label className={row + (on ? "" : "hover:bg-stone-50")} data-payout-bill={one.name}>
                <input type="checkbox" checked={on} onChange={() => tick(key, { amount: start(one.left) })} className={box} />
                <span className="min-w-0 flex-1 truncate" title={one.name}>
                  {one.name}
                </span>
                <b className="shrink-0 tabular-nums">{money(one.left)}</b>
              </label>
              {on && amountBox(key, one.left)}
            </li>
          );
        })}
      </ul>
      {room !== undefined && (
        <p className="mt-1.5 text-xs text-stone-600" data-bill-missing>
          Is the bill not in the list? If it was marked as paid on Transactions, delete that payment there first, then
          tick the bill here. If its cost was never typed, type it on the product&apos;s page. If the money was for
          packaging or supplies, change the payout to For Miscellaneous.
        </p>
      )}
      </>
    );
  }

  // The people with something to pay first, then those paid up, and the ones
  // who left (their last salary may still be paid).
  const people = payable.people
    .map((one) => ({ one, rank: one.gone ? 2 : (leftToPay(one, monthToGive(one)) ?? 0) >= 0.01 ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank);
  return (
    <ul className={list} data-payout-people>
      {payable.people.length === 0 && <li className="px-3 py-2 text-stone-600">Nobody is on the Staff page yet.</li>}
      {people.map(({ one }) => {
        const key = `staff:${one.id}`;
        const pick = picked[key];
        const month = pick?.month ?? monthToGive(one);
        const left = leftToPay(one, month);
        const off = advanceOff(one, month);
        const was = (at: string) => one.paid[at] ?? 0;
        const amount = pick ? read(pick.amount) : NaN;
        // (Somebody who left is seldom owed a whole month: that is typed.)
        const first = one.gone ? 0 : (left ?? (room === undefined ? 0 : cents(room - given)));
        return (
          <li key={key} className={pick ? "bg-brand-50" : ""}>
            <label className={row + (pick ? "" : "hover:bg-stone-50")} data-payout-person={one.name}>
              <input
                type="checkbox"
                checked={!!pick}
                onChange={() => tick(key, { amount: start(first), month, was: was(month) })}
                className={box}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">
                  {one.name}
                  {one.gone && <span className="font-normal text-stone-500"> · left</span>}
                </span>
                <span className="block text-xs text-stone-500">
                  {left === null
                    ? "No salary on the profile"
                    : `${monthLabel(month)}${off >= 0.01 ? ` · ${money(off)} advance taken off` : ""}`}
                </span>
              </span>
              <b className="shrink-0 tabular-nums">
                {left === null || (one.gone && !pick) ? "—" : left >= 0.01 ? money(left) : off >= 0.01 ? "Advance" : "Paid"}
              </b>
            </label>
            {pick && (
              <>
                <label className="flex items-center justify-end gap-2 px-3 pb-1.5 text-xs text-stone-600">
                  For
                  <select
                    value={month}
                    onChange={(event) => {
                      const next = event.target.value;
                      const others = cents(given - (Number.isFinite(read(pick.amount)) ? read(pick.amount) : 0));
                      const open = leftToPay(one, next);
                      const amount =
                        open === null || open < 0.01
                          ? pick.amount
                          : Math.min(open, room === undefined ? open : Math.max(0, cents(room - others))).toFixed(2);
                      onChange({ ...picked, [key]: { amount, month: next, was: was(next) } });
                    }}
                    aria-label={`Which month's salary of ${one.name}`}
                    data-pays-month={one.name}
                    className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                  >
                    {monthChoices(one.month, payable.today).map((other) => {
                      const open = leftToPay(one, other);
                      return (
                        <option key={other} value={other}>
                          {monthLabel(other)}
                          {open !== null && open < 0.01 ? " (paid)" : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                {amountBox(key, left)}
                {left !== null && Number.isFinite(amount) && amount >= 0.01 && left - amount >= 0.01 && (
                  <label className="flex items-center justify-end gap-2 px-3 pb-2 text-xs text-stone-700" data-pays-done={one.name}>
                    <input
                      type="checkbox"
                      checked={pick.done === true}
                      onChange={(event) => onChange({ ...picked, [key]: { ...pick, done: event.target.checked } })}
                      className={box}
                    />
                    That is all for {monthLabel(month)}
                  </label>
                )}
              </>
            )}
          </li>
        );
      })}
      {payable.typed.length > 0 && (
        <li className="bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-600" data-typed-heading>
          Already typed on the Staff page? Tick it here, and it counts once.
        </li>
      )}
      {payable.typed.map((one) => {
        const key = `typed:${one.id}`;
        const on = key in picked;
        // (Of a salary that is more than this payout, the payout paid a part.)
        const none = room !== undefined && !on && cents(room - given) < 0.01;
        const part = on ? one.amount - read(picked[key].amount) >= 0.01 : false;
        return (
          <li key={key} className={on ? "bg-brand-50" : ""}>
            <label
              className={row + (none ? "cursor-not-allowed opacity-50" : on ? "" : "hover:bg-stone-50")}
              title={none ? "Nothing is left of this payout" : undefined}
              data-typed-salary={one.reference}
            >
              <input
                type="checkbox"
                checked={on}
                disabled={none}
                onChange={() => tick(key, { amount: start(one.amount) })}
                className={box}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{one.name}</span>
                <span className="block text-xs text-stone-500">
                  {one.reference} · {one.kind === "advance" ? "advance" : one.month ? monthLabel(one.month) : "salary"} · paid{" "}
                  {dayLabel(one.day)}
                </span>
              </span>
              <b className="shrink-0 tabular-nums" data-typed-amount>
                {part ? `${money(read(picked[key].amount))} of ` : ""}
                {money(one.amount)}
              </b>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
