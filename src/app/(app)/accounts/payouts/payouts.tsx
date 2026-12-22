"use client";

import {
  Archive,
  Bike,
  ChevronDown,
  Coins,
  HandCoins,
  Inbox,
  Landmark,
  ListOrdered,
  LoaderCircle,
  Megaphone,
  Package,
  Save,
  Trash2,
  TrendingUp,
  Truck,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { formatMoney, plainNumber } from "@/lib/format";
import { PAYOUT_PURPOSES, spendKind } from "@/lib/spend-kinds";
import {
  type Bank,
  type Breakdown,
  canMatch,
  cents,
  dayLabel,
  type InLine,
  marketingShares,
  type MatchPurpose,
  type MoneyLine,
  type OrderLine,
  type RefundLine,
  SIDE_NAME,
  SIDES,
  type Side,
  type TripLine,
  worked,
} from "@/lib/payout-math";
import {
  changePayoutPurpose,
  createPayout,
  matchPayout,
  payoutBreakdown,
  removePayout,
  saveMarketing,
  setMoneyHolder,
  unmatchPayout,
} from "./actions";
import { overpaid, type Payable, PayPicker, paysOf, type Picked } from "./pay-picker";

// The Payouts page: the company's bank. The delivery companies on one side
// and our own riders on the other, each with the money it received, its
// stock, its share of marketing, its profit, and its balance with "Create a
// Payout". Under them, the payouts that were made.

export type MadePayout = {
  id: string;
  number: number;
  side: Side;
  amount: number;
  note: string;
  on: string;
  by: string;
  // The owner who took the money, when not the one who made the payout.
  takenBy: string | null;
  // What it was for (src/lib/spend-kinds.ts).
  purpose: string;
  // The stock bills and the salaries it paid, and how much of it that is.
  paid: string[];
  matched: number;
  // The riders' trips it was made for, when they were picked: "Hamza · 8 Dec 2026".
  trips: string[];
};

const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const SIDE_ICON = { company: Truck, riders: Bike };

const purposeText = (key: string) =>
  key === "hold" ? "To hold" : `For ${spendKind(key).label}`;

// What a payout is For, as a small pill that can be changed (a payout made
// before "For" existed is "To hold"). One that is matched to the bills or
// salaries it paid stays what it is.
function PurposeTag({
  payout,
  currency,
}: {
  payout: MadePayout;
  currency: string;
}) {
  const [saving, work] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const look =
    "mr-1.5 inline-block rounded-full bg-brand-50 px-2 py-px align-middle text-[0.65rem] font-semibold text-brand";
  if (payout.matched >= 0.01) {
    return (
      <span
        className={look}
        data-payout-purpose={payout.purpose}
        title={`It is matched to what it paid, so it stays ${purposeText(payout.purpose)}.`}
      >
        {purposeText(payout.purpose)}
      </span>
    );
  }
  const change = async (next: string) => {
    setError(null);
    if (next === payout.purpose) return;
    const sure = await confirmBox(
      `Count Payout ${payout.number} as ${purposeText(next)}?\n\n` +
        (next === "hold"
          ? `${formatMoney(payout.amount, currency)} goes into the hand of who took it, to pay bills from on Accounts.`
          : `${formatMoney(payout.amount, currency)} counts as spent on ${spendKind(next).label} on Accounts, on the day it was made, and is in no one's hand.`),
      { title: `Payout ${payout.number}`, yes: "Change it" },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await changePayoutPurpose(payout.id, next).catch(() => ({
        error: "It could not be changed. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };
  return (
    <>
      <label
        className="relative mr-1.5 inline-block align-middle"
        title="Change what this payout is for"
      >
        <span className="sr-only">What Payout {payout.number} is for</span>
        <select
          value={payout.purpose}
          disabled={saving}
          onChange={(event) => change(event.target.value)}
          data-payout-purpose={payout.purpose}
          className="cursor-pointer appearance-none rounded-full border border-brand-200 bg-brand-50 py-px pr-5 pl-2 text-[0.65rem] font-semibold text-brand hover:bg-brand-100 disabled:opacity-60"
        >
          {PAYOUT_PURPOSES.map((one) => (
            <option key={one.key} value={one.key}>
              {purposeText(one.key)}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 size-3 -translate-y-1/2 text-brand" />
      </label>
      {error && (
        <span
          role="alert"
          className="block text-xs font-semibold text-rose-700"
          data-payout-purpose-error
        >
          {error}
        </span>
      )}
    </>
  );
}

/* ---------- "Recent money in" ---------- */

type Person = { id: string; name: string };

// Who has an amount now: a small pill that can be changed. Once a payout has
// drawn it, it says which one, and who took it.
function HolderPill({ line, people, currency }: { line: InLine; people: Person[]; currency: string }) {
  const [saving, work] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (line.payout) {
    return (
      <span
        className="inline-block max-w-full truncate rounded-full bg-emerald-100 px-2 py-0.5 align-middle text-[0.7rem] font-semibold text-emerald-800"
        data-in-payout={line.payout.number}
        title={`Paid out: Payout ${line.payout.number}, taken by ${line.payout.takenBy}`}
      >
        {line.payout.takenBy} · Payout {line.payout.number}
      </span>
    );
  }
  const known = people.some((one) => one.id === line.holderId);
  const change = async (next: string) => {
    setError(null);
    const name = people.find((one) => one.id === next)?.name;
    if (!name) return;
    // (Asked first: an arrow key on the box is enough to choose another name.)
    const sure = await confirmBox(
      `${name} has the ${formatMoney(line.amount, currency)} from ${line.from} (${dayLabel(line.day)}) now?` +
        (line.holder ? ` Until now it was with ${line.holder}.` : ""),
      { title: "Who has the money", yes: `Yes, ${name} has it` },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await setMoneyHolder(line.kind, line.id, next).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };
  return (
    <>
      <label className="relative inline-block max-w-full align-middle" title="Who has this money now">
        <span className="sr-only">Who has the money from {line.from}</span>
        <select
          value={known ? line.holderId! : ""}
          disabled={saving}
          onChange={(event) => change(event.target.value)}
          data-in-holder={line.holder ?? ""}
          className={
            "max-w-full cursor-pointer appearance-none truncate rounded-full border py-0.5 pr-5 pl-2 text-[0.7rem] font-semibold disabled:opacity-60 " +
            (line.holder
              ? "border-brand-200 bg-brand-50 text-brand hover:bg-brand-100"
              : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100")
          }
        >
          {!known && (
            <option value="" disabled>
              {line.holder ?? "Who has it?"}
            </option>
          )}
          {people.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
        <ChevronDown
          className={"pointer-events-none absolute top-1/2 right-1.5 size-3 -translate-y-1/2 " + (line.holder ? "text-brand" : "text-amber-800")}
        />
      </label>
      {error && (
        <span role="alert" className="block text-xs font-semibold text-rose-700" data-in-error>
          {error}
        </span>
      )}
    </>
  );
}

const shortDay = (day: string | null) => dayLabel(day).replace(/ \d{4}$/, "");
// How many of the latest amounts show beside the sums of a side.
const LATEST = 4;

function RecentIns({
  lines,
  people,
  currency,
  onAll,
}: {
  lines: InLine[];
  people: Person[];
  currency: string;
  onAll: () => void;
}) {
  return (
    <>
      <dt className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-bold">Recent money in</span>
        {lines.length > 0 && (
          <button type="button" onClick={onAll} data-ins-all className="cursor-pointer font-semibold text-brand hover:underline">
            See all
          </button>
        )}
      </dt>
      <dd>
        {lines.length === 0 ? (
          <p className="py-2 text-xs text-stone-500">Nothing has come in yet.</p>
        ) : (
          <ul className="divide-y divide-stone-100 text-xs">
            {lines.slice(0, LATEST).map((line) => (
              <li key={line.id} className="flex items-center gap-2 py-1" data-in={line.id}>
                <span className="min-w-0 flex-1 truncate" title={`${line.from} · ${line.what} · ${dayLabel(line.day)}`}>
                  <b className="font-semibold">{line.from}</b> <span className="text-stone-500">· {shortDay(line.day)}</span>
                </span>
                <b className="shrink-0 tabular-nums" data-in-amount>
                  {formatMoney(line.amount, currency)}
                </b>
                <span className="w-28 shrink-0 text-right @md:w-36">
                  <HolderPill line={line} people={people} currency={currency} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </dd>
    </>
  );
}

// "See all": the latest amounts of a side, with the statement or the orders
// each one was for.
function InsBox({
  side,
  lines,
  people,
  currency,
  onClose,
}: {
  side: Side;
  lines: InLine[];
  people: Person[];
  currency: string;
  onClose: () => void;
}) {
  return (
    <Modal wide title={`Money in: ${SIDE_NAME[side]}`} subtitle="The latest first. Change a name when the money is passed on." onClose={onClose}>
      <div className="max-h-[70dvh] overflow-auto p-4 text-sm" data-ins-box={side}>
        <table className="m-cards w-full">
          <thead>
            <tr className="border-b border-stone-200 text-left text-xs text-stone-600">
              <th className="px-3 py-1.5 font-semibold">From</th>
              <th className="px-3 py-1.5 font-semibold">For</th>
              <th className="px-3 py-1.5 font-semibold">Received</th>
              <th className="px-3 py-1.5 text-right font-semibold">Amount</th>
              <th className="px-3 py-1.5 font-semibold">Who has it</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {lines.map((line) => (
              <tr key={line.id} data-in={line.id}>
                <td data-main className="px-3 py-1.5 font-semibold">{line.from}</td>
                <td data-label="For" className="px-3 py-1.5">
                  {line.kind === "statement" ? (
                    <Link href={`/accounts/receipts/${line.id}`} onClick={onClose} className="text-brand hover:underline">
                      {line.what}
                    </Link>
                  ) : (
                    line.what
                  )}
                </td>
                <td data-label="Received" className="px-3 py-1.5 whitespace-nowrap">{dayLabel(line.day)}</td>
                <td data-label="Amount" className="px-3 py-1.5 text-right font-bold tabular-nums" data-in-amount>
                  {formatMoney(line.amount, currency)}
                </td>
                <td data-label="Who has it" className="px-3 py-1.5">
                  <HolderPill line={line} people={people} currency={currency} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {lines.length >= 100 && <p className="pt-2 text-xs text-stone-500">The latest 100 are listed.</p>}
      </div>
    </Modal>
  );
}

/* ---------- The breakdown of a side ---------- */

function MoneyTable({ lines, currency }: { lines: MoneyLine[]; currency: string }) {
  const total = cents(lines.reduce((sum, line) => sum + line.amount, 0));
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Money</th>
            <th className="px-3 py-1.5 font-semibold">From</th>
            <th className="px-3 py-1.5 font-semibold">Received</th>
            <th className="px-3 py-1.5 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {lines.map((line) => (
            <tr key={line.id} data-report-line="money">
              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                {line.href ? (
                  <a href={line.href} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                    {line.name}
                  </a>
                ) : (
                  line.name
                )}
              </td>
              <td className="px-3 py-1.5">{line.from}</td>
              <td className="px-3 py-1.5 whitespace-nowrap">{dayLabel(line.day)}</td>
              <td
                className={"px-3 py-1.5 text-right font-bold tabular-nums " + (line.amount < 0 ? "text-rose-700" : "")}
              >
                {line.amount < 0 ? "− " : ""}
                {formatMoney(Math.abs(line.amount), currency)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-brand-100 font-bold">
            <td className="px-3 py-1.5" colSpan={3}>
              {few(lines.filter((line) => line.amount >= 0).length, "payment")}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="money">
              {formatMoney(total, currency)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// The delivered orders the money was for: what was collected, the delivery
// charge and the stock cost of each.
function OrderTable({
  lines,
  currency,
  trips,
}: {
  lines: OrderLine[];
  currency: string;
  // The riders' side: their trips, to say which one each order was on.
  trips?: Map<string, TripLine>;
}) {
  const through = (line: OrderLine) => {
    if (!trips) return line.via ?? "—";
    const trip = line.tripId ? trips.get(line.tripId) : undefined;
    return trip ? `${trip.riderName} · trip of ${dayLabel(trip.day)}` : `${line.via ?? "Rider"} · no trip yet`;
  };
  const sum = (pick: (line: OrderLine) => number) => cents(lines.reduce((total, line) => total + pick(line), 0));
  const money = (value: number) => formatMoney(value, currency);
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Order</th>
            <th className="px-3 py-1.5 font-semibold">Customer</th>
            <th className="px-3 py-1.5 font-semibold">{trips ? "Rider and trip" : "Paid through"}</th>
            <th className="px-3 py-1.5 text-right font-semibold">Collected</th>
            <th className="px-3 py-1.5 text-right font-semibold">{trips ? "Rider's pay" : "Delivery charge"}</th>
            <th className="px-3 py-1.5 text-right font-semibold">Stock cost</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {lines.map((line) => (
            <tr key={line.orderId} data-report-line="order">
              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                <a
                  href={`/orders/${line.orderId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand hover:underline"
                >
                  {line.order}
                </a>
              </td>
              <td className="max-w-40 truncate px-3 py-1.5">{line.customer ?? "—"}</td>
              <td className="max-w-56 truncate px-3 py-1.5">{through(line)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{money(line.cod)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-rose-700">− {money(line.charge)}</td>
              <td className="px-3 py-1.5 text-right font-bold tabular-nums">
                {money(line.stock)}
                <span className="block text-xs font-normal text-stone-500">
                  {few(line.pieces, "piece")}
                  {line.unknownPieces > 0 && (
                    <span className="text-amber-700"> · {line.unknownPieces} with no cost price</span>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-brand-100 font-bold">
            <td className="px-3 py-1.5" colSpan={3}>
              {few(lines.length, "order")}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="cod">
              {money(sum((line) => line.cod))}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="charge">
              − {money(sum((line) => line.charge))}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="stock">
              {money(sum((line) => line.stock))}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// The riders' side: pick a rider, see their trips (each time they gave back
// cash: the cash before their pay, the pay, what came to the company), pick
// a trip, see its orders.
function RiderTrips({
  trips,
  orders,
  orderCount,
  currency,
}: {
  trips: TripLine[];
  orders: OrderLine[];
  orderCount: number;
  currency: string;
}) {
  const [rider, setRider] = useState<string | null>(null);
  const [trip, setTrip] = useState<string | null>(null);
  const money = (value: number) => formatMoney(value, currency);
  const sum = <T,>(list: T[], pick: (one: T) => number) => cents(list.reduce((total, one) => total + pick(one), 0));
  // The riders, by name, each with what came from them.
  const riders = [...new Map(trips.map((one) => [one.rider, one.riderName])).entries()]
    .map(([key, name]) => ({ key, name, mine: trips.filter((one) => one.rider === key) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const shown = rider ? trips.filter((one) => one.rider === rider) : trips;
  const picked = trip ? shown.find((one) => one.id === trip) : undefined;
  const byId = new Map(trips.map((one) => [one.id, one]));
  const listed = orders.filter((line) =>
    picked ? line.tripId === picked.id : rider ? line.rider === rider : true,
  );
  const pill = (on: boolean) =>
    "cursor-pointer rounded-full border px-3 py-1.5 text-left text-xs font-semibold " +
    (on ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100");
  return (
    <>
      <section data-report-section="money">
        <h3 className="font-bold">Trips</h3>
        <p className="mb-2 text-xs text-stone-600">
          One line each time a rider gave back cash. His pay comes out of that cash; the rest came to the
          company. Pick a rider to see only his trips, and a trip to see its orders.
        </p>
        {riders.length > 1 && (
          <div className="mb-2 flex flex-wrap gap-1.5" data-report-riders>
            <button
              type="button"
              data-report-rider="all"
              aria-pressed={rider === null}
              onClick={() => {
                setRider(null);
                setTrip(null);
              }}
              className={pill(rider === null)}
            >
              All riders · {money(sum(trips, (one) => one.amount))}
            </button>
            {riders.map((one) => (
              <button
                key={one.key}
                type="button"
                data-report-rider={one.name}
                aria-pressed={rider === one.key}
                onClick={() => {
                  setRider(one.key);
                  setTrip(null);
                }}
                className={pill(rider === one.key)}
              >
                {one.name} · {money(sum(one.mine, (mine) => mine.amount))}
              </button>
            ))}
          </div>
        )}
        <div className="overflow-x-auto rounded-xl border border-stone-200">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-stone-50 text-left text-xs text-stone-600">
                <th className="px-3 py-1.5 font-semibold">Rider</th>
                <th className="px-3 py-1.5 font-semibold">Cash received</th>
                <th className="px-3 py-1.5 text-right font-semibold">Orders</th>
                <th className="px-3 py-1.5 text-right font-semibold">Cash before his pay</th>
                <th className="px-3 py-1.5 text-right font-semibold">His pay</th>
                <th className="px-3 py-1.5 text-right font-semibold">Came to the company</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {shown.map((one) => {
                const on = picked?.id === one.id;
                return (
                  <tr
                    key={one.id}
                    data-report-line="trip"
                    data-trip-picked={on}
                    onClick={() => setTrip(on ? null : one.id)}
                    title={on ? "Show the orders of all trips again" : "See the orders of this trip"}
                    className={"cursor-pointer " + (on ? "bg-brand-50" : "hover:bg-stone-50")}
                  >
                    <td className="px-3 py-2 font-bold whitespace-nowrap">
                      <button type="button" aria-pressed={on} className="cursor-pointer text-left text-brand hover:underline">
                        {one.riderName}
                      </button>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {dayLabel(one.day)} <span className="text-xs text-stone-500">· given to {one.to}</span>
                      {one.payout !== null && (
                        <span
                          className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800"
                          data-trip-payout={one.payout}
                        >
                          Payout {one.payout}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {one.orders}
                      {one.cancelled > 0 && (
                        <span className="block text-xs text-stone-500">+ {one.cancelled} cancelled, paid</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(one.cash)}</td>
                    <td className="px-3 py-2 text-right text-rose-700 tabular-nums">− {money(one.pay)}</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{money(one.amount)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="bg-brand-100 font-bold">
                <td className="px-3 py-1.5" colSpan={2}>
                  {few(shown.length, "trip")}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">{sum(shown, (one) => one.orders)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="cash">
                  {money(sum(shown, (one) => one.cash))}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="pay">
                  − {money(sum(shown, (one) => one.pay))}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums" data-report-total="money">
                  {money(sum(shown, (one) => one.amount))}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <section data-report-section="orders">
        <h3 className="flex flex-wrap items-center gap-2 font-bold">
          <span data-report-orders-of>
            {picked
              ? `Orders of ${picked.riderName}'s trip of ${dayLabel(picked.day)}`
              : rider
                ? `Orders of ${riders.find((one) => one.key === rider)?.name ?? "the rider"}, all trips`
                : "Orders of all riders"}
          </span>
          {(picked || rider) && (
            <button
              type="button"
              data-report-clear
              onClick={() => {
                setRider(null);
                setTrip(null);
              }}
              className="flex cursor-pointer items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
            >
              <X className="size-3" /> Show all
            </button>
          )}
        </h3>
        <p className="mb-1.5 text-xs text-stone-600">
          The delivered orders the cash was for: what was collected from the customer, the rider&apos;s pay for
          it, and what its pieces cost.
          {orderCount > orders.length && ` The newest ${orders.length} of ${orderCount} orders are listed.`}
        </p>
        {listed.length === 0 ? (
          <p className="text-stone-600">No delivered orders{picked ? " on this trip" : ""}.</p>
        ) : (
          <OrderTable lines={listed} currency={currency} trips={byId} />
        )}
      </section>
    </>
  );
}

function RefundTable({ lines, currency }: { lines: RefundLine[]; currency: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Order</th>
            <th className="px-3 py-1.5 font-semibold">Customer</th>
            <th className="px-3 py-1.5 text-right font-semibold">Refund</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {lines.map((line) => (
            <tr key={line.orderId} data-report-line="refund">
              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                <a
                  href={`/orders/${line.orderId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand hover:underline"
                >
                  {line.order}
                </a>
              </td>
              <td className="px-3 py-1.5">{line.customer ?? "—"}</td>
              <td className="px-3 py-1.5 text-right font-bold tabular-nums">{formatMoney(line.amount, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BreakdownBox({
  side,
  figures,
  currency,
  onClose,
}: {
  side: Side;
  // The side's figures as the page shows them: [name, amount written out].
  figures: [string, string][];
  currency: string;
  onClose: () => void;
}) {
  const [found, setFound] = useState<Breakdown | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    payoutBreakdown(side).then(
      (lists) => live && (lists ? setFound(lists) : setError(true)),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [side]);

  return (
    <Modal wide="xl" title={`${SIDE_NAME[side]}: breakdown`} subtitle={side === "riders" ? "Rider by rider, trip by trip: the cash, his pay, and the orders" : "What came in, and the orders it was for"} onClose={onClose}>
      <div className="max-h-[76dvh] space-y-5 overflow-y-auto p-4 text-sm" data-payout-report={side}>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-report-figures>
          {figures.map(([name, value]) => (
            <div key={name} className="rounded-lg border border-brand-100 bg-brand-50/60 px-3 py-2">
              <dt className="text-xs text-stone-600">{name}</dt>
              <dd className="font-extrabold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {error && (
          <p role="alert" className="font-semibold text-rose-700">
            The list could not be loaded. Check the connection and try again.
          </p>
        )}
        {found === null && !error && (
          <p className="flex items-center gap-2 py-6 text-stone-600">
            <LoaderCircle className="size-4 animate-spin" /> Finding the lists…
          </p>
        )}
        {found && side === "riders" && found.trips.length > 0 && (
          <RiderTrips trips={found.trips} orders={found.orders} orderCount={found.orderCount} currency={currency} />
        )}
        {found && (side !== "riders" || found.trips.length === 0) && (
          <section data-report-section="money">
            <h3 className="mb-1.5 font-bold">What came in</h3>
            {found.money.length === 0 ? (
              <p className="text-stone-600">No money has come in yet.</p>
            ) : (
              <MoneyTable lines={found.money} currency={currency} />
            )}
          </section>
        )}
        {found && (side !== "riders" || found.trips.length === 0) && (
          <section data-report-section="orders">
            <h3 className="font-bold">Orders</h3>
            <p className="mb-1.5 text-xs text-stone-600">
              The delivered orders this money was for: what was collected from the customer, the delivery charge
              on it, and what its pieces cost.
              {found.orderCount > found.orders.length &&
                ` The newest ${found.orders.length} of ${found.orderCount} orders are listed.`}
            </p>
            {found.orders.length === 0 ? (
              <p className="text-stone-600">No delivered orders yet.</p>
            ) : (
              <OrderTable lines={found.orders} currency={currency} />
            )}
          </section>
        )}
        {found && found.refunds.length > 0 && (
          <section data-report-section="refunds">
            <h3 className="mb-1.5 font-bold">Refunds sent to customers</h3>
            <RefundTable lines={found.refunds} currency={currency} />
          </section>
        )}
      </div>
    </Modal>
  );
}

/* ---------- "Create a Payout" ---------- */

function PayoutForm({
  side,
  balance,
  trips,
  owners,
  me,
  payable,
  currency,
  onClose,
}: {
  side: Side;
  balance: number;
  // The riders' trips no payout has drawn yet, to pick from.
  trips: TripLine[];
  // The Owners and the System Admin: who can take the money.
  owners: { id: string; name: string }[];
  me: string;
  // What it can pay: open stock bills, salaries.
  payable: Payable;
  currency: string;
  onClose: () => void;
}) {
  const [purpose, setPurpose] = useState("");
  const [paying, setPaying] = useState<Picked>({});
  const [takenBy, setTakenBy] = useState(owners.some((one) => one.id === me) ? me : (owners[0]?.id ?? me));
  const [typedAmount, setTyped] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [rider, setRider] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, work] = useTransition();
  const money = (value: number) => formatMoney(value, currency);

  // With trips picked, the amount is what they brought the company.
  const riders = [...new Map(trips.map((one) => [one.rider, one.riderName])).entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const listed = rider ? trips.filter((one) => one.rider === rider) : trips;
  const chosen = trips.filter((one) => picked.includes(one.id));
  // For stock and salaries, what is ticked fills in the amount the same way.
  const matching = canMatch(purpose) ? purpose : null;
  const ticked = paysOf(matching ? paying : {});
  const pays = ticked.pays;
  const typed =
    chosen.length > 0
      ? cents(chosen.reduce((sum, one) => sum + one.amount, 0)).toFixed(2)
      : pays.length > 0
        ? ticked.sum.toFixed(2)
        : typedAmount;
  const fixed = chosen.length > 0 || pays.length > 0;
  const pick = (id: string) => {
    setPicked((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
    setError(null);
  };
  const pill = (on: boolean) =>
    "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold " +
    (on ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100");

  const plain = plainNumber(typed.trim());
  const amount = plain === "" ? null : Number(plain);
  const valid = amount !== null && Number.isFinite(amount) && amount >= 0.01;
  const tooMuch = valid && amount > balance + 0.005;
  const left = valid ? cents(balance - amount) : balance;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (pays.length > 0) {
      const wrong = wrongPays(paying, payable, currency);
      if (wrong) return setError(wrong);
    }
    if (!valid) return setError("Enter the amount of the payout.");
    if (tooMuch) {
      return setError(
        balance > 0
          ? `Only ${money(balance)} is left on ${SIDE_NAME[side]}. Enter that or less.`
          : `Nothing is left on ${SIDE_NAME[side]} to draw from.`,
      );
    }
    if (!purpose) return setError("Choose what the payout is for.");
    if (!note.trim()) return setError("Write the reason for this payout.");
    if (pays.length > 0 && !(await sureOfMore(paying, payable, currency))) return;
    work(async () => {
      const outcome = await createPayout({
        side,
        amount: plain,
        note,
        trips: chosen.map((one) => one.id),
        takenBy,
        purpose,
        pays,
      }).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };

  return (
    <Modal title="Create a Payout" subtitle={`Drawn from ${SIDE_NAME[side]}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3 p-4 text-sm" data-payout-form={side}>
        <p className="flex items-baseline justify-between gap-3 rounded-lg bg-brand-50 px-3 py-2">
          <span className="font-semibold">Balance on {SIDE_NAME[side]}</span>
          <b className={"text-lg tabular-nums " + (balance < 0 ? "text-rose-700" : "text-brand")} data-payout-balance>
            {balance < 0 ? "− " : ""}
            {money(Math.abs(balance))}
          </b>
        </p>
        <label className="block">
          <span className="label">For</span>
          <select
            value={purpose}
            onChange={(event) => {
              setPurpose(event.target.value);
              setPaying({});
              setError(null);
            }}
            data-payout-what
            className="input"
          >
            <option value="" disabled>
              Choose what it is for
            </option>
            {PAYOUT_PURPOSES.map((one) => (
              <option key={one.key} value={one.key}>
                {one.label}
              </option>
            ))}
          </select>
          {purpose && (
            <span className="mt-1 block text-xs text-stone-600" data-payout-what-hint>
              {purpose === "hold"
                ? "The money is in the hand of who takes it; bills are paid from it on Accounts."
                : purpose === "salaries"
                  ? "Counted at once as spent on Salaries on Accounts."
                  : purpose === "marketing"
                    ? "This pays for ads. What the ads cost is typed on Marketing Spend: the payout is not counted on top of it."
                    : `Counted at once as spent on ${spendKind(purpose).label} on Accounts.`}
              {purpose === "stock" && " Packaging and supplies: choose For Miscellaneous."}
              {(purpose === "subscriptions" || purpose === "misc") &&
                " Is it for a bill or a monthly cost that is listed on Accounts? Choose To hold instead and press Pay on that bill, or it counts twice."}
            </span>
          )}
        </label>
        {matching && chosen.length === 0 && (
          <fieldset>
            <legend className="label">{matching === "stock" ? "Which stock bills does it pay?" : "Whose salary does it pay?"}</legend>
            <p className="mb-1.5 text-xs text-stone-600">
              {matching === "stock"
                ? "Tick them and what is left on each is filled in; type less to pay a part. Or tick none, type an amount, and say it later."
                : "Tick them and what is left of the salary is filled in. It is paid with this payout: don't pay it on the Staff page as well."}
            </p>
            <PayPicker
              purpose={matching}
              payable={payable}
              picked={paying}
              onChange={(next) => {
                setPaying(next);
                setError(null);
              }}
              currency={currency}
            />
          </fieldset>
        )}
        {trips.length > 0 && pays.length === 0 && (
          <fieldset data-payout-trips>
            <legend className="label">Which trips is it for?</legend>
            <p className="mb-1.5 text-xs text-stone-600">
              Tick a rider&apos;s trip and its amount is filled in for you. Or tick nothing and type an amount.
            </p>
            {riders.length > 1 && (
              <div className="mb-1.5 flex flex-wrap gap-1.5" data-payout-riders>
                <button
                  type="button"
                  data-payout-rider="all"
                  aria-pressed={rider === null}
                  onClick={() => setRider(null)}
                  className={pill(rider === null)}
                >
                  All riders
                </button>
                {riders.map((one) => (
                  <button
                    key={one.key}
                    type="button"
                    data-payout-rider={one.name}
                    aria-pressed={rider === one.key}
                    onClick={() => setRider(one.key)}
                    className={pill(rider === one.key)}
                  >
                    {one.name}
                  </button>
                ))}
              </div>
            )}
            <ul className="max-h-52 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-300 bg-white">
              {listed.map((one) => {
                const on = picked.includes(one.id);
                return (
                  <li key={one.id}>
                    <label
                      className={
                        "flex cursor-pointer items-center gap-2.5 px-3 py-2 " + (on ? "bg-brand-50" : "hover:bg-stone-50")
                      }
                      data-payout-trip={one.riderName}
                      data-picked={on}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => pick(one.id)}
                        className="size-4 shrink-0 accent-brand"
                      />
                      <span className="min-w-0 flex-1">
                        <b>{one.riderName}</b> · {dayLabel(one.day)}
                        <span className="block text-xs text-stone-500">
                          {one.amount < 0
                            ? `Paid to the rider by ${one.to}`
                            : `${few(one.orders, "order")} · given to ${one.to}`}
                        </span>
                      </span>
                      <b className="shrink-0 tabular-nums">{money(one.amount)}</b>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}
        <label className="block">
          <span className="label">
            {chosen.length > 0
              ? `Amount to draw: the ${few(chosen.length, "trip")} ticked`
              : pays.length > 0
                ? `Amount to draw: the ${few(pays.length, matching === "stock" ? "stock bill" : "salary", matching === "stock" ? "stock bills" : "salaries")} ticked`
                : "Amount to draw"}
          </span>
          <span
            className={
              "flex items-center gap-2 rounded-lg border border-stone-300 px-3 focus-within:border-brand " +
              (fixed ? "bg-stone-50" : "bg-white")
            }
          >
            <span className="text-xs text-stone-500">{currency}</span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              data-autofocus
              data-payout-amount
              readOnly={fixed}
              title={fixed ? "Untick to type your own amount" : undefined}
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
                setError(null);
              }}
              placeholder="0.00"
              aria-label="Amount to draw"
              className="min-w-0 flex-1 bg-transparent py-2 text-right text-base font-extrabold tabular-nums outline-none placeholder:font-normal placeholder:text-stone-400"
            />
            {balance >= 0.01 && !fixed && (
              <button
                type="button"
                onClick={() => {
                  setTyped(balance.toFixed(2));
                  setError(null);
                }}
                data-payout-all
                className="shrink-0 cursor-pointer rounded bg-brand-50 px-2 py-1 text-xs font-semibold text-brand hover:bg-brand-100"
              >
                All of it
              </button>
            )}
          </span>
        </label>
        <label className="block">
          <span className="label">Reason</span>
          <textarea
            rows={2}
            maxLength={300}
            data-payout-note
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setError(null);
            }}
            placeholder="Why this money is drawn (for example: stock purchase, salaries, owner's profit)"
            aria-label="Reason for this payout"
            className="input min-h-16 w-full resize-y py-2 leading-snug"
          />
        </label>
        {owners.length > 1 && (
          <fieldset>
            <legend className="label">{purpose && purpose !== "hold" ? "Spent by" : "Taken by"}</legend>
            {(!purpose || purpose === "hold") && (
              <p className="mb-1.5 text-xs text-stone-600">The money is in this owner&apos;s hand on Accounts.</p>
            )}
            <div className="flex flex-wrap gap-1.5" data-payout-taken>
              {owners.map((person) => (
                <label key={person.id} data-taken-pill={person.name} className={pill(takenBy === person.id) + " has-focus-visible:ring-2 has-focus-visible:ring-brand/40"}>
                  <input
                    type="radio"
                    name="takenBy"
                    value={person.id}
                    checked={takenBy === person.id}
                    onChange={() => setTakenBy(person.id)}
                    className="sr-only"
                  />
                  {person.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p className="flex items-baseline justify-between gap-3 text-stone-600">
          <span>Left on this side after the payout</span>
          <b className={"tabular-nums " + (tooMuch || left < 0 ? "text-rose-700" : "text-stone-900")} data-payout-left>
            {left < 0 ? "− " : ""}
            {money(Math.abs(left))}
          </b>
        </p>
        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-payout-error>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="btn px-5" data-payout-save>
            {saving ? <LoaderCircle className="size-4 animate-spin" /> : <HandCoins className="size-4" />}
            Create Payout
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Something typed for a ticked bill or person that can't be, or null.
function wrongPays(picked: Picked, payable: Payable, currency: string): string | null {
  const { pays, bad } = paysOf(picked);
  if (bad) return "Type how much of it is for each one you ticked.";
  for (const pay of pays) {
    const bill = payable.bills.find((one) => pay.key === `stock:${one.id}`);
    if (bill && pay.amount > bill.left + 0.005) {
      return `Only ${formatMoney(bill.left, currency)} is left to pay on ${bill.name}.`;
    }
  }
  return null;
}

// More than the salary of the month (a bonus, or a mistake) is asked first.
async function sureOfMore(picked: Picked, payable: Payable, currency: string) {
  const more = overpaid(picked, payable.people, currency);
  return (
    more.length === 0 ||
    confirmBox(`This pays more than is left of the salary:\n\n${more.join("\n")}\n\nIs that right?`, {
      title: "More than the salary",
      yes: "Yes, pay it",
    })
  );
}

/* ---------- What a payout paid, said later ---------- */

function MatchBox({
  payout,
  payable,
  currency,
  onClose,
}: {
  payout: MadePayout;
  payable: Payable;
  currency: string;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Picked>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, work] = useTransition();
  const purpose: MatchPurpose = payout.purpose === "salaries" ? "salaries" : "stock";
  const money = (value: number) => formatMoney(value, currency);
  const room = cents(payout.amount - payout.matched);
  const { pays, sum } = paysOf(picked);
  const after = cents(room - sum);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (pays.length === 0) return setError(purpose === "stock" ? "Tick the bills it paid." : "Tick whose salary it was.");
    const wrong = wrongPays(picked, payable, currency);
    if (wrong) return setError(wrong);
    if (after < -0.005) return setError(`That is ${money(-after)} more than is left of this payout.`);
    if (!(await sureOfMore(picked, payable, currency))) return;
    work(async () => {
      const outcome = await matchPayout(payout.id, pays).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };
  const takeOff = async () => {
    setError(null);
    const sure = await confirmBox(
      `Take these off Payout ${payout.number}?\n\n${payout.paid.join("\n")}\n\nWhat the payout paid is to pay again. A salary typed on the Staff page stays there, and then counts by itself.`,
      { title: `Payout ${payout.number}`, yes: "Take them off", danger: true },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await unmatchPayout(payout.id).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };

  return (
    <Modal
      title={purpose === "stock" ? `Payout ${payout.number}: which bills did it pay?` : `Payout ${payout.number}: whose salary was it?`}
      subtitle={`${money(payout.amount)}, ${payout.on}: ${payout.note}`}
      onClose={onClose}
    >
      <form onSubmit={save} className="space-y-3 p-4 text-sm" data-match-form={payout.number}>
        {payout.paid.length > 0 && (
          <div className="rounded-lg bg-stone-50 px-3 py-2" data-match-now>
            <p className="font-semibold">Matched so far: {money(payout.matched)}</p>
            <ul className="mt-0.5 text-xs text-stone-600">
              {payout.paid.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={takeOff}
              disabled={saving}
              data-match-off
              className="mt-1 cursor-pointer text-xs font-semibold text-rose-700 hover:underline"
            >
              Take these off
            </button>
          </div>
        )}
        {room >= 0.01 && (
          <>
            <p className="text-xs text-stone-600">
              {purpose === "stock"
                ? "Tick what this money paid. The bills then show as paid, and are not paid a second time."
                : "Tick whose salary this money was. It then shows as paid, and is not paid a second time."}
            </p>
            <PayPicker
              purpose={purpose}
              payable={payable}
              picked={picked}
              onChange={(next) => {
                setPicked(next);
                setError(null);
              }}
              room={room}
              currency={currency}
            />
            <p className="flex items-baseline justify-between gap-3 text-stone-600">
              <span>Left of this payout to match</span>
              <b className={"tabular-nums " + (after < -0.005 ? "text-rose-700" : after >= 0.01 ? "text-amber-700" : "text-emerald-700")} data-match-left>
                {after < -0.005 ? "− " : ""}
                {money(Math.abs(after))}
              </b>
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-match-error>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary">
            Close
          </button>
          {room >= 0.01 && (
            <button type="submit" disabled={saving} className="btn px-5" data-match-save>
              {saving ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />} Save
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Marketing ---------- */

// One total for the business, the one of Marketing Spend: typed in here, what
// is more than its products add up to goes to its general ads. (Drawn afresh
// when the total changes, so the box always starts from it.)
function Marketing({
  saved,
  general,
  products,
  currency,
}: {
  saved: number;
  general: number;
  products: number;
  currency: string;
}) {
  const [typed, setTyped] = useState(saved > 0 ? saved.toFixed(2) : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, work] = useTransition();
  const plain = plainNumber(typed.trim());
  const value = plain === "" ? 0 : Number(plain);
  const valid = Number.isFinite(value) && value >= 0;
  const changed = !valid || Math.abs(value - saved) >= 0.005;

  const save = () => {
    setError(null);
    if (!valid) return setError("Enter the total spent on marketing until now (0 if nothing was spent).");
    work(async () => {
      const outcome = await saveMarketing(plain === "" ? "0" : plain).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };

  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border border-brand-100 bg-white px-3 py-2.5"
      data-marketing
    >
      <span className="flex size-10 shrink-0 items-center justify-center border-r border-brand-200/70 pr-3 text-brand">
        <Megaphone className="size-5" />
      </span>
      <label htmlFor="marketing-total" className="min-w-0 flex-1 leading-tight">
        <span className="font-bold">Marketing Spend</span>
        <span className="block text-xs text-stone-500">
          Type the total spent on marketing until now. It is shared between the two sides by the money each one
          received.
        </span>
        <span className="block text-xs text-stone-500" data-marketing-parts>
          {saved < 0.005 ? (
            <>
              Or type it for each product on{" "}
              <Link href="/accounts/marketing" className="font-semibold text-brand hover:underline">
                Marketing Spend
              </Link>
              : it is the same total.
            </>
          ) : (
            <>
              {products > 0 && `${formatMoney(cents(saved - general), currency)} on ${few(products, "product")}`}
              {products > 0 && general >= 0.005 && ", "}
              {general >= 0.005 && `${formatMoney(general, currency)} general ads`}. The same total as on{" "}
              <Link href="/accounts/marketing" className="font-semibold text-brand hover:underline">
                Marketing Spend
              </Link>
              .
            </>
          )}
        </span>
        {error && (
          <span role="alert" className="mt-0.5 block text-xs font-semibold text-rose-700" data-marketing-error>
            {error}
          </span>
        )}
      </label>
      <span className="flex w-56 max-w-full items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 focus-within:border-brand max-sm:w-full">
        <span className="text-xs text-stone-500">{currency}</span>
        <input
          id="marketing-total"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && changed) save();
          }}
          placeholder="Type the total"
          aria-label="Total marketing spent until now"
          data-marketing-total
          className="min-w-0 flex-1 bg-transparent py-2 text-right text-base font-extrabold text-brand tabular-nums outline-none placeholder:text-xs placeholder:font-normal placeholder:text-stone-400"
        />
      </span>
      <button
        type="button"
        onClick={save}
        disabled={saving || !changed}
        data-marketing-save
        className="btn px-4 max-sm:w-full"
      >
        {saving ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
        {changed ? "Save" : "Saved"}
      </button>
    </div>
  );
}

/* ---------- The page ---------- */

export function Payouts({
  bank,
  made,
  trips,
  owners,
  me,
  payable,
  ins,
  holders,
  currency,
}: {
  bank: Bank;
  made: MadePayout[];
  // The riders' trips no payout has drawn yet.
  trips: TripLine[];
  // The Owners and the System Admin, and who is signed in.
  owners: { id: string; name: string }[];
  me: string;
  // What a payout can pay: open stock bills, salaries.
  payable: Payable;
  // The money that came in lately on each side, and who can be holding it.
  ins: Record<Side, InLine[]>;
  holders: Person[];
  currency: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [allIns, setAllIns] = useState<Side | null>(null);
  const [working, work] = useTransition();
  const [drawing, setDrawing] = useState<Side | null>(null);
  const [shown, setShown] = useState<Side | null>(null);
  // The payout being matched to what it paid.
  const [matching, setMatching] = useState<string | null>(null);

  const money = (value: number) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${money(Math.abs(value))}`;
  // Something that is taken off: "− AED 95.00".
  const off = (value: number) => `${value < 0 ? "+ " : "− "}${money(Math.abs(value))}`;

  const shares = marketingShares(bank);
  const sides = SIDES.map((key) => ({ key, sums: bank[key], ...worked(bank[key], shares[key]) }));
  const nothing = bank.company.received === 0 && bank.riders.received === 0;
  const unknownPieces = bank.company.unknownPieces + bank.riders.unknownPieces;
  const allReceived = bank.company.received + bank.riders.received;
  // The figures of a side, in words, for the top of its breakdown.
  const figuresOf = (one: (typeof sides)[number]): [string, string][] => [
    ["Money received", money(one.sums.received)],
    ["Stock used", off(one.sums.stock)],
    ...(one.sums.refunds > 0 ? ([["Refunds", `− ${money(one.sums.refunds)}`]] as [string, string][]) : []),
    ["Marketing share", `− ${money(one.marketing)}`],
    [one.profit < 0 ? "Loss" : "Profit", signed(one.profit)],
    ["Paid out", `− ${money(one.sums.drawn)}`],
    ["Balance", signed(one.balance)],
  ];

  const remove = async (payout: MadePayout) => {
    setError(null);
    const sure = await confirmBox(
      `Remove Payout ${payout.number}?\n\n${money(payout.amount)} from ${SIDE_NAME[payout.side]}: "${payout.note}"\n\nIts amount goes back on that side, as if the payout had not been made.` +
        (payout.matched >= 0.01
          ? `\n\nIt paid: ${payout.paid.join(", ")}. That is to pay again.${payout.purpose === "salaries" ? " A salary typed on the Staff page stays there as paid, and then counts by itself." : ""}`
          : ""),
      { title: `Remove Payout ${payout.number}`, yes: "Remove payout", danger: true },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await removePayout(payout.id).catch(() => ({
        error: "It could not be removed. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };

  const tileLook = "flex items-center gap-3 rounded-xl border border-brand-100 px-3 py-2.5";
  const tileIcon = "flex size-10 shrink-0 items-center justify-center border-r border-brand-200/70 pr-3 text-brand";
  const paidOut = cents(made.reduce((sum, payout) => sum + payout.amount, 0));
  const drawingSide = sides.find((one) => one.key === drawing);
  const shownSide = sides.find((one) => one.key === shown);
  const matchingNow = made.find((one) => one.id === matching);

  return (
    <>
      <div className="card overflow-hidden text-sm" data-bank>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 pt-4 pb-3">
          <h2 className="flex items-center gap-2.5 text-lg leading-tight font-extrabold tracking-tight">
            <Landmark className="size-5 text-brand" /> Company Bank
          </h2>
          <span className="text-xs text-stone-500" data-bank-total>
            {money(cents(sides[0].balance + sides[1].balance))} in the bank · {money(cents(allReceived))} received
            so far
          </span>
        </div>
        {nothing && (
          <p className="border-y border-amber-200 bg-amber-50 px-5 py-2.5 text-amber-900" data-bank-nothing>
            No money has come in yet. It counts once a statement is marked as{" "}
            <Link href="/accounts/receipts" className="font-semibold underline">
              money received
            </Link>
            , or a rider&apos;s cash is confirmed on{" "}
            <Link href="/riders" className="font-semibold underline">
              Riders
            </Link>
            .
          </p>
        )}

        <div className="mx-3 mb-4 space-y-3 rounded-2xl border border-brand-100 bg-brand-50/40 p-3 sm:mx-4 sm:p-4">
          <Marketing
            key={bank.marketingTotal}
            saved={bank.marketingTotal}
            general={bank.marketingGeneral}
            products={bank.marketingProducts}
            currency={currency}
          />

          {/* Delivery companies on one side, our own riders on the other. */}
          <div className="grid gap-y-5 lg:grid-cols-2 lg:divide-x lg:divide-brand-200">
            {sides.map((one, at) => {
              const Icon = SIDE_ICON[one.key];
              const rider = one.key === "riders";
              const share = allReceived > 0 ? Math.round((one.sums.received / allReceived) * 100) : 50;
              return (
                <section key={one.key} data-side={one.key} className={"@container " + (at === 1 ? "lg:pl-5" : "lg:pr-5")}>
                  <h3 className="mb-2.5 flex items-center gap-2.5 text-base font-extrabold tracking-tight">
                    <span className="flex size-10 items-center justify-center rounded-lg bg-brand-100 text-brand">
                      <Icon className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">{SIDE_NAME[one.key]}</span>
                    <button
                      type="button"
                      onClick={() => setShown(one.key)}
                      data-side-breakdown={one.key}
                      aria-label={`${SIDE_NAME[one.key]}: see the breakdown`}
                      title="See the breakdown: what came in, and the orders it was for"
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-xs font-bold text-brand shadow-sm hover:bg-brand-50"
                    >
                      <ListOrdered className="size-4" /> Breakdown
                    </button>
                  </h3>
                  {/* With room, what came in lately stands beside the sums. */}
                  <dl className="grid gap-2 @2xl:grid-cols-2">
                    <div data-line={one.key} className={tileLook + " bg-brand-50 @2xl:col-span-2"}>
                      <span className={tileIcon}>
                        <Coins className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <dt className="text-xs font-semibold text-stone-700">
                          Money Received{" "}
                          <span className="font-normal text-stone-500" data-side-payments>
                            · {few(one.sums.payments, rider ? "handover" : "statement")}
                            {one.sums.pay > 0 &&
                              `, after ${money(one.sums.pay)} riders' pay (cash ${money(cents(one.sums.received + one.sums.pay))})`}
                          </span>
                        </dt>
                        <dd className="text-xl leading-tight font-extrabold tabular-nums">{money(one.sums.received)}</dd>
                      </div>
                    </div>
                    <div
                      data-ins={one.key}
                      className={
                        "min-w-0 rounded-xl border border-brand-100 bg-white px-3 py-2 @2xl:col-start-2 @2xl:row-start-2 " +
                        (one.sums.refunds > 0 ? "@2xl:row-span-3" : "@2xl:row-span-2")
                      }
                    >
                      <RecentIns lines={ins[one.key]} people={holders} currency={currency} onAll={() => setAllIns(one.key)} />
                    </div>
                    <div data-line={one.key + "-stock"} className={tileLook + " bg-white"}>
                      <span className={tileIcon}>
                        <Package className="size-5" />
                      </span>
                      <dt className="min-w-0 flex-1 leading-tight">
                        <span className="font-bold">Stock Used</span>
                        <span className="block text-xs text-stone-500">
                          {few(one.sums.orders, "delivered order")}, {few(one.sums.pieces, "piece")}
                        </span>
                      </dt>
                      <dd className="shrink-0 text-base font-extrabold text-rose-700 tabular-nums">{off(one.sums.stock)}</dd>
                    </div>
                    {one.sums.refunds > 0 && (
                      <div data-line={one.key + "-refunds"} className={tileLook + " bg-white"}>
                        <span className={tileIcon}>
                          <Undo2 className="size-5" />
                        </span>
                        <dt className="min-w-0 flex-1 leading-tight">
                          <span className="font-bold">Refunds</span>
                          <span className="block text-xs text-stone-500">
                            Sent back to customers, {few(one.sums.refundOrders, "order")}
                          </span>
                        </dt>
                        <dd className="shrink-0 text-base font-extrabold text-rose-700 tabular-nums">
                          − {money(one.sums.refunds)}
                        </dd>
                      </div>
                    )}
                    <div data-line={one.key + "-marketing"} className={tileLook + " bg-white"}>
                      <span className={tileIcon}>
                        <Megaphone className="size-5" />
                      </span>
                      <dt className="min-w-0 flex-1 leading-tight">
                        <span className="font-bold">Marketing</span>
                        <span className="block text-xs text-stone-500">
                          {share}% of {money(bank.marketingTotal)}, by money received
                        </span>
                      </dt>
                      <dd className="shrink-0 text-base font-extrabold text-rose-700 tabular-nums">
                        − {money(one.marketing)}
                      </dd>
                    </div>
                    <div
                      data-line={one.key + "-profit"}
                      className={
                        tileLook + " @2xl:col-span-2 " + (one.profit < 0 ? "border-rose-200 bg-rose-50" : "border-brand-200 bg-brand-100")
                      }
                    >
                      <span className={tileIcon + (one.profit < 0 ? " border-rose-200 text-rose-700" : "")}>
                        <TrendingUp className="size-5" />
                      </span>
                      <dt className="min-w-0 flex-1 leading-tight font-bold">
                        {one.profit < 0 ? "Loss" : "Profit"}
                        <span className="block text-xs font-normal text-stone-600" data-profit-before>
                          Before salaries, monthly costs and other expenses. The net profit is on{" "}
                          <Link href="/reports" className="font-semibold text-brand hover:underline">
                            Reports
                          </Link>
                          .
                        </span>
                      </dt>
                      <dd
                        className={
                          "shrink-0 text-xl font-extrabold tabular-nums " +
                          (one.profit < 0 ? "text-rose-700" : "text-brand")
                        }
                      >
                        {signed(one.profit)}
                      </dd>
                    </div>
                    <div
                      data-line={one.key + "-balance"}
                      className={tileLook + " flex-wrap border-emerald-200 bg-emerald-50 @2xl:col-span-2"}
                    >
                      <span className={tileIcon + " border-emerald-200 text-emerald-700"}>
                        <Landmark className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <dt className="text-xs font-semibold text-stone-700">
                          Balance{" "}
                          <span className="font-normal text-stone-500" data-side-drawn>
                            · {one.sums.draws === 0 ? "nothing paid out yet" : `${money(one.sums.drawn)} paid out`}
                          </span>
                        </dt>
                        <dd
                          className={
                            "text-xl leading-tight font-extrabold tabular-nums " +
                            (one.balance < 0 ? "text-rose-700" : "text-emerald-800")
                          }
                        >
                          {signed(one.balance)}
                        </dd>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDrawing(one.key)}
                        disabled={working}
                        data-create-payout={one.key}
                        className="btn px-4 max-sm:w-full"
                      >
                        <HandCoins className="size-4" /> Create a Payout
                      </button>
                    </div>
                  </dl>
                </section>
              );
            })}
          </div>
          {unknownPieces > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" data-stock-unknown>
              {few(unknownPieces, "piece has", "pieces have")} no cost price, so the real stock used is higher.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="border-t border-rose-200 bg-rose-50 px-5 py-2.5 font-semibold text-rose-700" data-payout-error>
            {error}
          </p>
        )}
      </div>

      <div id="made" className="card mt-3 scroll-mt-4 overflow-hidden text-sm" data-payouts-past>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
          <h2 className="flex items-center gap-2.5 text-base font-extrabold tracking-tight">
            <span className="flex size-9 items-center justify-center rounded-lg bg-brand-100 text-brand">
              <Archive className="size-4.5" />
            </span>
            Payouts Made
          </h2>
          {made.length === 0 && (
            <p
              className="flex min-w-0 flex-1 items-center justify-center gap-2 border-l border-stone-200 pl-4 text-stone-500 max-sm:justify-start"
              data-payouts-none
            >
              <Inbox className="size-5 shrink-0 text-brand/60" /> No payout has been made yet.
            </p>
          )}
        </div>
        {made.length === 0 ? null : (
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm">
              <thead>
                <tr className="border-y border-stone-200 text-left text-xs text-stone-600">
                  <th className="px-4 py-2 font-semibold">Payout</th>
                  <th className="px-3 py-2 font-semibold">Made</th>
                  <th className="px-3 py-2 font-semibold">Drawn from</th>
                  <th className="px-3 py-2 font-semibold">Reason</th>
                  <th className="px-3 py-2 text-right font-semibold">Amount</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {made.map((payout) => (
                  <tr key={payout.id} data-payout-row={payout.number}>
                    <td data-main className="px-4 py-2 font-bold whitespace-nowrap">
                      Payout {payout.number}
                    </td>
                    <td data-label="Made" className="px-3 py-2 whitespace-nowrap">
                      {payout.on}
                      <span className="block text-xs text-stone-500">
                        by {payout.by}
                        {payout.takenBy && <span data-payout-taken-by> · taken by {payout.takenBy}</span>}
                      </span>
                    </td>
                    <td data-label="Drawn from" className="px-3 py-2 whitespace-nowrap" data-cell="side">
                      {SIDE_NAME[payout.side]}
                    </td>
                    <td data-label="Reason" className="max-w-md px-3 py-2 break-words">
                      <PurposeTag payout={payout} currency={currency} />
                      <span data-cell="note">{payout.note}</span>
                      {payout.paid.length > 0 && (
                        <span className="block text-xs text-stone-500" data-payout-paid>
                          Paid {payout.paid.join(", ")}{" "}
                          <button
                            type="button"
                            onClick={() => setMatching(payout.id)}
                            data-payout-match-open
                            className="cursor-pointer font-semibold text-brand hover:underline"
                          >
                            Change
                          </button>
                        </span>
                      )}
                      {canMatch(payout.purpose) && payout.amount - payout.matched >= 0.01 && (
                        <span className="mt-0.5 block text-xs font-semibold text-amber-800" data-payout-unmatched>
                          {money(cents(payout.amount - payout.matched))}{" "}
                          {payout.purpose === "stock" ? "is not matched to a stock bill." : "has no name on it."}{" "}
                          <button
                            type="button"
                            onClick={() => setMatching(payout.id)}
                            data-payout-match
                            className="cursor-pointer rounded-full bg-amber-100 px-2 py-0.5 text-amber-900 hover:bg-amber-200"
                          >
                            {payout.purpose === "stock" ? "Choose the bills" : "Choose who was paid"}
                          </button>
                        </span>
                      )}
                      {payout.trips.length > 0 && (
                        <span className="block text-xs text-stone-500" data-payout-for>
                          For the {payout.trips.length === 1 ? "trip" : "trips"} of {payout.trips.join(", ")}
                        </span>
                      )}
                    </td>
                    <td data-label="Amount" className="px-3 py-2 text-right font-bold tabular-nums" data-cell="amount">
                      {money(payout.amount)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => remove(payout)}
                        disabled={working}
                        data-payout-remove
                        className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-stone-500 hover:text-rose-700"
                      >
                        <Trash2 className="size-3.5" /> Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              {made.length > 1 && (
                <tfoot>
                  <tr className="bg-brand-50 font-bold" data-payouts-total>
                    <td className="px-4 py-2" colSpan={4}>
                      All {made.length} payouts
                    </td>
                    <td data-label="Amount" className="px-3 py-2 text-right tabular-nums">
                      {money(paidOut)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {drawingSide && (
        <PayoutForm
          key={drawingSide.key}
          side={drawingSide.key}
          balance={drawingSide.balance}
          trips={drawingSide.key === "riders" ? trips : []}
          owners={owners}
          me={me}
          payable={payable}
          currency={currency}
          onClose={() => setDrawing(null)}
        />
      )}
      {matchingNow && (
        <MatchBox
          key={matchingNow.id}
          payout={matchingNow}
          payable={payable}
          currency={currency}
          onClose={() => setMatching(null)}
        />
      )}
      {allIns && (
        <InsBox side={allIns} lines={ins[allIns]} people={holders} currency={currency} onClose={() => setAllIns(null)} />
      )}
      {shownSide && (
        <BreakdownBox
          key={shownSide.key}
          side={shownSide.key}
          figures={figuresOf(shownSide)}
          currency={currency}
          onClose={() => setShown(null)}
        />
      )}
    </>
  );
}
