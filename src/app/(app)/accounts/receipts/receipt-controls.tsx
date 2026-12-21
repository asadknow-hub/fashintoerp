"use client";

import { confirmBox } from "@/components/ask";
import {
  BadgeCheck,
  Banknote,
  CalendarCheck,
  Ellipsis,
  FileSearch,
  FileText,
  ImageUp,
  Info,
  Landmark,
  RefreshCw,
  Trash2,
  Undo2,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { storeFile } from "@/components/media-manager";
import { Modal } from "@/components/modal";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, type MediaMode } from "@/lib/media-rules";
import { plainNumber } from "@/lib/format";
import { methodLabel as methodName } from "@/lib/salary";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { acceptReceipt, deleteReceipt, recheckReceipt, setReceiptPaid } from "./actions";

// What is recorded about a statement's money once it has arrived.
export type Payment = { day: string | null; method: "bank" | "cash" | null; proofUrl: string | null   // How much came in, when it was recorded.
  amount?: string | null;
  // Who has the money (the name stays when the person has left).
  holderId?: string | null;
  holder?: string | null;
};
export type Person = { id: string; name: string };

// The box that takes the statement a delivery company sent (a PDF, or
// RideNow's Excel sheet). The file is read by the system and opens as a
// statement "to check": nothing changes until it is accepted there.
export function UploadStatement({ companies }: { companies: { id: string; name: string }[] }) {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; id?: string } | null>(null);
  const [moving, startMove] = useTransition();
  // The company the statement is from: Turbo Dash when it is on the list.
  const usual =
    companies.find((company) => /turbo\s*dash/i.test(company.name))?.id ?? companies[0]?.id ?? "";

  const [picked, setPicked] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  // Who it is from. An Excel sheet is RideNow's, a PDF is not: choosing the
  // file chooses the company with it (it can still be changed by hand).
  const [from, setFrom] = useState(usual);
  const rideNow = companies.find((company) => /ride[^a-z0-9]*now/i.test(company.name))?.id;
  const chose = (name: string | undefined) => {
    setPicked(name ?? null);
    if (!name) return;
    const sheet = /\.xlsx$/i.test(name);
    if (sheet && rideNow) setFrom(rideNow);
    else if (!sheet && from === rideNow) setFrom(usual === rideNow ? (companies.find((one) => one.id !== rideNow)?.id ?? usual) : usual);
  };

  return (
    <form
      data-upload-statement
      className="grid items-end gap-x-4 gap-y-3 md:grid-cols-[minmax(0,1fr)_14rem_auto]"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || moving) return;
        const data = new FormData(event.currentTarget);
        // (Said here: a file this big never reaches the server at all.)
        const chosen = data.get("file");
        if (chosen instanceof File && chosen.size > 4 * 1024 * 1024) {
          setError({ text: "That file is too big to be a statement (over 4 MB)." });
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const response = await fetch("/api/receipts", { method: "POST", body: data });
          const answer = (await response.json()) as { id?: string; error?: string };
          if (response.ok && answer.id) {
            const id = answer.id;
            if (file.current) file.current.value = "";
            setPicked(null);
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
      <div className="block min-w-0">
        <span className="label">Upload Statement (PDF or Excel)</span>
        {/* The whole strip is the file box: click it, or drop the file on it. */}
        <label
          data-drop
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            const dropped = event.dataTransfer.files;
            if (!dropped.length || !file.current) return;
            file.current.files = dropped;
            chose(dropped[0].name);
          }}
          className={
            "flex h-10 cursor-pointer items-center gap-2.5 rounded-lg border px-3 text-sm " +
            (over ? "border-brand bg-brand-50" : "border-stone-200 bg-stone-100/70 hover:border-brand-300")
          }
        >
          <FileText className="size-4 shrink-0 text-brand" />
          {picked ? (
            <span className="min-w-0 truncate font-semibold text-stone-900">{picked}</span>
          ) : (
            <span className="min-w-0 truncate text-stone-600">
              <b className="font-semibold text-brand">Choose file</b> or drag and drop
            </span>
          )}
          <input
            ref={file}
            type="file"
            name="file"
            required
            accept="application/pdf,.pdf,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="The statement they sent (PDF or Excel)"
            onChange={(event) => chose(event.target.files?.[0]?.name)}
            className="sr-only"
          />
        </label>
      </div>
      {companies.length > 0 ? (
        <label className="block">
          <span className="label">From</span>
          <select name="companyId" value={from} onChange={(event) => setFrom(event.target.value)} className="input h-10">
            {companies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="companyId" value={from} />
      )}
      <button
        type="submit"
        disabled={busy || moving || companies.length === 0}
        className="btn h-10 px-8 max-md:w-full"
      >
        <FileSearch className="size-4" /> {busy || moving ? "Reading…" : "Upload Statement"}
      </button>
      <p className="flex items-start gap-1.5 text-xs text-stone-500 md:col-span-3">
        <Info className="mt-px size-3.5 shrink-0" />
        Upload the file exactly as they sent it (Turbo Dash: PDF, RideNow: Excel). It will be read line by line and matched against
        your orders; nothing changes until you accept it.
      </p>
      {companies.length === 0 && (
        <p className="text-xs text-amber-800 md:col-span-3">Add the delivery company in Settings first.</p>
      )}
      {error && (
        <p role="alert" className="text-sm font-semibold text-rose-700 md:col-span-3">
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

// "Money received": the day it came in, how, and a picture that proves it.
export function MoneyReceived({
  id,
  invoiceNo,
  total,
  today,
  mode,
  payment,
  people,
  onClose,
}: {
  id: string;
  invoiceNo: string;
  // The statement's net total, written out ("AED 1,268.00").
  total: string;
  today: string;
  // Where files go: "off" when storage is not connected (no proof then).
  mode: MediaMode;
  // What is recorded already, when this is a correction.
  payment: Payment | null;
  // Who can have the money.
  people: Person[];
  onClose: () => void;
}) {
  const [day, setDay] = useState(payment?.day ?? today);
  const [method, setMethod] = useState<"bank" | "cash">(payment?.method ?? "bank");
  // What the statement says they pay, as a plain number; the amount that
  // came in starts as that.
  const stated = total.replace(/[^\d.]/g, "");
  const [amount, setAmount] = useState(payment?.amount ?? stated);
  const gap = Number(stated) - Number(plainNumber(amount));
  // Someone who has left is not in the list any more: they are shown by name.
  const LEFT = "left";
  const listed = people.some((one) => one.id === payment?.holderId);
  const hadIt = listed ? payment!.holderId! : payment?.holder ? LEFT : "";
  const [holder, setHolder] = useState(hadIt);
  const [proof, setProof] = useState<File | null>(null);
  // The proof saved before is kept unless it is taken away or replaced.
  const [keep, setKeep] = useState(!!payment?.proofUrl);
  const [error, setError] = useState<string | null>(null);
  const [working, start] = useTransition();
  const [sent, setSent] = useState(0);
  // The picture chosen, shown before it is sent.
  const shown = useMemo(() => (proof ? URL.createObjectURL(proof) : null), [proof]);
  useEffect(
    () => () => {
      if (shown) URL.revokeObjectURL(shown);
    },
    [shown],
  );
  const tile = (value: "bank" | "cash", Icon: typeof Landmark) => (
    <label
      className={
        "flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold " +
        (method === value ? "border-brand bg-brand-50 text-brand" : "border-stone-200 bg-white")
      }
    >
      <input
        type="radio"
        name="method"
        value={value}
        checked={method === value}
        onChange={() => setMethod(value)}
        className="sr-only"
      />
      <Icon className="size-4" /> {methodName[value]}
    </label>
  );

  return (
    <Modal
      title={payment ? `Payment of ${invoiceNo}` : `Money received for ${invoiceNo}`}
      subtitle={`${total} from the delivery company`}
      onClose={onClose}
    >
      <form
        data-money-received
        onSubmit={(event) => {
          event.preventDefault();
          if (working) return;
          setError(null);
          start(async () => {
            try {
              let proofUrl: string | null | undefined = keep ? undefined : null;
              if (proof) {
                if (!IMAGE_TYPES.includes(proof.type)) {
                  return setError("The proof has to be a picture (a photo or a screenshot).");
                }
                if (proof.size > MAX_IMAGE_BYTES) return setError("That picture is too big (10 MB at most).");
                proofUrl = await storeFile(mode, "receipts", proof, setSent);
              }
              const result = await setReceiptPaid(id, true, {
                day,
                method,
                proofUrl,
                amount,
                holder: holder === hadIt ? undefined : holder,
              });
              if (result?.error) setError(result.error);
              else onClose();
            } catch (problem) {
              setError(problem instanceof Error ? problem.message : "The picture could not be sent.");
            }
          });
        }}
      >
        <div className="space-y-3 p-4 text-sm">
          <label className="block">
            <span className="label">Money received on</span>
            <input
              type="date"
              name="day"
              required
              value={day}
              max={today}
              onChange={(event) => setDay(event.target.value)}
              className="input"
            />
          </label>
          <label className="block">
            <span className="label">Amount received (AED)</span>
            <input
              name="amount"
              aria-label="Amount received"
              inputMode="decimal"
              required
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="input tabular-nums"
            />
            {Number.isFinite(gap) && Math.abs(gap) > 0.005 ? (
              <span
                data-amount-gap
                className={"mt-1 block text-xs font-semibold " + (gap > 0 ? "text-rose-700" : "text-stone-600")}
              >
                {gap > 0
                  ? `That is AED ${gap.toFixed(2)} less than the statement's ${total}. It will be shown as short.`
                  : `That is AED ${(-gap).toFixed(2)} more than the statement's ${total}.`}
              </span>
            ) : (
              <span className="mt-1 block text-xs text-stone-500">
                The statement says {total}. Change it if a different amount came in.
              </span>
            )}
          </label>
          <div>
            <span className="label">Payment method</span>
            <div className="grid grid-cols-2 gap-2">
              {tile("bank", Landmark)}
              {tile("cash", Banknote)}
            </div>
          </div>
          <label className="block">
            <span className="label">Who has the money</span>
            <select name="holder" value={holder} onChange={(event) => setHolder(event.target.value)} className="input">
              <option value="">Not said yet</option>
              {hadIt === LEFT && <option value={LEFT}>{payment!.holder}</option>}
              {people.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <span className="label">Receipt proof (optional)</span>
            {mode === "off" ? (
              <p className="text-xs text-stone-500">
                File storage is not connected, so a picture can&apos;t be added.
              </p>
            ) : (
              <div className="flex items-center gap-3">
                {(shown || (keep && payment?.proofUrl)) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={shown ?? payment!.proofUrl!}
                    alt="Receipt proof"
                    className="size-14 shrink-0 rounded-lg border border-stone-200 object-cover"
                  />
                )}
                <label className="btn-secondary cursor-pointer">
                  <ImageUp className="size-4" />
                  {shown || (keep && payment?.proofUrl) ? "Change picture" : "Add a picture"}
                  <input
                    type="file"
                    accept={IMAGE_TYPES.join(",")}
                    aria-label="Receipt proof"
                    onChange={(event) => {
                      const chosen = event.target.files?.[0] ?? null;
                      setProof(chosen);
                      if (chosen) setKeep(false);
                    }}
                    className="sr-only"
                  />
                </label>
                {(shown || (keep && payment?.proofUrl)) && (
                  <button
                    type="button"
                    onClick={() => {
                      setProof(null);
                      setKeep(false);
                    }}
                    className="cursor-pointer text-xs font-semibold text-rose-700 hover:underline"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}
            <span className="mt-1 block text-xs text-stone-500">
              A photo or screenshot of the transfer or the cash slip.
            </span>
          </div>
          {error && (
            <p role="alert" className="text-sm font-semibold text-rose-700">
              {error}
            </p>
          )}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={working} className="btn px-5">
            <CalendarCheck className="size-4" />
            {working ? (proof && sent < 100 ? `Sending… ${Math.round(sent)}%` : "Saving…") : payment ? "Save" : "Money received"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

// The "…" at the end of a statement's row: open it, record its money, or
// take it out.
export function StatementActions({
  id,
  invoiceNo,
  total,
  accepted,
  payment,
  people,
  today,
  mode,
}: {
  id: string;
  invoiceNo: string;
  total: string;
  accepted: boolean;
  // Set once the money has arrived.
  payment: Payment | null;
  people: Person[];
  today: string;
  mode: MediaMode;
}) {
  const router = useRouter();
  const button = useRef<HTMLButtonElement>(null);
  // Where the little list opens: under the button, wherever the table is.
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const [paying, setPaying] = useState(false);
  const [working, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!at) return;
    const close = (event: Event) => {
      if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
      if (event.type === "mousedown" && (event.target as HTMLElement).closest("[data-statement-menu]")) return;
      setAt(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [at]);
  const run = (action: () => Promise<{ error?: string; go?: string } | null>) =>
    start(async () => {
      const result = await action();
      setError(result?.error ?? null);
      // (Deleting from the list stays on the list.)
      if (result?.go && result.go !== "/accounts/receipts") router.push(result.go);
    });
  const item = "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm hover:bg-stone-100";

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Actions for statement ${invoiceNo}`}
        aria-expanded={at !== null}
        disabled={working}
        onClick={() => {
          if (at) return setAt(null);
          const box = button.current!.getBoundingClientRect();
          setAt({ top: box.bottom + 4, right: Math.max(8, window.innerWidth - box.right) });
        }}
        className="btn-secondary btn-sm px-2"
      >
        <Ellipsis className="size-4" />
      </button>
      {at && (
        <div
          data-statement-menu
          role="menu"
          style={{ top: at.top, right: at.right }}
          className="card fixed z-40 w-60 overflow-hidden py-1 text-stone-800 shadow-lg"
          onClick={() => setAt(null)}
        >
          <Link href={`/accounts/receipts/${id}`} className={item} role="menuitem">
            <FileSearch className="size-4 text-stone-500" /> {accepted ? "Open the statement" : "Check and accept it"}
          </Link>
          {accepted && (
            <button type="button" role="menuitem" className={item} onClick={() => setPaying(true)}>
              <CalendarCheck className="size-4 text-emerald-600" />
              {payment ? "Change the payment details" : "Money received…"}
            </button>
          )}
          {accepted && payment && (
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={async () => {
                if (
                  await confirmBox(`Mark the money of ${invoiceNo} as not received after all? Its date, method and proof are cleared.`, {
                    title: "Money not received",
                    yes: "Yes, not received",
                    danger: true,
                  })
                ) {
                  run(() => setReceiptPaid(id, false));
                }
              }}
            >
              <Undo2 className="size-4 text-stone-500" /> Money not received after all
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={item + " text-rose-700"}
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
          >
            <Trash2 className="size-4" /> {accepted ? "Delete" : "Discard"}
          </button>
        </div>
      )}
      {paying && (
        <MoneyReceived
          id={id}
          invoiceNo={invoiceNo}
          total={total}
          today={today}
          mode={mode}
          payment={payment}
          people={people}
          onClose={() => setPaying(false)}
        />
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
          {error}
        </p>
      )}
    </>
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
  total,
  today,
  mode,
  payment,
  people,
}: {
  id: string;
  invoiceNo: string;
  accepted: boolean;
  paid: boolean;
  // For recording the money: the net total written out, today's date, where
  // files go, and what is recorded already.
  total: string;
  today: string;
  mode: MediaMode;
  payment: Payment | null;
  people: Person[];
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
  const [paying, setPaying] = useState(false);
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
          data-money-button
          onClick={() => setPaying(true)}
          className={paid ? "btn-secondary" : "btn"}
        >
          <CalendarCheck className="size-4" /> {paid ? "Payment details" : "Money received"}
        </button>
      )}
      {accepted && paid && (
        <button
          type="button"
          disabled={working}
          onClick={async () => {
            if (
              await confirmBox(`Mark the money of ${invoiceNo} as not received after all? Its date, method and proof are cleared.`, {
                title: "Money not received",
                yes: "Yes, not received",
                danger: true,
              })
            ) {
              run(() => setReceiptPaid(id, false));
            }
          }}
          className="btn-secondary"
        >
          Money not received after all
        </button>
      )}
      {paying && (
        <MoneyReceived
          id={id}
          invoiceNo={invoiceNo}
          total={total}
          today={today}
          mode={mode}
          payment={payment}
          people={people}
          onClose={() => setPaying(false)}
        />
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
