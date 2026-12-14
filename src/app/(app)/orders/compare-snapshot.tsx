"use client";

import { ArrowRight, Check, FileSpreadsheet, LoaderCircle, Scale } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import type { GroupKey, SnapshotResult, SnapshotRow } from "@/lib/snapshot";
import { setOrderProgress } from "./actions";

const groups: Record<GroupKey, { title: string; hint: string; look: string }> = {
  have: {
    title: "They already have it",
    hint: "Still waiting to be picked up in your system, but the delivery company already holds it. Mark these Dispatched.",
    look: "bg-rose-100 text-rose-800",
  },
  notPicked: {
    title: "Not picked up yet",
    hint: "Dispatched in your system, but they say it is still to be picked up. Check where the parcel is.",
    look: "bg-rose-100 text-rose-800",
  },
  notInFile: {
    title: "Not in their file",
    hint: "With the delivery company according to your system, but their file has no such shipment.",
    look: "bg-amber-100 text-amber-900",
  },
  notOurs: {
    title: "Not in your system",
    hint: "Shipments in their file that no order of yours answers to.",
    look: "bg-amber-100 text-amber-900",
  },
  twice: {
    title: "Twice in their file",
    hint: "The same FO number more than once: it could be delivered, and charged, twice.",
    look: "bg-rose-100 text-rose-800",
  },
  cod: {
    title: "COD is different",
    hint: "The amount to collect is not the same on both sides. Tell them the right one before it is delivered.",
    look: "bg-amber-100 text-amber-900",
  },
  other: {
    title: "Other differences",
    hint: "The two sides say different things about these. Have a look at each.",
    look: "bg-stone-200 text-stone-800",
  },
};

