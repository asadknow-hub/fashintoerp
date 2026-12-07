"use client";

import { Check, Download, FileSpreadsheet, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { type AwbState, awbFileAgain, awbState, cancelAwb, confirmAwb, exportAwb } from "./awb-actions";

// What opens the pop-up from somewhere else on the page (the line that says
// an export is waiting to be confirmed).
const OPEN = "awb:open";
export const openAwb = () => window.dispatchEvent(new Event(OPEN));

// Hands a file that came back as text (base64) to the browser to save.
function save(file: string, name: string) {
  const bytes = Uint8Array.from(atob(file), (letter) => letter.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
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

// One order of the list, with its tick.
function Line({
  order,
  ticked,
  onTick,
  onOpen,
}: {
  order: Row;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onOpen: () => void;
}) {
  const blocked = order.problem !== null;
  return (
    <li data-awb-order={order.name} className={"flex items-start gap-3 px-3 py-2 " + (blocked ? "bg-stone-50" : "")}>
      <input
        type="checkbox"
        aria-label={`Order ${order.name}`}
        checked={ticked && !blocked}
        disabled={blocked}
        onChange={(event) => onTick(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#5b4fd9] disabled:cursor-default"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <Link
            href={`/orders/${order.id}`}
            onClick={onOpen}
            className="font-bold text-brand tabular-nums hover:underline"
          >
            {order.name}
          </Link>
          <span className="font-semibold">{order.customer}</span>
          <span className="text-xs text-stone-600">{order.place || "no area"}</span>
          <b className="ml-auto whitespace-nowrap tabular-nums">{order.cod}</b>
        </span>
        <span className="block truncate text-xs text-stone-600">{order.items || "—"}</span>
        {order.problem && (
          <span data-awb-problem className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-rose-700">
            <TriangleAlert className="size-3.5 shrink-0" /> Not in the file: {order.problem}
          </span>
        )}
      </span>
    </li>
  );
}

// "Export for AWB" on the Order Board: the New orders as the Excel sheet the
// delivery company's system takes in one upload, and, once that upload is
// done, the step that marks them "Created in delivery system".
export function ExportAwb({ waiting }: { waiting: number }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<AwbState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Orders unticked by hand, and the company chosen.
  const [off, setOff] = useState<Set<string>>(new Set());
  const [companyId, setCompanyId] = useState("");
  const [working, work] = useTransition();

  const load = () =>
    work(async () => {
      try {
        const next = await awbState();
        setState(next);
        setOff(new Set());
        setCompanyId((now) => next.waiting?.companyId ?? (now || next.companies[0]?.id || ""));
      } catch {
        setError("The orders could not be loaded. Check the connection and try again.");
      }
    });
  const show = () => {
    setOpen(true);
    setState(null);
    setError(null);
    setSaid(null);
    load();
  };
  useEffect(() => {
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
    // (show only uses setters and the loader, which do not change.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const step = state?.waiting ? 2 : 1;
  const list = state?.waiting ? state.waiting.orders : (state?.fresh ?? []);
  const ticked = list.filter((order) => !order.problem && !off.has(order.id));
  const tick = (id: string, on: boolean) =>
    setOff((now) => {
      const next = new Set(now);
      if (on) next.delete(id);
      else next.add(id);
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
              : "Step 1 of 2: download the New orders as the delivery company's Excel sheet"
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
                  untick any order that did not make it in, and confirm: the ticked ones become “Created in delivery
                  system”, the others go back to New for the next export.
                </span>
              </div>
            )}
            {state && !state.waiting && (
              <p className="text-xs text-stone-600">
                The file has one line for each ticked order, in the columns their system asks for. After the download,
                upload it in the delivery company&apos;s system, then come back here to confirm.
              </p>
            )}
            {state && state.companies.length > 1 && (
              <label className="block max-w-xs">
                <span className="label">Delivery company</span>
                <select
                  aria-label="Delivery company"
                  value={companyId}
                  onChange={(event) => setCompanyId(event.target.value)}
                  className="input"
                >
                  {state.companies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {state && list.length === 0 && !said && (
              <p className="py-6 text-center text-stone-600" data-awb-none>
                There are no New orders to export.
              </p>
            )}
            {state && list.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-stone-200">
                <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs">
                  <b data-awb-count>
                    {ticked.length} of {list.length} {list.length === 1 ? "order" : "orders"} ticked
                  </b>
                  <button
                    type="button"
                    onClick={() =>
                      setOff(ticked.length ? new Set(list.map((order) => order.id)) : new Set())
                    }
                    className="ml-auto cursor-pointer font-semibold text-brand hover:underline"
                  >
                    {ticked.length ? "Untick all" : "Tick all"}
                  </button>
                </div>
                <ul className="divide-y divide-stone-100">
                  {list.map((order) => (
                    <Line
                      key={order.id}
                      order={order}
                      ticked={!off.has(order.id)}
                      onTick={(on) => tick(order.id, on)}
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
                          : `Mark ${ticked.length} ${ticked.length === 1 ? "order" : "orders"} as Created in delivery system?` +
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
                  {working ? "Saving…" : `Confirm ${ticked.length} as Created in delivery system`}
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
                      load();
                    })
                  }
                  className="btn ml-auto px-5"
                >
                  <Download className="size-4" />{" "}
                  {working ? "Working…" : `Download Excel for ${ticked.length} ${ticked.length === 1 ? "order" : "orders"}`}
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
