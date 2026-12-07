"use client";

import {
  Archive,
  Bike,
  Coins,
  Inbox,
  Info,
  LoaderCircle,
  Lock,
  Megaphone,
  Package,
  RotateCcw,
  TrendingUp,
  Truck,
  Undo2,
  Wallet,
} from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { formatMoney, plainNumber } from "@/lib/format";
import { cents, type MoneyLine, type OpenPayout, type OrderLine, worked } from "@/lib/payout-math";
import { closePayout, type PayoutReport, payoutReport, undoPayout } from "./actions";

// The Payouts page: the open payout on top (with the box for the marketing
// total and "Close payout"), and the closed ones under it. Every figure
// opens the list behind it.

export type ClosedPayout = {
  id: string;
  number: number;
  closed: string;
  by: string;
  note: string | null;
  received: number;
  refunds: number;
  marketing: number;
  marketingTotal: number;
  stock: number;
  profit: number;
  orders: number;
  pieces: number;
  unknownPieces: number;
};

// Which part of the list behind a payout is shown.
type Part = "all" | "money" | "stock" | "refunds";

const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const dayLabel = (day: string | null) =>
  day
    ? new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
        timeZone: "UTC",
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";

/* ---------- The lists behind a payout ---------- */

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
              <td className="px-3 py-1.5 text-right font-bold tabular-nums">{formatMoney(line.amount, currency)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-brand-100 font-bold">
            <td className="px-3 py-1.5" colSpan={3}>
              {few(lines.length, "payment")}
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

function OrderTable({
  lines,
  kind,
  currency,
}: {
  lines: OrderLine[];
  kind: "used" | "back" | "refunds";
  currency: string;
}) {
  const total = cents(lines.reduce((sum, line) => sum + line.amount, 0));
  const used = kind === "used";
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Order</th>
            <th className="px-3 py-1.5 font-semibold">Customer</th>
            {kind !== "refunds" && <th className="px-3 py-1.5 font-semibold">Paid through</th>}
            {used && <th className="px-3 py-1.5 text-right font-semibold">Pieces</th>}
            <th className="px-3 py-1.5 text-right font-semibold">
              {used ? "Cost" : kind === "back" ? "Cost that came back" : "Refund"}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {lines.map((line, at) => (
            <tr key={(line.orderId ?? line.order) + at} data-report-line={kind}>
              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                {line.orderId ? (
                  <a
                    href={`/orders/${line.orderId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-brand hover:underline"
                  >
                    {line.order}
                  </a>
                ) : (
                  line.order
                )}
              </td>
              <td className="max-w-44 truncate px-3 py-1.5">{line.customer ?? "—"}</td>
              {kind !== "refunds" && <td className="max-w-48 truncate px-3 py-1.5">{line.via ?? "—"}</td>}
              {used && (
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {line.pieces}
                  {line.unknownPieces > 0 && (
                    <span className="block text-xs text-amber-700">{line.unknownPieces} with no cost price</span>
                  )}
                </td>
              )}
              <td className="px-3 py-1.5 text-right font-bold tabular-nums">{formatMoney(line.amount, currency)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-brand-100 font-bold">
            <td className="px-3 py-1.5" colSpan={kind === "refunds" ? 2 : 3}>
              {few(lines.length, "order")}
            </td>
            {used && (
              <td className="px-3 py-1.5 text-right tabular-nums">
                {lines.reduce((sum, line) => sum + line.pieces, 0)}
              </td>
            )}
            <td className="px-3 py-1.5 text-right tabular-nums" data-report-total={kind}>
              {formatMoney(total, currency)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function ReportBox({
  title,
  subtitle,
  part,
  ready,
  payoutId,
  currency,
  onClose,
}: {
  title: string;
  subtitle: string;
  part: Part;
  // The open payout's lists are on the page already; a closed one's are
  // fetched when it is opened.
  ready: PayoutReport | null;
  payoutId: string | null;
  currency: string;
  onClose: () => void;
}) {
  const [report, setReport] = useState<PayoutReport | null>(ready);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (ready || !payoutId) return;
    let live = true;
    payoutReport(payoutId).then(
      (found) => live && (found ? setReport(found) : setError(true)),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [ready, payoutId]);

  const shows = (which: Part) => part === "all" || part === which;
  const money = report ? [...report.statements, ...report.handovers] : [];
  return (
    <Modal wide title={title} subtitle={subtitle} onClose={onClose}>
      <div className="max-h-[72dvh] space-y-5 overflow-y-auto p-4 text-sm" data-payout-report>
        {error && (
          <p role="alert" className="font-semibold text-rose-700">
            The list could not be loaded. Check the connection and try again.
          </p>
        )}
        {report === null && !error && (
          <p className="flex items-center gap-2 py-6 text-stone-600">
            <LoaderCircle className="size-4 animate-spin" /> Finding the lists…
          </p>
        )}
        {report && shows("money") && (
          <section data-report-section="money">
            <h3 className="mb-1.5 font-bold">Money received</h3>
            {money.length === 0 ? (
              <p className="text-stone-600">No money came in.</p>
            ) : (
              <MoneyTable lines={money} currency={currency} />
            )}
          </section>
        )}
        {report && shows("refunds") && report.refunds.length > 0 && (
          <section data-report-section="refunds">
            <h3 className="mb-1.5 font-bold">Refunds sent to customers</h3>
            <OrderTable lines={report.refunds} kind="refunds" currency={currency} />
          </section>
        )}
        {report && shows("stock") && (
          <section data-report-section="used">
            <h3 className="font-bold">Stock used</h3>
            <p className="mb-1.5 text-xs text-stone-600">
              The delivered orders this money was for, and what their pieces cost.
            </p>
            {report.used.length === 0 ? (
              <p className="text-stone-600">No delivered orders.</p>
            ) : (
              <OrderTable lines={report.used} kind="used" currency={currency} />
            )}
          </section>
        )}
        {report && shows("stock") && report.back.length > 0 && (
          <section data-report-section="back">
            <h3 className="font-bold">Pieces that came back into stock</h3>
            <p className="mb-1.5 text-xs text-stone-600">
              From orders counted in an earlier payout (a return or an exchange). Their cost comes off the stock
              used.
            </p>
            <OrderTable lines={report.back} kind="back" currency={currency} />
          </section>
        )}
      </div>
    </Modal>
  );
}

/* ---------- The page ---------- */

export function Payouts({
  open,
  past,
  currency,
}: {
  open: OpenPayout;
  past: ClosedPayout[];
  currency: string;
}) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const [shown, setShown] = useState<{ payout: ClosedPayout | null; part: Part } | null>(null);

  const money = (value: number) => formatMoney(value, currency);
  const signed = (value: number) => `${value < 0 ? "− " : ""}${money(Math.abs(value))}`;
  // Something that is taken off: "− AED 95.00" (or "+", when more came back
  // into stock than was used).
  const off = (value: number) => `${value < 0 ? "+ " : "− "}${money(Math.abs(value))}`;

  const plain = plainNumber(typed.trim());
  const total = plain === "" ? null : Number(plain);
  const valid = total !== null && Number.isFinite(total) && total >= 0;
  const tooLow = valid && total < open.marketingBefore - 0.005;
  const sums = worked(open.totals, valid && !tooLow ? total : open.marketingBefore, open.marketingBefore);
  const counted = valid && !tooLow;
  const nothing = open.statements.length === 0 && open.handovers.length === 0;
  const { totals } = open;

  const close = async () => {
    setError(null);
    if (!valid) {
      setError("Enter the total marketing spent until now (0 if nothing was spent).");
      return;
    }
    if (tooLow) {
      setError(
        `The marketing total can't be less than at the last payout (${money(open.marketingBefore)}). Enter the total spent until now, not only what was spent since.`,
      );
      return;
    }
    // (Asked before the saving starts.)
    const sure = await confirmBox(
      `Close Payout ${open.number}?\n\n` +
        `Money received: ${money(sums.received)}\n` +
        (totals.refunds > 0 ? `Refunds: − ${money(totals.refunds)}\n` : "") +
        `Marketing since the last payout: − ${money(sums.marketing)}\n` +
        `Stock used: ${off(sums.stock)}\n` +
        `${sums.profit < 0 ? "Loss" : "Profit"}: ${money(Math.abs(sums.profit))}\n\n` +
        "It is then kept as it is, and the next payout starts from here.",
      { title: `Close Payout ${open.number}`, yes: "Close payout" },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await closePayout({ marketingTotal: plain, seen: open.seen }).catch(() => ({
        error: "It could not be closed. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else setTyped("");
    });
  };

  const undo = async (payout: ClosedPayout) => {
    setError(null);
    const sure = await confirmBox(
      `Undo Payout ${payout.number}?\n\nIt is taken out, and the money and orders it counted are open again, as if it had not been closed. Nothing else changes.`,
      { title: `Undo Payout ${payout.number}`, yes: "Undo payout", danger: true },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await undoPayout(payout.id).catch(() => ({
        error: "It could not be undone. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };

  // The two ways money comes in, each with the stock its orders used: an
  // order belongs to the side its money came through.
  const ofRider = (one: OrderLine) => (one.via ?? "").startsWith("Rider ");
  const side = (rider: boolean) => {
    const used = open.used.filter((one) => ofRider(one) === rider);
    const back = open.back.filter((one) => ofRider(one) === rider);
    const moneyIn = rider ? totals.riderMoney : totals.companyMoney;
    const stock = cents(
      used.reduce((sum, one) => sum + one.amount, 0) - back.reduce((sum, one) => sum + one.amount, 0),
    );
    return {
      key: rider ? "riders" : "company",
      title: rider ? "Private Riders" : "Delivery Companies",
      Icon: rider ? Bike : Truck,
      moneyIn,
      payments: rider ? few(open.handovers.length, "handover") : few(open.statements.length, "statement"),
      stock,
      orders: used.length,
      pieces: used.reduce((sum, one) => sum + one.pieces, 0),
      payout: cents(moneyIn - stock),
      anyStock: used.length + back.length > 0,
    };
  };
  const sides = [side(false), side(true)];
  const tileLook = "flex items-center gap-3 rounded-xl border border-brand-100 px-3 py-2.5";
  const tileIcon = "flex size-10 shrink-0 items-center justify-center border-r border-brand-200/70 pr-3 text-brand";
  // A small figure of the line under the profit; with `onOpen`, its name
  // opens the list behind it.
  const part = (key: string, label: React.ReactNode, value: React.ReactNode, onOpen?: () => void) => (
    <div data-line={key} className="flex items-baseline justify-between gap-1.5 sm:justify-start">
      <dt>
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            data-line-open={key}
            className="cursor-pointer text-left underline decoration-dotted underline-offset-4 hover:decoration-solid"
          >
            {label}
          </button>
        ) : (
          label
        )}
      </dt>
      <dd className="shrink-0 font-bold whitespace-nowrap tabular-nums">{value}</dd>
    </div>
  );

  const all = past.reduce(
    (sum, payout) => ({
      received: sum.received + payout.received,
      refunds: sum.refunds + payout.refunds,
      marketing: sum.marketing + payout.marketing,
      stock: sum.stock + payout.stock,
      profit: sum.profit + payout.profit,
    }),
    { received: 0, refunds: 0, marketing: 0, stock: 0, profit: 0 },
  );
  const anyRefunds = past.some((payout) => payout.refunds > 0);

  return (
    <>
      <div className="card overflow-hidden text-sm" data-payout-open>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 pt-4 pb-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg leading-tight font-extrabold tracking-tight">Open Payout {open.number}</h2>
            <span className="flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
              <span className="size-1.5 rounded-full bg-emerald-600" /> Open
            </span>
          </div>
          <span className="text-xs text-stone-500">
            {past.length === 0 ? "Everything received so far" : `Since Payout ${open.number - 1} was closed`}
          </span>
        </div>
        {nothing && (
          <p className="border-y border-amber-200 bg-amber-50 px-5 py-2.5 text-amber-900" data-payout-nothing>
            No money has come in since the last payout. It counts once a statement is marked as{" "}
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

        <div className="mx-3 space-y-3 rounded-2xl border border-brand-100 bg-brand-50/40 p-3 sm:mx-4 sm:p-4">
          {/* Delivery companies on one side, our own riders on the other. */}
          <div className="grid gap-y-5 lg:grid-cols-2 lg:divide-x lg:divide-brand-200">
            {sides.map((one, at) => (
              <section key={one.key} data-side={one.key} className={at === 1 ? "lg:pl-5" : "lg:pr-5"}>
                <h3 className="mb-2.5 flex items-center gap-2.5 text-base font-extrabold tracking-tight">
                  <span className="flex size-10 items-center justify-center rounded-lg bg-brand-100 text-brand">
                    <one.Icon className="size-5" />
                  </span>
                  {one.title}
                </h3>
                <dl className="space-y-2">
                  <div data-line={one.key} className={tileLook + " bg-brand-50"}>
                    <span className={tileIcon}>
                      <Coins className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <dt className="text-xs font-semibold text-stone-700">
                        {nothing ? (
                          "Money Received"
                        ) : (
                          <button
                            type="button"
                            onClick={() => setShown({ payout: null, part: "money" })}
                            data-line-open={one.key}
                            className="cursor-pointer underline decoration-dotted underline-offset-4 hover:decoration-solid"
                          >
                            Money Received
                          </button>
                        )}{" "}
                        <span className="font-normal text-stone-500">· {one.payments}</span>
                      </dt>
                      <dd className="text-xl leading-tight font-extrabold tabular-nums">{money(one.moneyIn)}</dd>
                    </div>
                  </div>
                  <div data-line={one.key + "-stock"} className={tileLook + " bg-white"}>
                    <span className={tileIcon}>
                      <Package className="size-5" />
                    </span>
                    <dt className="min-w-0 flex-1 leading-tight">
                      {one.anyStock ? (
                        <button
                          type="button"
                          onClick={() => setShown({ payout: null, part: "stock" })}
                          data-line-open={one.key + "-stock"}
                          className="cursor-pointer font-bold underline decoration-dotted underline-offset-4 hover:decoration-solid"
                        >
                          Stock Used
                        </button>
                      ) : (
                        <span className="font-bold">Stock Used</span>
                      )}
                      <span className="block text-xs text-stone-500">
                        {few(one.orders, "delivered order")}, {few(one.pieces, "piece")}
                      </span>
                    </dt>
                    <dd className="shrink-0 text-base font-extrabold text-brand tabular-nums">{signed(one.stock)}</dd>
                  </div>
                  <div data-line={one.key + "-payout"} className={tileLook + " border-brand-200 bg-brand-100"}>
                    <span className={tileIcon}>
                      <Wallet className="size-5" />
                    </span>
                    <dt className="min-w-0 flex-1 font-bold">Payout</dt>
                    <dd
                      className={
                        "shrink-0 text-xl font-extrabold tabular-nums " +
                        (one.payout < 0 ? "text-rose-700" : "text-brand")
                      }
                    >
                      {signed(one.payout)}
                    </dd>
                  </div>
                </dl>
              </section>
            ))}
          </div>
          {totals.unknownPieces > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" data-stock-unknown>
              {few(totals.unknownPieces, "piece has", "pieces have")} no cost price, so the real figure is higher.
            </p>
          )}

          {totals.refunds > 0 && (
            <dl>
              <div data-line="refunds" className={tileLook + " bg-white"}>
                <span className={tileIcon}>
                  <Undo2 className="size-5" />
                </span>
                <dt className="min-w-0 flex-1 leading-tight">
                  <button
                    type="button"
                    onClick={() => setShown({ payout: null, part: "refunds" })}
                    data-line-open="refunds"
                    className="cursor-pointer font-bold underline decoration-dotted underline-offset-4 hover:decoration-solid"
                  >
                    Refunds
                  </button>
                  <span className="block text-xs text-stone-500">
                    Sent back to customers, {few(open.refunds.length, "order")}
                  </span>
                </dt>
                <dd className="shrink-0 text-base font-extrabold text-rose-700 tabular-nums">
                  − {money(totals.refunds)}
                </dd>
              </div>
            </dl>
          )}

          <div className={tileLook + " flex-wrap bg-white"} data-marketing>
            <span className={tileIcon}>
              <Megaphone className="size-5" />
            </span>
            <label htmlFor="marketing-total" className="min-w-0 flex-1 leading-tight">
              <span className="font-bold">Marketing Spend</span>
              <span className="block text-xs text-stone-500" data-marketing-before>
                {past.length === 0
                  ? "Type the total spent on marketing until now. It is the first payout, so all of it counts."
                  : `At Payout ${open.number - 1} it was ${money(open.marketingBefore)}. Type the new total: only the difference counts.`}
              </span>
              {tooLow && (
                <span className="mt-0.5 block text-xs font-semibold text-rose-700" data-marketing-low>
                  That is less than last time ({money(open.marketingBefore)}). Enter the total spent until now, not
                  only what was spent since.
                </span>
              )}
            </label>
            <span className="flex w-64 max-w-full items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 focus-within:border-brand max-sm:w-full">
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
                placeholder="Type the total"
                aria-label="Total marketing spent until now"
                data-marketing-total
                className="min-w-0 flex-1 bg-transparent py-2 text-right text-base font-extrabold text-brand tabular-nums outline-none placeholder:text-xs placeholder:font-normal placeholder:text-stone-400"
              />
            </span>
          </div>

          {/* What is left of it all. */}
          <dl className={tileLook + " " + (sums.profit < 0 ? "border-rose-200 bg-rose-50" : "border-brand-200 bg-brand-100")}>
            <span className={tileIcon + (sums.profit < 0 ? " border-rose-200 text-rose-700" : "")}>
              <TrendingUp className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div data-line="profit" className="flex items-baseline justify-between gap-3">
                <dt className="font-bold">
                  {sums.profit < 0 ? "Loss" : "Profit"}
                  {!counted && <span className="text-xs font-semibold text-stone-500"> · before marketing</span>}
                </dt>
                <dd
                  className={
                    "text-xl font-extrabold tabular-nums " + (sums.profit < 0 ? "text-rose-700" : "text-brand")
                  }
                >
                  {signed(sums.profit)}
                </dd>
              </div>
              <div className="mt-0.5 flex flex-col gap-x-4 gap-y-0.5 text-xs text-stone-600 sm:flex-row sm:flex-wrap">
                {part(
                  "received",
                  "Money received",
                  money(sums.received),
                  nothing ? undefined : () => setShown({ payout: null, part: "money" }),
                )}
                {part(
                  "stock",
                  <>
                    Stock used ({few(totals.orders, "delivered order")}, {few(totals.pieces, "piece")})
                  </>,
                  off(sums.stock),
                  open.used.length + open.back.length > 0 ? () => setShown({ payout: null, part: "stock" }) : undefined,
                )}
                {totals.stockBack !== 0 &&
                  part(
                    "back",
                    "of it, pieces of earlier payouts that came back",
                    `${totals.stockBack > 0 ? "+ " : "− "}${money(Math.abs(totals.stockBack))}`,
                  )}
                {part(
                  "marketing",
                  "Marketing since the last payout",
                  counted ? `− ${money(sums.marketing)}` : <span className="font-normal">type the total above</span>,
                )}
              </div>
            </div>
          </dl>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-stone-500">
            <Info className="size-4 shrink-0" /> Closing keeps these figures as they are. The next payout starts from
            here.
          </p>
          <button type="button" onClick={close} disabled={working || nothing} className="btn px-5" data-close-payout>
            {working ? <LoaderCircle className="size-4 animate-spin" /> : <Lock className="size-4" />}
            Close Payout
          </button>
        </div>
        {error && (
          <p role="alert" className="border-t border-rose-200 bg-rose-50 px-5 py-2.5 font-semibold text-rose-700" data-payout-error>
            {error}
          </p>
        )}
      </div>

      <div className="card mt-3 overflow-hidden text-sm" data-payouts-past>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
          <h2 className="flex items-center gap-2.5 text-base font-extrabold tracking-tight">
            <span className="flex size-9 items-center justify-center rounded-lg bg-brand-100 text-brand">
              <Archive className="size-4.5" />
            </span>
            Closed Payouts
          </h2>
          {past.length === 0 && (
            <p
              className="flex min-w-0 flex-1 items-center justify-center gap-2 border-l border-stone-200 pl-4 text-stone-500 max-sm:justify-start"
              data-payouts-none
            >
              <Inbox className="size-5 shrink-0 text-brand/60" /> No payout has been closed yet.
            </p>
          )}
        </div>
        {past.length === 0 ? null : (
          <div className="overflow-x-auto">
            <table className="m-cards w-full text-sm">
              <thead>
                <tr className="border-y border-stone-200 text-left text-xs text-stone-600">
                  <th className="px-4 py-2 font-semibold">Payout</th>
                  <th className="px-3 py-2 font-semibold">Closed</th>
                  <th className="px-3 py-2 text-right font-semibold">Money received</th>
                  {anyRefunds && <th className="px-3 py-2 text-right font-semibold">Refunds</th>}
                  <th className="px-3 py-2 text-right font-semibold">Marketing</th>
                  <th className="px-3 py-2 text-right font-semibold">Stock used</th>
                  <th className="px-3 py-2 text-right font-semibold">Profit</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {past.map((payout, at) => (
                  <tr key={payout.id} data-payout-row={payout.number}>
                    <td data-main className="px-4 py-2 font-bold whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setShown({ payout, part: "all" })}
                        data-payout-view
                        className="cursor-pointer text-brand underline decoration-dotted underline-offset-4 hover:decoration-solid"
                      >
                        Payout {payout.number}
                      </button>
                    </td>
                    <td data-label="Closed" className="px-3 py-2 whitespace-nowrap">
                      {payout.closed}
                      <span className="block text-xs text-stone-500">by {payout.by}</span>
                    </td>
                    <td data-label="Money received" className="px-3 py-2 text-right tabular-nums" data-cell="received">
                      {money(payout.received)}
                    </td>
                    {anyRefunds && (
                      <td data-label="Refunds" className="px-3 py-2 text-right tabular-nums text-rose-700" data-cell="refunds">
                        {payout.refunds > 0 ? `− ${money(payout.refunds)}` : "—"}
                      </td>
                    )}
                    <td data-label="Marketing" className="px-3 py-2 text-right tabular-nums text-rose-700" data-cell="marketing">
                      − {money(payout.marketing)}
                      <span className="block text-xs text-stone-500">total {money(payout.marketingTotal)}</span>
                    </td>
                    <td data-label="Stock used" className="px-3 py-2 text-right tabular-nums text-rose-700" data-cell="stock">
                      {off(payout.stock)}
                      <span className="block text-xs text-stone-500">{few(payout.orders, "order")}</span>
                    </td>
                    <td
                      data-label={payout.profit < 0 ? "Loss" : "Profit"}
                      className={"px-3 py-2 text-right font-bold tabular-nums " + (payout.profit < 0 ? "text-rose-700" : "")}
                      data-cell="profit"
                    >
                      {signed(payout.profit)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {at === 0 && (
                        <button
                          type="button"
                          onClick={() => undo(payout)}
                          disabled={working}
                          data-payout-undo
                          className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-stone-500 hover:text-rose-700"
                        >
                          <RotateCcw className="size-3.5" /> Undo
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              {past.length > 1 && (
                <tfoot>
                  <tr className="bg-brand-50 font-bold" data-payouts-total>
                    <td className="px-4 py-2" colSpan={2}>
                      All {past.length} payouts
                    </td>
                    <td data-label="Money received" className="px-3 py-2 text-right tabular-nums">{money(all.received)}</td>
                    {anyRefunds && <td data-label="Refunds" className="px-3 py-2 text-right tabular-nums">− {money(all.refunds)}</td>}
                    <td data-label="Marketing" className="px-3 py-2 text-right tabular-nums">− {money(all.marketing)}</td>
                    <td data-label="Stock used" className="px-3 py-2 text-right tabular-nums">{off(cents(all.stock))}</td>
                    <td data-label="Profit" className="px-3 py-2 text-right tabular-nums">{signed(cents(all.profit))}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {shown && (
        <ReportBox
          key={shown.payout?.id ?? "open"}
          title={`Payout ${shown.payout?.number ?? open.number}`}
          subtitle={
            shown.payout
              ? `Closed ${shown.payout.closed} by ${shown.payout.by} · profit ${signed(shown.payout.profit)}`
              : "Open: what has come in since the last payout"
          }
          part={shown.part}
          ready={shown.payout ? null : open}
          payoutId={shown.payout?.id ?? null}
          currency={currency}
          onClose={() => setShown(null)}
        />
      )}
    </>
  );
}
