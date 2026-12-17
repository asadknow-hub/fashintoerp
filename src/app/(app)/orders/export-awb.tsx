"use client";

import { Check, Download, FileSpreadsheet, ListChecks, LoaderCircle, PauseCircle, TriangleAlert } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { type AwbState, awbFileAgain, awbState, cancelAwb, confirmAwb, exportAwb } from "./awb-actions";
import { awbPicked, setAwbSelect } from "./awb-select";

// What opens the pop-up from somewhere else on the page (the line that says
// an export is waiting to be confirmed).
const OPEN = "awb:open";
export const openAwb = () => window.dispatchEvent(new Event(OPEN));

// Hands a file that came back as text (base64) to the browser to save.
function save(file: string, name: string) {
  const bytes = Uint8Array.from(atob(file), (letter) => letter.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], {
      type: name.endsWith(".csv")
        ? "text/csv;charset=utf-8"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type Row = AwbState["fresh"][number];
type Booked = AwbState["riders"][number];

// Where an order goes: its city, clear to see, then its area.
function Place({ city, area }: { city: string; area: string }) {
  return (
    <>
      <span
        data-awb-city
        className={
          "rounded px-1.5 py-0.5 text-[11px] leading-none font-bold " +
          (city ? "bg-sky-100 text-sky-900" : "bg-stone-200 text-stone-700")
        }
      >
        {city || "No city"}
      </span>
      <span className="text-xs text-stone-600">{area || "no area"}</span>
    </>
  );
}

// One order of the list, with its tick. (No tick for an order that is only
// shown: one already given out.)
function Line({
  order,
  problem,
  ticked,
  onTick,
  onOpen,
}: {
  order: Row | Booked;
  problem?: string | null;
  ticked?: boolean;
  onTick?: (on: boolean) => void;
  onOpen: () => void;
}) {
  const blocked = !!problem;
  return (
    <li data-awb-order={order.name} className={"flex items-start gap-3 px-3 py-2 " + (blocked ? "bg-stone-50" : "")}>
      {onTick && (
        <input
          type="checkbox"
          aria-label={`Order ${order.name}`}
          checked={!!ticked && !blocked}
          disabled={blocked}
          onChange={(event) => onTick(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#5b4fd9] disabled:cursor-default"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <Link
            href={`/orders/${order.id}`}
            onClick={onOpen}
            className="font-bold text-brand tabular-nums hover:underline"
          >
            {order.name}
          </Link>
          <span className="font-semibold">{order.customer}</span>
          <Place city={order.city} area={order.area} />
          {"held" in order && order.held && (
            <span
              data-awb-held
              title="Its packing is on hold: it is in the board's “On hold for packing”"
              className="flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] leading-none font-bold text-amber-900"
            >
              <PauseCircle className="size-3" /> On hold
            </span>
          )}
          {"with" in order && order.with && (
            <span
              data-awb-with
              className="rounded bg-brand-100 px-1.5 py-0.5 text-[11px] leading-none font-semibold text-brand-700"
            >
              {order.with}
            </span>
          )}
          <b className="ml-auto whitespace-nowrap tabular-nums">{order.cod}</b>
        </span>
        <span className="block truncate text-xs text-stone-600">{order.items || "—"}</span>
        {problem && (
          <span data-awb-problem className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-rose-700">
            <TriangleAlert className="size-3.5 shrink-0" /> Not in the file: {problem}
          </span>
        )}
      </span>
    </li>
  );
}

// The lists of the pop-up, named as the board names them.
type Tab = "new" | "riders" | "assigned";

// "Export for AWB" on the Order Board: the New orders as the file the
// delivery company's system takes in one upload (each company has its own),
// and, once that upload is done, the step that moves them to "Assigned to
// Delivery Companies". The orders nobody has yet are one list: the New ones,
// then the ones whose packing is on hold (marked, and not ticked to start
// with), so that none is overlooked and all can go into one file. Orders
// ticked on the board are the ones ticked here, at the top of the list. Each order has its city,
// and the list can be narrowed to some cities.
export function ExportAwb({ waiting }: { waiting: number }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<AwbState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // The orders ticked, the list shown, the cities it is narrowed to (none:
  // every city), and the company chosen.
  const [on, setOn] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<Tab>("new");
  const [cities, setCities] = useState<Set<string>>(new Set());
  const [companyId, setCompanyId] = useState("");
  // Opened with orders ticked on the board: how many of them are ticked
  // here, and how many are not New any more (so not in the list).
  const [board, setBoard] = useState<{ here: number; other: number; ids: Set<string> } | null>(null);
  const [working, work] = useTransition();

  // (`fromBoard`: the orders ticked on the board when the pop-up was opened.)
  const load = (fromBoard: readonly string[] = []) =>
    work(async () => {
      try {
        const next = await awbState();
        setState(next);
        const mine = next.waiting ? [] : fromBoard.filter((id) => next.fresh.some((order) => order.id === id));
        setBoard(
          !next.waiting && fromBoard.length > 0
            ? { here: mine.length, other: fromBoard.length - mine.length, ids: new Set(mine) }
            : null,
        );
        // Ticked to start with: every order of the export that waits; else
        // the ones ticked on the board; else the New ones (not the ones
        // whose packing is on hold).
        setOn(
          new Set(
            next.waiting
              ? next.waiting.orders.map((order) => order.id)
              : mine.length > 0
                ? mine
                : next.fresh.filter((order) => !order.held).map((order) => order.id),
          ),
        );
        setCities(new Set());
        setCompanyId(
          (now) =>
            next.waiting?.companyId ??
            (next.companies.some((company) => company.id === now) ? now : (next.companies[0]?.id ?? "")),
        );
      } catch {
        setError("The orders could not be loaded. Check the connection and try again.");
      }
    });
  const show = () => {
    setOpen(true);
    setState(null);
    setError(null);
    setSaid(null);
    setTab("new");
    load(awbPicked());
  };
  useEffect(() => {
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
    // (show only uses setters and the loader, which do not change.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const step = state?.waiting ? 2 : 1;
  const company = state?.companies.find((one) => one.id === companyId);
  // Whose file it is: the one it was exported for, else the one chosen.
  const format = state?.waiting ? state.waiting.format : (company?.format ?? "turbodash");

  // Step 1 shows the board's lists, one at a time; step 2 only the export.
  const tabs: { key: Tab; title: string; orders: (Row | Booked)[]; ticks: boolean }[] =
    state && !state.waiting
      ? [
          {
            key: "new" as const,
            title: state.fresh.some((order) => order.held) ? "New and On hold" : "New",
            // (The ones ticked on the board first; the ones on hold after the others.)
            orders: [
              ...state.fresh.filter((order) => board?.ids.has(order.id)),
              ...state.fresh.filter((order) => !board?.ids.has(order.id) && !order.held),
              ...state.fresh.filter((order) => !board?.ids.has(order.id) && order.held),
            ],
            ticks: true,
          },
          { key: "riders" as const, title: "Assigned to Riders", orders: state.riders, ticks: false },
          { key: "assigned" as const, title: "Assigned to Delivery Companies", orders: state.assigned, ticks: false },
        ].filter((one) => one.key === "new" || one.orders.length > 0)
      : [];
  const showing = tabs.find((one) => one.key === tab) ?? tabs[0];
  const all: (Row | Booked)[] = state?.waiting ? state.waiting.orders : (showing?.orders ?? []);
  const ticks = state?.waiting ? true : (showing?.ticks ?? false);
  // The cities of the list, the ones with the most orders first.
  const cityCounts = [...all.reduce((map, order) => map.set(order.city, (map.get(order.city) ?? 0) + 1), new Map<string, number>())]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const narrowed = step === 1 && [...cities].some((city) => cityCounts.some((one) => one.name === city));
  const list = narrowed ? all.filter((order) => cities.has(order.city)) : all;
  const problemOf = (order: Row | Booked) => ("problems" in order ? order.problems[format] : null);
  // What goes into the file (or is confirmed): the ticked orders of the list
  // on the screen, and no other.
  const ticked = ticks ? list.filter((order) => !problemOf(order) && on.has(order.id)) : [];
  // The ones of the list whose packing is on hold, and those of them that
  // could be ticked and are not.
  const onHold = step === 1 && ticks ? list.filter((order) => "held" in order && order.held) : [];
  const holdLeft = onHold.filter((order) => !problemOf(order) && !on.has(order.id));
  const tick = (ids: string[], add: boolean) =>
    setOn((now) => {
      const next = new Set(now);
      for (const id of ids) {
        if (add) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const run = (job: () => Promise<void>) =>
    work(async () => {
      setError(null);
      try {
        await job();
      } catch {
        setError("That did not go through. Check the connection and try again.");
      }
    });
  const fileWords = format === "ridenow" ? "RideNow file (CSV)" : "Excel sheet";

  return (
    <>
      <button
        type="button"
        data-export-awb
        onClick={show}
        className={
          "shrink-0 whitespace-nowrap " +
          (waiting > 0 ? "btn border-amber-500 bg-amber-500 text-white hover:bg-amber-600" : "btn-secondary")
        }
      >
        <FileSpreadsheet className="size-4" />{" "}
        {waiting > 0 ? `Confirm AWB upload (${waiting})` : "Export for AWB"}
      </button>
      {open && (
        <Modal
          title="Export for AWB"
          subtitle={
            step === 2
              ? "Step 2 of 2: confirm what was uploaded in the delivery system"
              : "Step 1 of 2: download the New orders as the delivery company's file"
          }
          onClose={() => setOpen(false)}
          wide
        >
          <div className="max-h-[68dvh] space-y-3 overflow-y-auto p-4 text-sm" data-awb data-awb-step={state ? step : 0}>
            {!state && !error && (
              <p className="flex items-center gap-2 py-6 text-stone-600">
                <LoaderCircle className="size-4 animate-spin" /> Loading the orders…
              </p>
            )}
            {said && (
              <p data-awb-said className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 font-semibold text-emerald-900">
                <Check className="size-4 shrink-0" /> {said}
              </p>
            )}
            {state?.waiting && (
              <div data-awb-waiting className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-amber-950">
                <b className="block">Waiting for you to confirm that everything uploaded in the delivery system.</b>
                <span className="text-xs">
                  {state.waiting.orders.length} {state.waiting.orders.length === 1 ? "order was" : "orders were"}{" "}
                  exported {state.waiting.at}
                  {state.waiting.by ? ` by ${state.waiting.by}` : ""}
                  {state.waiting.company ? ` for ${state.waiting.company}` : ""}. Upload the file in their system. Then
                  untick any order that did not make it in, and confirm: the ticked ones move to “Assigned to Delivery
                  Companies”, the others go back to New for the next export.
                </span>
              </div>
            )}
            {state && state.companies.length > 1 && (
              <div data-awb-companies>
                <span className="label">Delivery company</span>
                <div className="flex flex-wrap items-center gap-2">
                  {state.companies.map((one) => (
                    <button
                      key={one.id}
                      type="button"
                      data-awb-company={one.name}
                      aria-pressed={one.id === companyId}
                      onClick={() => setCompanyId(one.id)}
                      className={
                        "cursor-pointer rounded-lg border px-3 py-1.5 text-sm font-semibold " +
                        (one.id === companyId
                          ? "border-brand bg-brand text-white"
                          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50")
                      }
                    >
                      {one.name}
                    </button>
                  ))}
                  {step === 1 && company && (
                    <span data-awb-format className="text-xs text-stone-600">
                      Their file: {fileWords}
                    </span>
                  )}
                </div>
              </div>
            )}
            {state && !state.waiting && (
              <p className="text-xs text-stone-600">
                The file has one line for each ticked order of the list you see, in the columns their system asks for.
                After the download, upload it in the delivery company&apos;s system, then come back here to confirm.
              </p>
            )}
            {tabs.length > 1 && (
              <div className="flex flex-wrap gap-1.5" data-awb-tabs>
                {tabs.map((one) => (
                  <button
                    key={one.key}
                    type="button"
                    data-awb-tab={one.key}
                    aria-pressed={showing?.key === one.key}
                    onClick={() => {
                      setTab(one.key);
                      setCities(new Set());
                    }}
                    className={
                      "cursor-pointer rounded-full border px-3 py-1 text-xs font-bold " +
                      (showing?.key === one.key
                        ? "border-stone-900 bg-stone-900 text-white"
                        : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50")
                    }
                  >
                    {one.title} ({one.orders.length})
                  </button>
                ))}
              </div>
            )}
            {step === 1 && cityCounts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5" data-awb-cities>
                <button
                  type="button"
                  aria-pressed={!narrowed}
                  onClick={() => setCities(new Set())}
                  className={
                    "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-semibold " +
                    (!narrowed ? "border-sky-700 bg-sky-700 text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50")
                  }
                >
                  All cities ({all.length})
                </button>
                {cityCounts.map((city) => (
                  <button
                    key={city.name}
                    type="button"
                    data-awb-city-pick={city.name || "none"}
                    aria-pressed={narrowed && cities.has(city.name)}
                    onClick={() =>
                      setCities((now) => {
                        const next = new Set(now);
                        if (next.has(city.name)) next.delete(city.name);
                        else next.add(city.name);
                        return next;
                      })
                    }
                    className={
                      "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-semibold " +
                      (narrowed && cities.has(city.name)
                        ? "border-sky-700 bg-sky-700 text-white"
                        : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50")
                    }
                  >
                    {city.name || "No city"} ({city.count})
                  </button>
                ))}
              </div>
            )}
            {step === 1 && board && showing?.key === "new" && (
              <p
                data-awb-board
                className="flex items-start gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700"
              >
                <ListChecks className="mt-px size-4 shrink-0" />
                <span>
                  {board.here > 0
                    ? `Ticked here: the ${board.here} ${board.here === 1 ? "order" : "orders"} you ticked on the board.`
                    : "None of the orders you ticked on the board is New, so the New orders are ticked as usual."}
                  {board.other > 0 &&
                    ` ${board.other} ${board.other === 1 ? "order" : "orders"} you ticked ${board.other === 1 ? "is" : "are"} already given out: not in this list.`}
                </span>
              </p>
            )}
            {onHold.length > 0 && (
              <p
                data-awb-hold-note
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950"
              >
                <PauseCircle className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  {onHold.length} {onHold.length === 1 ? "order is" : "orders are"} on hold for packing (marked “On
                  hold”)
                  {holdLeft.length === 0
                    ? "."
                    : holdLeft.length === onHold.length
                      ? ": not ticked."
                      : `. ${holdLeft.length} of them ${holdLeft.length === 1 ? "is" : "are"} not ticked.`}
                </span>
                {holdLeft.length > 0 && (
                  <button
                    type="button"
                    data-awb-hold-tick
                    onClick={() =>
                      tick(
                        holdLeft.map((order) => order.id),
                        true,
                      )
                    }
                    className="cursor-pointer underline"
                  >
                    Tick {holdLeft.length === 1 ? "it" : `the ${holdLeft.length}`} too
                  </button>
                )}
              </p>
            )}
            {state && list.length === 0 && !said && (
              <p className="py-6 text-center text-stone-600" data-awb-none>
                There are no New orders to export.
              </p>
            )}
            {state && list.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-stone-200">
                <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs">
                  {ticks ? (
                    <>
                      <b data-awb-count>
                        {ticked.length} of {list.length} {list.length === 1 ? "order" : "orders"} ticked
                      </b>
                      <button
                        type="button"
                        onClick={() =>
                          tick(
                            list.map((order) => order.id),
                            ticked.length === 0,
                          )
                        }
                        className="ml-auto cursor-pointer font-semibold text-brand hover:underline"
                      >
                        {ticked.length ? "Untick all" : "Tick all"}
                      </button>
                    </>
                  ) : (
                    <b data-awb-shown>
                      {list.length} {list.length === 1 ? "order" : "orders"}, already given out: only shown here, not
                      in the file
                    </b>
                  )}
                </div>
                <ul className="divide-y divide-stone-100">
                  {list.map((order) => (
                    <Line
                      key={order.id}
                      order={order}
                      problem={problemOf(order)}
                      ticked={on.has(order.id)}
                      onTick={ticks ? (add) => tick([order.id], add) : undefined}
                      onOpen={() => setOpen(false)}
                    />
                  ))}
                </ul>
              </div>
            )}
            {state?.waiting && state.fresh.length > 0 && (
              <p className="text-xs text-stone-600" data-awb-later>
                {state.fresh.length} newer {state.fresh.length === 1 ? "order is" : "orders are"} not in this export.
                Export {state.fresh.length === 1 ? "it" : "them"} after confirming this one.
              </p>
            )}
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            {step === 2 && state ? (
              <>
                <button
                  type="button"
                  data-awb-again
                  disabled={working}
                  onClick={() =>
                    run(async () => {
                      const file = await awbFileAgain();
                      if ("error" in file) setError(file.error);
                      else save(file.file, file.name);
                    })
                  }
                  className="btn-secondary"
                >
                  <Download className="size-4" /> Download the file again
                </button>
                <button
                  type="button"
                  data-awb-cancel
                  disabled={working}
                  onClick={async () => {
                    if (
                      await confirmBox(
                        "Call off this export? Use this when nothing was uploaded. The orders stay New, and you can export them again.",
                        { title: "Nothing was uploaded", yes: "Yes, call it off", no: "Keep it", danger: true },
                      )
                    ) {
                      run(async () => {
                        const result = await cancelAwb();
                        if (result?.error) return setError(result.error);
                        setSaid(result?.ok ?? null);
                        load();
                      });
                    }
                  }}
                  className="btn-secondary text-rose-700"
                >
                  Nothing was uploaded
                </button>
                <button
                  type="button"
                  data-awb-confirm
                  disabled={working || !companyId}
                  onClick={async () => {
                    const left = list.length - ticked.length;
                    if (
                      await confirmBox(
                        ticked.length === 0
                          ? `None of the ${list.length} orders is ticked: all of them go back to New.`
                          : `Move ${ticked.length} ${ticked.length === 1 ? "order" : "orders"} to Assigned to Delivery Companies${company ? ` (${company.name})` : ""}?` +
                              (left ? ` ${left} unticked ${left === 1 ? "order goes" : "orders go"} back to New.` : ""),
                        { title: "Confirm the upload", yes: "Yes, confirm", no: "Not yet" },
                      )
                    ) {
                      run(async () => {
                        const result = await confirmAwb(
                          ticked.map((order) => order.id),
                          companyId,
                        );
                        if (result?.error) return setError(result.error);
                        setSaid(result?.ok ?? null);
                        load();
                      });
                    }
                  }}
                  className="btn ml-auto px-5"
                >
                  {working ? "Saving…" : `Confirm ${ticked.length} as uploaded`}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
                  Close
                </button>
                <button
                  type="button"
                  data-awb-download
                  disabled={working || ticked.length === 0 || !companyId}
                  onClick={() =>
                    run(async () => {
                      const file = await exportAwb(
                        ticked.map((order) => order.id),
                        companyId,
                      );
                      if ("error" in file) return setError(file.error);
                      save(file.file, file.name);
                      setSaid(null);
                      // (The board's ticks have done their work.)
                      setAwbSelect(false);
                      load();
                    })
                  }
                  className="btn ml-auto px-5"
                >
                  <Download className="size-4" />{" "}
                  {working
                    ? "Working…"
                    : `Download ${format === "ridenow" ? "RideNow file" : "Excel"} for ${ticked.length} ${ticked.length === 1 ? "order" : "orders"}`}
                </button>
              </>
            )}
          </footer>
        </Modal>
      )}
    </>
  );
}

// The line above the board while an export waits to be confirmed.
export function AwbWaiting({ count }: { count: number }) {
  return (
    <button
      type="button"
      data-awb-banner
      onClick={openAwb}
      className="min-w-0 flex-1 cursor-pointer truncate rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-left text-xs font-semibold text-amber-950 hover:bg-amber-100 md:min-w-64"
    >
      Waiting for you to confirm that everything uploaded in the delivery system ({count}{" "}
      {count === 1 ? "order" : "orders"} exported). Click to confirm.
    </button>
  );
}
