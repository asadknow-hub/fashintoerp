"use client";

import { askText, confirmBox } from "@/components/ask";
import { Ban, Pencil, Plus, Shirt, Truck, Warehouse } from "lucide-react";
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
  addVariants,
  adjustStockGrid,
  applyCount,
  deleteCount,
  fixBatchFromCount,
  renameOption,
  saveCount,
  setStopAtZero,
  undoCount,
} from "../actions";
import { type CountedLine, CountIntoBatch, type FixBatch } from "./count-into-batch";
import { RemoveOption } from "./option-remove";
import { SoldReportBox } from "./sold-report";
import { StockStoryBox } from "./stock-story";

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

// "Add a size" and "Add a color", under the table: the new size is added
// for every color of the product, the new color in every size. On a product
// made with no sizes or colors, the first one names its blank piece.
function AddOption({
  productId,
  part,
  onError,
}: {
  productId: string;
  part: "color" | "size";
  onError: (message: string | null) => void;
}) {
  const [working, start] = useTransition();
  return (
    <button
      type="button"
      data-grid-add={part}
      disabled={working}
      onClick={async () => {
        const typed = await askText(
          part === "size"
            ? "The new size (XL, say). It is added for every color of this product, with no stock."
            : "The new color. It is added in every size of this product, with no stock.",
          { title: part === "size" ? "Add a size" : "Add a color", yes: "Add" },
        );
        const name = (typed ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
        if (!name) return;
        start(async () => {
          const form = new FormData();
          form.set(part, name);
          form.set("stock", "0");
          const result = await addVariants(productId, null, form);
          onError(result?.error ?? null);
        });
      }}
      className={
        "inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-brand bg-white px-2.5 py-1 text-xs font-semibold text-brand hover:bg-brand-50 " +
        (working ? "opacity-50" : "")
      }
    >
      <Plus className="size-3.5" strokeWidth={2.4} /> {part === "size" ? "Add a size" : "Add a color"}
    </button>
  );
}

export type GridVariant = {
  id: string;
  size: string | null;
  color: string | null;
  // Free to sell: the pieces of orders not sent out yet are already off it.
  stock: number;
  // Pieces that left on orders sent out (dispatched or delivered), less what
  // came back; and pieces on orders not sent out yet.
  gone: number;
  waiting: number;
  // Taken off as damaged or lost, less what was put back.
  lost: number;
  lowStockAt: number;
};

// An order not sent out yet that holds pieces of this product. Packed, its
// pieces are in a parcel; otherwise they are still on the shelf.
export type GridOrder = {
  id: string;
  name: string;
  packed: boolean;
  lines: { variantId: string; quantity: number }[];
};

// A saved fresh count: what was counted, next to what the system had on the
// shelf then.
export type CountSnapshot = {
  id: string;
  note: string | null;
  when: string;
  by: string | null;
  // When the stock was set from it (empty: it waits for an Owner).
  applied: string | null;
  // The purchase batch it was put into, if it was.
  batch: string | null;
  // The last count the stock was set from: the one that can be undone.
  last: boolean;
  lines: { variantId: string; counted: number; system: number }[];
};

type Mode = "count" | "damaged";
// What the table shows: the stock free to sell, what is on the shelf, or
// what was sold and is gone.
type View = "stock" | "shelf" | "gone";

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
const plain = (n: number) => (n < 0 ? `−${-n}` : String(n));
const gap = (more: number, fewer: number) =>
  [more ? `${more} more` : null, fewer ? `${fewer} fewer` : null].filter(Boolean).join(", ") || "the same";

// A spreadsheet-style view of stock: colors down the side, sizes across the
// top, totals on the right and bottom. A fresh count is typed right in the
// cells, and every number opens the batches and orders behind it.
export function StockGrid({
  productId,
  stopAtZero,
  variants,
  sizes,
  colors,
  orders,
  counts,
  canEdit,
  batches,
  currency,
}: {
  // An Owner's count sets the stock; a count by Staff waits for an Owner.
  // Taking stock off is for Owners and the System Admin.
  canEdit: boolean;
  productId: string;
  // "Stop orders at zero" is on for this product: Staff can't take orders
  // for a size or color that is out of stock.
  stopAtZero: boolean;
  variants: GridVariant[];
  sizes: (string | null)[];
  colors: (string | null)[];
  orders: GridOrder[];
  counts: CountSnapshot[];
  // The purchase batches a count can be set against (none for staff).
  batches: FixBatch[];
  currency: string;
}) {
  // One save path for both modes, so the editor always closes in the same
  // screen update that brings the fresh numbers.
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
  const [view, setView] = useState<View>("stock");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  // While taking pieces off: some that were taken off go back instead.
  const [putBack, setPutBack] = useState(false);
  // The count being edited, if any.
  const [editing, setEditing] = useState<CountSnapshot | null>(null);
  // While counting: the orders not sent out yet that are packed in parcels
  // (their pieces are not on the shelf, so not in the count).
  const [parcels, setParcels] = useState<string[]>([]);
  // The tick on a count: from it on, orders stop when a size is out of stock.
  const [stopTick, setStopTick] = useState(stopAtZero);
  // What was said of them at the last count saved here: the shelf is shown
  // by that, rather than by each order's Packed tick.
  const [said, setSaid] = useState<string[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [working, startWork] = useTransition();
  // "Fix a batch": the count on show in its pop-up.
  const [fixing, setFixing] = useState<{ lines: CountedLine[]; countId: string; stockSet: boolean } | null>(
    null,
  );
  const [fixError, setFixError] = useState<string | null>(null);
  // A rename that was refused (the name is taken, say).
  const [renameError, setRenameError] = useState<string | null>(null);

  if (result !== seen) {
    setSeen(result);
    setError(result?.error ?? null);
    setNotice(result?.ok ?? null);
    // On an error the typed numbers stay put.
    if (!result?.error) {
      // An Owner's count has set the stock: the table shows the shelf, which
      // now reads what was counted.
      if (mode === "count" && canEdit) {
        setView("shelf");
        if (!editing) setSaid(parcels);
      }
      setMode(null);
      setEditing(null);
    }
  }

  const start = (next: Mode, snapshot: CountSnapshot | null = null) => {
    // A fresh count starts with empty boxes: you type what you see, not what
    // the system already believes. Editing brings back what was typed before.
    setTyped(
      snapshot
        ? Object.fromEntries(snapshot.lines.map((line) => [line.variantId, String(line.counted)]))
        : {},
    );
    setNote(snapshot?.note ?? "");
    setPutBack(false);
    setEditing(snapshot);
    setParcels(orders.filter((order) => order.packed).map((order) => order.id));
    setStopTick(stopAtZero);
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

  // The pieces of orders not sent out yet: all of them, and the ones packed
  // in parcels (`packedIds`: the orders that are; by default, the ones
  // ticked Packed).
  const piecesOf = (order: GridOrder, v?: GridVariant) =>
    order.lines.reduce((sum, line) => sum + (!v || line.variantId === v.id ? line.quantity : 0), 0);
  const inParcels = (v: GridVariant, packedIds: string[] | null = said) =>
    orders.reduce(
      (sum, order) =>
        sum + ((packedIds ? packedIds.includes(order.id) : order.packed) ? piecesOf(order, v) : 0),
      0,
    );
  const forOrders = (v: GridVariant) => orders.reduce((sum, order) => sum + piecesOf(order, v), 0);
  // What the system has on the shelf: the stock free to sell, plus the
  // pieces of orders not sent out yet that are still on it.
  const shelf = (v: GridVariant, packedIds: string[] | null = said) =>
    v.stock + forOrders(v) - inParcels(v, packedIds);

  // What a count is set against: what the system has on the shelf (kept as
  // first counted while editing). It can be below zero, where more went out
  // than the system ever had: the count puts that right too.
  const baseline = (v: GridVariant) =>
    editing?.lines.find((line) => line.variantId === v.id)?.system ?? shelf(v, parcels);

  // What the stock will be once pieces are taken off.
  const after = (v: GridVariant) => {
    const n = typedNumber(v);
    if (n === null || mode !== "damaged") return v.stock;
    return putBack ? v.stock + n : v.stock - n;
  };

  // What a cell shows. While counting, the totals add up what was typed.
  const showing: View = mode ? "stock" : view;
  const shown = (v: GridVariant) =>
    mode === "count"
      ? (typedNumber(v) ?? 0)
      : showing === "gone"
        ? v.gone
        : showing === "shelf"
          ? shelf(v)
          : after(v);
  const sumOver = (list: GridVariant[], pick: (v: GridVariant) => number) =>
    list.reduce((total, v) => total + pick(v), 0);
  const heldAll = sumOver(variants, (v) => v.waiting);
  const forOrdersAll = sumOver(variants, forOrders);
  const inParcelsAll = sumOver(variants, (v) => inParcels(v));
  const lostAll = sumOver(variants, (v) => Math.max(0, v.lost));

  // A number that was clicked: the orders behind it (sold and gone), or
  // everything behind it (stock and shelf).
  const [report, setReport] = useState<{ title: string; of: GridVariant[] } | null>(null);
  const [story, setStory] = useState<{ title: string; of: GridVariant[] } | null>(null);
  const opens = (title: string, of: GridVariant[], n: number) =>
    mode ? (
      n
    ) : showing === "gone" ? (
      of.some((v) => v.gone !== 0 || v.waiting > 0) ? (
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
      )
    ) : (
      <button
        type="button"
        data-story-open={title}
        onClick={() => setStory({ title, of })}
        className="cursor-pointer rounded px-1.5 hover:bg-brand-100 hover:text-brand hover:underline"
      >
        {n}
      </button>
    );
  const nameOf = (v: GridVariant) => [v.color, v.size].filter(Boolean).join(" · ") || "This product";

  const find = (color: string | null, size: string | null) =>
    variants.find((v) => v.color === color && v.size === size);
  const sum = (list: GridVariant[]) => sumOver(list, shown);
  const before = sumOver(variants, (v) => v.stock);
  const total = sum(variants);

  const counted = variants.filter((v) => typedNumber(v) !== null);
  const expected = sumOver(counted, baseline);
  const found = sumOver(counted, (v) => typedNumber(v)!);
  const more = sumOver(counted, (v) => Math.max(0, typedNumber(v)! - baseline(v)));
  const fewer = sumOver(counted, (v) => Math.max(0, baseline(v) - typedNumber(v)!));

  const save = () => {
    if (!mode) return;
    const data = new FormData();
    data.set("kind", mode === "damaged" && putBack ? "undamaged" : mode);
    data.set("note", note);
    if (editing) data.set("countId", editing.id);
    if (mode === "count" && canEdit) data.set("stopAtZero", stopTick ? "1" : "0");
    if (mode === "count" && !editing) {
      data.set("parcelsSaid", "1");
      data.set("parcels", parcels.join(","));
    }
    for (const v of variants) {
      const raw = typed[v.id]?.trim();
      if (raw) data.set(`qty:${v.id}`, raw);
    }
    startTransition(() => run(data));
  };

  const act = (work: () => Promise<ActionState>, then?: () => void) =>
    startWork(async () => {
      const outcome = await work();
      // Shown together with the refreshed numbers, not a moment before them.
      startTransition(() => {
        setError(outcome?.error ?? null);
        setNotice(outcome?.ok ?? null);
        if (!outcome?.error) then?.();
      });
    });

  const fixBatch = (batchId: string, shown: Record<string, number>) => {
    if (!fixing) return;
    const job = fixing;
    startWork(async () => {
      const outcome = await fixBatchFromCount(productId, batchId, { countId: job.countId, shown });
      startTransition(() => {
        if (outcome?.error) {
          setFixError(outcome.error);
          return;
        }
        setFixing(null);
        setFixError(null);
        setError(null);
        setNotice(outcome?.ok ?? null);
      });
    });
  };

  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"}`;
  const few = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;
  const viewButton =
    "flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ";
  const viewTone = (on: boolean) =>
    on ? "bg-brand text-white" : "text-stone-600 hover:bg-stone-100 hover:text-brand";

  return (
    <div id="variants" className="scroll-mt-20">
      <Block
        title="Variants (Color & Size)"
        icon={<Shirt />}
        flush
        aside={
          mode ? (
            <span className="flex flex-wrap items-center gap-2 text-xs text-stone-600" data-mode-hint>
              {mode === "damaged" && lostAll > 0 && (
                <span role="group" aria-label="Take off or put back" className="flex gap-1">
                  {[false, true].map((back) => (
                    <button
                      key={String(back)}
                      type="button"
                      data-put-back={back}
                      aria-pressed={putBack === back}
                      onClick={() => {
                        if (back === putBack) return;
                        setPutBack(back);
                        setTyped({});
                        setError(null);
                      }}
                      className={viewButton + viewTone(putBack === back)}
                    >
                      {back ? "Put back" : "Take off"}
                    </button>
                  ))}
                </span>
              )}
              {mode === "damaged"
                ? putBack
                  ? "Taken off by mistake, or found again: type how many to put back."
                  : "Type how many to take off."
                : (editing ? `Editing the count from ${editing.when}. ` : "") +
                  "Count the shelf and type what is there. " +
                  (canEdit
                    ? "Saving sets the stock to your count, whatever the system had."
                    : "An Owner then sets the stock from your count.")}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-shelf-view
                aria-pressed={view === "shelf"}
                title={
                  view === "shelf"
                    ? "Showing what is on the shelf. Click to go back to the stock free to sell."
                    : "Show what is on the shelf: the stock free to sell, plus the pieces of orders not sent out yet"
                }
                onClick={() => setView((now) => (now === "shelf" ? "stock" : "shelf"))}
                className={viewButton + viewTone(view === "shelf")}
              >
                <Warehouse className="size-4" />
                On the shelf
              </button>
              <button
                type="button"
                data-sold-view
                aria-pressed={view === "gone"}
                aria-label="Show what is sold: only orders dispatched or delivered"
                title={
                  view === "gone"
                    ? "Showing what is sold and gone. Click to go back to stock."
                    : "Show what is sold and gone: only orders dispatched or delivered are counted"
                }
                onClick={() => setView((now) => (now === "gone" ? "stock" : "gone"))}
                className={viewButton + viewTone(view === "gone")}
              >
                <Truck className="size-4" />
                {view === "gone" && "Sold & gone"}
              </button>
              {canEdit ? (
                <button
                  type="button"
                  data-stop-zero
                  aria-pressed={stopAtZero}
                  disabled={working}
                  title={
                    stopAtZero
                      ? "On: Staff can't take orders for a size or color that is out of stock. Click to switch off."
                      : "Stop orders when out of stock: Staff then can't take or change orders for a size or color that is at zero"
                  }
                  onClick={() => act(() => setStopAtZero(productId, !stopAtZero))}
                  className={
                    viewButton +
                    (stopAtZero
                      ? "bg-rose-600 text-white hover:bg-rose-700"
                      : "text-stone-600 hover:bg-stone-100 hover:text-brand")
                  }
                >
                  <Ban className="size-4" />
                  {stopAtZero ? "Orders stop at zero: ON" : "Stop orders at zero"}
                </button>
              ) : (
                stopAtZero && (
                  <span
                    data-stop-zero-on
                    className="flex items-center gap-1 rounded-md bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700"
                  >
                    <Ban className="size-4" />
                    Orders stop at zero
                  </span>
                )
              )}
              <button
                type="button"
                data-count-start
                onClick={() => start("count")}
                className="cursor-pointer rounded-md px-2 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-100 hover:text-brand"
              >
                Fresh count
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => start("damaged")}
                  className="cursor-pointer rounded-md px-2 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-100 hover:text-brand"
                >
                  Damaged / lost
                </button>
              )}
              <span className="rounded-md bg-brand-50 px-2 py-1 text-[11px] font-semibold text-stone-700">
                {plural(colors.length, "Color")} ×{" "}
                {plural(sizes.length, "Size")} ={" "}
                {plural(variants.length, "Variant")}
              </span>
            </div>
          )
        }
      >
        {showing === "gone" && (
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
        {showing === "shelf" && !mode && (
          <p data-shelf-note className="mx-4 mb-2 rounded-md bg-brand-50 px-3 py-1.5 text-xs text-stone-700">
            <b>On the shelf.</b> What should be on the shelf right now: this is what a fresh count is
            set against.{" "}
            {forOrdersAll - inParcelsAll > 0 ? (
              <>
                <b data-shelf-held>{forOrdersAll - inParcelsAll}</b> of these{" "}
                {forOrdersAll - inParcelsAll === 1 ? "pieces belongs" : "pieces belong"} to orders
                not sent out yet, so <b data-shelf-free>{before}</b>{" "}
                {before === 1 ? "is" : "are"} free to sell.
              </>
            ) : (
              "All of it is free to sell."
            )}
            {inParcelsAll > 0 && <> {few(inParcelsAll)} more are packed in parcels, waiting to go.</>} Click
            a number to see the batches and orders behind it. Click On the shelf again to go back.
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
                    {/* The blank one, beside real sizes: it can go when it holds nothing. */}
                    {canEdit && size === null && sizes.length > 1 && (
                      <RemoveOption productId={productId} part="size" name="" onError={setRenameError} />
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
                      {canEdit && color === null && colors.length > 1 && (
                        <RemoveOption productId={productId} part="color" name="" onError={setRenameError} />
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
                      const tone =
                        showing === "gone"
                          ? here === 0
                            ? "text-stone-400"
                            : "font-semibold"
                          : showing === "shelf"
                            ? here < 0
                              ? "bg-rose-50 font-semibold text-rose-700"
                              : here === 0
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
                            showing === "gone"
                              ? v.waiting > 0
                                ? `${here} sold and gone; ${v.waiting} more on orders not sent out yet. Stock ${v.stock}`
                                : `${here} sold and gone. Stock ${v.stock}`
                              : showing === "shelf"
                                ? here < 0
                                  ? `More of this went out than the system ever had. Count it to put it right. Free to sell: ${v.stock}`
                                  : `${here} on the shelf, ${v.stock} of them free to sell`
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
                          {opens(nameOf(v), [v], here)}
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
                          placeholder={mode === "count" ? "?" : putBack && v.lost <= 0 ? "" : "0"}
                          // (Nothing of it was taken off: nothing to put back.)
                          disabled={mode === "damaged" && putBack && v.lost <= 0}
                          onChange={(event) =>
                            setTyped((current) => ({
                              ...current,
                              [v.id]: event.target.value,
                            }))
                          }
                          className={
                            "input mx-auto w-16 px-1 py-1 text-center disabled:bg-stone-100 " +
                            (next < 0 && next < v.stock ? "border-rose-500 text-rose-700" : "")
                          }
                        />
                        {mode === "count" ? (
                          <button
                            type="button"
                            data-count-why={`${v.color ?? ""} ${v.size ?? ""}`.trim()}
                            title="See the batches and orders behind the system's number"
                            onClick={() => setStory({ title: nameOf(v), of: [v] })}
                            className={
                              "mt-0.5 block w-full cursor-pointer rounded text-[11px] hover:bg-stone-100 " +
                              (n === null
                                ? "text-stone-500"
                                : n < base
                                  ? "font-semibold text-rose-700"
                                  : n > base
                                    ? "font-semibold text-emerald-700"
                                    : "text-stone-500")
                            }
                          >
                            {n === null
                              ? `system: ${plain(base)}`
                              : n === base
                                ? `system: ${plain(base)} ✓`
                                : n < base
                                  ? `system: ${plain(base)} · ${base - n} fewer`
                                  : `system: ${plain(base)} · ${n - base} more`}
                          </button>
                        ) : (
                          <span className="mt-0.5 block text-[11px] text-stone-400">
                            {next === v.stock
                              ? putBack
                                ? v.lost > 0
                                  ? `of ${v.lost}`
                                  : "none"
                                : `has ${v.stock}`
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
                <th className="rounded-l-lg px-3 py-2 text-left max-md:sticky max-md:left-0 max-md:z-[1] max-md:bg-brand-100">
                  {mode === "count" ? "Counted" : "Total"}
                </th>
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
                  <span className="[&_button:hover]:bg-white/20 [&_button:hover]:text-white">
                    {opens("All sizes and colors", variants, total)}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
          {/* New sizes and colors, for Owners and the System Admin. */}
          {canEdit && !mode && (
            <div className="mt-2 flex flex-wrap items-center gap-2" data-grid-adds>
              <AddOption productId={productId} part="size" onError={setRenameError} />
              <AddOption productId={productId} part="color" onError={setRenameError} />
              {sizes.every((size) => size === null) && colors.every((color) => color === null) && (
                <span className="text-xs text-stone-600" data-grid-blank>
                  This product has no sizes or colors yet: add them here.
                </span>
              )}
            </div>
          )}
          {!mode && showing === "stock" && (
            <p className="mt-1.5 text-[11px] text-stone-500" data-story-hint>
              These are the pieces free to sell. Click any number to see the batches and orders behind it.
            </p>
          )}
        </div>
        {report && (
          <SoldReportBox
            productId={productId}
            title={report.title}
            pieces={report.of.map((v) => ({ id: v.id, size: v.size, color: v.color }))}
            onClose={() => setReport(null)}
          />
        )}
        {story && (
          <StockStoryBox
            productId={productId}
            title={story.title}
            pieces={story.of.map((v) => ({ id: v.id, size: v.size, color: v.color }))}
            parcels={sumOver(story.of, (v) => inParcels(v))}
            onClose={() => setStory(null)}
          />
        )}
        {renameError && (
          <p role="alert" data-rename-error className="px-4 pb-3 text-sm font-semibold text-rose-700">
            {renameError}
          </p>
        )}

        {mode === "count" && !editing && orders.length > 0 && (
          <div className="border-t border-stone-200 px-4 py-2.5 text-xs text-stone-700" data-count-orders>
            <p>
              <b>
                {few(forOrdersAll)} of this product {forOrdersAll === 1 ? "is" : "are"} for{" "}
                {plural(orders.length, "order")} not sent out yet.
              </b>{" "}
              Count them too if they are still on the shelf. Tick the orders that are already packed in a
              parcel: their pieces are left out of your count.
            </p>
            <div className="mt-1.5 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {orders.map((order) => (
                <label
                  key={order.id}
                  data-count-order={order.name}
                  className={
                    "flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 font-semibold " +
                    (parcels.includes(order.id)
                      ? "border-brand bg-brand-50 text-brand"
                      : "border-stone-200 text-stone-700")
                  }
                >
                  <input
                    type="checkbox"
                    checked={parcels.includes(order.id)}
                    onChange={(event) =>
                      setParcels((now) =>
                        event.target.checked ? [...now, order.id] : now.filter((id) => id !== order.id),
                      )
                    }
                  />
                  {order.name} · {few(piecesOf(order))}
                  {parcels.includes(order.id) ? " · in a parcel" : " · on the shelf"}
                </label>
              ))}
            </div>
          </div>
        )}
        {mode === "count" && canEdit && (
          <label
            data-count-stop
            className="flex cursor-pointer items-start gap-2 border-t border-stone-200 px-4 py-2.5 text-xs text-stone-700"
          >
            <input
              type="checkbox"
              checked={stopTick}
              onChange={(event) => setStopTick(event.target.checked)}
              className="mt-0.5"
            />
            <span>
              <b>Take orders on this count only.</b> Staff can&apos;t take or change an order for a size or
              color of this product once it is out of stock.
            </span>
          </label>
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
                    Counted {counted.length} of {variants.length} · <b>{found}</b> on the shelf · the
                    system had <b>{plain(expected)}</b>
                    {more > 0 && <b className="text-emerald-700"> · {more} more</b>}
                    {fewer > 0 && <b className="text-rose-700"> · {fewer} fewer</b>}
                    {more === 0 && fewer === 0 && " · the same"}
                    {counted.length < variants.length && " · empty boxes stay as they are"}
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
            <span className="ml-auto flex flex-wrap gap-2">
              {mode === "count" && counted.length < variants.length && (
                <button
                  type="button"
                  data-count-zeros
                  title="For a full count: every box you left empty becomes 0"
                  onClick={() =>
                    setTyped((current) => ({
                      ...Object.fromEntries(variants.map((v) => [v.id, "0"])),
                      ...Object.fromEntries(Object.entries(current).filter(([, value]) => value.trim() !== "")),
                    }))
                  }
                  className="btn-secondary btn-sm"
                >
                  Empty boxes are 0
                </button>
              )}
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
              <button
                type="button"
                data-count-save={mode === "count" ? "" : undefined}
                onClick={save}
                disabled={pending}
                className="btn btn-sm"
              >
                {pending
                  ? "Saving…"
                  : mode === "damaged"
                    ? "Save stock"
                    : canEdit
                      ? "Save count & set stock"
                      : editing
                        ? "Save changes"
                        : "Save count"}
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
              Counts
              <span className="ml-2 font-normal tracking-normal normal-case">
                {canEdit
                  ? "Each count set the stock to what was counted. View one to see what it changed."
                  : "A count by Staff changes the stock when an Owner sets it."}
              </span>
            </h3>
            <ul className="divide-y divide-stone-100">
              {counts.map((count) => {
                const sumOf = (
                  pick: (line: CountSnapshot["lines"][number]) => number,
                ) => count.lines.reduce((sum, line) => sum + pick(line), 0);
                const then = gap(
                  sumOf((line) => Math.max(0, line.counted - line.system)),
                  sumOf((line) => Math.max(0, line.system - line.counted)),
                );
                const differs = count.lines.some((line) => line.counted !== line.system);
                const open = openId === count.id;
                const label = (variantId: string) => {
                  const v = variants.find((one) => one.id === variantId);
                  return v ? nameOf(v) : "—";
                };
                // In the order of the table.
                const changed = variants.flatMap((v) => {
                  const line = count.lines.find((one) => one.variantId === v.id);
                  return line && line.counted !== line.system ? [{ v, line }] : [];
                });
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
                      <span
                        data-count-state
                        className={
                          "rounded px-1.5 py-0.5 text-[11px] font-medium " +
                          (count.applied ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900")
                        }
                      >
                        {count.batch
                          ? `Put into the batch “${count.batch}”`
                          : count.applied
                            ? `Stock set ${count.applied}`
                            : "Waiting for an Owner to set the stock"}
                      </span>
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
                            data-count-apply
                            disabled={working}
                            onClick={async () => {
                              if (
                                await confirmBox(
                                  `This sets the stock from this count (${then}${then === "the same" ? " as" : " than"} the system had). What was sold or came in since the count stays counted. Continue?`,
                                  { title: "Set the stock from this count", yes: "Yes, set the stock" },
                                )
                              ) {
                                act(
                                  () => applyCount(count.id),
                                  () => setView("shelf"),
                                );
                              }
                            }}
                            className="btn-secondary btn-sm"
                          >
                            Set stock from this count
                          </button>
                        )}
                        {canEdit && count.applied && !count.batch && count.last && (
                          <button
                            type="button"
                            data-count-undo
                            disabled={working}
                            title="A number was typed wrong? The stock goes back to what it was before this count."
                            onClick={async () => {
                              if (
                                await confirmBox(
                                  "Undo this count? The stock goes back to what it was before it. The count is kept, to be put right or deleted.",
                                  { title: "Undo this count", yes: "Undo" },
                                )
                              ) {
                                act(() => undoCount(count.id));
                              }
                            }}
                            className="btn-secondary btn-sm"
                          >
                            Undo
                          </button>
                        )}
                        {canEdit && !count.batch && differs && batches.length > 0 && (
                          <button
                            type="button"
                            data-fix-batch
                            disabled={working}
                            title="The difference is a batch that was counted wrong when it came in? Put it into that batch."
                            onClick={() => {
                              setFixError(null);
                              setFixing({
                                lines: count.lines.map((line) => ({
                                  variantId: line.variantId,
                                  counted: line.counted,
                                  expected: line.system,
                                })),
                                countId: count.id,
                                stockSet: count.applied !== null,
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
                                await confirmBox(
                                  count.applied
                                    ? "Delete this count from the list? Stock will not change: it stays as it was counted."
                                    : "Delete this count? Stock will not change.",
                                  {
                                    title: "Delete count",
                                    yes: "Delete",
                                    danger: true,
                                  },
                                )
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
                    <p className="text-xs text-stone-600 tabular-nums" data-count-line>
                      Counted <b>{sumOf((line) => line.counted)}</b> on the shelf · the system had{" "}
                      <b>{plain(sumOf((line) => line.system))}</b> ({then})
                    </p>

                    {open && (
                      <div className="mt-1.5 space-y-1.5" data-count-view>
                        <div className="overflow-x-auto rounded border border-stone-200">
                          <table className="w-full border-collapse text-xs tabular-nums">
                            <thead>
                              <tr className="border-b border-stone-200 text-stone-500">
                                <th className="px-2 py-1 text-left font-medium">
                                  Counted (system had)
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
                                              ({plain(line.system)})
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
                        {changed.length === 0 ? (
                          <p className="text-xs text-stone-600" data-count-same>
                            Everything counted was what the system had: nothing needed changing.
                          </p>
                        ) : (
                          <div className="text-xs text-stone-700" data-count-changes>
                            <p className="font-semibold">
                              {count.applied
                                ? "What this count changed"
                                : "What this count will change"}{" "}
                              (click one to see the batches and orders behind it):
                            </p>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {changed.map(({ v, line }) => (
                                <button
                                  key={v.id}
                                  type="button"
                                  data-count-change={label(v.id)}
                                  onClick={() => setStory({ title: nameOf(v), of: [v] })}
                                  className={
                                    "cursor-pointer rounded-md border px-2 py-1 font-semibold tabular-nums hover:underline " +
                                    (line.counted > line.system
                                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                      : "border-rose-200 bg-rose-50 text-rose-800")
                                  }
                                >
                                  {label(v.id)}: {plain(line.system)} → {line.counted} (
                                  {signed(line.counted - line.system)})
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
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
          stockSet={fixing.stockSet}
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
