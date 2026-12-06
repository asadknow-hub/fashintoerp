"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "@/components/modal";
import { variantLabel } from "@/lib/format";
import { type SoldLine, type SoldReport, soldReport } from "./sold-actions";

// The pop-up behind a number of the "Sold & gone" view: the orders those
// pieces left on, and under them the orders not sent out yet (which the
// number leaves out). Each order opens in a new tab, so this list stays.

type Piece = { id: string; size: string | null; color: string | null };

export function SoldReportBox({
  productId,
  title,
  pieces,
  onClose,
}: {
  productId: string;
  // What was clicked: "Maroon · M", "Maroon", "Size M" or "All sizes and colors".
  title: string;
  // The sizes and colors the number is of.
  pieces: Piece[];
  onClose: () => void;
}) {
  const [report, setReport] = useState<SoldReport | null>(null);
  const [error, setError] = useState(false);
  const ids = pieces.map((piece) => piece.id).join(",");
  useEffect(() => {
    let live = true;
    soldReport(productId, ids.split(",")).then(
      (found) => live && setReport(found),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [productId, ids]);

  const few = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;
  const many = pieces.length > 1;
  const labelOf = (id: string) => {
    const piece = pieces.find((one) => one.id === id);
    return piece ? variantLabel(piece) || "—" : "—";
  };
  const table = (lines: SoldLine[], total: number, kind: "gone" | "waiting") => (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm" data-sold-lines={kind}>
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Order</th>
            <th className="px-3 py-1.5 font-semibold">Customer</th>
            {many && <th className="px-3 py-1.5 font-semibold">Size / color</th>}
            <th className="px-3 py-1.5 font-semibold">{kind === "gone" ? "Sent out" : "Taken"}</th>
            <th className="px-3 py-1.5 font-semibold">Status</th>
            <th className="px-3 py-1.5 font-semibold">With</th>
            <th className="px-3 py-1.5 text-right font-semibold">Pieces</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {lines.map((line) => (
            <tr key={line.key} data-sold-line>
              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                {line.orderId ? (
                  <a
                    href={`/orders/${line.orderId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-brand hover:underline"
                  >
                    {line.order}
                  </a>
                ) : (
                  line.order
                )}
              </td>
              <td className="max-w-40 truncate px-3 py-1.5">{line.customer ?? "—"}</td>
              {many && <td className="px-3 py-1.5 whitespace-nowrap">{labelOf(line.variantId)}</td>}
              <td className="px-3 py-1.5 whitespace-nowrap">{line.day ?? "—"}</td>
              <td className="px-3 py-1.5">{line.status}</td>
              <td className="max-w-36 truncate px-3 py-1.5">{line.with ?? "—"}</td>
              <td className="px-3 py-1.5 text-right font-bold tabular-nums">{line.pieces}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className={kind === "gone" ? "bg-brand-100 font-bold" : "bg-stone-100 font-bold"}>
            <td className="px-3 py-1.5" colSpan={many ? 6 : 5}>
              {lines.length} {lines.length === 1 ? "order line" : "order lines"}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums" data-sold-lines-total={kind}>
              {total}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );

  return (
    <Modal
      wide
      title={`Sold and gone: ${title}`}
      subtitle={
        report
          ? `${few(report.gonePieces)} on orders Dispatched or Delivered` +
            (report.waitingPieces > 0 ? ` · ${few(report.waitingPieces)} more on orders not sent out yet` : "")
          : "The orders behind this number"
      }
      onClose={onClose}
    >
      <div className="max-h-[72dvh] space-y-4 overflow-y-auto p-4 text-sm" data-sold-report>
        {error && (
          <p role="alert" className="font-semibold text-rose-700">
            The list could not be loaded. Check the connection and try again.
          </p>
        )}
        {report === null && !error && (
          <p className="flex items-center gap-2 py-6 text-stone-600">
            <LoaderCircle className="size-4 animate-spin" /> Finding the orders…
          </p>
        )}
        {report && (
          <>
            <section>
              <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                Sold and gone: {few(report.gonePieces)}
              </h3>
              {report.gone.length === 0 ? (
                <p className="rounded-xl border border-stone-200 px-3 py-4 text-center text-stone-600" data-sold-none>
                  Nothing of this has been sent out yet.
                </p>
              ) : (
                table(report.gone, report.gonePieces, "gone")
              )}
            </section>
            {report.waiting.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                  Not counted, not sent out yet: {few(report.waitingPieces)}
                </h3>
                {table(report.waiting, report.waitingPieces, "waiting")}
              </section>
            )}
            <p className="text-xs text-stone-500">
              Pieces that came back into stock (a return, an exchange, a cancelled order) are already
              taken off. An order opens in a new tab.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
