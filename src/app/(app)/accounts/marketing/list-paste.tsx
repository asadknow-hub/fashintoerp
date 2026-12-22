"use client";

import { ClipboardList, FileUp } from "lucide-react";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { type ListLine, marketingFromList } from "./actions";
import { NewOrGeneral } from "./spend-form";

const money = (value: number, currency: string) =>
  `${currency} ${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// "Paste a list": many products at once. Each line is a product's SKU (or
// name) and the total spent on advertising it so far, typed, pasted from a
// sheet, or read from a small CSV file. It is checked first, then saved.
export function ListPaste({ general, currency }: { general: number; currency: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [lines, setLines] = useState<ListLine[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [busy, start] = useTransition();
  const good = (lines ?? []).filter((line) => !line.problem);
  const changed = good.filter((line) => Math.abs((line.after ?? 0) - (line.before ?? 0)) >= 0.005);
  // More on the products in all, while there are general ads: new, or a part
  // of those?
  const raised = changed.reduce((sum, line) => sum + (line.after ?? 0) - (line.before ?? 0), 0);
  const asks = general >= 0.005 && raised >= 0.005;

  const check = (value = text) =>
    start(async () => {
      setSaid(null);
      const result = await marketingFromList(value, false);
      setLines(result.lines);
      if (result.error) setSaid(result.error);
    });
  const save = () =>
    start(async () => {
      const result = await marketingFromList(text, true, from);
      if (result.error) {
        setLines(result.lines);
        setSaid(result.error);
        return;
      }
      setOpen(false);
    });

  return (
    <>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          setText("");
          setLines(null);
          setSaid(null);
          setFrom("");
          setOpen(true);
        }}
        data-list-paste
      >
        <ClipboardList className="size-4" /> Paste a list
      </button>
      {open && (
        <Modal
          title="Marketing spend from a list"
          subtitle="One product on each line: its SKU (or name), then the total spent on it so far."
          onClose={() => setOpen(false)}
          wide
        >
          <div className="space-y-3 text-sm" data-list-form>
            <textarea
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setLines(null);
              }}
              rows={7}
              placeholder={"LS-01, 1200\nSummer Dress\t850"}
              className="input w-full font-mono text-xs"
              data-list-text
            />
            <p className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
              <label className="inline-flex cursor-pointer items-center gap-1 font-semibold text-brand hover:underline">
                <FileUp className="size-3.5" /> Or open a CSV file
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  className="sr-only"
                  data-list-file
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    if (file.size > 200_000) {
                      setSaid("That file is too big for a list.");
                      return;
                    }
                    const value = await file.text();
                    setText(value);
                    check(value);
                  }}
                />
              </label>
              · The amount is the total so far, not only the new spending.
            </p>
            {said && (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-rose-800" data-list-said>
                {said}
              </p>
            )}
            {lines && lines.length > 0 && (
              <ul className="max-h-72 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200" data-list-check>
                {lines.map((line, index) => (
                  <li
                    key={index}
                    className="flex items-start justify-between gap-3 px-3 py-1.5 text-xs"
                    data-list-line={line.problem ? "problem" : "ok"}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-stone-800">
                        {line.product ?? line.line}
                      </span>
                      {line.problem && <span className="block text-rose-700">{line.problem}</span>}
                    </span>
                    {!line.problem && (
                      <span className="shrink-0 text-right tabular-nums">
                        <b>{money(line.after ?? 0, currency)}</b>
                        <span className="block text-stone-500">
                          {Math.abs((line.after ?? 0) - (line.before ?? 0)) < 0.005
                            ? "no change"
                            : `was ${money(line.before ?? 0, currency)}`}
                        </span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {asks && lines !== null && !said && (
              <NewOrGeneral general={general} currency={currency} value={from} onChange={setFrom} />
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
                Cancel
              </button>
              {lines === null || said ? (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || text.trim() === ""}
                  onClick={() => check()}
                  data-list-check-button
                >
                  {busy ? "Checking…" : "Check the list"}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || changed.length === 0 || (asks && from === "")}
                  onClick={save}
                  data-list-save
                >
                  {busy
                    ? "Saving…"
                    : changed.length === 0
                      ? "Nothing to change"
                      : `Save ${changed.length} ${changed.length === 1 ? "product" : "products"}`}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
