"use client";

import { askText, confirmBox } from "@/components/ask";
import { Layers, Pencil, Shirt, Truck } from "lucide-react";
import {
  startTransition,
  useActionState,
  useState,
  useTransition,
} from "react";
import type { ActionState } from "@/components/action-form";
import { Block } from "@/components/ui";
import { colorDot } from "@/lib/colors";
import { plainNumber } from "@/lib/format";
import {
  adjustStockGrid,
  applyCount,
  deleteCount,
  fixBatchFromCount,
  renameOption,
  saveCount,
} from "../actions";
import { type CountedLine, CountIntoBatch, type FixBatch } from "./count-into-batch";
import { RemoveOption } from "./option-remove";
import { SoldReportBox } from "./sold-report";

// The small pencil beside a color or a size: puts its name right on every
// piece of the product ("Bleu" → "Blue").
function RenameOption({
  productId,
  part,
  name,
  onError,
}: {
  productId: string;
  part: "color" | "size";
  name: string;
  onError: (message: string | null) => void;
}) {
  const [working, start] = useTransition();
  return (
    <button
      type="button"
      data-rename={part}
      aria-label={`Rename the ${part} ${name}`}
      title={`Rename this ${part}`}
      disabled={working}
      onClick={async () => {
        const typed = await askText(
          `The new name for the ${part} "${name}". It changes on every piece of this product, and on its orders.`,
          { title: `Rename ${part}`, yes: "Rename", value: name },
        );
        if (typed === null || typed.trim() === "" || typed.trim() === name) return;
        start(async () => {
          const result = await renameOption(productId, part, name, typed);
          onError(result?.error ?? null);
        });
      }}
      className="ml-1 inline-flex size-5 cursor-pointer items-center justify-center rounded align-middle text-stone-400 opacity-0 group-hover/name:opacity-100 hover:bg-stone-200 hover:text-brand focus-visible:opacity-100 max-md:opacity-100"
    >
      <Pencil className="size-3" />
    </button>
  );
}

export type GridVariant = {
  id: string;
  size: string | null;
  color: string | null;
  stock: number;
  // Pieces on the shelf for orders not sent out yet (already off the stock).
  held: number;
  // Pieces that left on orders sent out (dispatched or delivered), less what
  // came back; and pieces on orders not sent out yet.
  gone: number;
  waiting: number;
  lowStockAt: number;
};

// A saved fresh count: what was counted, next to what the system had then.
export type CountSnapshot = {
  id: string;
  note: string | null;
  when: string;
  by: string | null;
  applied: string | null;
  // The purchase batch it was used to put right, if that is how it was used.
  batch: string | null;
  // `system` is shown (never below zero); `raw` is the number as recorded.
  lines: { variantId: string; counted: number; system: number; raw: number }[];
};

const modes = {
  count: {
    button: "Fresh count",
    hint: "Type what is on the shelf, including pieces packed for orders not sent out yet. It is saved as a snapshot and does not change stock.",
    save: "Save count",
  },
  damaged: {
    button: "Damaged / lost",
    hint: "Type how many to take off.",
    save: "Save stock",
  },
} as const;
type Mode = keyof typeof modes;

const gap = (missing: number, extra: number) =>
  [missing ? `${missing} missing` : null, extra ? `${extra} extra` : null]
    .filter(Boolean)
    .join(" · ") || "all match";

