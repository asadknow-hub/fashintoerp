"use client";

import { Check, FileSpreadsheet, LoaderCircle, Upload } from "lucide-react";
import { type ReactNode, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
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
  details: { title: "Details put right", look: "bg-violet-100 text-violet-800" },
};

const noteLooks: Record<NoteKey, { title: string; hint: string }> = {
  conflict: {
    title: "The two sides disagree",
    hint: "Not changed. Mark each one as what is right, or ignore it.",
  },
  notPicked: {
    title: "Not picked up yet",
    hint: "Dispatched in your system, but they say it is still to be picked up. Not changed.",
  },
  ownRider: {
    title: "With your own rider",
    hint: "These went out with your own rider, and the delivery company has them too. Not changed.",
  },
  twice: {
    title: "Twice in their file",
    hint: "More than one parcel for the same FO number: it could be delivered, and charged, twice.",
  },
  cod: {
    title: "Different COD",
    hint: "They would collect another amount from the customer than your order says.",
  },
  pickup: {
    title: "Coming back from the customer",
    hint: "They have a return pick-up for an order that is simply Delivered in your system.",
  },
  notInFile: {
    title: "Not in their file",
    hint: "With them in your system, but this file has no such shipment. (A file of only some days leaves older orders out.) Not changed.",
  },
  notOurs: {
    title: "Not in your system",
    hint: "Shipments in their file that no order of yours answers to.",
  },
};

type Answer = StatusPlan & { companyId: string };
// What is asked of the file: read it, bring the orders up to date with it,
// or one button on one of its lines.
type Ask =
  | { type: "read" }
  | { type: "apply" }
  | { type: "fix"; line: PlanLine }
  | { type: "ignore"; line: PlanLine }
  | { type: "unignore"; line: PlanLine };

const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

