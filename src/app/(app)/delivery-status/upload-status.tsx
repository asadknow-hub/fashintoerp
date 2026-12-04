"use client";

import { Check, FileSpreadsheet, LoaderCircle, Upload } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import type { NoteKey, PlanLine, StatusMove, StatusPlan } from "@/lib/delivery-stages";
import { ordersBroughtUpToDate } from "./actions";

const moveLooks: Record<StatusMove, { title: string; look: string }> = {
  portal: { title: "Created in delivery system", look: "bg-brand-100 text-brand-700" },
  dispatched: { title: "Dispatched", look: "bg-sky-100 text-sky-800" },
  delivered: { title: "Delivered", look: "bg-emerald-100 text-emerald-800" },
  cancelled: { title: "Cancelled", look: "bg-stone-200 text-stone-800" },
  opened: { title: "Open and cancel", look: "bg-rose-100 text-rose-800" },
  returned: { title: "Return", look: "bg-amber-100 text-amber-900" },
};

const noteLooks: Record<NoteKey, { title: string; hint: string }> = {
  conflict: {
    title: "The two sides disagree",
    hint: "Not changed. Open each one and decide what is right.",
  },
  notPicked: {
    title: "Not picked up yet",
    hint: "Dispatched in your system, but they say it is still to be picked up. Not changed.",
  },
  twice: {
    title: "Twice in their file",
    hint: "The same FO number more than once: it could be delivered, and charged, twice.",
  },
  notOurs: {
    title: "Not in your system",
    hint: "Shipments in their file that no order of yours answers to.",
  },
};

type Answer = StatusPlan & { companyId: string };

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

