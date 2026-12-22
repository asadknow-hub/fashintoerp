"use client";

import {
  ArrowLeftRight,
  Ban,
  Banknote,
  CalendarDays,
  ChartColumn,
  Check,
  Coins,
  Gauge,
  HandCoins,
  Landmark,
  Layers,
  Repeat,
  ShoppingCart,
  Trash2,
  Undo2,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
  PackageCheck,
  LifeBuoy,
  Receipt,
  Boxes,
  Package,
  Send,
  Bike,
  Truck,
  FileSpreadsheet,
  Route,
  CircleAlert,
  Clock,
} from "lucide-react";
import Link from "next/link";
import { startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { BackButton } from "@/components/back-button";
import { Modal } from "@/components/modal";
import { plainNumber } from "@/lib/format";
import { type Role, roleName } from "@/lib/roles";
import { dayLabel, methodLabel, monthChoices, monthLabel, type PayMethod, type PayPerson, restOf, stepMonth } from "@/lib/salary";
import { changeSalaryMonth, deleteSalaryPayment, deleteStaff, paySalary, updateStaff } from "../actions";
import { StaffFields, type StaffJob } from "../staff-fields";
import type { WorkTile } from "@/lib/staff-stats";

// The picture on each figure of the Performance card.
const WORK_ICONS: Record<string, LucideIcon> = {
  orders: ShoppingCart,
  sales: Coins,
  delivered: PackageCheck,
  customers: Users,
  exchanges: Repeat,
  returns: Undo2,
  cancelled: Ban,
  tickets: LifeBuoy,
  payouts: Landmark,
  paid: Receipt,
  stock: Boxes,
  products: Package,
  packed: PackageCheck,
  sent: Send,
  riders: Bike,
  dispatched: Truck,
  uploads: FileSpreadsheet,
  cash: Banknote,
  handed: HandCoins,
  earned: Wallet,
  trips: Route,
  failed: CircleAlert,
  brought_back: Undo2,
  now: Clock,
};

export type SalaryRow = {
  id: string;
  reference: string;
  kind: "salary" | "advance";
  day: string;
  amount: number;
  // Of a salary payment: how much of it had already been given as advances.
  deducted: number;
  method: PayMethod;
  note: string | null;
  // Of an advance: a salary payment has deducted it.
  settled: boolean;
  // Of a salary: the month it is for ("2026-12").
  month: string | null;
  // The payout For Salaries that is this money, and whether it wrote this
  // line itself (then it is undone there).
  payout: number | null;
  payoutMade: boolean;
};

// "AED 3,500" (and "AED 3,500.50" when there are fils).
function money(value: number, currency: string) {
  return `${currency} ${value.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

const cardTitle = (icon: React.ReactNode, title: string, subtitle: string) => (
  <header className="flex items-center gap-3 px-4 pt-4 pb-3">
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand [&>svg]:size-5">
      {icon}
    </span>
    <div className="min-w-0">
      <h2 className="text-base leading-tight font-bold">{title}</h2>
      <p className="text-xs text-stone-600">{subtitle}</p>
    </div>
  </header>
);

// One member of staff: who they are and how they sign in, what they are
// paid, and every salary payment and advance. Laid out as two columns: the
// details on the left, the money on the right.
export function StaffDetails({
  staff,
  self,
  mine,
  currency,
  today,
  rows,
  summary,
  work,
  person,
  loose,
}: {
  staff: { id: string; name: string; email: string; role: Role; support: boolean; active: boolean } & StaffJob;
  self: boolean;
  mine: Role;
  currency: string;
  // Today, by the business's calendar ("2026-11-29").
  today: string;
  rows: SalaryRow[];
  summary: {
    lastPaid: { amount: number; day: string } | null;
    nextPay: string | null;
    paidThisYear: number;
    paidInAll: number;
    outstanding: number;
  };
  // What they did in the system, as fits their role: in all, and so far
  // this month.
  work: WorkTile[];
  // What was paid for each month, and the month to pay next.
  person: PayPerson;
  // Payouts For Salaries with no name on them yet.
  loose: { number: number; left: number }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  const [saved, save, saving] = useActionState(updateStaff.bind(null, staff.id), null);
  // A password that was set must not stay in its box.
  useEffect(() => {
    if (!saved?.ok) return;
    const box = form.current?.elements.namedItem("password");
    if (box instanceof HTMLInputElement) box.value = "";
  }, [saved]);
  const [paying, setPaying] = useState(false);
  const [working, startWork] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  // The month to pay next is one whose pay day is over.
  const late = summary.nextPay !== null && summary.nextPay < today && person.salary !== null;
  const setMonth = (row: SalaryRow, month: string) =>
    startWork(async () => {
      const result = await changeSalaryMonth(row.id, month);
      setProblem(result?.error ?? null);
    });

  const tile = "flex min-w-0 flex-col gap-1 rounded-xl border px-3.5 py-3";
  const plain = " border-stone-200 bg-white";
  const tileIcon = "size-5 text-brand";
  const th = "px-2.5 py-2.5 text-left text-xs font-semibold text-stone-600";
  const td = "px-2.5 py-2.5";

  return (
    <div className="space-y-4" data-staff-details>
      {/* ---------- Title and what can be done ---------- */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-start gap-3">
          <BackButton href="/staff" label="Back to staff" className="mt-1" />
          <div className="min-w-0">
            <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Staff Details</h1>
            <p className="text-sm text-stone-600">
              View and update staff information, salary, and payment history.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setPaying(true)} className="btn-secondary h-10 px-4">
            <Wallet className="size-4 text-brand" /> Pay Salary
          </button>
          <button
            type="submit"
            form="staff-form"
            disabled={saving}
            className="btn h-10 px-4"
          >
            <Check className="size-4" strokeWidth={2.6} /> {saving ? "Saving…" : "Save Changes"}
          </button>
          {!self && (
            <button
              type="button"
              disabled={working}
              onClick={async () => {
                if (
                  await confirmBox(
                    `Delete ${staff.name}? This removes their login for good and can't be undone. Orders and stock changes they made stay, and so do their salary payments in the accounts. To only stop them signing in, switch off "Can sign in" instead.`,
                    { title: "Delete staff member", yes: "Delete staff member", danger: true },
                  )
                ) {
                  startWork(async () => {
                    const result = await deleteStaff(staff.id);
                    setProblem(result?.error ?? null);
                  });
                }
              }}
              className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-4 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="size-4" /> Delete Staff Member
            </button>
          )}
        </div>
      </div>
      {(saved?.error || saved?.ok || problem) && (
        <p
          role={saved?.error || problem ? "alert" : "status"}
          data-staff-said
          className={
            "text-right text-sm font-semibold " +
            (saved?.error || problem ? "text-rose-700" : "text-emerald-700")
          }
        >
          {problem ?? saved?.error ?? saved?.ok}
        </p>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,0.56fr)_minmax(0,1fr)]">
        {/* ---------- Staff Information ---------- */}
        <section className="card" data-staff-info>
          {cardTitle(
            <Users />,
            "Staff Information",
            "Basic details, access, and employment information.",
          )}
          <div className="mx-4 flex items-center gap-3 border-y border-stone-200 py-4">
            <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-brand-100 text-brand">
              <UserRound className="size-7" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <p data-staff-name className="truncate text-lg leading-tight font-bold">{staff.name}</p>
              <span
                data-staff-role-badge
                className="mt-1 inline-block rounded-md bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand"
              >
                {roleName(staff.role, staff.support)}
              </span>
            </div>
          </div>
          <form
            id="staff-form"
            ref={form}
            className="p-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (saving) return;
              setProblem(null);
              const data = new FormData(event.currentTarget);
              startTransition(() => save(data));
            }}
          >
            <StaffFields staff={staff} self={self} mine={mine} currency={currency} />
          </form>
        </section>

        <div className="min-w-0 space-y-4">
          {/* ---------- Performance ---------- */}
          <section className="card" data-work-summary>
            {cardTitle(
              <Gauge />,
              "Performance",
              `What they did as ${roleName(staff.role, staff.support)}: in all, and so far this month.`,
            )}
            <div className="grid grid-cols-2 gap-3 px-4 pb-4 xl:grid-cols-4">
              {work.map((one, index) => {
                const Icon = WORK_ICONS[one.key] ?? Gauge;
                return (
                  <div
                    key={one.key}
                    className={tile + " " + (index === 0 ? "border-brand-200 bg-brand-50" : plain)}
                    data-tile={one.key}
                  >
                    <Icon className={tileIcon} />
                    <span className="text-xs text-stone-600">{one.label}</span>
                    <b className="text-lg leading-tight tabular-nums">
                      {one.money ? money(one.all, currency) : one.all.toLocaleString("en-US")}
                    </b>
                    {one.month !== null && (
                      <span className="text-xs text-stone-500">
                        {one.money ? money(one.month, currency) : one.month.toLocaleString("en-US")} this month
                      </span>
                    )}
                    {one.note && <span className="text-xs text-stone-500">{one.note}</span>}
                  </div>
                );
              })}
            </div>
          </section>

          {/* ---------- Compensation Summary ---------- */}
          <section className="card" data-pay-summary>
            {cardTitle(
              <Layers />,
              "Compensation Summary",
              "Salary overview and key payroll information.",
            )}
            <div className="grid grid-cols-2 gap-3 px-4 pb-4 xl:grid-cols-4">
              <div className={tile + " border-brand-200 bg-brand-50"} data-tile="salary">
                <Wallet className={tileIcon} />
                <span className="text-xs text-stone-600">Monthly Salary</span>
                <b className="text-lg leading-tight tabular-nums">
                  {staff.salary === null ? "Not set" : money(staff.salary, currency)}
                </b>
              </div>
              <div className={tile + plain} data-tile="last">
                <Coins className={tileIcon} />
                <span className="text-xs text-stone-600">Last Paid</span>
                <b className="text-lg leading-tight tabular-nums">
                  {summary.lastPaid ? money(summary.lastPaid.amount, currency) : "—"}
                </b>
                {summary.lastPaid && (
                  <span className="text-xs text-stone-500">on {dayLabel(summary.lastPaid.day)}</span>
                )}
              </div>
              <div className={tile + plain} data-tile="next">
                <CalendarDays className={tileIcon} />
                <span className="text-xs text-stone-600">Next Pay Date</span>
                <b className={"text-lg leading-tight tabular-nums " + (late ? "text-rose-700" : "")}>
                  {summary.nextPay ? dayLabel(summary.nextPay) : "—"}
                </b>
                {summary.nextPay && (
                  <span className={"text-xs " + (late ? "font-semibold text-rose-700" : "text-stone-500")} data-next-for>
                    {late ? "Late: " : "for "}
                    {monthLabel(person.month)}
                  </span>
                )}
              </div>
              <div className={tile + plain} data-tile="year">
                <ChartColumn className={tileIcon} />
                <span className="text-xs text-stone-600">Total Paid This Year</span>
                <b className="text-lg leading-tight tabular-nums">
                  {money(summary.paidThisYear, currency)}
                </b>
              </div>
            </div>
          </section>

          {/* ---------- Salary Transactions ---------- */}
          <section className="card" data-pay-list>
            {cardTitle(
              <ArrowLeftRight />,
              "Salary Transactions",
              "Payment history, advances, and salary-related transactions.",
            )}
            <div className="mx-4 overflow-x-auto rounded-xl border border-stone-200">
              <table className="m-cards max-md:min-w-0 w-full min-w-[33rem] text-sm">
                <thead className="border-b border-stone-200 bg-stone-50">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Type</th>
                    <th className={th + " text-right"}>Amount</th>
                    <th className={th}>Method</th>
                    <th className={th}>Reference</th>
                    <th className={th}>Status</th>
                    <th className={th + " w-px"} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-stone-500" data-pay-none>
                        Nothing paid yet. Use Pay Salary to record a salary or an advance.
                      </td>
                    </tr>
                  )}
                  {rows.map((row) => (
                    <tr key={row.id} data-pay-row={row.reference} className="group">
                      <td data-label="Date" className={td + " whitespace-nowrap"}>{dayLabel(row.day)}</td>
                      <td data-label="Type" className={td}>
                        {row.kind === "salary" ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-brand">
                            <Banknote className="size-3.5" /> Salary Payment
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-amber-800">
                            <HandCoins className="size-3.5" /> Advance
                          </span>
                        )}
                        {row.month && (
                          <label className="mt-0.5 block text-[11px] text-stone-600">
                            for{" "}
                            <select
                              value={row.month}
                              disabled={working}
                              onChange={(event) => setMonth(row, event.target.value)}
                              aria-label={`The month ${row.reference} is for`}
                              title="Change the month it was for"
                              data-pay-month
                              className="cursor-pointer rounded border border-transparent bg-transparent font-semibold hover:border-stone-300"
                            >
                              {[-3, -2, -1, 0, 1, 2].map((by) => {
                                const month = stepMonth(row.month!, by);
                                return (
                                  <option key={month} value={month}>
                                    {monthLabel(month)}
                                  </option>
                                );
                              })}
                            </select>
                          </label>
                        )}
                        {row.deducted > 0 && (
                          <span className="mt-0.5 block text-[11px] text-stone-500">
                            {money(row.deducted, currency)} advance deducted
                          </span>
                        )}
                        {row.payout !== null && (
                          <span className="mt-0.5 block text-[11px] text-stone-500" data-pay-payout={row.payout}>
                            Paid by Payout {row.payout}
                          </span>
                        )}
                      </td>
                      <td data-label="Amount" className={td + " text-right font-bold whitespace-nowrap tabular-nums"}>
                        {money(row.amount, currency)}
                      </td>
                      <td data-label="Method" className={td + " whitespace-nowrap"}>
                        <span className="flex items-center gap-2">
                          {row.method === "bank" ? (
                            <Landmark className="size-4 text-stone-600" />
                          ) : (
                            <Banknote className="size-4 text-stone-600" />
                          )}
                          {methodLabel[row.method]}
                        </span>
                        {row.note && (
                          <span className="block text-[11px] text-stone-500">{row.note}</span>
                        )}
                      </td>
                      <td data-label="Reference" className={td + " whitespace-nowrap tabular-nums"}>{row.reference}</td>
                      <td data-label="Status" className={td}>
                        {row.kind === "salary" ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                            <span className="size-1.5 rounded-full bg-emerald-600" /> Paid
                          </span>
                        ) : row.settled ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-700">
                            <span className="size-1.5 rounded-full bg-rose-600" /> Deducted
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                            <span className="size-1.5 rounded-full bg-amber-600" /> Outstanding
                          </span>
                        )}
                      </td>
                      <td className={td + " text-right"}>
                        <button
                          type="button"
                          disabled={working}
                          aria-label={`Delete ${row.reference}`}
                          title="Delete this payment (typed by mistake)"
                          onClick={async () => {
                            if (
                              await confirmBox(
                                `Delete ${row.reference}, ${row.kind === "salary" ? "the salary payment" : "the advance"} of ${money(row.amount, currency)} on ${dayLabel(row.day)}? It is taken out of the accounts as well.` +
                                  (row.deducted > 0
                                    ? " The advances it deducted become outstanding again."
                                    : ""),
                                { title: "Delete payment", yes: "Delete", danger: true },
                              )
                            ) {
                              startWork(async () => {
                                const result = await deleteSalaryPayment(row.id);
                                setProblem(result?.error ?? null);
                              });
                            }
                          }}
                          className="cursor-pointer rounded p-1 text-stone-400 opacity-0 transition group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-700 focus:opacity-100 [@media(hover:none)]:opacity-100"
                        >
                          <Trash2 className="size-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl
              data-pay-totals
              className="m-4 grid divide-stone-200 rounded-xl border border-stone-200 bg-brand-50/60 max-sm:divide-y sm:grid-cols-2 sm:divide-x"
            >
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white text-brand">
                  <Wallet className="size-5" />
                </span>
                <div>
                  <dt className="text-xs text-stone-600">Total Salary Paid</dt>
                  <dd className="text-lg leading-tight font-bold tabular-nums" data-paid-all>
                    {money(summary.paidInAll, currency)}
                  </dd>
                </div>
              </div>
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white text-brand">
                  <Layers className="size-5" />
                </span>
                <div>
                  <dt className="text-xs text-stone-600">Outstanding Advances</dt>
                  <dd className="text-lg leading-tight font-bold tabular-nums" data-outstanding>
                    {money(summary.outstanding, currency)}
                  </dd>
                </div>
              </div>
            </dl>
          </section>
        </div>
      </div>

      {paying && (
        <PaySalary
          staff={staff}
          currency={currency}
          today={today}
          outstanding={summary.outstanding}
          person={person}
          loose={loose}
          onClose={() => setPaying(false)}
        />
      )}
    </div>
  );
}

