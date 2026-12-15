"use client";

import { askText, confirmBox } from "@/components/ask";
import { Boxes, Pencil, Plus, Trash2, X } from "lucide-react";
import { startTransition, useActionState, useEffect, useState } from "react";
import { RemoveOption } from "./option-remove";
import { PendingReportBox } from "./sold-report";
import type { ActionState } from "@/components/action-form";
import { Modal } from "@/components/modal";
import { Block } from "@/components/ui";
import { colorDot } from "@/lib/colors";
import { formatMoney, plainNumber } from "@/lib/format";
import { batchChangeEffect, batchDeleteEffect, deletePurchase, saveBatch } from "../actions";

export type Batch = {
  id: string;
  date: string;
  note: string | null;
  units: number;
  totalCost: number | null;
  // How many of each size and color came in. Empty for old records that
  // were only ever a note of what some stock cost.
  lines: { variantId: string; quantity: number }[];
};

export type BatchVariant = {
  id: string;
  size: string | null;
  color: string | null;
  stock: number;
  // Pieces on orders not sent out yet (already off the stock number), and
  // pieces that really left: on orders dispatched or delivered.
  waiting: number;
  gone: number;
};

type Job = { kind: "save"; batchId: string | null; data: FormData } | { kind: "delete"; batchId: string };