// "Upload Excel" on the Delivery Status page. The delivery company's own
// export is chosen; the pop-up first says what it would do to the orders,
// and "Update the orders" then does it, everywhere in the system. The file
// is read and thrown away.
export function UploadStatus({ companies }: { companies: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useState(companies.length === 1 ? companies[0].id : "");
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const send = (chosen: File, company: string, apply: boolean) =>
    work(async () => {
      setError(null);
      if (!apply) setPlan(null);
      try {
        const body = new FormData();
        body.set("file", chosen);
        if (company) body.set("companyId", company);
        if (apply) body.set("apply", "1");
        const response = await fetch("/api/delivery-status", { method: "POST", body });
        const answer = await response.json();
        if (!response.ok || answer.error) {
          setError(answer.error ?? "The file could not be read.");
          return;
        }
        setPlan(answer as Answer);
        setCompanyId((answer as Answer).companyId);
        // The orders changed: every page is put together again.
        if (apply) await ordersBroughtUpToDate();
      } catch {
        setError("The file could not be sent. Check the connection and try again.");
      }
    });

  const close = () => {
    setOpen(false);
    setFile(null);
    setPlan(null);
    setError(null);
  };
  const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const lookAt = plan ? plan.notes.reduce((sum, group) => sum + group.lines.length, 0) : 0;

  return (
    <>
      <button type="button" data-upload-status onClick={() => setOpen(true)} className="btn shrink-0 whitespace-nowrap">
        <Upload className="size-4" /> Upload Excel
      </button>
      {open && (
        <Modal
          title="Upload the delivery company's Excel"
          subtitle="Brings every order up to date with what the delivery company says"
          onClose={close}
          wide="xl"
        >
          <div className="max-h-[72dvh] space-y-3 overflow-y-auto p-4 text-sm" data-status-upload>
            <div className="grid items-end gap-3 md:grid-cols-[14rem_minmax(0,1fr)]">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-stone-700">Delivery company</span>
                <select
                  aria-label="Delivery company"
                  value={companyId}
                  disabled={working || plan?.applied}
                  onChange={(event) => {
                    setCompanyId(event.target.value);
                    if (file && !plan?.applied) send(file, event.target.value, false);
                  }}
                  className="input w-full"
                >
                  {companies.length !== 1 && <option value="">Work it out from the file</option>}
                  {companies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-stone-300 bg-stone-50 px-3 py-2.5">
                <FileSpreadsheet className="size-5 shrink-0 text-emerald-700" />
                <span className="min-w-0 flex-1 text-xs text-stone-700" data-upload-file>
                  {file
                    ? plan
                      ? (
                          <>
                            <b className="mr-1.5 rounded-full bg-brand-100 px-2 py-0.5 text-brand-700" data-upload-company>
                              {plan.company}
                            </b>
                            {file.name} · {plan.shipments} shipments
                          </>
                        )
                      : file.name
                    : "Download the Excel export of all your shipments from the delivery company's system, then choose it here. The file is only read, not kept."}
                </span>
                <input
                  ref={input}
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  aria-label="The delivery company's Excel file"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    if (chosen) {
                      setFile(chosen);
                      send(chosen, companyId, false);
                    }
                    event.target.value = "";
                  }}
                />
                {!plan?.applied && (
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => input.current?.click()}
                    className={file ? "btn-secondary btn-sm" : "btn btn-sm"}
                  >
                    {file ? "Choose another file" : "Choose the Excel file"}
                  </button>
                )}
              </div>
            </div>

            {working && (
              <p className="flex items-center gap-2 py-3 text-stone-600">
                <LoaderCircle className="size-4 animate-spin" />
                {plan && !plan.applied ? "Updating the orders…" : "Reading the file…"}
              </p>
            )}
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}

            {plan && (
              <p
                data-upload-summary
                className={
                  "rounded-xl px-3 py-2.5 font-semibold " +
                  (plan.applied ? "bg-emerald-50 text-emerald-900" : "bg-brand-50 text-stone-900")
                }
              >
                {plan.applied ? (
                  <>
                    <Check className="mr-1 inline size-4" />
                    Done. {plan.changed === 0 ? "No order needed changing" : `${few(plan.changed, "order was", "orders were")} brought up to date`}
                    {plan.same > 0 ? `; ${few(plan.same, "was", "were")} already right` : ""}.
                  </>
                ) : (
                  <>
                    {few(plan.matched, "order", "orders")} of yours in this file.{" "}
                    {plan.changed === 0
                      ? "None needs changing"
                      : `${few(plan.changed, "order", "orders")} will be brought up to date`}
                    {plan.same > 0 ? `; ${few(plan.same, "is", "are")} already right` : ""}.
                    {lookAt > 0 ? ` ${few(lookAt, "line needs", "lines need")} a look.` : ""}
                  </>
                )}
              </p>
            )}

            {plan?.moves.map((group) => (
              <Group
                key={group.key}
                name={group.key}
                title={`${plan.applied ? "Now" : "Will be"}: ${moveLooks[group.key].title} (${group.lines.length})`}
                look={moveLooks[group.key].look}
                lines={group.lines}
              />
            ))}
            {plan?.notes.map((group) => (
              <Group
                key={group.key}
                name={group.key}
                title={`${noteLooks[group.key].title} (${group.lines.length})`}
                hint={noteLooks[group.key].hint}
                look="bg-amber-100 text-amber-900"
                lines={group.lines}
              />
            ))}
          </div>
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            {plan && !plan.applied && plan.changed > 0 && (
              <p className="mr-auto text-xs text-stone-600">
                Nothing has been changed yet. Each order&apos;s history will say it came from this file.
              </p>
            )}
            <button type="button" onClick={close} className="btn-secondary">
              {plan?.applied ? "Close" : "Cancel"}
            </button>
            {plan && !plan.applied && file && (
              <button
                type="button"
                data-upload-apply
                disabled={working}
                onClick={() => send(file, plan.companyId, true)}
                className="btn"
              >
                {plan.changed > 0 ? `Update ${few(plan.changed, "order", "orders")}` : "Save what they say"}
              </button>
            )}
          </footer>
        </Modal>
      )}
    </>
  );
}

function Group({
  name,
  title,
  hint,
  look,
  lines,
}: {
  name: string;
  title: string;
  hint?: string;
  look: string;
  lines: PlanLine[];
}) {
  return (
    <section data-upload-group={name} className="overflow-hidden rounded-xl border border-stone-200">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-stone-50 px-3 py-2">
        <span className={"rounded-full px-2 py-0.5 text-[11px] font-bold " + look}>{title}</span>
        {hint && <span className="min-w-0 flex-1 text-xs text-stone-600">{hint}</span>}
      </header>
      <ul className="max-h-56 divide-y divide-stone-100 overflow-y-auto">
        {lines.map((line, index) => (
          <li
            key={line.order + index}
            data-upload-line={line.order}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-1.5 text-xs"
          >
            {line.orderId ? (
              <Link href={`/orders/${line.orderId}`} target="_blank" className="font-bold text-brand hover:underline">
                {line.order}
              </Link>
            ) : (
              <b>{line.order}</b>
            )}
            <span className="text-stone-600">{line.customer}</span>
            <span className="text-stone-500">
              {line.orderId ? `${line.was} → ` : ""}“{line.their}”{line.day ? ` · ${dayWords(line.day)}` : ""}
            </span>
            {line.note && <span className="basis-full text-amber-800">{line.note}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
