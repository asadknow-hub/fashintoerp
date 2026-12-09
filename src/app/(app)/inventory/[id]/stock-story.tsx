"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Modal } from "@/components/modal";
import { variantLabel } from "@/lib/format";
import { type StockStory, type StoryMove, stockStory } from "./sold-actions";
import { OrderLines } from "./sold-report";

// The pop-up behind a stock number: "where this number comes from". The
// sum on top (what came in, less what left, is what should be there), and
// under it the list behind each line: the batches, the orders, and what was
// taken off or corrected by hand. So a number that does not agree with the
// shelf can be traced to the batch or the order that is wrong.

type Piece = { id: string; size: string | null; color: string | null };

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
const plain = (n: number) => (n < 0 ? `−${-n}` : String(n));

// Batches, write-offs or corrections: what was done, when and by whom.
function Moves({ list, total, kind }: { list: StoryMove[]; total: number; kind: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table className="w-full text-sm" data-story-moves={kind}>
        <thead>
          <tr className="bg-stone-50 text-left text-xs text-stone-600">
            <th className="px-3 py-1.5 font-semibold">Day</th>
            <th className="px-3 py-1.5 font-semibold">What</th>
            <th className="px-3 py-1.5 font-semibold">By</th>
            <th className="px-3 py-1.5 text-right font-semibold">Pieces</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {list.map((move) => (
            <tr key={move.key} data-story-move>
              <td className="px-3 py-1.5 whitespace-nowrap">{move.day}</td>
              <td className="px-3 py-1.5">{move.what}</td>
              <td className="max-w-36 truncate px-3 py-1.5">{move.by ?? "—"}</td>
              <td
                className={
                  "px-3 py-1.5 text-right font-bold tabular-nums " +
                  (move.pieces < 0 ? "text-rose-700" : "text-emerald-700")
                }
              >
                {signed(move.pieces)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-stone-100 font-bold">
            <td className="px-3 py-1.5" colSpan={3}>
              {list.length} {list.length === 1 ? "line" : "lines"}
            </td>
            <td className="px-3 py-1.5 text-right tabular-nums">{signed(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function StockStoryBox({
  productId,
  title,
  pieces,
  parcels = 0,
  onClose,
}: {
  productId: string;
  // What was clicked: "Maroon · M", "Maroon", "Size M" or "All sizes and colors".
  title: string;
  pieces: Piece[];
  // Pieces of these that are packed in parcels for orders not sent out yet:
  // in the building, but not on the shelf.
  parcels?: number;
  onClose: () => void;
}) {
  const [story, setStory] = useState<StockStory | null>(null);
  const [error, setError] = useState(false);
  const ids = pieces.map((piece) => piece.id).join(",");
  useEffect(() => {
    let live = true;
    stockStory(productId, ids.split(",")).then(
      (found) => live && setStory(found),
      () => live && setError(true),
    );
    return () => {
      live = false;
    };
  }, [productId, ids]);

  const many = pieces.length > 1;
  const labelOf = (id: string) => {
    const piece = pieces.find((one) => one.id === id);
    return piece ? variantLabel(piece) || "—" : "—";
  };
  const few = (n: number) => `${plain(n)} ${Math.abs(n) === 1 ? "piece" : "pieces"}`;
  const shelf = story ? story.stock + story.waitingPieces : 0;
  const jump = (to: string) =>
    document.querySelector(`[data-story-list="${to}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  // One line of the sum on top. With a list behind it, it is a button.
  const row = (key: string, label: string, value: string, list: boolean, strong = false) => (
    <tr
      key={key}
      data-story-row={key}
      className={strong ? "bg-brand-50 font-bold" : ""}
    >
      <td className="px-3 py-1.5">
        {list ? (
          <button
            type="button"
            onClick={() => jump(key)}
            title="See the list"
            className="cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:text-brand"
          >
            {label}
          </button>
        ) : (
          label
        )}
      </td>
      <td className="px-3 py-1.5 text-right font-bold tabular-nums">{value}</td>
    </tr>
  );

  return (
    <Modal
      wide
      title={`Where this number comes from: ${title}`}
      subtitle="What came in, what left, and what that leaves. Click a line to see its list."
      onClose={onClose}
    >
      <div className="max-h-[72dvh] space-y-4 overflow-y-auto p-4 text-sm" data-stock-story>
        {error && (
          <p role="alert" className="font-semibold text-rose-700">
            The list could not be loaded. Check the connection and try again.
          </p>
        )}
        {story === null && !error && (
          <p className="flex items-center gap-2 py-6 text-stone-600">
            <LoaderCircle className="size-4 animate-spin" /> Working it out…
          </p>
        )}
        {story && (
          <>
            <div className="overflow-hidden rounded-xl border border-stone-200">
              <table className="w-full text-sm" data-story-sum>
                <tbody className="divide-y divide-stone-100">
                  {row("in", "Came in (batches bought)", signed(story.cameInPieces), story.cameIn.length > 0)}
                  {row(
                    "gone",
                    "Sold and gone (orders Dispatched or Delivered)",
                    signed(-story.gonePieces),
                    story.gone.length > 0,
                  )}
                  {story.lost.length > 0 &&
                    row("lost", "Damaged / lost", signed(story.lostPieces), true)}
                  {story.corrected.length > 0 &&
                    row("corrected", "Corrected by a count", signed(story.correctedPieces), true)}
                  {row(
                    "shelf",
                    parcels > 0
                      ? `= Should be here: ${plain(shelf - parcels)} on the shelf and ${parcels} packed in parcels`
                      : "= Should be on the shelf",
                    plain(shelf),
                    false,
                    true,
                  )}
                  {row(
                    "waiting",
                    "For orders not sent out yet",
                    signed(-story.waitingPieces),
                    story.waiting.length > 0,
                  )}
                  {row("stock", "= Free to sell (the stock number)", plain(story.stock), false, true)}
                </tbody>
              </table>
            </div>
            {shelf < 0 && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-story-short>
                The shelf can&apos;t hold less than nothing: {few(-shelf)} more went out than the system
                ever had come in. A batch is missing or was typed too low, or an order was sent with
                the wrong size or color. A fresh count puts the number right.
              </p>
            )}

            {story.cameIn.length > 0 && (
              <section data-story-list="in" className="scroll-mt-2">
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">Came in: {few(story.cameInPieces)}</h3>
                <Moves list={story.cameIn} total={story.cameInPieces} kind="in" />
              </section>
            )}
            {story.gone.length > 0 && (
              <section data-story-list="gone" className="scroll-mt-2">
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                  Sold and gone: {few(story.gonePieces)}
                </h3>
                <OrderLines
                  lines={story.gone}
                  total={story.gonePieces}
                  kind="gone"
                  labelOf={many ? labelOf : undefined}
                />
              </section>
            )}
            {story.waiting.length > 0 && (
              <section data-story-list="waiting" className="scroll-mt-2">
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                  For orders not sent out yet: {few(story.waitingPieces)}
                </h3>
                <OrderLines
                  lines={story.waiting}
                  total={story.waitingPieces}
                  kind="waiting"
                  labelOf={many ? labelOf : undefined}
                />
              </section>
            )}
            {story.lost.length > 0 && (
              <section data-story-list="lost" className="scroll-mt-2">
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">Damaged / lost: {few(-story.lostPieces)}</h3>
                <Moves list={story.lost} total={story.lostPieces} kind="lost" />
              </section>
            )}
            {story.corrected.length > 0 && (
              <section data-story-list="corrected" className="scroll-mt-2">
                <h3 className="mb-1.5 text-xs font-bold text-stone-700">
                  Corrected by a count: {signed(story.correctedPieces)}
                </h3>
                <Moves list={story.corrected} total={story.correctedPieces} kind="corrected" />
              </section>
            )}
            <p className="text-xs text-stone-500">
              Pieces that came back into stock (a return, an exchange, a cancelled order) are already
              taken off the orders. An order opens in a new tab.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
