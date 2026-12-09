"use client";

import { useState } from "react";
import { Modal } from "@/components/modal";
import { formatMoney, variantLabel } from "@/lib/format";

export type FixBatch = {
  id: string;
  date: string;
  note: string | null;
  units: number;
  totalCost: number | null;
  lines: { variantId: string; quantity: number }[];
};

// What was counted of one size and color, and what the system had on the shelf.
export type CountedLine = { variantId: string; counted: number; expected: number };

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

// "Fix a batch": a fresh count set side by side with one purchase batch,
// for when that batch was counted wrong on the day it came in. Pick the
// batch; the table shows what the count found and what the batch would
// become. Confirming corrects the batch by those pieces. The stock was
// already set from the count (or, for a count that waits, moves with it).
export function CountIntoBatch({
  batches,
  variants,
  lines,
  stockSet,
  currency,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  batches: FixBatch[];
  // In the order of the grid, to name each line.
  variants: { id: string; size: string | null; color: string | null }[];
  lines: CountedLine[];
  // The stock was already set from this count: it stays as it is.
  stockSet: boolean;
  currency: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  // The batch, and the difference shown for each size and color.
  onConfirm: (batchId: string, shown: Record<string, number>) => void;
}) {
  const [batchId, setBatchId] = useState("");
  const batch = batches.find((one) => one.id === batchId) ?? null;
  const rows = variants
    .map((variant) => {
      const line = lines.find((one) => one.variantId === variant.id);
      if (!line) return null;
      const had = batch?.lines.find((one) => one.variantId === variant.id)?.quantity ?? 0;
      const change = line.counted - line.expected;
      return { ...line, label: variantLabel(variant), change, had, becomes: had + change };
    })
    .filter((row) => row !== null);
  const changed = rows.filter((row) => row.change !== 0);
  const short = batch ? changed.filter((row) => row.becomes < 0) : [];
  const total = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((sum, row) => sum + pick(row), 0);
  const net = total((row) => row.change);
  const units = batch ? batch.units + net : 0;
  const unitCost = batch && batch.totalCost !== null && batch.units > 0 ? batch.totalCost / batch.units : null;
  const problem =
    changed.length === 0
      ? "This count found what the system had, so there is nothing to correct in a batch."
      : short.length > 0
        ? `This batch only had ${short[0].had} of ${short[0].label}, and the count found ${-short[0].change} fewer. Pick another batch.`
        : batch && units <= 0
          ? "That would leave the batch with no pieces at all. Delete the batch instead."
          : null;

  return (
    <Modal
      title="Fix a batch with this count"
      subtitle="For a batch that was counted wrong when it came in: what the count found goes into that batch, as pieces bought."
      onClose={onClose}
      wide
    >
      <div className="space-y-3 p-4 text-sm" data-count-into-batch>
        <label className="block">
          <span className="label">Which batch was counted wrong?</span>
          <select
            aria-label="Batch"
            value={batchId}
            onChange={(event) => setBatchId(event.target.value)}
            className="input"
            data-autofocus
          >
            <option value="">Choose the batch…</option>
            {batches.map((one) => (
              <option key={one.id} value={one.id}>
                {one.note ?? "Stock received"} · {one.date} · {one.units} {one.units === 1 ? "piece" : "pieces"}
              </option>
            ))}
          </select>
        </label>

        <div className="max-h-[50dvh] overflow-auto rounded-xl border border-stone-200">
          <table className="w-full text-xs tabular-nums" data-batch-compare>
            <thead className="sticky top-0">
              <tr className="bg-brand-50 text-left">
                <th className="px-2.5 py-1.5 font-bold" rowSpan={2}>
                  Size / color
                </th>
                <th className="border-l border-stone-200 px-2.5 py-1 text-center font-bold" colSpan={3}>
                  Your count
                </th>
                <th className="border-l border-stone-200 px-2.5 py-1 text-center font-bold" colSpan={2}>
                  The batch
                </th>
              </tr>
              <tr className="bg-brand-50 text-stone-600">
                <th className="border-l border-stone-200 px-2.5 py-1 text-center font-semibold">System had</th>
                <th className="px-2.5 py-1 text-center font-semibold">Counted</th>
                <th className="px-2.5 py-1 text-center font-semibold">Difference</th>
                <th className="border-l border-stone-200 px-2.5 py-1 text-center font-semibold">Says now</th>
                <th className="px-2.5 py-1 text-center font-semibold">Becomes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((row) => (
                <tr
                  key={row.variantId}
                  data-compare-row={row.label}
                  className={row.change === 0 ? "text-stone-400" : batch && row.becomes < 0 ? "bg-rose-50" : ""}
                >
                  <th className="px-2.5 py-1.5 text-left font-semibold whitespace-nowrap">{row.label}</th>
                  <td className="border-l border-stone-100 px-2.5 py-1.5 text-center">
                    {row.expected < 0 ? `−${-row.expected}` : row.expected}
                  </td>
                  <td className="px-2.5 py-1.5 text-center">{row.counted}</td>
                  <td
                    className={
                      "px-2.5 py-1.5 text-center font-bold " +
                      (row.change < 0 ? "text-rose-700" : row.change > 0 ? "text-emerald-700" : "")
                    }
                  >
                    {row.change === 0 ? "same" : signed(row.change)}
                  </td>
                  <td className="border-l border-stone-100 px-2.5 py-1.5 text-center">{batch ? row.had : "—"}</td>
                  <td
                    className={
                      "px-2.5 py-1.5 text-center font-bold " + (batch && row.becomes < 0 ? "text-rose-700" : "")
                    }
                  >
                    {batch ? (row.change === 0 ? row.had : row.becomes) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-brand-50 font-bold" data-compare-total>
                <th className="px-2.5 py-1.5 text-left">Total</th>
                <td className="border-l border-stone-200 px-2.5 py-1.5 text-center">{total((row) => row.expected)}</td>
                <td className="px-2.5 py-1.5 text-center">{total((row) => row.counted)}</td>
                <td className="px-2.5 py-1.5 text-center">{net === 0 && changed.length === 0 ? "same" : signed(net)}</td>
                <td className="border-l border-stone-200 px-2.5 py-1.5 text-center">{batch ? batch.units : "—"}</td>
                <td className="px-2.5 py-1.5 text-center">{batch ? units : "—"}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {rows.some((row) => row.expected < 0) && (
          <p className="text-xs text-stone-600" data-below-zero-note>
            A minus under “System had” means more of that size were sent out than the system had. Those
            pieces came in with a batch too, so they are added.
          </p>
        )}
        {batch && !problem && (
          <p className="rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-700" data-batch-after>
            The batch goes from <b>{batch.units}</b> to <b>{units}</b> pieces.{" "}
            {stockSet ? (
              "The stock stays as you counted it."
            ) : (
              <>
                The stock moves by the same <b>{signed(net)}</b>.
              </>
            )}
            {unitCost !== null && batch.totalCost !== null && (
              <>
                {" "}
                Unit cost stays {formatMoney(unitCost, currency)}; total cost {formatMoney(batch.totalCost, currency)} →{" "}
                <b>{formatMoney(unitCost * units, currency)}</b>.
              </>
            )}
          </p>
        )}
        {(problem && (batch || changed.length === 0)) || error ? (
          <p role="alert" className="text-sm font-semibold text-rose-700">
            {error ?? problem}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary btn-sm">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !batch || problem !== null}
            onClick={() =>
              batch && onConfirm(batch.id, Object.fromEntries(rows.map((row) => [row.variantId, row.change])))
            }
            className="btn btn-sm"
          >
            {busy ? "Correcting…" : "Correct this batch"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