// A spreadsheet-style view of stock: colors down the side, sizes across the
// top, totals on the right and bottom. Stock is edited right in the cells,
// and fresh counts are kept underneath as snapshots.
export function StockGrid({
  productId,
  variants,
  sizes,
  colors,
  counts,
  canEdit,
  batches,
  currency,
}: {
  // Staff can save a fresh count of the shelf; taking stock off, or making
  // the stock follow a count, is for Owners and the System Admin.
  canEdit: boolean;
  productId: string;
  variants: GridVariant[];
  sizes: (string | null)[];
  colors: (string | null)[];
  counts: CountSnapshot[];
  // The purchase batches a count can be set against (none for staff).
  batches: FixBatch[];
  currency: string;
}) {
  // One save path for all three modes, so the editor always closes in the
  // same screen update that brings the fresh numbers.
  const [result, run, pending] = useActionState(
    (state: ActionState, form: FormData) =>
      form.get("kind") === "count"
        ? saveCount(productId, state, form)
        : adjustStockGrid(productId, state, form),
    null,
  );
  const [seen, setSeen] = useState(result);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  // The snapshot being edited, if any.
  const [editing, setEditing] = useState<CountSnapshot | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [working, startWork] = useTransition();
  // "Fix a batch": the count on show in its pop-up, either the one being
  // typed (`countId` is then the snapshot being edited, if any) or a saved one.
  const [fixing, setFixing] = useState<{
    lines: CountedLine[];
    countId: string | null;
    typed: boolean;
  } | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  // A rename that was refused (the name is taken, say).
  const [renameError, setRenameError] = useState<string | null>(null);

  if (result !== seen) {
    setSeen(result);
    setError(result?.error ?? null);
    setNotice(result?.ok ?? null);
    // On an error the typed numbers stay put.
    if (!result?.error) {
      setMode(null);
      setEditing(null);
    }
  }

  const start = (next: Mode, snapshot: CountSnapshot | null = null) => {
    // A fresh count starts with empty boxes: you type what you see, not what
    // the system already believes. Editing brings back what was typed before.
    setTyped(
      snapshot
        ? Object.fromEntries(
            snapshot.lines.map((line) => [
              line.variantId,
              String(line.counted),
            ]),
          )
        : {},
    );
    setNote(snapshot?.note ?? "");
    setEditing(snapshot);
    setError(null);
    setNotice(null);
    setMode(next);
  };

  const typedNumber = (v: GridVariant) => {
    // (Read the way the server reads it: "1,000" and Arabic digits too.)
    const raw = plainNumber(typed[v.id] ?? "");
    const n = Number(raw);
    return raw && Number.isInteger(n) && n >= 0 ? n : null;
  };

  // What a count is compared with: what the shelf should hold. That is the
  // stock plus the pieces waiting to be sent out (kept as first counted
  // while editing).
  //
  // A size whose stock is below zero with nothing waiting to go out (more
  // of it was sent out than the system had) should simply be empty: it is
  // shown and compared as zero. Using the count as stock still puts its
  // number right.
  const baseline = (v: GridVariant) =>
    Math.max(
      0,
      editing?.lines.find((line) => line.variantId === v.id)?.system ?? v.stock + v.held,
    );

  // What the stock will be once saved. A count never changes it.
  const after = (v: GridVariant) => {
    const n = typedNumber(v);
    if (n === null || mode === null || mode === "count") return v.stock;
    return v.stock - n;
  };

  // The other way to read the table: what is really sold and gone. That is
  // the pieces that left on orders that are dispatched or delivered (less
  // what came back). The pieces of orders not sent out yet (new, airway
  // bill printed, waiting for the rider to pick up) are not counted.
  // It changes nothing: it is a view.
  const [gone, setGone] = useState(false);
  const asGone = gone && !mode;
  const shown = (v: GridVariant) => (asGone ? v.gone : after(v));
  const heldAll = variants.reduce((total, v) => total + v.waiting, 0);
  // A number of that view that was clicked: the orders behind it are shown.
  const [report, setReport] = useState<{ title: string; of: GridVariant[] } | null>(null);
  // A number of that view, as a button that opens its orders (when there
  // are any: pieces gone, or pieces waiting to go).
  const opens = (title: string, of: GridVariant[], n: number) =>
    asGone && of.some((v) => v.gone !== 0 || v.waiting > 0) ? (
      <button
        type="button"
        data-sold-open={title}
        title={`See the orders: ${title}`}
        onClick={() => setReport({ title, of })}
        className="cursor-pointer rounded px-1.5 underline decoration-dotted underline-offset-2 hover:bg-brand-100 hover:text-brand"
      >
        {n}
      </button>
    ) : (
      n
    );

  const find = (color: string | null, size: string | null) =>
    variants.find((v) => v.color === color && v.size === size);
  const sum = (list: GridVariant[]) =>
    list.reduce((total, v) => total + shown(v), 0);
  const before = variants.reduce((total, v) => total + v.stock, 0);
  const total = sum(variants);

  const counted = variants.filter((v) => typedNumber(v) !== null);
  const expected = counted.reduce((sum, v) => sum + baseline(v), 0);
  const found = counted.reduce((sum, v) => sum + typedNumber(v)!, 0);
  const missing = counted.reduce(
    (sum, v) => sum + Math.max(0, baseline(v) - typedNumber(v)!),
    0,
  );
  const extra = counted.reduce(
    (sum, v) => sum + Math.max(0, typedNumber(v)! - baseline(v)),
    0,
  );

  const save = () => {
    if (!mode) return;
    const data = new FormData();
    data.set("kind", mode);
    data.set("note", note);
    if (editing) data.set("countId", editing.id);
    for (const v of variants) {
      const raw = typed[v.id]?.trim();
      if (raw) data.set(`qty:${v.id}`, raw);
    }
    startTransition(() => run(data));
  };

  const act = (work: () => Promise<ActionState>) =>
    startWork(async () => {
      const outcome = await work();
      // Shown together with the refreshed numbers, not a moment before them.
      startTransition(() => {
        setError(outcome?.error ?? null);
        setNotice(outcome?.ok ?? null);
      });
    });

  // The count being typed, as the pop-up needs it. (Against the true stock
  // number, as "Use as stock" does, even where the grid reads a size below
  // zero as empty.)
  const typedLines = (): CountedLine[] =>
    variants
      .filter((v) => typedNumber(v) !== null)
      .map((v) => ({
        variantId: v.id,
        counted: typedNumber(v)!,
        expected: editing?.lines.find((line) => line.variantId === v.id)?.raw ?? v.stock + v.held,
      }));
  const fixBatch = (batchId: string, shown: Record<string, number>) => {
    if (!fixing) return;
    const job = fixing;
    startWork(async () => {
      const outcome = await fixBatchFromCount(productId, batchId, {
        countId: job.countId,
        note: job.typed ? note : null,
        counted: job.typed
          ? Object.fromEntries(job.lines.map((line) => [line.variantId, line.counted]))
          : null,
        shown,
      });
      startTransition(() => {
        if (outcome?.error) {
          setFixError(outcome.error);
          return;
        }
        setFixing(null);
        setFixError(null);
        setError(null);
        setNotice(outcome?.ok ?? null);
        setMode(null);
        setEditing(null);
      });
    });
  };

  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"}`;

  return (
    <div id="variants" className="scroll-mt-20">
      <Block
        title="Variants (Color & Size)"
        icon={<Shirt />}
        flush
        aside={
          mode ? (
            <span className="text-xs text-stone-600">
              {editing ? `Editing the count from ${editing.when}. ` : ""}
              {modes[mode].hint}
              {mode === "count" && canEdit && batches.length > 0 &&
                " If a batch was counted wrong when it came in, use Fix a batch instead."}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-sold-view
                aria-pressed={gone}
                aria-label="Show what is sold: only orders dispatched or delivered"
                title={
                  gone
                    ? "Showing what is sold and gone. Click to go back to stock."
                    : "Show what is sold and gone: only orders dispatched or delivered are counted"
                }
                onClick={() => setGone((on) => !on)}
                className={
                  "flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold " +
                  (gone
                    ? "bg-brand text-white"
                    : "text-stone-600 hover:bg-stone-100 hover:text-brand")
                }
              >
                <Truck className="size-4" />
                {gone && "Sold & gone"}
              </button>
              {(Object.keys(modes) as Mode[])
                .filter((key) => canEdit || key === "count")
                .map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => start(key)}
                  className="cursor-pointer rounded-md px-2 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-100 hover:text-brand"
                >
                  {modes[key].button}
                </button>
              ))}
              <span className="rounded-md bg-brand-50 px-2 py-1 text-[11px] font-semibold text-stone-700">
                {plural(colors.length, "Color")} ×{" "}
                {plural(sizes.length, "Size")} ={" "}
                {plural(variants.length, "Variant")}
              </span>
            </div>
          )
        }
      >
        {asGone && (
          <p data-sold-note className="mx-4 mb-2 rounded-md bg-brand-50 px-3 py-1.5 text-xs text-stone-700">
            <b>Sold and gone.</b> These are pieces sold, not stock: only orders that are Dispatched
            or Delivered are counted (less what came back). Orders that are New, have the airway
            bill printed, or are waiting for the rider to pick up are not counted
            {heldAll > 0 ? (
              <>
                : <b data-sold-held>{heldAll}</b> {heldAll === 1 ? "piece" : "pieces"} of this
                product.
              </>
            ) : (
              ": none of this product right now."
            )}{" "}
            Click a number to see its orders. Click the icon again to go back to stock.
          </p>
        )}
        <div className="overflow-x-auto px-4 pb-4">
          <table className="w-full border-collapse text-sm tabular-nums">
            <thead>
              <tr>
                <th className="th w-36 rounded-l-lg max-md:sticky max-md:left-0 max-md:z-[1]">Color</th>
                {sizes.map((size) => (
                  <th key={size ?? "-"} className="th group/name min-w-14 text-center">
                    {size ?? "One size"}
                    {canEdit && size !== null && (
                      <>
                        <RenameOption productId={productId} part="size" name={size} onError={setRenameError} />
                        <RemoveOption productId={productId} part="size" name={size} onError={setRenameError} />
                      </>
                    )}
                  </th>
                ))}
                <th className="th w-20 rounded-r-lg text-center">Total</th>
              </tr>
            </thead>
            <tbody>
              {colors.map((color) => (
                <tr key={color ?? "-"} className="border-b border-stone-100">
                  <th className="group/name px-3 py-1.5 text-left font-semibold whitespace-nowrap max-md:sticky max-md:left-0 max-md:z-[1] max-md:bg-white">
                    <span className="flex items-center gap-2">
                      <span
                        className="size-3 shrink-0 rounded-sm border border-stone-300"
                        style={{ backgroundColor: colorDot(color) }}
                      />
                      {color ?? "—"}
                      {canEdit && color !== null && (
                        <>
                          <RenameOption productId={productId} part="color" name={color} onError={setRenameError} />
                          <RemoveOption productId={productId} part="color" name={color} onError={setRenameError} />
                        </>
                      )}
                    </span>
                  </th>
                  {sizes.map((size) => {
                    const v = find(color, size);
                    if (!v) {
                      return (
                        <td
                          key={size ?? "-"}
                          className="px-2 py-1.5 text-center text-stone-300"
                        >
                          —
                        </td>
                      );
                    }
                    if (!mode) {
                      const here = shown(v);
                      // (Sold pieces are not stock: no low or out-of-stock colors.)
                      const tone = asGone
                        ? here === 0
                          ? "text-stone-400"
                          : "font-semibold"
                        : here <= 0
                          ? "bg-rose-50 font-semibold text-rose-700"
                          : here <= v.lowStockAt
                            ? "bg-amber-50 font-semibold text-amber-800"
                            : "";
                      return (
                        <td
                          key={v.id}
                          data-cell={`${v.color ?? ""} ${v.size ?? ""}`.trim()}
                          title={
                            asGone
                              ? v.waiting > 0
                                ? `${here} sold and gone; ${v.waiting} more on orders not sent out yet. Stock ${v.stock}`
                                : `${here} sold and gone. Stock ${v.stock}`
                              : v.stock < 0
                              ? `Out of stock: ${-v.stock} more ${-v.stock === 1 ? "was" : "were"} sold on orders than there ${-v.stock === 1 ? "was" : "were"}`
                              : v.stock <= 0
                              ? "Out of stock"
                              : v.stock <= v.lowStockAt
                                ? "Running low"
                                : undefined
                          }
                          className={"px-2 py-1.5 text-center " + tone}
                        >
                          {opens([v.color, v.size].filter(Boolean).join(" · ") || "This product", [v], here)}
                        </td>
                      );
                    }
                    const next = after(v);
                    const n = typedNumber(v);
                    const base = baseline(v);
                    return (
                      <td key={v.id} className="px-1 py-1 text-center">
                        <input
                          inputMode="numeric"
                          aria-label={
                            `${color ?? ""} ${size ?? ""}`.trim() || "Quantity"
                          }
                          value={typed[v.id] ?? ""}
                          placeholder={mode === "count" ? "?" : "0"}
                          onChange={(event) =>
                            setTyped((current) => ({
                              ...current,
                              [v.id]: event.target.value,
                            }))
                          }
                          className={
                            "input mx-auto w-16 px-1 py-1 text-center " +
                            (next < 0 && next < v.stock ? "border-rose-500 text-rose-700" : "")
                          }
                        />
                        {mode === "count" ? (
                          <span
                            className={
                              "mt-0.5 block text-[11px] " +
                              (n === null
                                ? "text-stone-400"
                                : n < base
                                  ? "font-semibold text-rose-700"
                                  : n > base
                                    ? "font-semibold text-emerald-700"
                                    : "text-stone-500")
                            }
                          >
                            {n === null
                              ? `should be ${base}`
                              : n === base
                                ? `${base} ✓ matches`
                                : n < base
                                  ? `should be ${base} · ${base - n} missing`
                                  : `should be ${base} · ${n - base} extra`}
                          </span>
                        ) : (
                          <span className="mt-0.5 block text-[11px] text-stone-400">
                            {next === v.stock
                              ? `has ${v.stock}`
                              : `${v.stock} → ${next}`}
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <td className="bg-stone-50 px-3 py-1.5 text-center font-bold">
                    {opens(
                      color ?? "All sizes",
                      variants.filter((v) => v.color === color),
                      sum(variants.filter((v) => v.color === color)),
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-brand-100 font-bold">
                <th className="rounded-l-lg px-3 py-2 text-left max-md:sticky max-md:left-0 max-md:z-[1] max-md:bg-brand-100">Total</th>
                {sizes.map((size) => (
                  <td key={size ?? "-"} className="px-2 py-2 text-center">
                    {opens(
                      size === null ? "All colors" : `Size ${size}`,
                      variants.filter((v) => v.size === size),
                      sum(variants.filter((v) => v.size === size)),
                    )}
                  </td>
                ))}
                <td
                  className="rounded-r-lg bg-brand px-3 py-2 text-center text-white"
                  data-grand-total
                >
                  {asGone ? (
                    <span className="[&_button:hover]:bg-white/20 [&_button:hover]:text-white">
                      {opens("All sizes and colors", variants, total)}
                    </span>
                  ) : (
                    total
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {report && (
          <SoldReportBox
            productId={productId}
            title={report.title}
            pieces={report.of.map((v) => ({ id: v.id, size: v.size, color: v.color }))}
            onClose={() => setReport(null)}
          />
        )}
        {renameError && (
          <p role="alert" data-rename-error className="px-4 pb-3 text-sm font-semibold text-rose-700">
            {renameError}
          </p>
        )}

        {mode && (
          <div className="flex flex-wrap items-center gap-2 border-t border-stone-200 px-4 py-3">
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Note (optional)"
              aria-label="Note"
              className="input max-w-xs flex-1 py-1.5"
            />
            {mode === "count" ? (
              <span data-count-summary className="text-xs text-stone-700">
                {counted.length === 0 ? (
                  "Nothing counted yet"
                ) : (
                  <>
                    Counted {counted.length} of {variants.length} · the shelf
                    should hold <b>{expected}</b>, you counted <b>{found}</b>
                    {missing > 0 && (
                      <b className="text-rose-700"> · {missing} missing</b>
                    )}
                    {extra > 0 && (
                      <b className="text-emerald-700"> · {extra} extra</b>
                    )}
                    {missing === 0 && extra === 0 && " · all match"}
                  </>
                )}
              </span>
            ) : (
              <span className="text-xs text-stone-500">
                {total === before
                  ? "No change yet"
                  : `Total ${before} → ${total} (${total > before ? "+" : ""}${total - before})`}
              </span>
            )}
            <span className="ml-auto flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode(null);
                  setEditing(null);
                }}
                className="btn-secondary btn-sm"
              >
                Cancel
              </button>
              {mode === "count" && canEdit && batches.length > 0 && (
                <button
                  type="button"
                  data-fix-batch
                  disabled={pending || working || counted.length === 0}
                  title="A batch was counted wrong when it came in? Set this count against it."
                  onClick={() => {
                    setFixError(null);
                    setFixing({ lines: typedLines(), countId: editing?.id ?? null, typed: true });
                  }}
                  className="btn-secondary btn-sm"
                >
                  <Layers className="size-4" /> Fix a batch
                </button>
              )}
              <button
                type="button"
                onClick={save}
                disabled={pending}
                className="btn btn-sm"
              >
                {pending
                  ? "Saving…"
                  : editing
                    ? "Save changes"
                    : modes[mode].save}
              </button>
            </span>
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="border-t border-stone-200 px-4 py-2 text-sm text-rose-700"
          >
            {error}
          </p>
        )}
        {notice && !mode && (
          <p
            role="status"
            className="border-t border-stone-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800"
          >
            {notice}
          </p>
        )}

        {counts.length > 0 && !mode && (
          <div className="border-t border-stone-200" data-count-list>
            <h3 className="bg-stone-50 px-4 py-1.5 text-xs font-bold text-stone-700">
              Count snapshots
              <span className="ml-2 font-normal tracking-normal normal-case">
                A count changes stock only when {canEdit ? "you press" : "an Owner presses"} Use as stock
                {canEdit ? " or Fix a batch" : ""}.
                Deleting one changes nothing.
              </span>
            </h3>
            <ul className="divide-y divide-stone-100">
              {counts.map((count) => {
                const sumOf = (
                  pick: (line: CountSnapshot["lines"][number]) => number,
                ) => count.lines.reduce((sum, line) => sum + pick(line), 0);
                const then = gap(
                  sumOf((line) => Math.max(0, line.system - line.counted)),
                  sumOf((line) => Math.max(0, line.counted - line.system)),
                );
                const open = openId === count.id;
                return (
                  <li key={count.id} data-count className="px-4 py-2 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold">{count.when}</span>
                      {count.by && (
                        <span className="text-xs text-stone-500">
                          {count.by}
                        </span>
                      )}
                      {count.note && (
                        <span className="text-xs text-stone-600">
                          “{count.note}”
                        </span>
                      )}
                      {count.applied && (
                        <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[11px] font-medium">
                          {count.batch ? `Corrected the batch “${count.batch}”` : "Used as stock"} {count.applied}
                        </span>
                      )}
                      <span className="ml-auto flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => setOpenId(open ? null : count.id)}
                          className="btn-secondary btn-sm"
                        >
                          {open ? "Hide" : "View"}
                        </button>
                        {!count.applied && (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => start("count", count)}
                            className="btn-secondary btn-sm"
                          >
                            Edit
                          </button>
                        )}
                        {canEdit && !count.applied && (
                          <button
                            type="button"
                            disabled={working}
                            onClick={async () => {
                              if (
                                await confirmBox(
                                  `This corrects the stock by what this count found (${then}). Pieces packed for orders not yet sent out were allowed for. Continue?`,
                                  { title: "Use this count as stock", yes: "Yes, correct the stock" },
                                )
                              ) {
                                act(() => applyCount(count.id));
                              }
                            }}
                            className="btn-secondary btn-sm"
                          >
                            Use as stock
                          </button>
                        )}
                        {canEdit && !count.applied && batches.length > 0 && (
                          <button
                            type="button"
                            data-fix-batch
                            disabled={working}
                            title="A batch was counted wrong when it came in? Set this count against it."
                            onClick={() => {
                              setFixError(null);
                              setFixing({
                                lines: count.lines.map((line) => ({
                                  variantId: line.variantId,
                                  counted: line.counted,
                                  expected: line.raw,
                                })),
                                countId: count.id,
                                typed: false,
                              });
                            }}
                            className="btn-secondary btn-sm"
                          >
                            Fix a batch
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            disabled={working}
                            onClick={async () => {
                              if (
                                await confirmBox("Delete this count? Stock will not change.", {
                                  title: "Delete count",
                                  yes: "Delete",
                                  danger: true,
                                })
                              ) {
                                act(() => deleteCount(count.id));
                              }
                            }}
                            className="btn-secondary btn-sm text-rose-700"
                          >
                            Delete
                          </button>
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-stone-600 tabular-nums">
                      Counted <b>{sumOf((line) => line.counted)}</b> · the
                      shelf should have held{" "}
                      <b>{sumOf((line) => Math.max(0, line.system))}</b> ({then})
                    </p>

                    {open && (
                      <div className="mt-1.5 overflow-x-auto rounded border border-stone-200">
                        <table className="w-full border-collapse text-xs tabular-nums">
                          <thead>
                            <tr className="border-b border-stone-200 text-stone-500">
                              <th className="px-2 py-1 text-left font-medium">
                                Counted (should be)
                              </th>
                              {sizes.map((size) => (
                                <th
                                  key={size ?? "-"}
                                  className="px-2 py-1 text-center font-semibold"
                                >
                                  {size ?? "One size"}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {colors.map((color) => (
                              <tr
                                key={color ?? "-"}
                                className="border-b border-stone-100 last:border-0"
                              >
                                <th className="px-2 py-1 text-left font-semibold">
                                  {color ?? "—"}
                                </th>
                                {sizes.map((size) => {
                                  const v = find(color, size);
                                  const line =
                                    v &&
                                    count.lines.find(
                                      (l) => l.variantId === v.id,
                                    );
                                  return (
                                    <td
                                      key={size ?? "-"}
                                      className={
                                        "px-2 py-1 text-center " +
                                        (!line
                                          ? "text-stone-300"
                                          : line.counted < line.system
                                            ? "bg-rose-50 text-rose-800"
                                            : line.counted > line.system
                                              ? "bg-emerald-50 text-emerald-800"
                                              : "")
                                      }
                                    >
                                      {line ? (
                                        <>
                                          <b>{line.counted}</b>{" "}
                                          <span className="text-stone-500">
                                            ({Math.max(0, line.system)})
                                          </span>
                                        </>
                                      ) : (
                                        "—"
                                      )}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Block>
      {fixing && (
        <CountIntoBatch
          batches={batches}
          variants={variants}
          lines={fixing.lines}
          currency={currency}
          busy={working}
          error={fixError}
          onClose={() => {
            setFixing(null);
            setFixError(null);
          }}
          onConfirm={fixBatch}
        />
      )}
    </div>
  );
}
