"use client";

import { Check, Pencil, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { linkReceiptLine, okayReceiptLine, sortReceiptLine } from "./actions";

// red: someone has to do something; amber: only a figure differs, and
// accepting takes theirs; blue: accepting marks the order; green: the same
// on both sides.
export type Tone = "green" | "blue" | "amber" | "red";

export type SettleRow = {
  key: string;
  // "FO006", and where it leads (nothing when there is no such order).
  ref: string;
  href: string | null;
  who: string;
  day: string;
  status: string;
  cod: number;
  charges: number;
  settle: number;
  // How long its money has waited, when that is too long ("12 days").
  late?: string;
  // How the line reads next to the system (a statement's lines only).
  tone?: Tone;
  notes?: string[];
  // A statement line whose order can be given by hand: what the statement
  // printed, whether a hand-given number is on it now, whether it can still
  // be changed, and whether it can be taken off again.
  // (`final`: the statement is accepted, so the order is settled there and
  // then, and the line keeps it.)
  link?: { stated: string; byHand: boolean; open: boolean; canClear: boolean; final?: boolean };
  // A statement line and its money: what there is to ask the company for,
  // and what can be said about it ("their figure is right", "they paid it
  // back"), with who said so.
  money?: {
    claim: number;
    canOkay: boolean;
    okayedBy: string | null;
    canUndoOkay: boolean;
    canSort: boolean;
    sortedBy: string | null;
  };
};

const toneName: Record<Tone, string> = {
  red: "Needs a look",
  amber: "Figure differs",
  blue: "Will be marked",
  green: "Matches",
};
const toneDot: Record<Tone, string> = {
  red: "bg-rose-500",
  amber: "bg-amber-500",
  blue: "bg-sky-500",
  green: "bg-emerald-500",
};
// The pencil beside a line's order number: type the FO number of the order
// this line is really for. The order has to exist already.
function LinkOrder({ row }: { row: SettleRow }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, start] = useTransition();
  const link = row.link!;
  // (The question is asked before the saving starts: a pop-up opened from
  // inside it would only be drawn once the saving is over.)
  const send = async (ref: string) => {
    const typed = ref.trim().toUpperCase();
    if (
      link.final &&
      typed !== "" &&
      !(await confirmBox(
        `Give this line the order ${typed}?\nThis statement is already accepted: the order is marked and settled at once, and the line then keeps it.`,
        { title: "Link the order", yes: "Yes, link it" },
      ))
    ) {
      return;
    }
    start(async () => {
      const result = await linkReceiptLine(row.key, ref);
      setError(result?.error ?? null);
      if (!result?.error) setEditing(false);
    });
  };

  if (!editing) {
    return (
      <button
        type="button"
        data-link-order
        aria-label={`Set the order for ${row.ref}`}
        title="Give this line its order number"
        onClick={() => {
          setText(link.byHand ? row.ref : "");
          setError(null);
          setEditing(true);
        }}
        className="ml-1 inline-flex size-6 cursor-pointer items-center justify-center rounded align-middle text-stone-400 hover:bg-brand-100 hover:text-brand"
      >
        <Pencil className="size-3.5" />
      </button>
    );
  }
  return (
    <form
      data-link-form
      className="mt-1 flex flex-wrap items-center gap-1 font-normal"
      onSubmit={(event) => {
        event.preventDefault();
        if (!working) send(text);
      }}
    >
      <input
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label="Order number for this line"
        placeholder="FO046"
        className="input w-24 px-2 py-1 text-xs font-semibold uppercase"
      />
      <button
        type="submit"
        disabled={working || text.trim() === ""}
        aria-label="Link this order"
        title="Link this order"
        className="btn btn-sm px-2"
      >
        <Check className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label="Leave it"
        title="Leave it"
        onClick={() => setEditing(false)}
        className="btn-secondary btn-sm px-2"
      >
        <X className="size-3.5" />
      </button>
      {link.canClear && (
        <button
          type="button"
          disabled={working}
          onClick={() => send("")}
          className="cursor-pointer text-[11px] font-semibold text-brand underline"
        >
          Remove link
        </button>
      )}
      {error && (
        <span role="alert" className="block w-full text-[11px] font-semibold whitespace-normal text-rose-700">
          {error}
        </span>
      )}
    </form>
  );
}

