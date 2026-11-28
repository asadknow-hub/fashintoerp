"use client";

import { confirmBox } from "@/components/ask";
import { BadgeCheck, FileUp, RefreshCw, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { acceptReceipt, deleteReceipt, recheckReceipt, setReceiptPaid } from "./actions";

// The box that takes the PDF a delivery company sent. The file is read by
// the system and opens as a statement "to check": nothing changes until it
// is accepted there.
export function UploadStatement({ companies }: { companies: { id: string; name: string }[] }) {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; id?: string } | null>(null);
  const [moving, startMove] = useTransition();
  // The company the statement is from: Turbo Dash when it is on the list.
  const usual =
    companies.find((company) => /turbo\s*dash/i.test(company.name))?.id ?? companies[0]?.id ?? "";

  return (
    <form
      data-upload-statement
      className="card flex flex-wrap items-end gap-3 p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || moving) return;
        const data = new FormData(event.currentTarget);
        setBusy(true);
        setError(null);
        try {
          const response = await fetch("/api/receipts", { method: "POST", body: data });
          const answer = (await response.json()) as { id?: string; error?: string };
          if (response.ok && answer.id) {
            const id = answer.id;
            if (file.current) file.current.value = "";
            startMove(() => {
              // The list of statements the browser holds is out of date now.
              router.refresh();
              router.push(`/accounts/receipts/${id}`);
            });
          } else {
            setError({ text: answer.error ?? "The file could not be read.", id: answer.id });
          }
        } catch {
          setError({ text: "The file could not be sent. Check your internet and try again." });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block min-w-64 flex-1">
        <span className="label">The statement they sent (PDF)</span>
        <input
          ref={file}
          type="file"
          name="file"
          required
          accept="application/pdf,.pdf"
          className="input cursor-pointer py-1 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-brand-100 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-brand"
        />
      </label>
      {companies.length > 1 ? (
        <label className="block">
          <span className="label">From</span>
          <select name="companyId" defaultValue={usual} className="input">
            {companies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="companyId" value={usual} />
      )}
      <button type="submit" disabled={busy || moving || companies.length === 0} className="btn">
        <FileUp className="size-4" /> {busy || moving ? "Reading…" : "Check statement"}
      </button>
      {companies.length === 0 && (
        <p className="w-full text-xs text-amber-800">
          Add the delivery company in Settings first.
        </p>
      )}
      {error && (
        <p role="alert" className="w-full text-sm font-semibold text-rose-700">
          {error.text}{" "}
          {error.id && (
            <Link href={`/accounts/receipts/${error.id}`} className="underline">
              Open it
            </Link>
          )}
        </p>
      )}
    </form>
  );
}

// What can be done with one statement: accept it (once), say its money has
// arrived, or take it out again.
export function ReceiptControls({
  id,
  invoiceNo,
  accepted,
  paid,
  toMark,
  toCorrect,
  toCheck,
}: {
  id: string;
  invoiceNo: string;
  accepted: boolean;
  paid: boolean;
  // How many orders accepting would mark, how many figures it would take
  // from the statement, and how many lines it would leave for a person.
  toMark: number;
  toCorrect: number;
  toCheck: number;
}) {
  const router = useRouter();
  const [working, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // What "Check again" found, said in words.
  const [said, setSaid] = useState<string | null>(null);
  const run = (action: () => Promise<{ error?: string; go?: string; ok?: string } | null>, say = false) =>
    start(async () => {
      const result = await action();
      setError(result?.error ?? null);
      setSaid(say ? (result?.ok ?? null) : null);
      if (result?.go) router.push(result.go);
    });
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2" data-receipt-controls>
      {/* After an order was created, linked or put right: read the statement
          against the orders once more. */}
      <button
        type="button"
        disabled={working}
        data-recheck
        title="Read the statement against your orders once more"
        onClick={() => run(() => recheckReceipt(id), true)}
        className="btn-secondary"
      >
        <RefreshCw className={"size-4 " + (working ? "animate-spin" : "")} /> Check again
      </button>
      {!accepted && (
        <button
          type="button"
          disabled={working}
          onClick={async () => {
            const parts = [
              toMark > 0 ? `${count(toMark, "order is", "orders are")} marked from it` : "",
              toCorrect > 0 ? `${count(toCorrect, "figure is", "figures are")} taken from it` : "",
              toCheck > 0 ? `${count(toCheck, "line stays", "lines stay")} for you to check` : "",
            ].filter(Boolean);
            if (
              await confirmBox(
                `Accept statement ${invoiceNo}?` +
                  (parts.length ? ` ${parts.join(", ")}.` : " Every line already matches.") +
                  " Its lines then count as settled.",
                { title: "Accept statement", yes: "Yes, accept it" },
              )
            ) {
              run(() => acceptReceipt(id));
            }
          }}
          className="btn"
        >
          <BadgeCheck className="size-4" /> {working ? "Working…" : "Accept"}
        </button>
      )}
      {accepted && (
        <button
          type="button"
          disabled={working}
          onClick={() => run(() => setReceiptPaid(id, !paid))}
          className={paid ? "btn-secondary" : "btn"}
        >
          {paid ? "Money not received after all" : "Money received"}
        </button>
      )}
      <button
        type="button"
        disabled={working}
        onClick={async () => {
          if (
            await confirmBox(
              accepted
                ? `Delete statement ${invoiceNo}? Its orders will show as owed again. What it marked on the orders stays.`
                : `Discard statement ${invoiceNo}? Nothing was changed by it.`,
              {
                title: accepted ? "Delete statement" : "Discard statement",
                yes: accepted ? "Delete" : "Discard",
                danger: true,
              },
            )
          ) {
            run(() => deleteReceipt(id));
          }
        }}
        className="btn-secondary text-rose-700"
      >
        <Trash2 className="size-4" /> {accepted ? "Delete" : "Discard"}
      </button>
      {error && (
        <p role="alert" className="w-full text-right text-sm font-semibold text-rose-700">
          {error}
        </p>
      )}
      {said && !error && (
        <p role="status" data-recheck-said className="w-full text-right text-sm font-semibold text-emerald-700">
          {said}
        </p>
      )}
    </div>
  );
}