// The pop-up behind "Pay Salary": a salary payment or an advance.
function PaySalary({
  staff,
  currency,
  today,
  outstanding,
  person,
  loose,
  onClose,
}: {
  staff: { id: string; name: string; salary: number | null };
  currency: string;
  today: string;
  outstanding: number;
  person: PayPerson;
  loose: { number: number; left: number }[];
  onClose: () => void;
}) {
  const [result, pay, sending] = useActionState(paySalary.bind(null, staff.id), null);
  // Saved: the pop-up closes (once per save).
  const closed = useRef<typeof result>(null);
  useEffect(() => {
    if (result?.ok && closed.current !== result) {
      closed.current = result;
      onClose();
    }
  }, [result, onClose]);
  const [kind, setKind] = useState<"salary" | "advance">("salary");
  // The month to pay next, and what is left of its salary.
  const [month, setMonth] = useState(person.month);
  const openOf = (one: string) => {
    const rest = restOf(person, one);
    return rest !== null && rest >= 0.01 ? String(rest) : "";
  };
  const [amount, setAmount] = useState(openOf(person.month));
  const rest = restOf(person, month);
  const [deduct, setDeduct] = useState(outstanding > 0 && (rest ?? 0) >= outstanding);
  // (Read the way the server reads it: "3,500" is 3500.)
  const sum = Number(plainNumber(amount)) || 0;
  const tooMuch = kind === "salary" && deduct && outstanding > sum;
  // More than what is left of the month's salary: paid twice, or meant.
  const over = kind === "salary" && rest !== null && sum > rest + 0.005;
  // Less than that: a part, or all there is for this month.
  const under = kind === "salary" && rest !== null && sum >= 0.01 && rest - sum >= 0.01;
  const choice = (on: boolean) =>
    "flex-1 cursor-pointer rounded-lg border px-3 py-2 text-center text-sm font-semibold transition " +
    (on
      ? "border-brand bg-brand-50 text-brand"
      : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50");

  return (
    <Modal title={`Pay ${staff.name}`} subtitle="Record a salary payment or an advance." onClose={onClose}>
      <form
        data-pay-form
        onSubmit={(event) => {
          event.preventDefault();
          if (sending || tooMuch) return;
          const data = new FormData(event.currentTarget);
          startTransition(() => pay(data));
        }}
      >
        <div className="space-y-3 p-4 text-sm">
          <input type="hidden" name="kind" value={kind} />
          <div className="flex gap-2" role="radiogroup" aria-label="What is being paid">
            <button
              type="button"
              role="radio"
              aria-checked={kind === "salary"}
              onClick={() => {
                setKind("salary");
                if (!amount) setAmount(openOf(month));
              }}
              className={choice(kind === "salary")}
            >
              Salary payment
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={kind === "advance"}
              onClick={() => {
                setKind("advance");
                if (amount === openOf(month)) setAmount("");
              }}
              className={choice(kind === "advance")}
            >
              Advance
            </button>
          </div>
          {kind === "salary" && (
            <label className="block">
              <span className="label">For which month?</span>
              <select
                name="month"
                value={month}
                onChange={(event) => {
                  // (An amount that was typed stays.)
                  const next = event.target.value;
                  if (amount === openOf(month) || amount === "") setAmount(openOf(next));
                  setDeduct(outstanding > 0 && (restOf(person, next) ?? 0) >= outstanding);
                  setMonth(next);
                }}
                className="input"
              >
                {monthChoices(person.month, today).map((one) => {
                  const left = restOf(person, one);
                  const paid = person.paid[one] ?? 0;
                  return (
                    <option key={one} value={one}>
                      {monthLabel(one)}
                      {left === null
                        ? paid > 0
                          ? ` · ${money(paid, currency)} paid`
                          : ""
                        : left < 0.01
                          ? " · paid"
                          : paid > 0
                            ? ` · ${money(left, currency)} left`
                            : ""}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label">Amount ({currency})</span>
              <input
                name="amount"
                inputMode="decimal"
                required
                data-autofocus
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="input tabular-nums"
              />
            </label>
            <label className="block">
              <span className="label">Date</span>
              <input name="day" type="date" required defaultValue={today} max={today} className="input" />
            </label>
            <label className="block">
              <span className="label">Method</span>
              <select name="method" defaultValue="bank" className="input">
                <option value="bank">{methodLabel.bank}</option>
                <option value="cash">{methodLabel.cash}</option>
              </select>
            </label>
            <label className="block">
              <span className="label">Note (optional)</span>
              <input name="note" maxLength={200} className="input" />
            </label>
          </div>
          {over && (
            <label
              data-pay-over
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-rose-900"
            >
              <input type="checkbox" name="sure" required className="mt-0.5 size-4 accent-rose-600" />
              <span>
                <b>
                  {rest! >= 0.01
                    ? `Only ${money(rest!, currency)} is left of the salary for ${monthLabel(month)}.`
                    : `The salary for ${monthLabel(month)} is paid already.`}
                </b>{" "}
                Tick this if you want to pay {money(Math.round((sum - rest!) * 100) / 100, currency)} more than the salary.
              </span>
            </label>
          )}
          {under && (
            <label
              data-pay-all
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-stone-700"
            >
              <input key={month} type="checkbox" name="all" className="mt-0.5 size-4 accent-[#5b4fd9]" />
              <span>
                <b>That is all for {monthLabel(month)}.</b> Tick this for a month that was not worked in full. Otherwise{" "}
                {money(Math.round((rest! - sum) * 100) / 100, currency)} of it stays to pay.
              </span>
            </label>
          )}
          {loose.length > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-pay-loose>
              {loose
                .map((one) => `Payout ${one.number} has ${money(one.left, currency)} For Salaries with no name on it.`)
                .join(" ")}{" "}
              If that was for {staff.name}, don&apos;t record it here:{" "}
              <Link href="/accounts/payouts#made" className="font-semibold underline">
                choose the name on the payout
              </Link>
              .
            </p>
          )}
          {kind === "salary" && outstanding > 0 && (
            <label
              data-deduct
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900"
            >
              <input
                type="checkbox"
                name="deduct"
                checked={deduct}
                onChange={(event) => setDeduct(event.target.checked)}
                className="mt-0.5 size-4 accent-[#5b4fd9]"
              />
              <span>
                <b>Deduct the outstanding advances ({money(outstanding, currency)}).</b>{" "}
                {deduct && !tooMuch
                  ? `${money(Math.max(0, sum - outstanding), currency)} is paid now.`
                  : "They stay outstanding."}
                {tooMuch && (
                  <span className="block font-semibold text-rose-700">
                    They are more than this payment: untick this, or pay more.
                  </span>
                )}
              </span>
            </label>
          )}
          {kind === "advance" && (
            <p className="text-xs text-stone-600">
              An advance is money given before the salary is due. It stays outstanding until a
              salary payment deducts it.
            </p>
          )}
          {result?.error && (
            <p role="alert" className="font-semibold text-rose-700">
              {result.error}
            </p>
          )}
        </div>
        <footer className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={sending || tooMuch} className="btn">
            {sending ? "Saving…" : kind === "salary" ? "Record salary payment" : "Record advance"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