// "Compare Snapshot" on the Order Board: upload the delivery company's Excel
// export of everything it holds for us, and see it next to the system: what
// was entered here on the left, what their file says on the right, with the
// orders the two disagree about first. An order they already have, but that
// still waits to be picked up here, is marked Dispatched in one click.
export function CompareSnapshot() {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<SnapshotResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reading, read] = useTransition();
  // Orders marked Dispatched from here, and those being marked.
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);

  const compare = (file: File) =>
    read(async () => {
      setError(null);
      setResult(null);
      setDone(new Set());
      setFailed({});
      setFileName(file.name);
      try {
        const body = new FormData();
        body.set("file", file);
        const response = await fetch("/api/snapshot", { method: "POST", body });
        const answer = await response.json();
        if (!response.ok || answer.error) setError(answer.error ?? "The file could not be compared.");
        else setResult(answer as SnapshotResult);
      } catch {
        setError("The file could not be sent. Check the connection and try again.");
      }
    });

  const dispatch = async (row: SnapshotRow) => {
    const send = row.dispatch;
    if (!send || done.has(row.key) || busy.has(row.key)) return;
    setBusy((now) => new Set(now).add(row.key));
    try {
      const form = new FormData();
      form.set("was", send.was);
      form.set("portal", "on");
      form.set("dispatched", "on");
      form.set("companyId", send.companyId);
      const answer = await setOrderProgress(send.orderId, null, form);
      if (answer?.error) setFailed((now) => ({ ...now, [row.key]: answer.error! }));
      else setDone((now) => new Set(now).add(row.key));
    } catch {
      setFailed((now) => ({ ...now, [row.key]: "Not saved. Check the connection and try again." }));
    } finally {
      setBusy((now) => {
        const next = new Set(now);
        next.delete(row.key);
        return next;
      });
    }
  };
  const fixable = (result?.groups.find((group) => group.key === "have")?.rows ?? []).filter(
    (row) => row.dispatch && !done.has(row.key),
  );
  const differences = result ? result.groups.reduce((sum, group) => sum + group.rows.length, 0) : 0;

  return (
    <>
      <button
        type="button"
        data-compare-snapshot
        onClick={() => setOpen(true)}
        className="btn-secondary shrink-0 whitespace-nowrap"
      >
        <Scale className="size-4" /> Compare Snapshot
      </button>
      {open && (
        <Modal
          title="Compare Snapshot"
          subtitle="Your orders next to the delivery company's own list of what it holds"
          onClose={() => setOpen(false)}
          wide="xl"
        >
          <div className="max-h-[72dvh] space-y-3 overflow-y-auto p-4 text-sm" data-snapshot>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-stone-300 bg-stone-50 px-3 py-2.5">
              <FileSpreadsheet className="size-5 shrink-0 text-emerald-700" />
              <span className="min-w-0 flex-1 text-xs text-stone-700">
                {fileName
                  ? `${fileName}${result ? ` · ${result.shipments} shipments` : ""}`
                  : "Download the export of all your shipments from the delivery company's system (Turbo Dash: Excel, RideNow: CSV), then choose it here. The file is only read, not kept."}
              </span>
              <input
                ref={input}
                type="file"
                accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                className="sr-only"
                aria-label="The delivery company's file"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) compare(file);
                  event.target.value = "";
                }}
              />
              <button type="button" disabled={reading} onClick={() => input.current?.click()} className="btn btn-sm">
                {reading ? "Comparing…" : fileName ? "Choose another file" : "Choose the file"}
              </button>
            </div>
            {reading && (
              <p className="flex items-center gap-2 py-4 text-stone-600">
                <LoaderCircle className="size-4 animate-spin" /> Reading the file and comparing…
              </p>
            )}
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}
            {result && (
              <p
                data-snapshot-summary
                className={
                  "rounded-xl px-3 py-2.5 font-semibold " +
                  (differences === 0 ? "bg-emerald-50 text-emerald-900" : "bg-brand-50 text-stone-900")
                }
              >
                {differences === 0
                  ? `Everything agrees: all ${result.agree} orders are at the same step on both sides.`
                  : `${result.agree} ${result.agree === 1 ? "order agrees" : "orders agree"}. ${differences} ${differences === 1 ? "line needs" : "lines need"} a look.`}
              </p>
            )}
            {result?.groups.map((group) => {
              const look = groups[group.key];
              return (
                <section key={group.key} data-snapshot-group={group.key} className="overflow-hidden rounded-xl border border-stone-200">
                  <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-stone-50 px-3 py-2">
                    <span className={"rounded-full px-2 py-0.5 text-[11px] font-bold " + look.look}>
                      {look.title} ({group.rows.length})
                    </span>
                    <span className="min-w-0 flex-1 text-xs text-stone-600">{look.hint}</span>
                    {group.key === "have" && fixable.length > 1 && (
                      <button
                        type="button"
                        data-dispatch-all
                        disabled={busy.size > 0}
                        onClick={async () => {
                          for (const row of fixable) await dispatch(row);
                        }}
                        className="btn btn-sm whitespace-nowrap"
                      >
                        Mark all {fixable.length} Dispatched
                      </button>
                    )}
                  </header>
                  <div className="grid grid-cols-2 gap-px border-b border-stone-200 bg-stone-200 text-[11px] font-bold tracking-wide text-stone-500 uppercase max-md:hidden">
                    <span className="bg-white px-3 py-1.5">Your system</span>
                    <span className="bg-white px-3 py-1.5">Their file</span>
                  </div>
                  <ul className="divide-y divide-stone-100">
                    {group.rows.map((row) => (
                      <li key={row.key} data-snapshot-row={row.ours?.name ?? row.theirs[0]?.ref} className="px-3 py-2">
                        <div className="grid gap-x-4 gap-y-1 md:grid-cols-2">
                          <div data-ours>
                            {row.ours ? (
                              <>
                                <Link
                                  href={`/orders/${row.ours.id}`}
                                  onClick={() => setOpen(false)}
                                  className="font-bold text-brand tabular-nums hover:underline"
                                >
                                  {row.ours.name}
                                </Link>{" "}
                                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700">
                                  {done.has(row.key) ? "Dispatched" : row.ours.status}
                                </span>
                                <span className="block text-xs text-stone-600">
                                  {row.ours.customer} • {row.ours.cod === "Paid" ? "Paid" : `COD: ${row.ours.cod}`}
                                  {row.ours.company ? ` • ${row.ours.company}` : ""}
                                </span>
                              </>
                            ) : (
                              <span className="text-xs text-stone-500">Nothing in your system</span>
                            )}
                          </div>
                          <div data-theirs>
                            {row.theirs.length === 0 ? (
                              <span className="text-xs text-stone-500">Nothing in their file</span>
                            ) : (
                              row.theirs.map((one) => (
                                <span key={one.tracking + one.status} className="block">
                                  <b className="tabular-nums">{one.ref}</b>{" "}
                                  <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                                    {one.status}
                                  </span>
                                  <span className="block text-xs text-stone-600">
                                    {[one.name, `COD: ${one.cod}`, one.tracking, one.day].filter(Boolean).join(" • ")}
                                  </span>
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 text-xs text-stone-700" data-snapshot-note>
                            {row.notes.join(" ")}
                          </span>
                          {row.dispatch &&
                            (done.has(row.key) ? (
                              <span data-dispatched className="flex items-center gap-1 text-xs font-bold text-emerald-700">
                                <Check className="size-4" /> Marked Dispatched
                              </span>
                            ) : (
                              <button
                                type="button"
                                data-mark-dispatched
                                disabled={busy.has(row.key)}
                                onClick={() => dispatch(row)}
                                className="btn-secondary btn-sm whitespace-nowrap"
                              >
                                {busy.has(row.key) ? (
                                  <LoaderCircle className="size-3.5 animate-spin" />
                                ) : (
                                  <ArrowRight className="size-3.5" />
                                )}{" "}
                                Mark Dispatched
                              </button>
                            ))}
                        </div>
                        {failed[row.key] && (
                          <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
                            {failed[row.key]}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <footer className="flex items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <span className="min-w-0 flex-1 text-xs text-stone-500">
              Deliveries, returns and cancellations are not changed from here: the delivery
              company&apos;s statement does that.
            </span>
            <button type="button" onClick={() => setOpen(false)} className="btn px-5">
              Close
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
