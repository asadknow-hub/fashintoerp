"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "@/components/modal";
import { variantLabel } from "@/lib/format";
import { type PendingReport, pendingReport, type SoldLine, type SoldReport, soldReport } from "./sold-actions";

// The pop-up behind a number of the "Sold & gone" view: the orders those
// pieces left on, and under them the orders not sent out yet (which the
// number leaves out). Each order opens in a new tab, so this list stays.

type Piece = { id: string; size: string | null; color: string | null };

// A list of orders with the pieces each one has, and their total.
export function OrderLines({
  lines,
  total,
  kind,
  labelOf,
}: {
  lines: SoldLine[];
  total: number;
  // Orders that were sent out, or ones that are not sent out yet.
  kind: "gone" | "waiting";
  // With more than one size or color in the list: what to call each.
  labelOf?: (variantId: string) => string;
}) {
  const many = !!labelOf;
  return (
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
              {many && <td className="px-3 py-1.5 whitespace-nowrap">{labelOf?.(line.variantId)}</td>}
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
}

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
                <OrderLines lines={report.gone} total={report.gonePieces} kind="gone" labelOf={many ? labelOf : undefined} />
              )}
            </section>
            {report.waiting.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                  Not counted, not sent out yet: {few(report.waitingPieces)}
                </h3>
                <OrderLines lines={report.waiting} total={report.waitingPieces} kind="waiting" labelOf={many ? labelOf : undefined} />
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

// The pop-up behind "N pieces pending allocation": the sizes and colors
// that are owed pieces, and the orders those pieces are on.
export function PendingReportBox({ productId, onClose }: { productId: string; onClose: () => void }) {
  const [report, setReport] = useState<PendingReport | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    pendingReport(productId).then(
      (found) => live && setReport(found),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [productId]);
  const few = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;
  const sum = (lines: SoldLine[]) => lines.reduce((all, line) => all + line.pieces, 0);

  return (
    <Modal
      wide
      title="Pending allocation"
      subtitle={
        report
          ? `${few(report.pieces)} sold on orders with no stock on record behind ${report.pieces === 1 ? "it" : "them"}`
          : "Which pieces, and on which orders"
      }
      onClose={onClose}
    >
      <div className="max-h-[72dvh] space-y-4 overflow-y-auto p-4 text-sm" data-pending-report>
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
        {report?.groups.length === 0 && (
          <p className="py-6 text-center text-stone-600" data-pending-none>
            Nothing is pending allocation now.
          </p>
        )}
        {report?.groups.map((group) => (
          <section
            key={group.variantId}
            data-pending-group={[group.color, group.size].filter(Boolean).join(" · ") || "This product"}
            className="space-y-2"
          >
            <h3 className="flex items-center justify-between gap-3 rounded-lg bg-amber-50 px-3 py-1.5 font-bold text-amber-900">
              <span>{[group.color, group.size].filter(Boolean).join(" · ") || "This product"}</span>
              <span className="tabular-nums" data-pending-pieces>
                {few(group.pieces)}
              </span>
            </h3>
            {group.waiting.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold text-stone-700">
                  On orders not sent out yet: they wait for stock
                </p>
                <OrderLines lines={group.waiting} total={sum(group.waiting)} kind="waiting" />
              </div>
            )}
            {group.sent.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold text-stone-700">
                  Already sent out, with no stock on record (the latest orders)
                </p>
                <OrderLines lines={group.sent} total={sum(group.sent)} kind="gone" />
              </div>
            )}
            {group.other > 0 && (
              <p className="text-xs text-stone-600" data-pending-other>
                {few(group.other)} more that no order still on record accounts for.
              </p>
            )}
          </section>
        ))}
        {report && report.groups.length > 0 && (
          <p className="text-xs text-stone-500">
            The stock on record goes to the oldest orders first, so the pieces with nothing behind
            them are on the newest ones. The next stock you add covers them first. An order opens in
            a new tab.
          </p>
        )}
      </div>
    </Modal>
  );
}