// What can be said about a line whose money needs a person.
function LineMoney({ row, money }: { row: SettleRow; money: (value: number) => string }) {
  const [error, setError] = useState<string | null>(null);
  const [working, start] = useTransition();
  const facts = row.money!;
  const run = (work: () => Promise<{ error?: string } | null>) =>
    start(async () => {
      const result = await work();
      setError(result?.error ?? null);
    });
  const small = "cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold disabled:opacity-50";
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5" data-line-money>
      {facts.claim > 0 && !facts.sortedBy && (
        <span data-claim className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-bold text-rose-800">
          To claim: {money(facts.claim)}
        </span>
      )}
      {facts.sortedBy && (
        <span data-paid-back className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
          Paid back: {money(facts.claim)}
        </span>
      )}
      {facts.okayedBy && (
        <span data-okayed className="text-[11px] text-stone-600">
          {facts.okayedBy} said their figure is right.
        </span>
      )}
      {facts.canOkay && !facts.canUndoOkay && (
        <button
          type="button"
          data-okay-line
          disabled={working}
          onClick={async () => {
            if (
              await confirmBox(
                `Take their figure for ${row.ref}? Your order is changed to what the statement says, and nothing is claimed for it.`,
                { title: "Their figure is right", yes: "Yes, use their figure", no: "No, keep it open" },
              )
            ) {
              run(() => okayReceiptLine(row.key, true));
            }
          }}
          className={small + " border-stone-300 bg-white text-stone-800 hover:bg-stone-50"}
        >
          Their figure is right
        </button>
      )}
      {facts.canUndoOkay && (
        <button
          type="button"
          data-okay-undo
          disabled={working}
          onClick={() => run(() => okayReceiptLine(row.key, false))}
          className={small + " border-stone-300 bg-white text-stone-800 hover:bg-stone-50"}
        >
          Undo
        </button>
      )}
      {facts.canSort && (
        <button
          type="button"
          data-sort-line
          disabled={working}
          onClick={() => run(() => sortReceiptLine(row.key, !facts.sortedBy))}
          className={small + " border-stone-300 bg-white text-stone-800 hover:bg-stone-50"}
        >
          {facts.sortedBy ? "Not paid back after all" : "They paid it back"}
        </button>
      )}
      {error && (
        <span role="alert" className="block w-full text-[11px] font-semibold text-rose-700">
          {error}
        </span>
      )}
    </span>
  );
}

const toneRow: Record<Tone, string> = {
  red: "bg-rose-50/70",
  amber: "bg-amber-50/80",
  blue: "bg-sky-50/70",
  green: "",
};