// Every batch of stock that was bought: how many, at what cost each, and the
// total paid. "Add batch" (and "Receive Stock" at the top of the page) opens
// a pop-up to type what arrived; clicking a row opens the same pop-up with
// what was recorded.
export function PurchaseBatches({
  productId,
  batches,
  variants,
  sizes,
  colors,
  currency,
  pending: owed = 0,
}: {
  productId: string;
  batches: Batch[];
  variants: BatchVariant[];
  sizes: (string | null)[];
  colors: (string | null)[];
  currency: string;
  // Pieces sold on orders with no stock on record behind them.
  pending?: number;
}) {
  // One save path, so the pop-up closes in the same screen update that
  // brings the fresh numbers.
  const [result, run, pending] = useActionState(
    (state: ActionState, job: Job) =>
      job.kind === "save"
        ? saveBatch(productId, job.batchId, state, job.data)
        : deletePurchase(job.batchId),
    null,
  );
  const [seen, setSeen] = useState(result);
  // The id of the batch being edited, or "new" while adding one.
  const [open, setOpen] = useState<string | null>(null);
  // The list behind "N pieces pending allocation".
  const [showOwed, setShowOwed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (result !== seen) {
    setSeen(result);
    setError(result?.error ?? null);
    // On an error the pop-up stays open with everything typed.
    if (!result?.error) setOpen(null);
  }

  const show = (id: string) => {
    setError(null);
    setOpen(id);
  };

  // Deleting asks first, and says what happens to pieces already sold.
  const [asking, setAsking] = useState(false);
  const remove = async (batch: Batch) => {
    if (asking || pending) return;
    setAsking(true);
    try {
      const recordOnly = batch.lines.length === 0;
      const effect = recordOnly ? null : await batchDeleteEffect(batch.id);
      const few = (n: number, one: string, many: string) => (n === 1 ? one : many);
      const question = recordOnly
        ? "Delete this purchase record? Stock will not change."
        : !effect || (effect.pending === 0 && effect.dropped === 0)
          ? `Delete this batch? Its ${batch.units} pieces will be taken out of stock.`
          : [
              `Delete this batch? Its ${batch.units} ${few(batch.units, "piece goes", "pieces go")} out of stock.`,
              effect.pending > 0
                ? `${effect.pending} of them ${few(effect.pending, "was", "were")} already sold on orders: ${few(effect.pending, "that one stays", "those stay")} as pending allocation, and the next stock you add covers ${few(effect.pending, "it", "them")} first.`
                : null,
              effect.waiting > 0
                ? `${effect.waiting} ${few(effect.waiting, "is", "are")} on orders not sent out yet: those orders will show as waiting for stock.`
                : null,
              effect.dropped > 0
                ? `${effect.dropped} ${few(effect.dropped, "piece", "pieces")} written off as damaged or corrected will no longer count.`
                : null,
            ]
              .filter(Boolean)
              .join(" ");
      const yes = await confirmBox(question, {
        title: recordOnly ? "Delete purchase record" : "Delete batch",
        yes: "Delete",
        danger: true,
      });
      if (yes) startTransition(() => run({ kind: "delete", batchId: batch.id }));
    } finally {
      setAsking(false);
    }
  };

  // The "Receive Stock" button at the top of the page opens the pop-up too.
  useEffect(() => {
    const receive = () => {
      setError(null);
      setOpen("new");
    };
    window.addEventListener("stock:receive", receive);
    return () => window.removeEventListener("stock:receive", receive);
  }, []);

  const priced = batches.filter((batch) => batch.totalCost !== null);
  const units = batches.reduce((sum, batch) => sum + batch.units, 0);
  const paid = priced.reduce((sum, batch) => sum + batch.totalCost!, 0);
  const pricedUnits = priced.reduce((sum, batch) => sum + batch.units, 0);
  const editing = batches.find((batch) => batch.id === open) ?? null;

  return (
    <Block
      title="Purchase Batches"
      subtitle="Received stock history (purchases)"
      icon={<Boxes />}
      flush
      aside={
        <button type="button" onClick={() => show("new")} className="btn-secondary btn-sm">
          <Plus className="size-3.5" /> Add batch
        </button>
      }
    >
      <div className="overflow-x-auto px-4 pb-4" data-purchases>
        <table className="m-cards max-md:min-w-0 w-full min-w-[30rem] border-collapse overflow-hidden rounded-lg text-sm tabular-nums">
          <thead>
            <tr>
              <th className="th rounded-l-lg">Date</th>
              <th className="th">Supplier / Batch</th>
              <th className="th text-center">Units Purchased</th>
              <th className="th text-right">Unit Cost</th>
              <th className="th text-right">Total Cost</th>
              <th className="th w-14 rounded-r-lg" />
            </tr>
          </thead>
          <tbody>
            {batches.length === 0 && (
              <tr>
                <td colSpan={6} className="td py-4 text-center text-stone-500">
                  No purchases recorded yet. Use Add batch when a delivery arrives.
                </td>
              </tr>
            )}
            {batches.map((batch) => (
              <tr
                key={batch.id}
                data-purchase
                onClick={() => show(batch.id)}
                className="cursor-pointer border-b border-stone-100 hover:bg-stone-50"
              >
                <td data-label="Date" className="td whitespace-nowrap">{batch.date}</td>
                <td data-label="Supplier / Batch" className="td">{batch.note ?? "—"}</td>
                <td data-label="Units" className="td text-center font-bold">{batch.units}</td>
                <td data-label="Unit cost" className="td text-right whitespace-nowrap">
                  {batch.totalCost === null
                    ? "—"
                    : formatMoney(batch.totalCost / batch.units, currency)}
                </td>
                <td data-label="Total cost" className="td text-right whitespace-nowrap">
                  {batch.totalCost === null ? (
                    <span className="font-semibold text-amber-700">Add cost</span>
                  ) : (
                    formatMoney(batch.totalCost, currency)
                  )}
                </td>
                <td data-m="hide" className="td whitespace-nowrap text-stone-400">
                  <button
                    type="button"
                    aria-label="Edit this batch"
                    className="cursor-pointer rounded p-0.5 hover:text-brand"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    data-delete-batch
                    aria-label="Delete batch"
                    title="Delete this batch"
                    disabled={asking || pending}
                    onClick={(event) => {
                      event.stopPropagation();
                      remove(batch);
                    }}
                    className="ml-1.5 cursor-pointer rounded p-0.5 hover:text-rose-700 disabled:opacity-50"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-brand-100 font-bold">
              <td className="td rounded-l-lg" colSpan={2}>
                Total
              </td>
              <td data-label="Units" className="td text-center" data-total="units">
                {units}
              </td>
              <td className="td text-right" data-total="average">
                <span className="mr-1.5 text-xs font-semibold text-stone-600">Average</span>
                {pricedUnits ? formatMoney(paid / pricedUnits, currency) : "—"}
              </td>
              <td data-label="Total paid" className="td rounded-r-lg bg-brand text-right text-white" colSpan={2} data-total="paid">
                {formatMoney(paid, currency)}
              </td>
            </tr>
          </tfoot>
        </table>
        {owed > 0 && (
          <p
            data-pending-allocation
            className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            <button
              type="button"
              data-pending-open
              title="See which pieces, and on which orders"
              onClick={() => setShowOwed(true)}
              className="cursor-pointer font-bold underline decoration-dotted underline-offset-2 hover:text-amber-700"
            >
              {owed} {owed === 1 ? "piece" : "pieces"} pending allocation.
            </button>{" "}
            {owed === 1 ? "It was" : "They were"} sold on orders with no stock on record behind{" "}
            {owed === 1 ? "it" : "them"}. The next stock you add covers {owed === 1 ? "it" : "them"} first.
          </p>
        )}
      </div>

      {showOwed && <PendingReportBox productId={productId} onClose={() => setShowOwed(false)} />}
      {open !== null && (open === "new" || editing) && (
        <BatchModal
          key={open}
          productId={productId}
          batch={editing}
          variants={variants}
          sizes={sizes}
          colors={colors}
          currency={currency}
          error={error}
          pending={pending || asking}
          onClose={() => setOpen(null)}
          onSave={(data) =>
            startTransition(() => run({ kind: "save", batchId: editing?.id ?? null, data }))
          }
          onDelete={() => remove(editing!)}
        />
      )}
    </Block>
  );
}

// A typed number, read the way the server reads it ("1,250" and "12,5" too).
const number = (text: string) => {
  const plain = plainNumber(text);
  const value = Number(plain);
  return plain !== "" && Number.isFinite(value) && value >= 0 ? value : null;
};

// The pop-up for one batch: who it came from, what one piece cost, and how
// many pieces of each size and color.
function BatchModal({
  productId,
  batch,
  variants,
  sizes,
  colors,
  currency,
  error,
  pending,
  onClose,
  onSave,
  onDelete,
}: {
  productId: string;
  batch: Batch | null;
  variants: BatchVariant[];
  sizes: (string | null)[];
  colors: (string | null)[];
  currency: string;
  error: string | null;
  pending: boolean;
  onClose: () => void;
  onSave: (data: FormData) => void;
  onDelete: () => void;
}) {
  // An old record with no sizes and colors: only its numbers can be fixed.
  const recordOnly = batch !== null && batch.lines.length === 0;
  const [note, setNote] = useState(batch?.note ?? "");
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries((batch?.lines ?? []).map((line) => [line.variantId, String(line.quantity)])),
  );
  const [plainUnits, setPlainUnits] = useState(batch ? String(batch.units) : "");
  // The cost is typed either per piece or as a total; the other one follows.
  // A batch being edited starts from what one piece cost, so a change of the
  // quantity changes the total and leaves the unit cost as it was. (`exact`
  // is that unit cost before rounding, so a batch saved untouched keeps its
  // total to the fil; it is dropped as soon as a cost is typed.)
  const [cost, setCost] = useState<{ by: "unit" | "total"; text: string; exact?: number }>(
    batch
      ? batch.totalCost !== null && batch.units > 0
        ? { by: "unit", text: (batch.totalCost / batch.units).toFixed(2), exact: batch.totalCost / batch.units }
        : { by: "total", text: batch.totalCost === null ? "" : String(batch.totalCost) }
      : { by: "unit", text: "" },
  );

  // Sizes and colors added in this form: they arrive with the batch. A new
  // size gets a box for every color, a new color a box for every size.
  const [moreSizes, setMoreSizes] = useState<string[]>([]);
  const [moreColors, setMoreColors] = useState<string[]>([]);
  const [fresh, setFresh] = useState<Record<string, string>>({});
  const [addError, setAddError] = useState<string | null>(null);
  const allSizes = [...sizes, ...moreSizes];
  const allColors = [...colors, ...moreColors];
  const cell = (color: string | null, size: string | null) => JSON.stringify([color, size]);
  const isNew = (color: string | null, size: string | null) =>
    (size !== null && moreSizes.includes(size)) || (color !== null && moreColors.includes(color));
  const freshNow = (color: string | null, size: string | null) => {
    const value = number(fresh[cell(color, size)] ?? "");
    return value !== null && Number.isInteger(value) && value > 0 ? value : 0;
  };
  // What arrived of the new sizes and colors, in a row, a column, or in all.
  const freshSum = (pick: (color: string | null, size: string | null) => boolean) =>
    allColors.reduce(
      (total, color) =>
        total +
        allSizes.reduce(
          (inRow, size) => inRow + (isNew(color, size) && pick(color, size) ? freshNow(color, size) : 0),
          0,
        ),
      0,
    );
  const addOption = async (part: "size" | "color") => {
    const typed = await askText(
      part === "size"
        ? "The new size (3XL, say). It is added for every color of this product."
        : "The new color. It is added in every size of this product.",
      { title: part === "size" ? "Add a size" : "Add a color", yes: "Add" },
    );
    const name = (typed ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (!name) return;
    const there = (part === "size" ? allSizes : allColors).some(
      (other) => (other ?? "").toLowerCase() === name.toLowerCase(),
    );
    if (there) return setAddError(`This product already has the ${part} "${name}".`);
    setAddError(null);
    if (part === "size") setMoreSizes((current) => [...current, name]);
    else setMoreColors((current) => [...current, name]);
  };
  const dropOption = (part: "size" | "color", name: string) => {
    if (part === "size") setMoreSizes((current) => current.filter((one) => one !== name));
    else setMoreColors((current) => current.filter((one) => one !== name));
  };

  const was = (v: BatchVariant) =>
    batch?.lines.find((line) => line.variantId === v.id)?.quantity ?? 0;
  const now = (v: BatchVariant) => {
    const value = number(typed[v.id] ?? "");
    return value !== null && Number.isInteger(value) ? value : 0;
  };
  const find = (color: string | null, size: string | null) =>
    variants.find((v) => v.color === color && v.size === size);
  const sum = (list: BatchVariant[]) => list.reduce((total, v) => total + now(v), 0);

  const pieces = recordOnly ? (number(plainUnits) ?? 0) : sum(variants) + freshSum(() => true);
  const typedCost = cost.exact ?? number(cost.text);
  const total =
    typedCost === null ? null : cost.by === "total" ? typedCost : typedCost * pieces;
  const unit =
    typedCost === null ? null : cost.by === "unit" ? typedCost : pieces ? typedCost / pieces : null;
  const unitShown = cost.by === "unit" ? cost.text : unit === null ? "" : unit.toFixed(2);
  const totalShown =
    cost.by === "total" ? cost.text : total === null || !pieces ? "" : total.toFixed(2);

  // Pieces on orders not sent out yet that this change leaves with no stock
  // behind them: those orders wait for the next stock.
  const waits = recordOnly
    ? 0
    : variants.reduce((all, v) => {
        const short = (stock: number) => Math.min(v.waiting, Math.max(0, -stock));
        return all + Math.max(0, short(v.stock + now(v) - was(v)) - short(v.stock));
      }, 0);

  // The cross beside a size or color that has pieces in this batch takes it
  // out of the batch. On a saved batch that is the whole job: it says what
  // will happen, and after a yes it is saved. (While the batch still has
  // the color, the cross never means "remove it from the product".)
  const [takenOut, setTakenOut] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const mineOf = (part: "size" | "color", name: string) =>
    variants.filter((v) => (part === "color" ? v.color : v.size) === name);
  const inBatch = (part: "size" | "color", name: string) =>
    sum(mineOf(part, name)) > 0 || mineOf(part, name).some((v) => was(v) > 0);
  const takeOut = async (part: "size" | "color", name: string) => {
    if (pending || checking) return;
    const before = typed;
    const zeroed = { ...typed, ...Object.fromEntries(mineOf(part, name).map((v) => [v.id, "0"])) };
    setAddError(null);
    setTyped(zeroed);
    if (!batch) return setTakenOut(`"${name}" is now 0 in this batch.`);
    // Not wanted after all: the numbers go back as they were.
    if (!(await submit(zeroed, name))) setTyped(before);
  };

  // Sends the form. `values` are the boxes to send when they were only just
  // changed; `taking` names the color or size the cross is taking out.
  // Says whether it was sent.
  const submit = async (values: Record<string, string> = typed, taking?: string) => {
    // A box of a new size or color that holds something that is no whole
    // number ("2.5", "two") is said so, not saved as nothing.
    const unreadable = allColors.some((color) =>
      allSizes.some((size) => {
        if (!isNew(color, size)) return false;
        const text = (fresh[cell(color, size)] ?? "").trim();
        if (text === "") return false;
        const value = number(text);
        return value === null || !Number.isInteger(value) || value < 0;
      }),
    );
    if (unreadable) {
      setAddError("The pieces of a new size or color must be whole numbers (0 or more).");
      return false;
    }
    const nowIn = (v: BatchVariant) => {
      const value = number(values[v.id] ?? "");
      return value !== null && Number.isInteger(value) ? value : 0;
    };
    const pieces = recordOnly ? (number(plainUnits) ?? 0) : variants.reduce((all, v) => all + nowIn(v), 0) + freshSum(() => true);
    const data = new FormData();
    // Pieces taken out that are no longer there (sold, most often): the
    // question says what happens to them, and is asked before saving.
    const goesShort =
      batch !== null && !recordOnly && variants.some((v) => v.stock + nowIn(v) - was(v) < 0 && nowIn(v) < was(v));
    if (batch && (goesShort || taking)) {
      setChecking(true);
      try {
        const effect = goesShort
          ? await batchChangeEffect(batch.id, Object.fromEntries(variants.map((v) => [v.id, nowIn(v)]))).catch(() => null)
          : null;
        if (effect?.asks || taking) {
          const few = (n: number, one: string, many: string) => (n === 1 ? one : many);
          const out = effect?.out ?? variants.reduce((all, v) => all + Math.max(0, was(v) - nowIn(v)), 0);
          // Of the pieces left with no stock behind them: the ones that
          // already left the building.
          const sent = effect ? Math.max(0, effect.pending - effect.waiting) : 0;
          const sure = await confirmBox(
            [
              taking
                ? `Take "${taking}" out of this batch? ${out} ${few(out, "piece goes", "pieces go")} out of stock.`
                : `Take ${out} ${few(out, "piece", "pieces")} out of this batch?`,
              sent > 0
                ? `${sent} of them already went out on orders (dispatched or delivered): ${few(sent, "that one stays", "those stay")} as pending allocation of this product, and the next stock you add covers ${few(sent, "it", "them")} first.`
                : null,
              effect && effect.waiting > 0
                ? `${effect.waiting} ${few(effect.waiting, "is", "are")} on orders not sent out yet: those orders will show as waiting for stock until you add the next stock.`
                : null,
              effect && effect.dropped > 0
                ? `${effect.dropped} ${few(effect.dropped, "piece", "pieces")} written off as damaged or corrected will no longer count.`
                : null,
              "Nothing else changes: no order, no payment and no other product is touched.",
            ]
              .filter(Boolean)
              .join(" "),
            { title: "Take pieces out of the batch", yes: "Yes, take out", no: "Not yet", danger: true },
          );
          if (!sure) return false;
          if (effect?.asks) data.set("short", "yes");
        }
      } finally {
        setChecking(false);
      }
    }
    data.set("note", note);
    // Anything typed that is not a number goes as it is, so it gets refused.
    data.set(
      "totalPaid",
      cost.text.trim() === ""
        ? ""
        : cost.by === "total" || typedCost === null
          ? cost.text.trim()
          : (typedCost * pieces).toFixed(2),
    );
    if (recordOnly) data.set("units", plainUnits.trim());
    // Every box that was shown is sent, an empty one as 0: a size that is
    // missing was not on the screen, and is left alone.
    data.set("shown", "all");
    for (const v of variants) {
      const raw = (values[v.id] ?? "").trim();
      data.set(`qty:${v.id}`, raw || "0");
    }
    if (moreSizes.length || moreColors.length) {
      data.set(
        "added",
        JSON.stringify({
          sizes: moreSizes,
          colors: moreColors,
          quantities: allColors.flatMap((color) =>
            allSizes
              .filter((size) => isNew(color, size) && freshNow(color, size) > 0)
              .map((size) => ({ size, color, quantity: freshNow(color, size) })),
          ),
        }),
      );
    }
    onSave(data);
    return true;
  };

  const field = "input tabular-nums";
  return (
    <Modal
      wide
      title={batch ? "Edit Purchase Batch" : "Add Purchase Batch"}
      subtitle={
        batch
          ? `Recorded on ${batch.date}`
          : "Type how many pieces arrived of each color and size, and what one piece cost."
      }
      onClose={onClose}
    >
      <form
        data-batch-form
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !checking) submit();
        }}
      >
        <div className="space-y-4 p-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <label className="block">
              <span className="label">Supplier / Batch</span>
              <input
                data-autofocus
                aria-label="Supplier / Batch"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Supplier name or batch number"
                className="input"
              />
            </label>
            <label className="block">
              <span className="label">Unit cost ({currency})</span>
              <input
                aria-label="Unit cost"
                inputMode="decimal"
                value={unitShown}
                onChange={(event) => setCost({ by: "unit", text: event.target.value })}
                placeholder="0.00"
                className={field}
              />
            </label>
            <label className="block">
              <span className="label">Total cost ({currency})</span>
              <input
                aria-label="Total cost"
                inputMode="decimal"
                value={totalShown}
                onChange={(event) => setCost({ by: "total", text: event.target.value })}
                placeholder="0.00"
                className={field}
              />
            </label>
          </div>

          {recordOnly ? (
            <div>
              <label className="block max-w-40">
                <span className="label">Units</span>
                <input
                  aria-label="Units"
                  inputMode="numeric"
                  value={plainUnits}
                  onChange={(event) => setPlainUnits(event.target.value)}
                  className={field}
                />
              </label>
              <p className="mt-2 text-xs text-stone-500">
                This is an older record without sizes and colors. Changing it corrects the record
                only; it does not add or remove stock.
              </p>
            </div>
          ) : (
            <div>
              <p className="label">Units by color and size</p>
              <div className="overflow-x-auto rounded-lg border border-stone-200">
                <table className="w-full border-collapse text-sm tabular-nums" data-batch-grid>
                  <thead>
                    <tr>
                      <th className="th w-36">Color</th>
                      {allSizes.map((size) => (
                        <th key={size ?? "-"} className="th min-w-16 text-center">
                          {size ?? "One size"}
                          {size !== null && moreSizes.includes(size) && (
                            <NewMark onRemove={() => dropOption("size", size)} what={`size ${size}`} />
                          )}
                          {/* A size the product already has: the cross takes it off the product. */}
                          {size !== null && !moreSizes.includes(size) &&
                            (inBatch("size", size) ? (
                              <TakeOut part="size" name={size} onClick={() => takeOut("size", size)} />
                            ) : (
                              <RemoveOption productId={productId} part="size" name={size} onError={setAddError} always />
                            ))}
                        </th>
                      ))}
                      <th className="th w-10 px-1 text-center">
                        <button
                          type="button"
                          data-add-size
                          aria-label="Add a size"
                          title="Add a size"
                          onClick={() => addOption("size")}
                          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-brand bg-white text-brand hover:bg-brand-50"
                        >
                          <Plus className="size-3.5" strokeWidth={2.4} />
                        </button>
                      </th>
                      <th className="th w-20 text-center">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allColors.map((color) => (
                      <tr key={color ?? "-"} className="border-b border-stone-100">
                        <th className="px-3 py-1.5 text-left font-semibold whitespace-nowrap">
                          <span className="flex items-center gap-2">
                            <span
                              className="size-3 shrink-0 rounded-sm border border-stone-300"
                              style={{ backgroundColor: colorDot(color) }}
                            />
                            {color ?? "—"}
                            {color !== null && moreColors.includes(color) && (
                              <NewMark onRemove={() => dropOption("color", color)} what={`color ${color}`} />
                            )}
                            {color !== null && !moreColors.includes(color) &&
                              (inBatch("color", color) ? (
                                <TakeOut part="color" name={color} onClick={() => takeOut("color", color)} />
                              ) : (
                                <RemoveOption productId={productId} part="color" name={color} onError={setAddError} always />
                              ))}
                          </span>
                        </th>
                        {allSizes.map((size) => {
                          const v = find(color, size);
                          if (!v && isNew(color, size)) {
                            // A piece that does not exist yet: it is made
                            // when the batch is saved.
                            const at = cell(color, size);
                            return (
                              <td key={size ?? "-"} className="px-1 py-1 text-center">
                                <input
                                  inputMode="numeric"
                                  data-new-piece
                                  aria-label={`${color ?? ""} ${size ?? ""}`.trim() || "Quantity"}
                                  value={fresh[at] ?? ""}
                                  placeholder="0"
                                  onChange={(event) =>
                                    setFresh((current) => ({ ...current, [at]: event.target.value }))
                                  }
                                  className="input mx-auto w-16 border-brand-200 bg-brand-50 px-1 py-1 text-center"
                                />
                                <span className="mt-0.5 block text-[11px] text-brand">new</span>
                              </td>
                            );
                          }
                          if (!v) {
                            return (
                              <td key={size ?? "-"} className="px-2 py-1.5 text-center text-stone-300">
                                —
                              </td>
                            );
                          }
                          // What is compared is what is left in the building:
                          // only pieces that really went out (dispatched or
                          // delivered) are taken off. Orders not sent out yet
                          // are still here, so they are not taken off.
                          const here = v.stock + v.waiting;
                          const after = here + now(v) - was(v);
                          const stockAfter = v.stock + now(v) - was(v);
                          // Marked when this change takes out pieces that
                          // already left on orders: saving asks first. (A
                          // size that is owed is below zero already.)
                          const refused = after < 0 && after < here;
                          return (
                            <td key={v.id} className="px-1 py-1 text-center">
                              <input
                                inputMode="numeric"
                                aria-label={`${color ?? ""} ${size ?? ""}`.trim() || "Quantity"}
                                data-goes-short={refused || undefined}
                                value={typed[v.id] ?? ""}
                                placeholder="0"
                                onChange={(event) =>
                                  setTyped((current) => ({ ...current, [v.id]: event.target.value }))
                                }
                                className={
                                  "input mx-auto w-16 px-1 py-1 text-center " +
                                  (refused ? "border-amber-500 text-amber-800" : "")
                                }
                              />
                              <span
                                data-left
                                title={
                                  `${v.gone} sold and gone (dispatched or delivered)` +
                                  (v.waiting > 0 ? `, ${v.waiting} on orders not sent out yet` : "") +
                                  `. Stock number ${v.stock}` +
                                  (stockAfter === v.stock ? "" : ` → ${stockAfter}`)
                                }
                                className={
                                  "mt-0.5 block text-[11px] " +
                                  (refused ? "font-semibold text-amber-700" : "text-stone-400")
                                }
                              >
                                {after === here ? `left ${here}` : `left ${here} → ${after}`}
                              </span>
                            </td>
                          );
                        })}
                        <td />
                        <td className="bg-stone-50 px-3 py-1.5 text-center font-bold">
                          {sum(variants.filter((v) => v.color === color)) +
                            freshSum((itsColor) => itsColor === color)}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={allSizes.length + 3} className="px-3 py-2">
                        <button
                          type="button"
                          data-add-color
                          onClick={() => addOption("color")}
                          className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-brand hover:underline"
                        >
                          <Plus className="size-3.5" strokeWidth={2.4} /> Add a color
                        </button>
                      </td>
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr className="bg-brand-100 font-bold">
                      <th className="px-3 py-2 text-left">Total</th>
                      {allSizes.map((size) => (
                        <td key={size ?? "-"} className="px-2 py-2 text-center">
                          {sum(variants.filter((v) => v.size === size)) +
                            freshSum((_color, itsSize) => itsSize === size)}
                        </td>
                      ))}
                      <td />
                      <td className="bg-brand px-3 py-2 text-center text-white" data-batch-units>
                        {pieces}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {waits > 0 && (
                <p data-waits-note className="mt-2 rounded-md bg-brand-50 px-3 py-1.5 text-xs text-stone-700">
                  <b>{waits}</b> {waits === 1 ? "piece is" : "pieces are"} on orders not sent out yet
                  (new, airway bill printed, or waiting for the rider):{" "}
                  {waits === 1 ? "that order waits" : "those orders wait"} for the next stock you add.
                </p>
              )}
              <p className="mt-2 text-xs text-stone-500">
                The small number under a box is what is left in the building: only pieces that
                really went out (dispatched or delivered) are taken off, not orders that are placed
                but not sent out yet.{" "}
                {batch
                  ? "Changing a number here changes the stock by the difference."
                  : "Saving adds these pieces to your stock."}{" "}
                A size or color that is new can be added with the + buttons: it is saved with the
                batch. The small cross beside a size or color takes it out of this batch: it asks
                first, then saves. Pieces of it that were already sold stay as pending allocation of
                this product, and the next stock you add covers them first. On one that is not in
                this batch, the cross removes it from the product, when it has no stock and was
                never ordered.
              </p>
              {takenOut && !addError && (
                <p role="status" data-taken-out className="mt-1 text-sm font-semibold text-amber-800">
                  {takenOut}
                </p>
              )}
              {addError && (
                <p role="alert" className="mt-1 text-sm font-semibold text-rose-700">
                  {addError}
                </p>
              )}
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm font-semibold text-rose-700">
              {error}
            </p>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
          {batch && (
            <button
              type="button"
              disabled={pending}
              aria-label="Delete this batch"
              onClick={onDelete}
              className="btn-secondary text-rose-700"
            >
              <Trash2 className="size-4" /> Delete
            </button>
          )}
          <p className="ml-auto text-sm tabular-nums" data-batch-summary>
            <b>{pieces}</b> {pieces === 1 ? "unit" : "units"}
            {unit !== null && total !== null && pieces > 0 && (
              <>
                {" "}
                × {formatMoney(unit, currency)} = <b>{formatMoney(total, currency)}</b>
              </>
            )}
          </p>
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={pending || checking} className="btn px-5">
            {pending || checking ? "Saving…" : batch ? "Save changes" : "Save batch"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

// The small cross beside a size or a color that has pieces in this batch:
// it takes them out of the batch (the boxes go to 0, to be saved).
function TakeOut({ part, name, onClick }: { part: "size" | "color"; name: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-take-out={part}
      aria-label={`Take the ${part} ${name} out of this batch`}
      title={`Take this ${part} out of this batch`}
      onClick={onClick}
      className="ml-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded align-middle text-stone-400 hover:bg-amber-100 hover:text-amber-800"
    >
      <X className="size-3" strokeWidth={2.6} />
    </button>
  );
}

// Beside a size or color that was added in the form: it is new, and can be
// taken off again before saving.
function NewMark({ onRemove, what }: { onRemove: () => void; what: string }) {
  return (
    <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-brand-100 px-1 py-px align-middle text-[10px] font-bold text-brand-700">
      new
      <button
        type="button"
        aria-label={`Take off the new ${what}`}
        title="Take it off again"
        onClick={onRemove}
        className="cursor-pointer leading-none hover:text-rose-700"
      >
        ×
      </button>
    </span>
  );
}