// "Update from File", on the order board and the Delivery Status page: the
// one place a delivery company's file goes. Their own export is chosen (it
// says itself whose it is); the pop-up first says what it would do to the
// orders,
// and "Update the orders" then does it, everywhere in the system. A line
// the two sides disagree about has its own buttons: "Mark as …" puts the
// order where their file has it, "Ignore" stops listing it. The file is
// read and thrown away.
export function UploadStatus({
  companies,
  quiet = false,
}: {
  companies: { id: string; name: string }[];
  // Among the board's other tools, the button is not the main one.
  quiet?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The company picked by hand ("" = work it out from the file). The one a
  // file was worked out to be from is in the plan, and is not carried over
  // to the next file.
  const onlyCompany = companies.length === 1 ? companies[0].id : "";
  const [companyId, setCompanyId] = useState(onlyCompany);
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const [doing, setDoing] = useState<Ask["type"]>("read");
  // What the last button did, in words.
  const [said, setSaid] = useState<string | null>(null);

  const send = (chosen: File, company: string, ask: Ask) =>
    work(async () => {
      setError(null);
      setSaid(null);
      setDoing(ask.type);
      if (ask.type === "read") setPlan(null);
      // (Said here: a file this big never reaches the server at all.)
      if (chosen.size > 4 * 1024 * 1024) {
        setError("That file is too big to be the delivery company's export (over 4 MB).");
        return;
      }
      try {
        const body = new FormData();
        body.set("file", chosen);
        if (company) body.set("companyId", company);
        if (ask.type === "apply") {
          body.set("apply", "1");
          if (plan?.stamp) body.set("stamp", plan.stamp);
        }
        if (ask.type === "fix") {
          body.set("fix", ask.line.orderId ?? "");
          body.set("to", ask.line.fix ?? "");
        }
        if (ask.type === "ignore" || ask.type === "unignore") body.set(ask.type, ask.line.key ?? "");
        const response = await fetch("/api/delivery-status", { method: "POST", body });
        const answer = await response.json().catch(() => null);
        if (!response.ok || !answer || answer.error) {
          setError(
            answer?.error ??
              (ask.type === "read"
                ? "The file could not be read."
                : "That could not be done. Nothing was changed: choose the file again and have another look."),
          );
          return;
        }
        const now = answer as Answer;
        if (now.behind) {
          setPlan({ ...now, behind: false });
          setError(
            "Some orders were changed by someone else since this file was read. Nothing was updated: this is how it stands now. Check it, then update again.",
          );
          return;
        }
        // After the orders were brought up to date, a button on a line only
        // changes the lines that need a look.
        setPlan((before) =>
          before?.applied && ask.type !== "read" && ask.type !== "apply"
            ? { ...before, notes: now.notes, ignored: now.ignored }
            : now,
        );
        if (ask.type === "fix" && ask.line.fix) {
          setSaid(
            ask.line.fix === "details"
              ? `${ask.line.order} is now under ${now.company}.`
              : `${ask.line.order} is now ${moveLooks[ask.line.fix].title}.`,
          );
        }
        if (ask.type === "ignore") setSaid(`${ask.line.order} is ignored. It will not be listed again.`);
        if (ask.type === "unignore") setSaid(`${ask.line.order} is listed again.`);
        // The orders changed: every page is put together again.
        if (ask.type === "apply" || ask.type === "fix") await ordersBroughtUpToDate();
      } catch {
        setError("The file could not be sent. Check the connection and try again.");
      }
    });

  // "Mark as …": asked first, since it changes the order.
  const fix = async (line: PlanLine) => {
    if (!file || !plan || !line.fix) return;
    if (line.fix === "details") {
      const move = await confirmBox(
        `Put ${line.order} under ${plan.company}?\n${plan.company} says “${line.their}”. Its delivery and its money then count as ${plan.company}'s in the reports.`,
        { title: `Put under ${plan.company}`, yes: `Put under ${plan.company}` },
      );
      if (move) send(file, plan.companyId, { type: "fix", line });
      return;
    }
    const title = moveLooks[line.fix].title;
    const more =
      line.was === "Cancelled"
        ? " The order is opened again, and pieces put back into stock for it are taken out again."
        : line.fix === "cancelled" || line.fix === "opened" || line.fix === "returned"
          ? " The order is cancelled, and its pieces are awaited back."
          : "";
    const sure = await confirmBox(
      `Mark ${line.order} as ${title}?\nYou have it as ${line.was}. ${plan.company} says “${line.their}”.${more}`,
      { title: `Mark as ${title}`, yes: `Mark as ${title}` },
    );
    if (sure) send(file, plan.companyId, { type: "fix", line });
  };
  const buttons = (line: PlanLine) =>
    line.key && file && plan ? (
      <>
        {line.fix && (
          <button
            type="button"
            data-upload-fix={line.fix}
            disabled={working}
            onClick={() => fix(line)}
            className="btn-secondary btn-sm border-brand-200 text-brand-700"
          >
            {line.fix === "details" ? `Put under ${plan.company}` : `Mark as ${moveLooks[line.fix].title}`}
          </button>
        )}
        <button
          type="button"
          data-upload-ignore
          disabled={working}
          onClick={() => send(file, plan.companyId, { type: "ignore", line })}
          className="btn-secondary btn-sm"
        >
          Ignore
        </button>
      </>
    ) : null;

  const close = () => {
    // Not while the orders are being changed: that can't be called off.
    if (working && doing !== "read") return;
    setOpen(false);
    setCompanyId(onlyCompany);
    setFile(null);
    setPlan(null);
    setError(null);
    setSaid(null);
  };
  const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const lookAt = plan ? plan.notes.reduce((sum, group) => sum + group.lines.length, 0) : 0;

  return (
    <>
      <button
        type="button"
        data-upload-status
        onClick={() => setOpen(true)}
        className={(quiet ? "btn-secondary" : "btn") + " shrink-0 whitespace-nowrap"}
      >
        <Upload className="size-4" /> Update from File
      </button>
      {open && (
        <Modal
          title="Update orders from the delivery company's file"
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
                  value={companyId || plan?.companyId || ""}
                  disabled={working || plan?.applied}
                  onChange={(event) => {
                    setCompanyId(event.target.value);
                    if (file && !plan?.applied) send(file, event.target.value, { type: "read" });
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
                    : "Download the export of all your shipments from the delivery company's system (Turbo Dash: Excel, RideNow: CSV), then choose it here. The file is only read, not kept."}
                </span>
                <input
                  ref={input}
                  type="file"
                  accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                  className="sr-only"
                  aria-label="The delivery company's file"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    if (chosen) {
                      setFile(chosen);
                      send(chosen, companyId, { type: "read" });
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
                    {file ? "Choose another file" : "Choose the file"}
                  </button>
                )}
              </div>
            </div>

            {working && (
              <p className="flex items-center gap-2 py-3 text-stone-600">
                <LoaderCircle className="size-4 animate-spin" />
                {doing === "apply" ? "Updating the orders…" : doing === "read" ? "Reading the file…" : "Saving…"}
              </p>
            )}
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}

            {said && !working && (
              <p role="status" data-upload-said className="flex items-center gap-1.5 font-semibold text-emerald-800">
                <Check className="size-4" /> {said}
              </p>
            )}

            {plan?.warning && !plan.applied && (
              <p role="alert" data-upload-warning className="rounded-xl bg-amber-50 px-3 py-2.5 font-semibold text-amber-900">
                {plan.warning}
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
                title={
                  group.key === "details"
                    ? `${plan.applied ? "Details put right" : "Details to put right"} (${group.lines.length})`
                    : `${plan.applied ? "Now" : "Will be"}: ${moveLooks[group.key].title} (${group.lines.length})`
                }
                hint={
                  group.key === "details"
                    ? "Already at the right step, but the delivery company, the day or the charge was missing or wrong, so the reports were too."
                    : undefined
                }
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
                actions={buttons}
              />
            ))}
            {plan && plan.ignored.length > 0 && (
              <Group
                name="ignored"
                title={`Ignored (${plan.ignored.length})`}
                hint="You chose to ignore these. They are not counted, and stay ignored on the next upload."
                look="bg-stone-200 text-stone-700"
                lines={plan.ignored}
                actions={(line) =>
                  file && (
                    <button
                      type="button"
                      data-upload-unignore
                      disabled={working}
                      onClick={() => send(file, plan.companyId, { type: "unignore", line })}
                      className="btn-secondary btn-sm"
                    >
                      Stop ignoring
                    </button>
                  )
                }
              />
            )}
          </div>
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            {plan && !plan.applied && plan.changed > 0 && (
              <p className="mr-auto text-xs text-stone-600">
                Nothing has been changed yet. Each order&apos;s history will say it came from this file.
              </p>
            )}
            <button
              type="button"
              onClick={close}
              disabled={working && doing !== "read"}
              className="btn-secondary"
            >
              {plan?.applied ? "Close" : "Cancel"}
            </button>
            {plan && !plan.applied && file && (
              <button
                type="button"
                data-upload-apply
                disabled={working}
                onClick={() => send(file, plan.companyId, { type: "apply" })}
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
  actions,
}: {
  name: string;
  title: string;
  hint?: string;
  look: string;
  lines: PlanLine[];
  // The buttons on the right of a line.
  actions?: (line: PlanLine) => ReactNode;
}) {
  return (
    <section data-upload-group={name} className="overflow-hidden rounded-xl border border-stone-200">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-stone-50 px-3 py-2">
        <span className={"rounded-full px-2 py-0.5 text-[11px] font-bold " + look}>{title}</span>
        {hint && <span className="min-w-0 flex-1 text-xs text-stone-600">{hint}</span>}
      </header>
      <ul className="max-h-72 divide-y divide-stone-100 overflow-y-auto">
        {lines.map((line, index) => {
          const buttons = actions?.(line);
          return (
            <li
              key={line.order + index}
              data-upload-line={line.order}
              className="flex flex-col gap-1.5 px-3 py-1.5 text-xs md:flex-row md:items-center md:gap-3"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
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
              </div>
              {buttons && <div className="flex shrink-0 flex-wrap gap-1.5">{buttons}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