// The shipments a delivery company settles, laid out like its own statement:
// one row each with the COD, its charges and what it pays over, and the
// totals underneath. Rows can be unticked (click one, then shift-click
// another to tick or untick everything between them) and the totals follow,
// so any part of the list can be added up by itself.
export function SettleTable({
  rows,
  currency,
  compared = false,
  markedWord = "Will be marked",
}: {
  rows: SettleRow[];
  currency: string;
  // The rows carry a verdict: show it, and let the list be narrowed to one kind.
  compared?: boolean;
  // What the blue rows are called: "Will be marked" before a statement is
  // accepted, "Was marked" after.
  markedWord?: string;
}) {
  const [off, setOff] = useState<Set<string>>(new Set());
  const [only, setOnly] = useState<Tone | "all">("all");
  const last = useRef<number | null>(null);
  const shown = rows.filter((row) => only === "all" || row.tone === only);
  const ticked = shown.filter((row) => !off.has(row.key));
  const money = (value: number) =>
    `${value < 0 ? "− " : ""}${currency} ${Math.abs(value).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const sum = (pick: (row: SettleRow) => number) => ticked.reduce((total, row) => total + pick(row), 0);
  const names = { ...toneName, blue: markedWord };

  const toggle = (index: number, shift: boolean) => {
    const row = shown[index];
    const next = new Set(off);
    const turnOff = !off.has(row.key);
    // With shift held: everything from the row clicked before to this one.
    const from = shift && last.current !== null ? Math.min(last.current, index) : index;
    const to = shift && last.current !== null ? Math.max(last.current, index) : index;
    for (const target of shown.slice(from, to + 1)) {
      if (turnOff) next.add(target.key);
      else next.delete(target.key);
    }
    last.current = index;
    setOff(next);
  };
  const all = ticked.length === shown.length;
  const head = "px-2.5 py-2 text-left text-xs font-semibold whitespace-nowrap text-stone-600";
  const cell = "px-2.5 py-1.5";

  return (
    <div data-settle>
      {compared && (
        <div className="m-slide mb-2 flex flex-wrap gap-1" data-settle-kinds>
          {(["all", "red", "amber", "blue", "green"] as const).map((kind) => {
            const count = kind === "all" ? rows.length : rows.filter((row) => row.tone === kind).length;
            if (kind !== "all" && count === 0) return null;
            return (
              <button
                key={kind}
                type="button"
                data-kind={kind}
                onClick={() => {
                  setOnly(kind);
                  last.current = null;
                }}
                className={
                  "flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium " +
                  (only === kind
                    ? "bg-brand text-white"
                    : "bg-stone-200/70 text-stone-700 hover:bg-stone-200")
                }
              >
                {kind !== "all" && <span className={"size-2 rounded-full " + toneDot[kind]} />}
                {kind === "all" ? "All" : names[kind]} ({count})
              </button>
            );
          })}
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="m-cards w-full text-[13px] leading-snug tabular-nums">
          <thead className="border-b border-stone-200 bg-stone-50">
            <tr>
              <th className={head + " w-px"}>
                <input
                  type="checkbox"
                  aria-label="Tick or untick every row"
                  checked={all && shown.length > 0}
                  onChange={() => {
                    const next = new Set(off);
                    for (const row of shown) {
                      if (all) next.add(row.key);
                      else next.delete(row.key);
                    }
                    setOff(next);
                    last.current = null;
                  }}
                  className="size-4 cursor-pointer accent-[#5b4fd9]"
                />
              </th>
              <th className={head + " w-px"}>Sr</th>
              <th className={head + " w-px"}>Order</th>
              {compared && <th className={head}>In your system</th>}
              <th className={head + " w-px"}>Date</th>
              <th className={head}>Customer</th>
              <th className={head}>Status</th>
              <th className={head + " w-px text-right"}>COD</th>
              <th className={head + " w-px text-right"}>Charges</th>
              <th className={head + " w-px text-right"}>To settle</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {shown.length === 0 && (
              <tr>
                <td colSpan={compared ? 10 : 9} className="px-3 py-6 text-center text-stone-500">
                  Nothing here.
                </td>
              </tr>
            )}
            {shown.map((row, index) => {
              const on = !off.has(row.key);
              return (
                <tr
                  key={row.key}
                  data-row={row.ref}
                  data-tone={row.tone}
                  className={
                    "align-top " + (row.tone ? toneRow[row.tone] : "") + (on ? "" : " opacity-45")
                  }
                >
                  <td data-label="Add up" className={cell}>
                    <input
                      type="checkbox"
                      aria-label={`Count ${row.ref}`}
                      checked={on}
                      onChange={() => {}}
                      onClick={(event) => toggle(index, event.shiftKey)}
                      className="size-4 cursor-pointer accent-[#5b4fd9]"
                    />
                  </td>
                  <td data-m="hide" className={cell + " text-stone-500"}>{index + 1}</td>
                  <td data-main className={cell + " font-bold whitespace-nowrap"}>
                    {row.href ? (
                      <Link href={row.href} className="hover:text-brand hover:underline">
                        {row.ref}
                      </Link>
                    ) : (
                      row.ref
                    )}
                    {row.link?.open && <LinkOrder row={row} />}
                    {/* Given by hand: what the statement itself printed stays visible. */}
                    {row.link?.byHand && (
                      <span className="block text-[11px] font-normal text-stone-500" data-linked-by-hand>
                        linked by hand · statement says {row.link.stated}
                      </span>
                    )}
                  </td>
                  {compared && (
                    <td data-m="block" className={cell + " max-w-80 min-w-52 text-xs"} data-verdict>
                      {row.tone && (
                        <span className="flex items-center gap-1.5 font-semibold">
                          <span className={"size-2 shrink-0 rounded-full " + toneDot[row.tone]} />
                          {names[row.tone]}
                        </span>
                      )}
                      {row.notes?.map((note) => (
                        <span key={note} className="mt-0.5 block text-stone-700">
                          {note}
                        </span>
                      ))}
                      {row.money &&
                        (row.money.claim > 0 ||
                          row.money.canOkay ||
                          row.money.canUndoOkay ||
                          row.money.okayedBy) && <LineMoney row={row} money={money} />}
                    </td>
                  )}
                  <td data-label="Date" className={cell + " whitespace-nowrap text-stone-600"}>{row.day}</td>
                  <td data-label="Customer" className={cell}>{row.who}</td>
                  <td data-label="Status" className={cell}>
                    {row.status}
                    {row.late && (
                      <span
                        data-late
                        className="ml-1.5 inline-block rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-bold whitespace-nowrap text-rose-800"
                      >
                        waiting {row.late}
                      </span>
                    )}
                  </td>
                  <td data-label="COD" className={cell + " text-right whitespace-nowrap"}>{money(row.cod)}</td>
                  <td data-label="Charges" className={cell + " text-right whitespace-nowrap"}>{money(row.charges)}</td>
                  <td data-label="To settle" className={cell + " text-right font-bold whitespace-nowrap"}>
                    {money(row.settle)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* The totals of the ticked rows, as on the delivery company's statement. */}
      <dl
        data-settle-totals
        className="mt-3 ml-auto grid w-full max-w-sm gap-px overflow-hidden rounded-xl border border-stone-200 bg-stone-200 text-sm"
      >
        {[
          ["Total shipments", String(ticked.length) + (ticked.length < shown.length ? ` of ${shown.length}` : "")],
          ["Amount total (COD)", money(sum((row) => row.cod))],
          ["Charges", `− ${money(sum((row) => row.charges))}`],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 bg-white px-3 py-2">
            <dt className="font-semibold">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 bg-brand px-3 py-2.5 font-bold text-white">
          <dt>Net total</dt>
          <dd data-net className="tabular-nums">
            {money(sum((row) => row.settle))}
          </dd>
        </div>
      </dl>
    </div>
  );
}
